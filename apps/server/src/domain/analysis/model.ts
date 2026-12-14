/**
 * The model behind the AI write-up. One request, no tools, structured output. Thinking is
 * never requested for display and never stored: only the final text answer is read.
 */
import Anthropic from "@anthropic-ai/sdk";

export interface ModelRequest {
  system: string;
  user: string;
  schema: Record<string, unknown>;
}

export interface ModelUsage {
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export type ModelReply =
  | ({ kind: "answer"; text: string } & ModelUsage)
  | ({ kind: "refused" } & ModelUsage)
  | ({ kind: "truncated" } & ModelUsage);

export interface AnalysisModel {
  /** The configured model id, stored with each write-up before it runs. */
  readonly id: string;
  complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply>;
}

/** A failure whose message is safe to show to the user. */
export class ModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelError";
  }
}

export const DEFAULT_ANALYSIS_MODEL = "claude-opus-5-5";

/**
 * Claude adapter. `fallbacks: "default"` lets the API retry a safety-classifier decline on the
 * model Anthropic recommends for that category, inside the same call; a write-up about an
 * attack can look like security content to the classifiers.
 */
export function createClaudeModel(options: { model: string; apiKey?: string }): AnalysisModel {
  const client = new Anthropic({
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    timeout: 170_000,
    maxRetries: 2,
  });

  return {
    id: options.model,
    async complete(request, signal) {
      let message: Anthropic.Beta.BetaMessage;
      try {
        const stream = client.beta.messages.stream(
          {
            model: options.model,
            max_tokens: 16_000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: {
              effort: "medium",
              format: { type: "json_schema", schema: request.schema },
            },
            system: request.system,
            messages: [{ role: "user", content: request.user }],
          },
          { signal },
        );
        message = await stream.finalMessage();
      } catch (error) {
        throw toModelError(error);
      }

      const usage: ModelUsage = {
        model: message.model,
        inputTokens: message.usage.input_tokens ?? null,
        outputTokens: message.usage.output_tokens ?? null,
      };
      if (message.stop_reason === "refusal") return { kind: "refused", ...usage };
      if (message.stop_reason === "max_tokens") return { kind: "truncated", ...usage };
      const text = message.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      return { kind: "answer", text, ...usage };
    },
  };
}

function toModelError(error: unknown): ModelError {
  if (error instanceof Anthropic.AuthenticationError) {
    return new ModelError("The server's Anthropic credentials were rejected.");
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new ModelError("The server's Anthropic account can't use this model.");
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ModelError("The model provider is limiting requests. Try again in a few minutes.");
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ModelError("The model took too long to answer.");
  }
  if (error instanceof Anthropic.APIUserAbortError) {
    return new ModelError("The write-up was stopped because it ran too long.");
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ModelError("The server couldn't reach the model provider.");
  }
  if (error instanceof Anthropic.APIError) {
    return new ModelError(
      `The model provider returned an error (HTTP ${error.status ?? "unknown"}).`,
    );
  }
  return new ModelError("The write-up failed unexpectedly.");
}
