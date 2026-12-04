"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Lock, LogIn, Mail, Moon, Sun } from "lucide-react";
import type { OperatorRole } from "@/lib/types";

export const OPERATOR_SESSION_KEY = "cha_bagan_operator_session";

const BG_IMAGE_URL =
  "https://teabazarbd.com/wp-content/uploads/2024/03/Untitled-design-81.jpg.webp";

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

function TeaLeafMark({ className = "h-8 w-8" }: { className?: string }) {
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

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.8-5.4 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12S6.8 21.5 12 21.5c6.9 0 9.1-4.8 9.1-7.3 0-.5-.1-.9-.1-1.3H12z"
      />
      <path
        fill="#34A853"
        d="M3.6 7.4l3.2 2.3C7.7 7.6 9.7 6.2 12 6.2c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.4 14.6 2.5 12 2.5 8.3 2.5 5.1 4.6 3.6 7.4z"
      />
      <path
        fill="#4A90E2"
        d="M12 21.5c2.5 0 4.7-.8 6.3-2.3l-2.9-2.4c-.8.6-1.9 1-3.4 1-3.8 0-5.1-2.5-5.4-3.7l-3.2 2.5c1.5 2.9 4.7 4.9 8.6 4.9z"
      />
      <path
        fill="#FBBC05"
        d="M3.4 16.6l3.2-2.5c-.2-.6-.4-1.3-.4-2.1s.1-1.5.4-2.1L3.4 7.4C2.8 8.8 2.5 10.3 2.5 12s.3 3.2.9 4.6z"
      />
    </svg>
  );
}

