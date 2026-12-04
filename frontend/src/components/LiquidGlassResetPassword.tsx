"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
} from "lucide-react";
import {
  evaluatePasswordStrength,
  resetPasswordWithBackend,
  verifyResetToken,
} from "@/lib/auth";
import {
  AuthShell,
  PasswordStrengthMeter,
  TeaLeafMark,
  authInputClass,
  useAuthCardTheme,
} from "./AuthShell";

type TokenState =
  | { status: "checking" }
  | { status: "invalid" }
  | { status: "valid"; emailMasked?: string; expiresAt?: string };

export function LiquidGlassResetPassword() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token")?.trim() ?? "";

  const [darkCard, setDarkCard] = useAuthCardTheme();
  const [tokenState, setTokenState] = useState<TokenState>(
    token ? { status: "checking" } : { status: "invalid" },
  );
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);

  useEffect(() => {
    if (!token) return;
    let active = true;
    const verify = async () => {
      const result = await verifyResetToken(token);
      if (!active) return;
      if (result.valid) {
        setTokenState({
          status: "valid",
          emailMasked: result.emailMasked,
          expiresAt: result.expiresAt,
        });
      } else {
        setTokenState({ status: "invalid" });
      }
    };
    const timer = setTimeout(() => {
      void verify();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token]);

  const strength = evaluatePasswordStrength(password);
  const passwordMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    if (!strength.isValid) {
      setError(strength.firstError ?? "Please choose a stronger password.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      await resetPasswordWithBackend(token, password);
      setCompleted(true);
      setTimeout(() => {
        router.push("/login?reset=success");
      }, 1800);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unable to reset password. Request a new link.";
      setError(msg);
      setSubmitting(false);
    }
  }

  const hero = (
    <div className="liquid-glass-hero max-w-xl rounded-[28px] border border-white/25 p-7 text-white sm:p-10">
      <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/15 px-3.5 py-1.5 text-xs font-medium text-emerald-100 backdrop-blur-md">
        <TeaLeafMark className="h-4 w-4" />
        <span>Single-Use Credential Rotation</span>
      </div>

      <h1 className="text-3xl leading-[1.1] font-extrabold tracking-tight text-white drop-shadow-sm sm:text-5xl">
        Set a New
        <span className="mt-1 block text-[#7af08f]">Operator Password</span>
      </h1>

      <p className="mt-4 max-w-md text-sm leading-relaxed text-white/90 sm:text-base">
        Choose a strong, unique password. Once updated, this reset link is
        immediately invalidated and a confirmation email is sent.
      </p>

      <div className="mt-6 h-1 w-10 rounded-full bg-[#7af08f]" />
    </div>
  );

  const card = (
    <div className="relative space-y-5">
      <div className="flex flex-col items-center text-center">
        <div
          className={`mb-3.5 flex h-14 w-14 items-center justify-center rounded-full border shadow-inner backdrop-blur-xl ${
            tokenState.status === "invalid"
              ? "border-rose-300/60 bg-rose-500/20 text-rose-500"
              : darkCard
                ? "border-white/20 bg-emerald-500/20 text-emerald-300"
                : "border-white/90 bg-emerald-100/75 text-[#1f8a3b]"
          }`}
        >
          {completed ? (
            <CheckCircle2 className="h-7 w-7" />
          ) : tokenState.status === "invalid" ? (
            <AlertTriangle className="h-7 w-7" />
          ) : (
            <KeyRound className="h-7 w-7" />
          )}
        </div>

        <h2
          className={`text-xl font-bold tracking-tight ${
            darkCard ? "text-white" : "text-slate-900"
          }`}
        >
          {completed
            ? "Password Updated"
            : tokenState.status === "invalid"
              ? "Reset Link Expired"
              : tokenState.status === "checking"
                ? "Verifying Reset Link..."
                : "Create New Password"}
        </h2>

        <p
          className={`mt-1 text-xs ${
            darkCard ? "text-zinc-300" : "text-slate-600"
          }`}
        >
          {completed
            ? "Redirecting you to the CHA-BAGAN sign-in screen..."
            : tokenState.status === "invalid"
              ? "This password reset link is invalid, expired, or already used."
              : tokenState.status === "valid" && tokenState.emailMasked
                ? `Resetting credentials for ${tokenState.emailMasked}`
                : "Validating your one-time recovery token."}
        </p>
      </div>

      {tokenState.status === "checking" && (
        <div className="flex flex-col items-center gap-3 py-6">
          <Loader2
            className={`h-6 w-6 animate-spin ${
              darkCard ? "text-emerald-300" : "text-[#1f8a3b]"
            }`}
          />
          <span
            className={`font-mono text-xs ${
              darkCard ? "text-zinc-300" : "text-slate-600"
            }`}
          >
            Checking token integrity...
          </span>
        </div>
      )}

      {tokenState.status === "invalid" && (
        <div className="space-y-3">
          <div className="rounded-xl border border-rose-300/80 bg-rose-50/95 px-4 py-3 text-xs leading-relaxed text-rose-800">
            For security, password reset links expire after 30 minutes and
            become invalid immediately after use or when a newer link is
            requested.
          </div>
          <Link
            href="/forgot-password"
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1f8a3b] px-5 py-3 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_10px_24px_-8px_rgba(31,138,59,0.65)] transition hover:bg-[#197431]"
          >
            Request New Reset Link
          </Link>
        </div>
      )}

      {tokenState.status === "valid" && completed && (
        <div className="space-y-3">
          <div
            role="status"
            className="rounded-xl border border-emerald-400/60 bg-emerald-50/95 px-4 py-3 text-xs font-medium text-emerald-900"
          >
            Your password has been securely updated. You can now sign in with
            your new credentials.
          </div>
          <Link
            href="/login?reset=success"
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1f8a3b] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#197431]"
          >
            Continue to Login
          </Link>
        </div>
      )}

      {tokenState.status === "valid" && !completed && (
        <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
          <div>
            <label
              htmlFor="reset-password"
              className={`mb-1 block text-[11px] font-semibold ${
                darkCard ? "text-zinc-300" : "text-slate-700"
              }`}
            >
              New Password
            </label>
            <div className="relative">
              <Lock
                className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                  darkCard ? "text-zinc-400" : "text-slate-500"
                }`}
              />
              <input
                // Browser extensions (temp-mail, password managers) inject attributes before hydration.
                suppressHydrationWarning
                id="reset-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter a strong new password"
                className={`${authInputClass(darkCard)} pr-11 pl-10 py-3`}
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
            {password.length > 0 && (
              <PasswordStrengthMeter strength={strength} darkCard={darkCard} />
            )}
          </div>

          <div>
            <label
              htmlFor="reset-confirm-password"
              className={`mb-1 block text-[11px] font-semibold ${
                darkCard ? "text-zinc-300" : "text-slate-700"
              }`}
            >
              Confirm New Password
            </label>
            <div className="relative">
              <Lock
                className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                  darkCard ? "text-zinc-400" : "text-slate-500"
                }`}
              />
              <input
                // Browser extensions (temp-mail, password managers) inject attributes before hydration.
                suppressHydrationWarning
                id="reset-confirm-password"
                type={showConfirmPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Re-enter your new password"
                className={`${authInputClass(darkCard, passwordMismatch)} pr-11 pl-10 py-3`}
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((v) => !v)}
                aria-label={
                  showConfirmPassword
                    ? "Hide confirm password"
                    : "Show confirm password"
                }
                className={`absolute top-1/2 right-3 -translate-y-1/2 rounded-lg p-1 transition ${
                  darkCard
                    ? "text-zinc-400 hover:bg-white/10 hover:text-white"
                    : "text-slate-500 hover:bg-slate-900/5 hover:text-slate-900"
                }`}
              >
                {showConfirmPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
            {passwordMismatch && (
              <p className="mt-1 text-[11px] font-medium text-rose-500">
                Passwords do not match.
              </p>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300/80 bg-rose-50/95 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              {error}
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
              <KeyRound className="h-4 w-4" />
            )}
            <span>{submitting ? "Updating Password..." : "Reset Password"}</span>
          </button>
        </form>
      )}

      <div className="pt-1 text-center">
        <Link
          href="/login"
          className={`inline-flex items-center gap-1.5 text-xs font-semibold transition hover:underline ${
            darkCard ? "text-emerald-300" : "text-[#1f8a3b]"
          }`}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Sign In</span>
        </Link>
      </div>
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
