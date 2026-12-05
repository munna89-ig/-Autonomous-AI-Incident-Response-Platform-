"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bot,
  ChevronDown,
  FlaskConical,
  Gauge,
  GitBranch,
  History,
  KeyRound,
  LayoutGrid,
  ClipboardCheck,
  Leaf,
  Loader2,
  LogOut,
  Power,
  RefreshCw,
  Repeat,
  SlidersHorizontal,
  Siren,
  Upload,
  User as UserIcon,
  Wrench,
} from "lucide-react";
import type { AutonomyLevel, OperatorRole } from "@/lib/types";
import { useConsole } from "./ConsoleContext";

export const NAV = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/incidents", label: "Incidents", icon: Siren },
  { href: "/slo", label: "SLO", icon: Gauge },
  { href: "/attribution", label: "Attribution", icon: GitBranch },
  { href: "/remediation", label: "Remediation", icon: Bot },
  { href: "/self-heal", label: "GLITCH AGENT", icon: Wrench },
  { href: "/audit", label: "Audit", icon: History },
  { href: "/tests", label: "Tests", icon: ClipboardCheck },
  { href: "/profile", label: "Profile", icon: UserIcon },
] as const;

const ROLES: OperatorRole[] = ["SRE", "Platform", "Service Owner", "Manager"];
const LEVELS: { id: AutonomyLevel; hint: string }[] = [
  { id: "L0", hint: "Observe" },
  { id: "L1", hint: "Suggest" },
  { id: "L2", hint: "Act + approval" },
  { id: "L3", hint: "Guardrailed" },
];