export function LiquidGlassLogin() {
  const router = useRouter();
  const [darkCard, setDarkCard] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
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
    setNotice(null);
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

  function handleGoogleSso() {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    setTimeout(() => {
      saveAndEnter("operator.google@kolapata.example");
    }, 240);
  }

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
        <div className="flex items-center gap-3">
          <TeaLeafMark className="h-10 w-10 drop-shadow-sm" />
          <div>
            <div className="text-xl leading-none font-bold tracking-tight text-slate-900">
              CHA-BAGAN
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-slate-700">
              Autonomous Service Mesh Operations
            </div>
          </div>
        </div>

        {/* Light / Dark Glass Mode Switch */}
        <div
          role="group"
          aria-label="Theme toggle"
          className="inline-flex items-center gap-1 rounded-full border border-white/40 bg-slate-900/45 p-1 shadow-lg backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={() => setDarkCard(false)}
            aria-label="Light theme"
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
            onClick={() => setDarkCard(true)}
            aria-label="Dark theme"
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
          {/* Left Hero Glass Panel */}
          <section className="lg:col-span-6">
            <div className="liquid-glass-hero max-w-xl rounded-[28px] border border-white/25 p-7 text-white sm:p-10">
              <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/15 px-3.5 py-1.5 text-xs font-medium text-emerald-100 backdrop-blur-md">
                <TeaLeafMark className="h-4 w-4" />
                <span>Observe Better &bull; Remediate Safer</span>
              </div>

              <h1 className="text-4xl leading-[1.08] font-extrabold tracking-tight text-white drop-shadow-sm sm:text-5xl">
                Welcome to
                <span className="mt-1 block text-[#7af08f]">CHA-BAGAN</span>
              </h1>

              <p className="mt-4 max-w-md text-base leading-relaxed text-white/90 sm:text-lg">
                Modern solution for safer and more reliable service mesh
                operations.
              </p>

              <div className="mt-6 h-1 w-10 rounded-full bg-[#7af08f]" />
            </div>
          </section>

          {/* Right Liquid Glass Login Card */}
          <section className="flex justify-center lg:col-span-6 lg:justify-end">
            <div
              className={`relative w-full max-w-[440px] overflow-hidden rounded-[28px] border p-7 transition-colors duration-300 sm:p-9 ${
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

              <div className="relative space-y-5">
                {/* Centered Circular Emblem + Heading */}
                <div className="flex flex-col items-center text-center">
                  <div
                    className={`mb-3.5 flex h-14 w-14 items-center justify-center rounded-full border shadow-inner backdrop-blur-xl ${
                      darkCard
                        ? "border-white/20 bg-emerald-500/20"
                        : "border-white/90 bg-emerald-100/75"
                    }`}
                  >
                    <TeaLeafMark className="h-8 w-8" />
                  </div>
                  <h2
                    className={`text-xl font-bold tracking-tight ${
                      darkCard ? "text-white" : "text-slate-900"
                    }`}
                  >
                    Login to Your Account
                  </h2>
                  <p
                    className={`mt-1 text-xs ${
                      darkCard ? "text-zinc-300" : "text-slate-600"
                    }`}
                  >
                    Access your CHA-BAGAN dashboard
                  </p>
                </div>

                <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
                  {/* Email Address */}
                  <div className="relative">
                    <Mail
                      className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                        darkCard ? "text-zinc-400" : "text-slate-500"
                      }`}
                    />
                    <input
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      aria-label="Email Address"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Email Address"
                      className={`w-full rounded-xl border py-3 pr-4 pl-10 text-sm backdrop-blur-xl transition focus:outline-none ${
                        darkCard
                          ? "border-white/15 bg-white/10 text-white placeholder-zinc-400 focus:border-emerald-400/70 focus:bg-white/15"
                          : "border-white/85 bg-white/75 text-slate-900 placeholder-slate-400 shadow-[inset_0_1px_1px_rgba(255,255,255,0.9),0_2px_10px_rgba(15,23,42,0.04)] focus:border-emerald-600/60 focus:bg-white/90"
                      }`}
                    />
                  </div>

                  {/* Password */}
                  <div className="relative">
                    <Lock
                      className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                        darkCard ? "text-zinc-400" : "text-slate-500"
                      }`}
                    />
                    <input
                      id="login-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      aria-label="Password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Password"
                      className={`w-full rounded-xl border py-3 pr-11 pl-10 text-sm backdrop-blur-xl transition focus:outline-none ${
                        darkCard
                          ? "border-white/15 bg-white/10 text-white placeholder-zinc-400 focus:border-emerald-400/70 focus:bg-white/15"
                          : "border-white/85 bg-white/75 text-slate-900 placeholder-slate-400 shadow-[inset_0_1px_1px_rgba(255,255,255,0.9),0_2px_10px_rgba(15,23,42,0.04)] focus:border-emerald-600/60 focus:bg-white/90"
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
                      className={`absolute top-1/2 right-3 -translate-y-1/2 rounded-lg p-1 transition ${
                        darkCard
                          ? "text-zinc-400 hover:bg-white/10 hover:text-white"
                          : "text-slate-500 hover:bg-slate-900/5 hover:text-slate-900"
                      }`}
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  {/* Remember Me + Forgot Password */}
                  <div className="flex items-center justify-between pt-0.5 text-xs">
                    <label
                      className={`inline-flex cursor-pointer items-center gap-2 select-none ${
                        darkCard ? "text-zinc-300" : "text-slate-700"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={remember}
                        onChange={(e) => setRemember(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 accent-[#1f8a3b]"
                      />
                      Remember Me
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(
                          "Password reset instructions will be sent to your email once backend auth is enabled.",
                        );
                      }}
                      className={`cursor-pointer font-medium transition hover:underline ${
                        darkCard ? "text-emerald-300" : "text-[#1f8a3b]"
                      }`}
                    >
                      Forgot Password?
                    </button>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-300/80 bg-rose-50/90 px-3.5 py-2 text-xs font-medium text-rose-700"
                    >
                      {error}
                    </div>
                  )}

                  {notice && (
                    <div
                      role="status"
                      className="rounded-xl border border-emerald-400/50 bg-emerald-50/90 px-3.5 py-2 text-xs font-medium text-emerald-800"
                    >
                      {notice}
                    </div>
                  )}

                  {/* Green Login Button */}
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#1f8a3b] px-5 py-3 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_10px_24px_-8px_rgba(31,138,59,0.65)] transition hover:bg-[#197431] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <LogIn className="h-4 w-4" />
                    <span>{submitting ? "Signing in..." : "Login"}</span>
                  </button>
                </form>

                {/* Or continue with */}
                <div className="space-y-3 pt-1">
                  <div className="flex items-center gap-3">
                    <div
                      className={`h-px flex-1 ${
                        darkCard ? "bg-white/15" : "bg-slate-900/12"
                      }`}
                    />
                    <span
                      className={`text-[11px] font-medium ${
                        darkCard ? "text-zinc-300" : "text-slate-600"
                      }`}
                    >
                      Or continue with
                    </span>
                    <div
                      className={`h-px flex-1 ${
                        darkCard ? "bg-white/15" : "bg-slate-900/12"
                      }`}
                    />
                  </div>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleGoogleSso}
                    className={`flex h-11 w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl border text-[13px] font-semibold backdrop-blur-xl transition disabled:opacity-60 ${
                      darkCard
                        ? "border-white/25 bg-white/15 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] hover:bg-white/22"
                        : "border-white/95 bg-white/90 text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,1),0_4px_14px_-2px_rgba(15,23,42,0.08)] hover:bg-white hover:shadow-[inset_0_1px_0_rgba(255,255,255,1),0_6px_18px_-2px_rgba(15,23,42,0.12)]"
                    }`}
                  >
                    <GoogleIcon />
                    <span>Google</span>
                  </button>
                </div>

                {/* Sign Up link */}
                <p
                  className={`pt-1 text-center text-xs ${
                    darkCard ? "text-zinc-300" : "text-slate-600"
                  }`}
                >
                  Don&apos;t have an account?{" "}
                  <Link
                    href="/signup"
                    className={`font-semibold transition hover:underline ${
                      darkCard ? "text-emerald-300" : "text-[#1f8a3b]"
                    }`}
                  >
                    Sign Up
                  </Link>
                </p>
              </div>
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
