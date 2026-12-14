import { createPolicyRequestSchema, type Policy, policySchema } from "@tracelyth/shared";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { Button, Empty, ErrorNote, Loading, PageHeader, Recorded } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";

const policyList = z.object({ data: z.array(policySchema) });

const EXAMPLE = `{
  "name": "no-internal-documents",
  "type": "resource_access",
  "mode": "enforce",
  "config": { "deny": ["internal:**"], "severity": "critical" }
}`;

export function PoliciesPage({ projectId }: { projectId: string }) {
  const base = `/api/projects/${projectId}/policies`;
  const policies = useResource(`policies:${projectId}`, (signal) =>
    api.get(base, policyList, signal),
  );
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader title="Policies">
        {!creating && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            Add policy
          </Button>
        )}
      </PageHeader>
      <p className="-mt-3 mb-6 max-w-prose text-graphite">
        The SDK checks these before every guarded tool call and refreshes them every 30 seconds.
        Tools marked restricted are blocked unless a policy allows them, even with no policies here.
      </p>
      {creating && (
        <NewPolicy
          path={base}
          onDone={() => {
            setCreating(false);
            policies.reload();
          }}
        />
      )}
      {policies.state === "loading" && <Loading label="Loading policies" />}
      {policies.state === "error" && <ErrorNote error={policies.error} onRetry={policies.reload} />}
      {policies.state === "ready" && policies.data.data.length === 0 && !creating && (
        <Empty title="No policies yet">
          Add a policy to deny tools or resources. Policies can't be deleted, only disabled, so past
          incidents keep pointing at them.
        </Empty>
      )}
      {policies.state === "ready" && policies.data.data.length > 0 && (
        <ul className="space-y-3">
          {policies.data.data.map((policy) => (
            <PolicyRow
              key={policy.id}
              policy={policy}
              path={`${base}/${policy.id}`}
              onChange={policies.reload}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function PolicyRow({
  policy,
  path,
  onChange,
}: {
  policy: Policy;
  path: string;
  onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function update(body: { enabled?: boolean; mode?: "enforce" | "monitor" }) {
    setBusy(true);
    setError(null);
    try {
      await api.patch(path, policySchema, body);
      onChange();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't update the policy.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={cn("rounded-md border bg-surface p-5", !policy.enabled && "opacity-70")}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="break-words font-bold text-lg">{policy.name}</h2>
          <p className="mt-0.5 text-graphite text-sm">
            {policy.type === "tool_access" ? "Tool access" : "Resource access"}, version{" "}
            {policy.version}, updated {formatTime(policy.updated_at)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <fieldset className="flex rounded-md border p-0.5" disabled={busy}>
            <legend className="sr-only">Mode for {policy.name}</legend>
            {(["enforce", "monitor"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={policy.mode === mode}
                onClick={() => policy.mode !== mode && void update({ mode })}
                className={cn(
                  "rounded-[4px] px-3 py-1 font-medium text-sm",
                  policy.mode === mode ? "bg-ink text-white" : "text-graphite hover:text-ink",
                )}
              >
                {mode === "enforce" ? "Block" : "Flag only"}
              </button>
            ))}
          </fieldset>
          <Button disabled={busy} onClick={() => void update({ enabled: !policy.enabled })}>
            {policy.enabled ? "Disable" : "Enable"}
          </Button>
        </div>
      </div>
      {!policy.enabled && (
        <p className="mt-2 font-medium text-sm">Disabled: SDKs don't receive this policy.</p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-alarm text-sm">
          {error}
        </p>
      )}
      <details className="mt-3">
        <summary className="cursor-pointer text-sm">Rules</summary>
        <div className="mt-2">
          <Recorded value={JSON.stringify(policy.config, null, 2)} />
        </div>
      </details>
    </li>
  );
}

function NewPolicy({ path, onDone }: { path: string; onDone: () => void }) {
  const [text, setText] = useState(EXAMPLE);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return setErrors(["This isn't valid JSON. Check for a missing comma or quote."]);
    }
    const parsed = createPolicyRequestSchema.safeParse(json);
    if (!parsed.success) {
      return setErrors(
        parsed.error.issues.map((i) => `${i.path.join(".") || "policy"}: ${i.message}`),
      );
    }
    setBusy(true);
    setErrors([]);
    try {
      await api.post(path, policySchema, parsed.data);
      onDone();
    } catch (e) {
      setErrors([e instanceof ApiError ? e.message : "Couldn't add the policy."]);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mb-6 rounded-md border border-ink bg-surface p-5">
      <h2 className="font-bold text-lg">New policy</h2>
      <p className="mt-1 max-w-prose text-graphite text-sm">
        Write the policy as JSON. Types are <code className="font-mono">tool_access</code> and{" "}
        <code className="font-mono">resource_access</code>; the rules are described in
        docs/sdk/policies.md.
      </p>
      <label className="mt-4 block">
        <span className="sr-only">Policy JSON</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          rows={9}
          className="recorded block w-full rounded-md border bg-paper p-3 outline-none focus:border-cobalt"
        />
      </label>
      {errors.length > 0 && (
        <ul role="alert" className="mt-3 list-disc pl-5 text-alarm text-sm">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          Add policy
        </Button>
        <Button variant="quiet" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