/** Small click-away popover anchored under its trigger. */
function Popover({
  trigger,
  label,
  children,
  align = "right",
}: {
  trigger: ReactNode;
  label: string;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="h-icon-btn"
      >
        {trigger}
      </button>
      {open && (
        <div
          className={`h-pop absolute top-[calc(100%+10px)] z-50 min-w-[240px] rounded-3xl p-3 ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function TopNav() {
  const c = useConsole();
  const pathname = usePathname();
  const canControl = c.role === "SRE" || c.role === "Platform";
  const name = c.operatorName ?? (c.operatorEmail ? c.operatorEmail.split("@")[0] : "Operator");
  const liveDot =
    c.health.mode === "live" ? "bg-[#4f7a5f]" : c.health.mode === "degraded" ? "bg-[#c98a1e]" : "bg-[#a3ab9f]";

  return (
    <header className="sticky top-0 z-40 px-3 pt-3 md:px-5">
      <div className="h-nav mx-auto flex max-w-[1600px] items-center gap-2 rounded-full py-2 pl-3 pr-2">
        {/* Brand */}
        <Link href="/" className="group flex shrink-0 items-center gap-2.5 pr-2">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1b201b] text-[#f6f7f2] transition-transform duration-500 group-hover:rotate-[-12deg]">
            <Leaf className="h-[18px] w-[18px]" />
          </span>
          <span className="hidden leading-tight sm:block">
            <span className="block text-[15px] font-medium tracking-tight text-[var(--h-ink)]">Cha-Bagan</span>
            <span className="block text-[10px] uppercase tracking-[0.2em] text-[var(--h-ink-3)]">Ops AI</span>
          </span>
        </Link>

        {/* Menu */}
        <nav aria-label="Main" className="no-scrollbar mx-auto flex min-w-0 items-center gap-1 overflow-x-auto">
          {NAV.map((n) => {
            const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                title={n.label}
                aria-current={active ? "page" : undefined}
                className={`h-nav-link group ${active ? "is-active" : ""}`}
              >
                <n.icon className="h-[18px] w-[18px] shrink-0 transition-transform duration-300 group-hover:scale-110" />
                <span className="hidden lg:inline">{n.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Right cluster */}
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="hidden items-center gap-2 rounded-full px-3 text-xs text-[var(--h-ink-2)] md:flex"
            title={c.health.message}
          >
            <span className="relative flex h-2 w-2">
              {c.health.mode === "live" && <span className="h-ping absolute inset-0 rounded-full bg-[#4f7a5f]" />}
              <span className={`relative h-2 w-2 rounded-full ${liveDot}`} />
            </span>
            <span className="hidden 2xl:inline">
              {c.health.mode === "live" ? "Live" : c.health.mode === "degraded" ? "Degraded" : "Offline"}
            </span>
          </span>

          <Popover
            label="Scenario"
            trigger={
              <span className="flex items-center gap-1.5 px-1 text-sm">
                <FlaskConical className="h-4 w-4" />
                <span className="font-medium">{c.scenario.code}</span>
                <ChevronDown className="h-3.5 w-3.5 opacity-60" />
              </span>
            }
          >
            {(close) => (
              <div className="space-y-1">
                <p className="px-2 pb-1 text-[11px] uppercase tracking-[0.18em] text-[var(--h-ink-3)]">Scenario</p>
                {c.scenarios.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      c.changeScenario(s.id);
                      close();
                    }}
                    className={`flex w-full items-center gap-3 rounded-2xl px-2 py-2 text-left text-sm transition hover:bg-[var(--h-surface-2)] ${
                      s.id === c.activeScenarioId ? "bg-[var(--h-surface-2)]" : ""
                    }`}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#dfe7da] text-xs text-[var(--h-sage-deep)]">
                      {s.code}
                    </span>
                    <span className="truncate text-[var(--h-ink)]">{s.name}</span>
                  </button>
                ))}
              </div>
            )}
          </Popover>

          <Popover label="Controls" trigger={<SlidersHorizontal className="h-4 w-4" />}>
            {() => (
              <div className="w-[280px] space-y-4 p-1">
                <div>
                  <p className="pb-2 text-[11px] uppercase tracking-[0.18em] text-[var(--h-ink-3)]">Role</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {ROLES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        disabled={Boolean(c.sessionAuthenticated && c.role !== r)}
                        onClick={() => c.setRole(r)}
                        className={`h-chip ${c.role === r ? "is-on" : ""}`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="pb-2 text-[11px] uppercase tracking-[0.18em] text-[var(--h-ink-3)]">Autonomy</p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {LEVELS.map((l) => (
                      <button
                        key={l.id}
                        type="button"
                        title={l.hint}
                        disabled={!canControl || (c.killSwitchActive && l.id !== "L0")}
                        onClick={() => c.changeAutonomy(l.id)}
                        className={`h-chip ${c.autonomy === l.id ? "is-on" : ""}`}
                      >
                        {l.id}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs text-[var(--h-ink-3)]">
                    {LEVELS.find((l) => l.id === c.autonomy)?.hint}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => void c.loadFixture()}
                    disabled={!c.fixturePath || c.loadingFixture || c.health.mode === "offline"}
                    className="h-chip inline-flex items-center justify-center gap-1.5"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {c.loadingFixture ? "Loading" : "Fixture"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void c.refreshBackend()}
                    className="h-chip inline-flex items-center justify-center gap-1.5"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Refresh
                  </button>
                </div>
              </div>
            )}
          </Popover>

          <button
            type="button"
            onClick={() => void c.toggleKillSwitch()}
            disabled={!canControl}
            aria-pressed={c.killSwitchActive}
            title={c.killSwitchActive ? "Release kill switch" : "Engage kill switch"}
            className={`h-icon-btn ${c.killSwitchActive ? "is-danger" : ""}`}
          >
            <Power className="h-4 w-4" />
          </button>

          <Popover
            label="Account"
            trigger={
              <span className="flex items-center gap-2 pr-1">
                {c.operatorAvatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- user-supplied external avatar URL
                  <img src={c.operatorAvatarUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
                ) : (
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#dfe7da] text-sm text-[var(--h-sage-deep)]">
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="hidden text-left leading-tight 2xl:block">
                  <span className="block text-sm text-[var(--h-ink)]">{name}</span>
                  <span className="block text-[11px] text-[var(--h-ink-3)]">{c.role}</span>
                </span>
              </span>
            }
          >
            {(close) => (
              <div className="w-[220px] space-y-2 p-1">
                <p className="text-sm text-[var(--h-ink)]">{name}</p>
                <p className="truncate text-xs text-[var(--h-ink-3)]">
                  {c.operatorEmail ?? "—"}
                  {c.operatorTeamId ? ` · ${c.operatorTeamId}` : ""}
                </p>
                <p className="text-xs text-[var(--h-ink-3)]">{c.bstClock}</p>
                <Link
                  href="/profile"
                  onClick={close}
                  className="h-chip inline-flex w-full items-center justify-center gap-1.5"
                >
                  <UserIcon className="h-3.5 w-3.5" />
                  Personal Info
                </Link>
                <Link
                  href="/change-password"
                  onClick={close}
                  className="h-chip inline-flex w-full items-center justify-center gap-1.5"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Change Password
                </Link>
                <Link
                  href="/login?switch=1"
                  className="h-chip inline-flex w-full items-center justify-center gap-1.5"
                >
                  <Repeat className="h-3.5 w-3.5" />
                  Switch operator
                </Link>
                <button
                  type="button"
                  onClick={() => void c.signOut()}
                  disabled={c.signingOut}
                  className="h-chip inline-flex w-full items-center justify-center gap-1.5"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {c.signingOut ? "Logging out" : "Logout"}
                </button>
              </div>
            )}
          </Popover>

          <button
            type="button"
            onClick={() => void c.signOut()}
            disabled={c.signingOut}
            aria-label="Logout"
            title="Logout"
            className="h-logout group"
          >
            {c.signingOut ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <LogOut className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-0.5" />
            )}
            <span className="hidden 2xl:inline">{c.signingOut ? "Logging out" : "Logout"}</span>
          </button>
        </div>
      </div>

      {c.killSwitchActive && (
        <div className="h-rise mx-auto mt-2 flex max-w-[1600px] items-center justify-between gap-3 rounded-full bg-[#d9622f] px-5 py-2 text-sm text-white">
          <span className="flex items-center gap-2">
            <Power className="h-4 w-4" />
            Kill switch on · agent halted at L0
          </span>
          <button
            type="button"
            onClick={() => void c.toggleKillSwitch()}
            className="rounded-full bg-white/20 px-3 py-1 text-xs hover:bg-white/30"
          >
            Release
          </button>
        </div>
      )}
    </header>
  );
}
