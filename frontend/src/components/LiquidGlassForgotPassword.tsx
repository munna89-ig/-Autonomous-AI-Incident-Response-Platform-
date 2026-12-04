"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Loader2,
  Mail,
  Send,
} from "lucide-react";
import { EMAIL_REGEX, requestPasswordReset } from "@/lib/auth";
import {
  AuthShell,
  TeaLeafMark,
  authInputClass,
  useAuthCardTheme,
} from "./AuthShell";

const RESEND_COOLDOWN_SEC = 60;

export function LiquidGlassForgotPassword() {
  const searchParams = useSearchParams();
  const initialEmail = searchParams.get("email") ?? "";

  const [darkCard, setDarkCard] = useAuthCardTheme();
  const [email, setEmail] = useState(initialEmail);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  async function sendReset(targetEmail: string) {
    setError(null);
    const trimmed = targetEmail.trim().toLowerCase();
    if (!trimmed || !EMAIL_REGEX.test(trimmed)) {
      setError("Please enter a valid email address.");
      return;
    }

    setSubmitting(true);
    try {
      await requestPasswordReset(trimmed);
      setSubmittedEmail(trimmed);
      setCooldown(RESEND_COOLDOWN_SEC);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unable to send password reset email.";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await sendReset(email);
  }

  const hero = (
    <div className="liquid-glass-hero max-w-xl rounded-[28px] border border-white/25 p-7 text-white sm:p-10">
      <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/15 px-3.5 py-1.5 text-xs font-medium text-emerald-100 backdrop-blur-md">
        <TeaLeafMark className="h-4 w-4" />
        <span>Account Recovery</span>
      </div>

      <h1 className="text-4xl leading-[1.08] font-extrabold tracking-tight text-white drop-shadow-sm sm:text-5xl">
        Reset your
        <span className="mt-1 block text-[#7af08f]">CHA-BAGAN password</span>
      </h1>

      <p className="mt-4 max-w-md text-base leading-relaxed text-white/90 sm:text-lg">
        Enter your email address and we&apos;ll send you a secure link to get
        back into your dashboard.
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
              ? "border-white/20 bg-emerald-500/20 text-emerald-300"
              : "border-white/90 bg-emerald-100/75 text-[#1f8a3b]"
          }`}
        >
          {submittedEmail ? (
            <CheckCircle2 className="h-7 w-7" />
          ) : (
            <KeyRound className="h-7 w-7" />
          )}
        </div>
        <h2
          className={`text-xl font-bold tracking-tight ${
            darkCard ? "text-white" : "text-slate-900"
          }`}
        >
          {submittedEmail ? "Check Your Email" : "Forgot Password"}
        </h2>
        <p
          className={`mt-1 text-xs ${
            darkCard ? "text-zinc-300" : "text-slate-600"
          }`}
        >
          {submittedEmail
            ? "Reset instructions are on their way."
            : "We'll email you a link to reset your password."}
        </p>
      </div>

      {submittedEmail ? (
        <div className="space-y-4">
          <div
            role="status"
            className={`rounded-2xl border p-4 text-xs leading-relaxed ${
              darkCard
                ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-100"
                : "border-emerald-300/80 bg-emerald-50/90 text-emerald-900"
            }`}
          >
            <p>
              If an account exists for{" "}
              <span className="font-semibold">{submittedEmail}</span>,
              we&apos;ve sent a password reset link. Please check your inbox and
              spam folder.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300/80 bg-rose-50/95 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              {error}
            </div>
          )}

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              disabled={submitting || cooldown > 0}
              onClick={() => void sendReset(submittedEmail)}
              className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-55 ${
                darkCard
                  ? "border-white/20 bg-white/10 text-white hover:bg-white/15"
                  : "border-slate-300/80 bg-white/80 text-slate-800 hover:bg-white"
              }`}
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>
                {submitting
                  ? "Resending..."
                  : cooldown > 0
                    ? `Resend in ${cooldown}s`
                    : "Resend Reset Link"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSubmittedEmail(null);
                setError(null);
              }}
              className={`cursor-pointer text-center text-xs font-medium hover:underline ${
                darkCard ? "text-zinc-300" : "text-slate-600"
              }`}
            >
              Use a different email
            </button>
          </div>
        </div>
      ) : (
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
              id="forgot-email"
              type="email"
              autoComplete="email"
              aria-label="Email Address"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Email Address"
              className={`${authInputClass(darkCard)} py-3 pr-4 pl-10`}
            />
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
              <Send className="h-4 w-4" />
            )}
            <span>{submitting ? "Sending..." : "Send Reset Link"}</span>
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
