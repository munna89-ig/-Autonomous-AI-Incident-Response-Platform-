"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** Harbor tones. Status tones always ship with an icon or a label. */
export const TONE = {
  ok: "#4f7a5f",
  warn: "#c98a1e",
  hot: "#d9622f",
  ink: "#1b201b",
  sage: "#6f8f77",
  muted: "#c3ccbf",
} as const;
export type Tone = "ok" | "warn" | "hot" | "neutral";
export const toneColor = (t: Tone) => (t === "neutral" ? TONE.sage : TONE[t]);

/** Categorical order (validated: CVD + contrast on the Harbor surface). Assign in this order, never cycle. */
export const CATEGORICAL = ["#2f7a4f", "#2f6fb0", "#b9822a", "#8b5cc0"] as const;

/** Animates a number from 0 to `value` once per value change. */
export function CountUp({ value, digits = 0, ms = 900 }: { value: number; digits?: number; ms?: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      setShown(value * (1 - Math.pow(1 - t, 3)));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return <>{shown.toFixed(digits)}</>;
}

/** One headline number with an icon. */
export function StatTile({
  icon: Icon,
  label,
  value,
  digits = 0,
  unit,
  text,
  tone = "neutral",
  sub,
  delay = 0,
}: {
  icon: LucideIcon;
  label: string;
  value?: number;
  digits?: number;
  unit?: string;
  /** Shown instead of a number (e.g. a status word). */
  text?: string;
  tone?: Tone;
  sub?: ReactNode;
  delay?: number;
}) {
  const c = toneColor(tone);
  return (
    <div className="h-tile harbor-card h-rise group rounded-[24px] p-4" style={{ animationDelay: `${delay}ms` }}>
      <div className="flex items-center justify-between">
        <span className="text-sm text-[var(--h-ink-2)]">{label}</span>
        <span
          className="flex h-9 w-9 items-center justify-center rounded-full transition-transform duration-300 group-hover:rotate-[-8deg] group-hover:scale-110"
          style={{ background: `${c}1f`, color: c }}
        >
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="harbor-display mt-2 truncate text-3xl text-[var(--h-ink)]">
        {text ?? <CountUp value={value ?? 0} digits={digits} />}
        {unit && <span className="ml-1 text-sm text-[var(--h-ink-3)]">{unit}</span>}
      </p>
      {sub && <div className="mt-1 truncate text-xs text-[var(--h-ink-3)]">{sub}</div>}
    </div>
  );
}

/** Card that holds one chart: icon + title, optional right slot. */
export function ChartCard({
  icon: Icon,
  title,
  right,
  children,
  delay = 0,
  className = "",
}: {
  icon: LucideIcon;
  title: string;
  right?: ReactNode;
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  return (
    <div className={`harbor-card h-rise rounded-[28px] p-5 ${className}`} style={{ animationDelay: `${delay}ms` }}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm text-[var(--h-ink)]">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--h-surface-2)]">
            <Icon className="h-3.5 w-3.5" />
          </span>
          {title}
        </p>
        {right}
      </div>
      {children}
    </div>
  );
}

export interface BarRow {
  key: string;
  label: string;
  value: number;
  display?: string;
  color?: string;
  icon?: LucideIcon;
}

/** Labelled horizontal bars; hover dims the others and shows the exact value. */
export function HBars({ rows, max, empty = "No data" }: { rows: BarRow[]; max?: number; empty?: string }) {
  const [hover, setHover] = useState<string | null>(null);
  if (!rows.length) return <p className="py-6 text-center text-sm text-[var(--h-ink-3)]">{empty}</p>;
  const top = max ?? Math.max(1e-9, ...rows.map((r) => r.value));
  return (
    <div className="space-y-2.5" role="list">
      {rows.map((r, i) => {
        const pct = Math.max(2, Math.min(100, (r.value / top) * 100));
        const Icon = r.icon;
        return (
          <div
            key={r.key}
            role="listitem"
            onMouseEnter={() => setHover(r.key)}
            onMouseLeave={() => setHover(null)}
            className={`transition-opacity ${hover && hover !== r.key ? "opacity-40" : ""}`}
          >
            <div className="mb-1 flex items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-1.5 text-[var(--h-ink-2)]">
                {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{r.label}</span>
              </span>
              <span className="shrink-0 tabular-nums text-[var(--h-ink)]">{r.display ?? r.value}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-[var(--h-surface-2)]">
              <div
                className="h-grow-x h-full rounded-full"
                style={{ width: `${pct}%`, background: r.color ?? TONE.sage, animationDelay: `${i * 70}ms` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface Segment {
  key: string;
  label: string;
  value: number;
  color: string;
}

/** Donut with an animated draw, a centre figure and a legend (identity is never colour alone). */
export function Donut({ segments, centre, caption }: { segments: Segment[]; centre: ReactNode; caption?: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = segments.reduce((s, x) => s + x.value, 0);
  const R = 52;
  const C = 2 * Math.PI * R;
  const gap = segments.filter((s) => s.value > 0).length > 1 ? 3 : 0;
  const offsets = segments.reduce<number[]>((out, s, i) => [...out, (out[i - 1] ?? 0) + (i ? (segments[i - 1].value / Math.max(1, total)) * C : 0)], []);
  const hovered = segments.find((s) => s.key === hover);
  return (
    <div className="flex flex-wrap items-center gap-5">
      <div className="relative h-36 w-36 shrink-0">
        <svg viewBox="0 0 128 128" className="h-full w-full -rotate-90" role="img" aria-label={caption}>
          <circle cx={64} cy={64} r={R} fill="none" stroke="var(--h-surface-2)" strokeWidth={14} />
          {total > 0 &&
            segments.map((s, i) => {
              const dash = Math.max(0, (s.value / total) * C - gap);
              return (
                <circle
                  key={s.key}
                  cx={64}
                  cy={64}
                  r={R}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={hover === s.key ? 17 : 14}
                  strokeDasharray={`${dash} ${C - dash}`}
                  strokeDashoffset={-offsets[i]}
                  className="h-fade cursor-default transition-[stroke-width]"
                  onMouseEnter={() => setHover(s.key)}
                  onMouseLeave={() => setHover(null)}
                />
              );
            })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          {hovered ? (
            <>
              <span className="harbor-display text-2xl text-[var(--h-ink)]">{hovered.value}</span>
              <span className="max-w-[80px] truncate text-[10px] text-[var(--h-ink-3)]">{hovered.label}</span>
            </>
          ) : (
            centre
          )}
        </div>
      </div>
      <ul className="min-w-[120px] flex-1 space-y-1.5 text-xs">
        {segments.map((s) => (
          <li
            key={s.key}
            onMouseEnter={() => setHover(s.key)}
            onMouseLeave={() => setHover(null)}
            className="flex items-center justify-between gap-2 rounded-full px-2 py-1 transition-colors hover:bg-[var(--h-surface-2)]"
          >
            <span className="flex items-center gap-2 text-[var(--h-ink-2)]">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
            <span className="tabular-nums text-[var(--h-ink)]">
              {s.value}
              {total > 0 && (
                <span className="ml-1.5 text-[10px] text-[var(--h-ink-3)]">
                  ({Math.round((s.value / total) * 100)}%)
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A single proportion as a ring (0..1). */
export function Ring({ value, color, size = 64, children }: { value: number; color: string; size?: number; children?: ReactNode }) {
  const R = 26;
  const C = 2 * Math.PI * R;
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 64 64" className="h-full w-full -rotate-90" aria-hidden>
        <circle cx={32} cy={32} r={R} fill="none" stroke="var(--h-surface-2)" strokeWidth={6} />
        <circle
          cx={32}
          cy={32}
          r={R}
          fill="none"
          stroke={color}
          strokeWidth={6}
          strokeLinecap="round"
          strokeDasharray={`${C} ${C}`}
          strokeDashoffset={C - v * C}
          className="h-draw-ring"
          style={{ ["--h-c" as string]: `${C}` }}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center text-xs text-[var(--h-ink)]">{children}</div>
    </div>
  );
}

/** Section label between the insight charts and the detailed panel below. */
export function SectionLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="mb-3 mt-7 flex items-center gap-2 px-1 text-xs uppercase tracking-[0.18em] text-[var(--h-ink-3)]">
      <Icon className="h-3.5 w-3.5" />
      {children}
    </p>
  );
}
