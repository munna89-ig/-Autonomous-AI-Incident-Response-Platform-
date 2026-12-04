"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import {
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  User as UserIcon,
} from "lucide-react";
import { changeMyPassword, readStoredSession } from "@/lib/auth";
import { PageHeader } from "./PageHeader";

const PASSWORD_RULES = [
  { id: "len", label: "At least 8 characters", test: (p: string) => p.length >= 8 },
  { id: "upper", label: "One uppercase letter", test: (p: string) => /[A-Z]/.test(p) },
  { id: "lower", label: "One lowercase letter", test: (p: string) => /[a-z]/.test(p) },
  { id: "num", label: "One number", test: (p: string) => /[0-9]/.test(p) },
  { id: "spec", label: "One special character", test: (p: string) => /[^A-Za-z0-9]/.test(p) },
] as const;

export function ChangePasswordView() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const passwordValid = PASSWORD_RULES.every((r) => r.test(newPassword));
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const sameAsCurrent =
    currentPassword.length > 0 &&
    newPassword.length > 0 &&
    currentPassword === newPassword;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const session = readStoredSession();
    if (!session?.accessToken) {
      setError("Your session is not authenticated. Please sign in again.");
      return;
    }
    if (!currentPassword) {
      setError("Please enter your current password.");
      return;
    }
    if (sameAsCurrent) {
      setError("New password must be different from your current password.");
      return;
    }
    if (!passwordValid) {
      setError("New password does not meet all security requirements.");
      return;
    }
    if (!passwordsMatch) {
      setError("New password and confirmation do not match.");
      return;
    }

    setSaving(true);
    try {
      const res = await changeMyPassword(session.accessToken, {
        currentPassword,
        newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setSuccess(res.message || "Password updated successfully.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change password.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={KeyRound}
        title="Security & Password"
        hint="Update your account password. Your current password is required."
        right={
          <Link href="/profile" className="h-chip inline-flex items-center gap-1.5">
            <UserIcon className="h-3.5 w-3.5" />
            Personal Info
          </Link>
        }
      />

      <section className="h-card mx-auto max-w-xl rounded-[28px] p-6 sm:p-8">
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-[var(--h-ink-2)]">Current password</span>
            <div className="relative">
              <input
                type={showCurrent ? "text" : "password"}
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  setSuccess(null);
                }}
                required
                autoComplete="current-password"
                className="w-full rounded-2xl border border-black/10 bg-white/80 py-2.5 pl-4 pr-10 text-sm text-[var(--h-ink)] outline-none transition focus:border-[#4f7a5f]"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                aria-label={showCurrent ? "Hide current password" : "Show current password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--h-ink-3)] hover:text-[var(--h-ink)]"
              >
                {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-[var(--h-ink-2)]">New password</span>
            <div className="relative">
              <input
                type={showNew ? "text" : "password"}
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  setSuccess(null);
                }}
                required
                autoComplete="new-password"
                className="w-full rounded-2xl border border-black/10 bg-white/80 py-2.5 pl-4 pr-10 text-sm text-[var(--h-ink)] outline-none transition focus:border-[#4f7a5f]"
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                aria-label={showNew ? "Hide new password" : "Show new password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--h-ink-3)] hover:text-[var(--h-ink)]"
              >
                {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </label>

          <ul className="grid grid-cols-1 gap-1.5 rounded-2xl border border-black/5 bg-black/[0.02] p-3.5 text-xs sm:grid-cols-2">
            {PASSWORD_RULES.map((rule) => {
              const ok = rule.test(newPassword);
              return (
                <li
                  key={rule.id}
                  className={`flex items-center gap-1.5 ${
                    ok ? "text-[#356247]" : "text-[var(--h-ink-3)]"
                  }`}
                >
                  <Check className={`h-3.5 w-3.5 ${ok ? "opacity-100" : "opacity-30"}`} />
                  {rule.label}
                </li>
              );
            })}
          </ul>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-[var(--h-ink-2)]">Confirm new password</span>
            <input
              type={showNew ? "text" : "password"}
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                setSuccess(null);
              }}
              required
              autoComplete="new-password"
              className="w-full rounded-2xl border border-black/10 bg-white/80 px-4 py-2.5 text-sm text-[var(--h-ink)] outline-none transition focus:border-[#4f7a5f]"
            />
            {confirmPassword.length > 0 && !passwordsMatch && (
              <p className="text-xs text-[#b54728]">Passwords do not match.</p>
            )}
            {sameAsCurrent && (
              <p className="text-xs text-[#b54728]">
                New password must differ from your current password.
              </p>
            )}
          </label>

          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-[#d9622f]/30 bg-[#d9622f]/10 px-4 py-2.5 text-xs text-[#9c3d16]"
            >
              {error}
            </div>
          )}
          {success && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-2xl border border-[#4f7a5f]/30 bg-[#4f7a5f]/10 px-4 py-2.5 text-xs text-[#2e523c]"
            >
              <Check className="h-4 w-4 shrink-0" />
              {success}
            </div>
          )}

          <div className="flex items-center justify-end pt-1">
            <button
              type="submit"
              disabled={saving || !currentPassword || !passwordValid || !passwordsMatch || sameAsCurrent}
              className="inline-flex items-center gap-2 rounded-full bg-[#1b201b] px-6 py-2.5 text-sm font-medium text-[#f6f7f2] transition hover:bg-[#2c342c] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Update password
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
