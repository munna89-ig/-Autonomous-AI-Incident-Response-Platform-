"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, ArrowRight, Eye, EyeOff, Lock, Mail } from "lucide-react";
import type { OperatorRole } from "@/lib/types";

export const OPERATOR_SESSION_KEY = "cha_bagan_operator_session";

export interface OperatorSession {
  email: string;
  name: string;
  role: OperatorRole;
  signedInAt: string;
}

function deriveName(email: string): string {
  const local = email.split("@")[0]?.trim() || "operator";
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function LiquidGlassLogin() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function saveAndEnter(nextEmail: string) {
    const session: OperatorSession = {
      email: nextEmail.trim(),
      name: deriveName(nextEmail.trim()),
      role: "SRE",
      signedInAt: new Date().toISOString(),
    };
    try {
      const storage = remember ? window.localStorage : window.sessionStorage;
      storage.setItem(OPERATOR_SESSION_KEY, JSON.stringify(session));
      (remember ? window.sessionStorage : window.localStorage).removeItem(
        OPERATOR_SESSION_KEY,
      );
    } catch {
      // Ignore storage errors in restricted environments.
    }
    router.push("/");
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (password.length < 4) {
      setError("Password must be at least 4 characters.");
      return;
    }
    setSubmitting(true);
    setTimeout(() => {
      saveAndEnter(trimmedEmail);
    }, 240);
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#eaf3f2] px-4 py-12 text-slate-900 selection:bg-emerald-500/20 selection:text-emerald-950">
      {/* Rich multi-layer liquid color field so refractive glass bends light visibly */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="liquid-orb absolute -top-32 left-1/4 h-[520px] w-[520px] -translate-x-1/2 rounded-full bg-emerald-400/50 blur-[100px]" />
        <div className="liquid-orb-delayed absolute top-1/3 right-1/5 h-[480px] w-[480px] rounded-full bg-cyan-400/45 blur-[105px]" />
        <div className="liquid-orb absolute -bottom-36 left-1/2 h-[540px] w-[540px] -translate-x-1/2 rounded-full bg-teal-300/55 blur-[110px]" />
        <div className="liquid-orb-delayed absolute top-1/2 left-1/3 h-[340px] w-[340px] -translate-y-1/2 rounded-full bg-sky-300/45 blur-[90px]" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_15%,rgba(255,255,255,0.85),transparent_65%)]" />
      </div>

      <main className="relative z-10 w-full max-w-[430px]">
        {/* Outer refractive rim + liquid glass card */}
        <div className="liquid-glass-light-card relative overflow-hidden rounded-[32px] border border-white/90 p-7 sm:p-9">
          {/* Specular liquid sheen overlays */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/55 via-white/10 to-transparent"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-10 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-white to-transparent"
          />

          <div className="relative space-y-6">
            {/* Brand header */}
            <div className="flex flex-col items-center text-center">
              <div className="liquid-glass-light-pill mb-4 flex h-13 w-13 items-center justify-center rounded-2xl border border-white/90 text-emerald-600">
                <Activity className="h-6 w-6" />
              </div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
                CHA-BAGAN OPS AI
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Sign in to your account
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              <div className="space-y-1.5">
                <label
                  htmlFor="login-email"
                  className="block text-xs font-medium text-slate-700"
                >
                  Email address
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    id="login-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="liquid-glass-input w-full rounded-2xl border border-white/85 py-3 pr-4 pl-10 text-sm text-slate-900 placeholder-slate-400 transition focus:border-emerald-500/70 focus:ring-2 focus:ring-emerald-400/25 focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="login-password"
                  className="block text-xs font-medium text-slate-700"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="liquid-glass-input w-full rounded-2xl border border-white/85 py-3 pr-11 pl-10 text-sm text-slate-900 placeholder-slate-400 transition focus:border-emerald-500/70 focus:ring-2 focus:ring-emerald-400/25 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute top-1/2 right-3 -translate-y-1/2 rounded-xl p-1.5 text-slate-500 transition hover:bg-white/60 hover:text-slate-900"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-0.5 text-xs">
                <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 select-none">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 bg-white/80 accent-emerald-600"
                  />
                  Keep me signed in
                </label>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-300/80 bg-rose-50/75 px-3.5 py-2.5 text-xs font-medium text-rose-700 backdrop-blur-xl"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="group relative flex w-full cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-2xl border border-white/60 bg-gradient-to-r from-emerald-500/90 via-teal-500/90 to-cyan-500/90 px-5 py-3 text-sm font-semibold text-white shadow-[inset_0_1.5px_1px_rgba(255,255,255,0.6),0_16px_34px_-10px_rgba(16,185,129,0.55)] backdrop-blur-xl transition hover:from-emerald-500 hover:to-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span>{submitting ? "Signing in..." : "Sign in"}</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </button>
            </form>

            <div className="border-t border-slate-900/10 pt-5 text-center text-xs text-slate-600">
              Don&apos;t have an account?{" "}
              <Link
                href="/signup"
                className="font-semibold text-emerald-700 transition hover:text-emerald-600 hover:underline"
              >
                Create new account
              </Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
