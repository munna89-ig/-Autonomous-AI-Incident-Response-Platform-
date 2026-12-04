"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Loader2,
  Lock,
  Mail,
  Shield,
  User,
  UserPlus,
  Users,
} from "lucide-react";
import {
  EMAIL_REGEX,
  ROLE_OPTIONS,
  TEAM_OPTIONS,
  buildOperatorSession,
  evaluatePasswordStrength,
  isValidOptionalAvatarUrl,
  saveStoredSession,
  signupWithBackend,
  type BackendUserRole,
  type TeamId,
} from "@/lib/auth";
import {
  AuthShell,
  PasswordStrengthMeter,
  TeaLeafMark,
  authInputClass,
  useAuthCardTheme,
} from "./AuthShell";

function computeInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "OP";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function LiquidGlassSignup() {
  const router = useRouter();
  const [darkCard, setDarkCard] = useAuthCardTheme();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<BackendUserRole>("SRE");
  const [teamId, setTeamId] = useState<TeamId | "">("TEAM-PLATFORM");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showAvatarField, setShowAvatarField] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState("");
  const [avatarLoadError, setAvatarLoadError] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedRole =
    ROLE_OPTIONS.find((r) => r.value === role) ?? ROLE_OPTIONS[0];
  const strength = evaluatePasswordStrength(password);
  const passwordsMatch =
    confirmPassword.length > 0 && password === confirmPassword;
  const passwordMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  function handleRoleChange(nextRole: BackendUserRole) {
    setRole(nextRole);
    setError(null);
    const meta = ROLE_OPTIONS.find((r) => r.value === nextRole);
    if (meta?.requiresTeam && !teamId) {
      setTeamId(meta.defaultTeam ?? "TEAM-PAYMENTS");
    } else if (nextRole === "ENGINEERING_MANAGER" && teamId === "TEAM-PLATFORM") {
      setTeamId("");
    } else if (
      (nextRole === "SRE" || nextRole === "PLATFORM_ENGINEER") &&
      !teamId
    ) {
      setTeamId("TEAM-PLATFORM");
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const trimmedName = fullName.trim();
    if (trimmedName.length < 2 || trimmedName.length > 120) {
      setError("Full name must be between 2 and 120 characters.");
      return;
    }

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      setError("Please enter a valid work email address.");
      return;
    }

    if (selectedRole.requiresTeam && !teamId) {
      setError("Service Owner accounts must be assigned to an owning team.");
      return;
    }

    if (!strength.isValid) {
      setError(strength.firstError ?? "Please choose a stronger password.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    const trimmedAvatar = avatarUrl.trim();
    if (trimmedAvatar && !isValidOptionalAvatarUrl(trimmedAvatar)) {
      setError("Avatar URL must start with http:// or https://.");
      return;
    }

    setSubmitting(true);
    try {
      const auth = await signupWithBackend({
        fullName: trimmedName,
        email: trimmedEmail,
        password,
        role,
        teamId: teamId ? teamId : null,
        avatarUrl: trimmedAvatar || null,
        rememberMe: remember,
      });
      const session = buildOperatorSession(auth);
      saveStoredSession(session, remember);
      router.push("/");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Unable to create account.";
      setError(msg);
      setSubmitting(false);
    }
  }

  const hero = (
    <div className="liquid-glass-hero max-w-xl rounded-[28px] border border-white/25 p-7 text-white sm:p-10">
      <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/15 px-3.5 py-1.5 text-xs font-medium text-emerald-100 backdrop-blur-md">
        <TeaLeafMark className="h-4 w-4" />
        <span>Operator Provisioning &bull; Role-Based Access</span>
      </div>

      <h1 className="text-3xl leading-[1.1] font-extrabold tracking-tight text-white drop-shadow-sm sm:text-5xl">
        Join the
        <span className="mt-1 block text-[#7af08f]">CHA-BAGAN Console</span>
      </h1>

      <p className="mt-4 max-w-md text-sm leading-relaxed text-white/90 sm:text-base">
        Create your verified operator profile. Every account maps directly to
        server-enforced RBAC permissions and team ownership boundaries.
      </p>

      {/* Dynamic RBAC preview for the currently selected role */}
      <div className="mt-6 rounded-2xl border border-white/20 bg-black/25 p-4 backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-xs font-bold tracking-wide text-[#7af08f] uppercase">
            <Shield className="h-3.5 w-3.5" />
            <span>{selectedRole.label} Permissions</span>
          </div>
          <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-200">
            {selectedRole.value}
          </span>
        </div>
        <ul className="mt-3 space-y-2 text-xs text-white/85">
          {selectedRole.capabilities.map((cap) => (
            <li key={cap} className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7af08f]" />
              <span>{cap}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-6 h-1 w-10 rounded-full bg-[#7af08f]" />
    </div>
  );

  const validPreviewAvatar =
    avatarUrl.trim() &&
    isValidOptionalAvatarUrl(avatarUrl.trim()) &&
    !avatarLoadError;

  const card = (
    <div className="relative space-y-4">
      {/* Header + Live Avatar / Initials Preview */}
      <div className="flex items-center gap-3.5">
        <div
          className={`flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border text-sm font-bold shadow-inner backdrop-blur-xl ${
            darkCard
              ? "border-white/25 bg-emerald-500/20 text-emerald-200"
              : "border-white/90 bg-emerald-100/80 text-emerald-900"
          }`}
        >
          {validPreviewAvatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={avatarUrl.trim()}
              alt="Avatar preview"
              onError={() => setAvatarLoadError(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <span>{computeInitials(fullName)}</span>
          )}
        </div>
        <div>
          <h2
            className={`text-xl font-bold tracking-tight ${
              darkCard ? "text-white" : "text-slate-900"
            }`}
          >
            Create Operator Account
          </h2>
          <p
            className={`text-xs ${
              darkCard ? "text-zinc-300" : "text-slate-600"
            }`}
          >
            Provision your CHA-BAGAN identity &amp; team scope
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3" noValidate>
        {/* Full Name */}
        <div>
          <label
            htmlFor="signup-fullname"
            className={`mb-1 block text-[11px] font-semibold ${
              darkCard ? "text-zinc-300" : "text-slate-700"
            }`}
          >
            Full Name
          </label>
          <div className="relative">
            <User
              className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                darkCard ? "text-zinc-400" : "text-slate-500"
              }`}
            />
            <input
              // Browser extensions (temp-mail, password managers) inject attributes before hydration.
              suppressHydrationWarning
              id="signup-fullname"
              type="text"
              autoComplete="name"
              required
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                if (error) setError(null);
              }}
              placeholder="e.g. Ayesha Rahman"
              className={`${authInputClass(darkCard)} pr-4 pl-10`}
            />
          </div>
        </div>

        {/* Email Address */}
        <div>
          <label
            htmlFor="signup-email"
            className={`mb-1 block text-[11px] font-semibold ${
              darkCard ? "text-zinc-300" : "text-slate-700"
            }`}
          >
            Work Email
          </label>
          <div className="relative">
            <Mail
              className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                darkCard ? "text-zinc-400" : "text-slate-500"
              }`}
            />
            <input
              // Browser extensions (temp-mail, password managers) inject attributes before hydration.
              suppressHydrationWarning
              id="signup-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError(null);
              }}
              placeholder="you@kolapatapay.com"
              className={`${authInputClass(darkCard)} pr-4 pl-10`}
            />
          </div>
        </div>

        {/* Operator Role Selector (matches backend UserRole enum) */}
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span
              className={`text-[11px] font-semibold ${
                darkCard ? "text-zinc-300" : "text-slate-700"
              }`}
            >
              Operator Role
            </span>
            <span
              className={`font-mono text-[10px] ${
                darkCard ? "text-emerald-300" : "text-emerald-700"
              }`}
            >
              {role}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Operator Role">
            {ROLE_OPTIONS.map((option) => {
              const active = option.value === role;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => handleRoleChange(option.value)}
                  className={`cursor-pointer rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? darkCard
                        ? "border-emerald-400 bg-emerald-500/20 text-white shadow-[0_0_0_1px_rgba(52,211,153,0.4)]"
                        : "border-[#1f8a3b] bg-emerald-50/95 text-slate-900 shadow-[0_0_0_1px_rgba(31,138,59,0.25)]"
                      : darkCard
                        ? "border-white/15 bg-white/5 text-zinc-300 hover:bg-white/10"
                        : "border-white/80 bg-white/60 text-slate-700 hover:bg-white/85"
                  }`}
                >
                  <div className="text-xs font-bold leading-tight">
                    {option.label}
                  </div>
                  <div
                    className={`mt-0.5 text-[10px] leading-snug ${
                      darkCard ? "text-zinc-400" : "text-slate-500"
                    }`}
                  >
                    {option.shortDesc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Team Assignment (matches backend Team enum & cha_bagan_ops.teams FK) */}
        <div>
          <div className="mb-1 flex items-center justify-between">
            <label
              htmlFor="signup-team"
              className={`text-[11px] font-semibold ${
                darkCard ? "text-zinc-300" : "text-slate-700"
              }`}
            >
              Team Assignment
            </label>
            <span
              className={`text-[10px] font-medium ${
                selectedRole.requiresTeam
                  ? darkCard
                    ? "text-amber-300"
                    : "text-amber-700"
                  : darkCard
                    ? "text-zinc-400"
                    : "text-slate-500"
              }`}
            >
              {selectedRole.requiresTeam
                ? "Required for Service Owner"
                : "Optional"}
            </span>
          </div>
          <div className="relative">
            <Users
              className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                darkCard ? "text-zinc-400" : "text-slate-500"
              }`}
            />
            <select
              id="signup-team"
              value={teamId}
              onChange={(e) => {
                setTeamId(e.target.value as TeamId | "");
                if (error) setError(null);
              }}
              className={`${authInputClass(darkCard)} pr-4 pl-10 cursor-pointer`}
            >
              {!selectedRole.requiresTeam && (
                <option
                  value=""
                  className={darkCard ? "bg-zinc-900 text-white" : "bg-white text-slate-900"}
                >
                  Cross-Team / Unassigned
                </option>
              )}
              {TEAM_OPTIONS.map((t) => (
                <option
                  key={t.id}
                  value={t.id}
                  className={darkCard ? "bg-zinc-900 text-white" : "bg-white text-slate-900"}
                >
                  {t.name} ({t.id}) — {t.scope}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Password + Strength Meter */}
        <div>
          <label
            htmlFor="signup-password"
            className={`mb-1 block text-[11px] font-semibold ${
              darkCard ? "text-zinc-300" : "text-slate-700"
            }`}
          >
            Password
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
              id="signup-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Create a strong password"
              className={`${authInputClass(darkCard)} pr-11 pl-10`}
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

        {/* Confirm Password */}
        <div>
          <label
            htmlFor="signup-confirm-password"
            className={`mb-1 block text-[11px] font-semibold ${
              darkCard ? "text-zinc-300" : "text-slate-700"
            }`}
          >
            Confirm Password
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
              id="signup-confirm-password"
              type={showConfirmPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Re-enter your password"
              className={`${authInputClass(darkCard, passwordMismatch)} pr-11 pl-10`}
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
          {passwordsMatch && (
            <p
              className={`mt-1 text-[11px] font-medium ${
                darkCard ? "text-emerald-300" : "text-emerald-700"
              }`}
            >
              Passwords match.
            </p>
          )}
        </div>

        {/* Optional Avatar URL */}
        <div>
          {!showAvatarField ? (
            <button
              type="button"
              onClick={() => setShowAvatarField(true)}
              className={`inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium transition hover:underline ${
                darkCard ? "text-emerald-300" : "text-[#1f8a3b]"
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              <span>Add profile photo URL (optional)</span>
            </button>
          ) : (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="signup-avatar"
                  className={`text-[11px] font-semibold ${
                    darkCard ? "text-zinc-300" : "text-slate-700"
                  }`}
                >
                  Avatar URL (optional)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setAvatarUrl("");
                    setAvatarLoadError(false);
                    setShowAvatarField(false);
                  }}
                  className={`cursor-pointer text-[10px] hover:underline ${
                    darkCard ? "text-zinc-400" : "text-slate-500"
                  }`}
                >
                  Remove
                </button>
              </div>
              <div className="relative">
                <ImageIcon
                  className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${
                    darkCard ? "text-zinc-400" : "text-slate-500"
                  }`}
                />
                <input
                  // Browser extensions (temp-mail, password managers) inject attributes before hydration.
                  suppressHydrationWarning
                  id="signup-avatar"
                  type="url"
                  value={avatarUrl}
                  onChange={(e) => {
                    setAvatarUrl(e.target.value);
                    setAvatarLoadError(false);
                    if (error) setError(null);
                  }}
                  placeholder="https://example.com/avatar.png"
                  className={`${authInputClass(darkCard)} pr-4 pl-10`}
                />
              </div>
            </div>
          )}
        </div>

        {/* Keep Signed In */}
        <label
          className={`inline-flex cursor-pointer items-center gap-2 text-xs select-none ${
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
          Keep me signed in on this device
        </label>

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
            <UserPlus className="h-4 w-4" />
          )}
          <span>
            {submitting ? "Creating Account..." : "Create Operator Account"}
          </span>
        </button>
      </form>

      <p
        className={`pt-0.5 text-center text-xs ${
          darkCard ? "text-zinc-300" : "text-slate-600"
        }`}
      >
        Already have an operator account?{" "}
        <Link
          href="/login"
          className={`font-semibold transition hover:underline ${
            darkCard ? "text-emerald-300" : "text-[#1f8a3b]"
          }`}
        >
          Sign In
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
      cardMaxWidth="max-w-[490px]"
    />
  );
}
