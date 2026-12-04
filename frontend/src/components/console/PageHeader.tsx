import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** One line of context per page: icon, title, a short hint, optional status on the right. */
export function PageHeader({
  icon: Icon,
  title,
  hint,
  right,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  right?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 px-1">
      <div className="flex items-center gap-3">
        <span className="h-float flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1b201b] text-[#f6f7f2]">
          <Icon className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-2xl font-normal tracking-tight text-[var(--h-ink)]">{title}</h1>
          <p className="text-sm text-[var(--h-ink-3)]">{hint}</p>
        </div>
      </div>
      {right && <div className="flex items-center gap-2">{right}</div>}
    </div>
  );
}

export function StatusChip({ tone, children }: { tone: "ok" | "warn" | "hot"; children: ReactNode }) {
  const dot = tone === "ok" ? "bg-[#4f7a5f]" : tone === "warn" ? "bg-[#c98a1e]" : "bg-[#d9622f]";
  return (
    <span className="harbor-card inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm text-[var(--h-ink)]">
      <span className="relative flex h-2 w-2">
        {tone === "hot" && <span className={`h-ping absolute inset-0 rounded-full ${dot}`} />}
        <span className={`relative h-2 w-2 rounded-full ${dot}`} />
      </span>
      {children}
    </span>
  );
}
