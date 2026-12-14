import {
  type ApiKey,
  apiKeySchema,
  type CreatedApiKey,
  createdApiKeySchema,
} from "@tracelyth/shared";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { Button, Empty, ErrorNote, Field, Loading, PageHeader } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { formatRelative, formatTime } from "@/lib/format";
import { useResource } from "@/lib/use-resource";

const keyList = z.object({ data: z.array(apiKeySchema) });

export function ApiKeysPage({ projectId }: { projectId: string }) {
  const base = `/api/projects/${projectId}/api-keys`;
  const keys = useResource(`keys:${projectId}`, (signal) => api.get(base, keyList, signal));
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (!name) return setError("Give the key a name, such as the agent or environment using it.");
    setBusy(true);
    setError(null);
    try {
      setCreated(await api.post(base, createdApiKeySchema, { name }));
      form.reset();
      keys.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't create the key.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="API keys" />
      <p className="-mt-3 mb-6 max-w-prose text-graphite">
        The SDK uses a key to send runs to this project and to fetch its policies. A key only works
        for this project.
      </p>

      {created && <NewKey created={created} onDismiss={() => setCreated(null)} />}

      <form
        onSubmit={create}
        className="mb-8 flex max-w-xl flex-col gap-3 sm:flex-row sm:items-start"
      >
        <div className="flex-1">
          <Field
            label="Key name"
            name="name"
            maxLength={100}
            placeholder="research-agent, production"
            error={error ?? undefined}
          />
        </div>
        <Button type="submit" variant="primary" className="sm:mt-7" disabled={busy}>
          Create key
        </Button>
      </form>

      {keys.state === "loading" && <Loading label="Loading keys" />}
      {keys.state === "error" && <ErrorNote error={keys.error} onRetry={keys.reload} />}
      {keys.state === "ready" && keys.data.data.length === 0 && (
        <Empty title="No keys yet">
          Create a key, then set it as TRACELYTH_API_KEY where your agent runs.
        </Empty>
      )}
      {keys.state === "ready" && keys.data.data.length > 0 && (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b text-graphite">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Key</th>
                <th className="px-4 py-2.5 font-medium">Created</th>
                <th className="px-4 py-2.5 font-medium">Last used</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {keys.data.data.map((key) => (
                <KeyRow
                  key={key.id}
                  apiKey={key}
                  path={`${base}/${key.id}/revoke`}
                  onChange={keys.reload}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function KeyRow({
  apiKey,
  path,
  onChange,
}: {
  apiKey: ApiKey;
  path: string;
  onChange: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const revoked = apiKey.revoked_at !== null;

  async function revoke() {
    setBusy(true);
    try {
      await api.post(path, z.unknown());
      onChange();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <tr className={revoked ? "text-graphite" : undefined}>
      <td className="px-4 py-3 font-medium">{apiKey.name}</td>
      <td className="px-4 py-3 font-mono text-[13px]">{apiKey.prefix}_…</td>
      <td className="px-4 py-3" title={formatTime(apiKey.created_at)}>
        {formatRelative(apiKey.created_at)}
      </td>
      <td className="px-4 py-3">
        {apiKey.last_used_at ? formatRelative(apiKey.last_used_at) : "Never"}
      </td>
      <td className="px-4 py-3 text-right">
        {revoked ? (
          <span>Revoked {formatRelative(apiKey.revoked_at ?? "")}</span>
        ) : confirming ? (
          <span className="inline-flex items-center gap-2">
            <span>Agents using it will stop sending runs.</span>
            <Button variant="danger" disabled={busy} onClick={() => void revoke()}>
              Revoke key
            </Button>
            <Button variant="quiet" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </span>
        ) : (
          <Button variant="quiet" onClick={() => setConfirming(true)}>
            Revoke
          </Button>
        )}
      </td>
    </tr>
  );
}

function NewKey({ created, onDismiss }: { created: CreatedApiKey; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <section aria-live="polite" className="mb-8 rounded-md border border-ink bg-surface p-5">
      <h2 className="font-bold text-lg">Copy your new key now</h2>
      <p className="mt-1 text-graphite text-sm">
        This is the only time it is shown. Tracelyth stores only a hash of it.
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          readOnly
          value={created.key}
          aria-label="New API key"
          onFocus={(e) => e.currentTarget.select()}
          className="h-10 flex-1 rounded-md border bg-paper px-3 font-mono text-[13px]"
        />
        <Button
          onClick={() =>
            void navigator.clipboard.writeText(created.key).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? "Copied" : "Copy key"}
        </Button>
      </div>
      <p className="mt-4 text-sm">Then, where your agent runs:</p>
      <pre className="recorded mt-1.5 rounded-md bg-paper p-3">{`export TRACELYTH_API_KEY=<your key>
export TRACELYTH_ENDPOINT=${window.location.origin}`}</pre>
      <Button variant="quiet" className="mt-3 -ml-3" onClick={onDismiss}>
        I've saved it
      </Button>
    </section>
  );
}
