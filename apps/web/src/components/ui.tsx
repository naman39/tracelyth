import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import type { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "quiet" | "danger";
};

export function Button({
  variant = "secondary",
  className,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 font-medium text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        variant === "primary" && "bg-ink text-white hover:bg-ink/85",
        variant === "secondary" && "border bg-surface hover:border-graphite",
        variant === "quiet" && "text-graphite hover:bg-rule/50 hover:text-ink",
        variant === "danger" && "border border-alarm/40 bg-surface text-alarm hover:bg-alarm/5",
        className,
      )}
      {...props}
    />
  );
}

export function Field({
  label,
  hint,
  error,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  return (
    <label className="block">
      <span className="font-medium text-sm">{label}</span>
      <input
        className={cn(
          "mt-1.5 block h-10 w-full rounded-md border bg-surface px-3 text-[15px] outline-none focus:border-cobalt",
          error && "border-alarm",
        )}
        aria-invalid={error ? true : undefined}
        {...props}
      />
      {hint && !error && <span className="mt-1 block text-graphite text-sm">{hint}</span>}
      {error && <span className="mt-1 block text-alarm text-sm">{error}</span>}
    </label>
  );
}

/** A problem the reader can act on. */
export function ErrorNote({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-md border border-alarm/30 bg-surface p-4">
      <p className="font-medium text-alarm">{error.message}</p>
      {onRetry && (
        <Button variant="quiet" className="mt-2 -ml-3" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <p className="py-10 text-graphite" aria-live="polite">
      {label}…
    </p>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="border-y py-12">
      <p className="font-medium text-lg">{title}</p>
      {children && <div className="mt-2 max-w-prose text-graphite">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <h1 className="font-bold text-[28px]">{title}</h1>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </header>
  );
}

const STATUS_STYLES: Record<string, string> = {
  ok: "text-teal",
  error: "text-alarm",
  running: "text-graphite",
  blocked: "text-ink",
};

/** Run or span status. Blocked gets the tape; the rest are plain text with a mark. */
export function Status({ status }: { status: string }) {
  if (status === "blocked") {
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-sm">
        <span aria-hidden className="tape inline-block h-3 w-5 rounded-[2px]" />
        Blocked
      </span>
    );
  }
  const label = status === "ok" ? "Completed" : status === "error" ? "Failed" : "Running";
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 font-medium text-sm", STATUS_STYLES[status])}
    >
      <span aria-hidden className="inline-block size-2 rounded-full bg-current" />
      {label}
    </span>
  );
}

const SEVERITY_STYLES: Record<string, string> = {
  critical: "bg-alarm text-white",
  high: "bg-alarm/12 text-alarm",
  medium: "bg-tape/30 text-ink",
  low: "bg-rule/70 text-graphite",
};

export function Severity({ severity }: { severity: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center rounded-sm px-2 font-medium text-[13px] capitalize",
        SEVERITY_STYLES[severity],
      )}
    >
      {severity}
    </span>
  );
}

/** Marks runs from the scripted model so they are never mistaken for real model behaviour. */
export function ScriptedLabel() {
  return (
    <span
      className="inline-flex h-6 items-center rounded-sm border border-dashed border-graphite px-2 text-[13px] text-graphite"
      title="Produced by the scripted stand-in model, not a real LLM. Token counts are zero."
    >
      Scripted (synthetic)
    </span>
  );
}

/** Recorded content: plain text only, never HTML. May contain injected instructions. */
export function Recorded({ value, empty = "Not recorded" }: { value: string; empty?: string }) {
  if (!value) return <p className="text-graphite text-sm">{empty}</p>;
  return <pre className="recorded rounded-md bg-paper p-3 text-ink">{value}</pre>;
}
