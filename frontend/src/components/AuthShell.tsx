"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { Check, Moon, Sun } from "lucide-react";
import type { PasswordStrengthResult } from "@/lib/auth";

const BG_IMAGE_URL =
  "https://teabazarbd.com/wp-content/uploads/2024/03/Untitled-design-81.jpg.webp";
const AUTH_THEME_KEY = "cha_bagan_auth_dark_card";
const AUTH_THEME_EVENT = "cha-bagan-auth-theme-change";

export function TeaLeafMark({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M23.5 39C13 36.5 7 27 8.5 14.5C18.5 15.5 25.5 22.5 26 34.5C25.2 36.2 24.4 37.8 23.5 39Z"
        fill="#53B85B"
      />
      <path
        d="M24.2 39.2C23.5 26.5 29.8 14.2 41.2 9.5C41.8 23.2 35.4 34.8 24.2 39.2Z"
        fill="#166534"
      />
      <path
        d="M24.5 38.5C26.8 29 31.5 20.8 38.5 14"
        stroke="#A7F3D0"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeOpacity="0.6"
      />
    </svg>
  );
}

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = () => onStoreChange();
  window.addEventListener("storage", handler);
  window.addEventListener(AUTH_THEME_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(AUTH_THEME_EVENT, handler);
  };
}

function getThemeSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(AUTH_THEME_KEY) === "1";
  } catch {
    return false;
  }
}

function getServerThemeSnapshot(): boolean {
  return false;
}

export function useAuthCardTheme(): [boolean, (dark: boolean) => void] {
  const darkCard = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getServerThemeSnapshot,
  );

  function setDarkCard(dark: boolean) {
    try {
      window.localStorage.setItem(AUTH_THEME_KEY, dark ? "1" : "0");
      window.dispatchEvent(new Event(AUTH_THEME_EVENT));
    } catch {
      // Ignore storage failures.
    }
  }

  return [darkCard, setDarkCard];
}

export function authInputClass(darkCard: boolean, hasError = false): string {
  if (darkCard) {
    return `w-full rounded-xl border py-2.5 text-sm backdrop-blur-xl transition focus:outline-none ${
      hasError
        ? "border-rose-400/80 bg-rose-950/25 text-white placeholder-zinc-400 focus:border-rose-400"
        : "border-white/15 bg-white/10 text-white placeholder-zinc-400 focus:border-emerald-400/70 focus:bg-white/15"
    }`;
  }
  return `w-full rounded-xl border py-2.5 text-sm backdrop-blur-xl transition focus:outline-none ${
    hasError
      ? "border-rose-400 bg-rose-50/70 text-slate-900 placeholder-slate-400 focus:border-rose-500"
      : "border-white/85 bg-white/75 text-slate-900 placeholder-slate-400 shadow-[inset_0_1px_1px_rgba(255,255,255,0.9),0_2px_10px_rgba(15,23,42,0.04)] focus:border-emerald-600/60 focus:bg-white/90"
  }`;
}

