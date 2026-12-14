import { cn } from "@/lib/utils";

/** The mark: a trace line that ends in a hatched block, a stopped call. */
export function Wordmark({ inverted = false }: { inverted?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", inverted ? "text-white" : "text-ink")}>
      <svg width="28" height="16" viewBox="0 0 28 16" aria-hidden>
        <rect x="0" y="7" width="14" height="2" fill="currentColor" />
        <rect x="16" y="2" width="12" height="12" rx="1.5" fill="#f2c200" />
        <path d="M16 12 L26 2 M19 14 L28 5 M16 7 L21 2" stroke="#18202b" strokeWidth="2" />
      </svg>
      <span className="font-bold text-[19px] tracking-tight">Tracelyth</span>
    </span>
  );
}
