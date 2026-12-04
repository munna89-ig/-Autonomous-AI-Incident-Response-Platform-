"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogIn,
  Mail,
} from "lucide-react";
import {
  EMAIL_REGEX,
  OPERATOR_SESSION_KEY,
  buildOperatorSession,
  clearStoredSession,
  fetchCurrentUser,
  loginWithBackend,
  readStoredSession,
  saveStoredSession,
  type OperatorSession,
} from "@/lib/auth";
import {
  AuthShell,
  TeaLeafMark,
  authInputClass,
  useAuthCardTheme,
} from "./AuthShell";

export { OPERATOR_SESSION_KEY, type OperatorSession };

export function LiquidGlassLogin() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialEmail = searchParams.get("email") ?? "";
  const resetSuccess = searchParams.get("reset") === "success";
  const isSwitchMode = searchParams.get("switch") === "1";

  const [darkCard, setDarkCard] = useAuthCardTheme();
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [notice, setNotice] = useState<string | null>(
    resetSuccess
      ? "Your password has been updated. Sign in with your new password."
      : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isSwitchMode) return;
    let active = true;
    const checkExistingSession = async () => {
      const existing = readStoredSession();
      if (!existing?.accessToken) return;
      const result = await fetchCurrentUser(existing.accessToken);
      if (!active) return;
      if (result.status === "ok") {
        router.replace("/");
      } else if (result.status === "unauthorized") {
        clearStoredSession();
      }
    };
    const timer = setTimeout(() => {
      void checkExistingSession();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isSwitchMode, router]);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }

    setSubmitting(true);
    try {
      const auth = await loginWithBackend(trimmedEmail, password, remember);
      const session = buildOperatorSession(auth);
      saveStoredSession(session, remember);
      router.push("/");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Unable to sign in. Please try again.";
      setError(msg);
      setSubmitting(false);
    }
  }

  const forgotHref = email.trim()
    ? `/forgot-password?email=${encodeURIComponent(email.trim())}`
    : "/forgot-password";

  const hero = (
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
        Modern solution for safer and more reliable service mesh operations.
      </p>

      <div className="mt-6 h-1 w-10 rounded-full bg-[#7af08f]" />
    </div>
  );

  const card = (
    <div className="relative space-y-5">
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
          {isSwitchMode ? "Switch Account" : "Sign In"}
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
        <div className="relative">
          <Mail
            className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
              darkCard ? "text-zinc-400" : "text-slate-500"
            }`}
          />
          <input
            // Browser extensions (temp-mail, password managers) inject attributes before hydration.
            suppressHydrationWarning
            id="login-email"
            type="email"
            autoComplete="email"
            aria-label="Email Address"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Email Address"
            className={`${authInputClass(darkCard)} py-3 pr-4 pl-10`}
          />
        </div>

        <div className="relative">
          <Lock
            className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
              darkCard ? "text-zinc-400" : "text-slate-500"
            }`}
          />
          <input
            // Browser extensions (temp-mail, password managers) inject attributes before hydration.
            suppressHydrationWarning
            id="login-password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            aria-label="Password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Password"
            className={`${authInputClass(darkCard)} py-3 pr-11 pl-10`}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? "Hide password" : "Show password"}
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

        <div className="flex items-center justify-between pt-0.5 text-xs">
          <label
            className={`inline-flex cursor-pointer items-center gap-2 select-none ${
              darkCard ? "text-zinc-300" : "text-slate-700"
            }`}
          >
            <input
              // Browser extensions (temp-mail, password managers) inject attributes before hydration.
              suppressHydrationWarning
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-[#1f8a3b]"
            />
            Remember me
          </label>
          <Link
            href={forgotHref}
            className={`font-medium transition hover:underline ${
              darkCard ? "text-emerald-300" : "text-[#1f8a3b]"
            }`}
          >
            Forgot password?
          </Link>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-300/80 bg-rose-50/95 px-3.5 py-2.5 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-xl border border-emerald-400/60 bg-emerald-50/95 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
          >
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span>{notice}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#1f8a3b] px-5 py-3 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_10px_24px_-8px_rgba(31,138,59,0.65)] transition hover:bg-[#197431] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <LogIn className="h-4 w-4" />
          )}
          <span>{submitting ? "Signing in..." : "Sign In"}</span>
        </button>
      </form>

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
  );

  return (
    <AuthShell
      darkCard={darkCard}
      onThemeChange={setDarkCard}
      hero={hero}
      card={card}
    />
  );
}