export function PasswordStrengthMeter({
  strength,
  darkCard,
}: {
  strength: PasswordStrengthResult;
  darkCard: boolean;
}) {
  const barColors = [
    "",
    "bg-rose-500",
    "bg-amber-500",
    "bg-sky-500",
    "bg-emerald-500",
  ];
  const labelColors = [
    darkCard ? "text-zinc-400" : "text-slate-500",
    "text-rose-500",
    "text-amber-500",
    "text-sky-500",
    darkCard ? "text-emerald-300" : "text-emerald-700",
  ];

  const rules = [
    { ok: strength.minLength, label: "8+ chars" },
    { ok: strength.hasUpper, label: "Uppercase" },
    { ok: strength.hasLower, label: "Lowercase" },
    { ok: strength.hasNumber, label: "Number" },
    { ok: strength.hasSymbol, label: "Symbol" },
  ];

  return (
    <div className="space-y-1.5 pt-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="grid flex-1 grid-cols-4 gap-1.5">
          {[1, 2, 3, 4].map((segment) => (
            <div
              key={segment}
              className={`h-1.5 rounded-full transition-colors ${
                strength.score >= segment
                  ? barColors[strength.score]
                  : darkCard
                    ? "bg-white/15"
                    : "bg-slate-900/10"
              }`}
            />
          ))}
        </div>
        {strength.score > 0 && (
          <span
            className={`text-[11px] font-semibold ${labelColors[strength.score]}`}
          >
            {strength.label}
          </span>
        )}
      </div>

      {!strength.isValid && (
        <div className="flex flex-wrap gap-1.5">
          {rules.map((r) => (
            <span
              key={r.label}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${
                r.ok
                  ? darkCard
                    ? "border border-emerald-400/30 bg-emerald-500/20 text-emerald-200"
                    : "border border-emerald-300/70 bg-emerald-100/90 text-emerald-800"
                  : darkCard
                    ? "border border-white/10 bg-white/5 text-zinc-400"
                    : "border border-slate-300/70 bg-white/60 text-slate-500"
              }`}
            >
              <Check
                className={`h-2.5 w-2.5 ${r.ok ? "opacity-100" : "opacity-30"}`}
              />
              {r.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

interface AuthShellProps {
  darkCard: boolean;
  onThemeChange: (dark: boolean) => void;
  hero: ReactNode;
  card: ReactNode;
  cardMaxWidth?: string;
}

export function AuthShell({
  darkCard,
  onThemeChange,
  hero,
  card,
  cardMaxWidth = "max-w-[440px]",
}: AuthShellProps) {
  return (
    <div
      className="relative flex min-h-screen flex-col justify-between overflow-hidden bg-[#14331d] bg-cover bg-center"
      style={{
        backgroundImage: `url("${BG_IMAGE_URL}")`,
      }}
    >
      {/* Misty sky & deep tea-garden vignette overlays for legibility */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/55 via-emerald-950/15 to-[#082211]/70"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_25%_55%,rgba(8,38,18,0.45),transparent_55%)]"
      />

      {/* Top Navigation / Brand Header */}
      <header className="relative z-10 mx-auto flex w-full max-w-7xl items-center justify-between px-6 pt-5 sm:px-10">
        <Link href="/login" className="group flex items-center gap-3">
          <TeaLeafMark className="h-10 w-10 drop-shadow-sm transition-transform group-hover:scale-105" />
          <div>
            <div className="text-xl leading-none font-bold tracking-tight text-slate-900">
              CHA-BAGAN
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-slate-700">
              Autonomous Service Mesh Operations
            </div>
          </div>
        </Link>

        {/* Light / Dark Glass Mode Switch */}
        <div
          role="group"
          aria-label="Theme toggle"
          className="inline-flex items-center gap-1 rounded-full border border-white/40 bg-slate-900/45 p-1 shadow-lg backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={() => onThemeChange(false)}
            aria-label="Light theme"
            aria-pressed={!darkCard}
            className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition ${
              !darkCard
                ? "bg-[#22a447] text-white shadow-sm"
                : "text-white/80 hover:text-white"
            }`}
          >
            <Sun className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onThemeChange(true)}
            aria-label="Dark theme"
            aria-pressed={darkCard}
            className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition ${
              darkCard
                ? "bg-[#22a447] text-white shadow-sm"
                : "text-white/80 hover:text-white"
            }`}
          >
            <Moon className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Main Split Content */}
      <main className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 items-center px-6 py-8 sm:px-10">
        <div className="grid w-full items-center gap-10 lg:grid-cols-12">
          <section className="lg:col-span-6">{hero}</section>
          <section className="flex justify-center lg:col-span-6 lg:justify-end">
            <div
              className={`relative w-full ${cardMaxWidth} overflow-hidden rounded-[28px] border p-7 transition-colors duration-300 sm:p-9 ${
                darkCard
                  ? "liquid-glass-dark-card border-white/20 text-white"
                  : "liquid-glass-light-card border-white/80 text-slate-900"
              }`}
            >
              {/* Specular top rim sheen */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-8 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-white/90 to-transparent"
              />
              {card}
            </div>
          </section>
        </div>
      </main>

      {/* Bottom Translucent Footer Bar */}
      <footer className="relative z-10 border-t border-white/15 bg-[#092913]/75 text-xs text-white/85 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-2 px-6 py-3 sm:px-10">
          <div className="flex items-center gap-2">
            <TeaLeafMark className="h-4 w-4" />
            <span className="font-semibold text-white">CHA-BAGAN</span>
            <span className="text-white/40">|</span>
            <span className="text-white/80">
              Autonomous Service Mesh Operations
            </span>
          </div>
          <div className="text-[11px] text-white/75">
            &copy; 2026 CHA-BAGAN. All rights reserved.
          </div>
        </div>
      </footer>
    </div>
  );
}
