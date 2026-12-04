"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Briefcase,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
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

export function LiquidGlassSignup() {
  const router = useRouter();
  const [darkCard, setDarkCard] = useAuthCardTheme();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<BackendUserRole>("SRE");
  const [teamId, setTeamId] = useState<TeamId | "">("TEAM-PLATFORM");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedRole =
    ROLE_OPTIONS.find((r) => r.value === role) ?? ROLE_OPTIONS[0];
  const strength = evaluatePasswordStrength(password);
  const passwordMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  function handleRoleChange(nextRole: BackendUserRole) {
    setRole(nextRole);
    setError(null);
    const meta = ROLE_OPTIONS.find((r) => r.value === nextRole);
    if (meta?.requiresTeam && !teamId) {
      setTeamId(meta.defaultTeam ?? "TEAM-PAYMENTS");
    } else if (
      nextRole === "ENGINEERING_MANAGER" &&
      teamId === "TEAM-PLATFORM"
    ) {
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
      setError("Please enter a valid email address.");
      return;
    }

    if (selectedRole.requiresTeam && !teamId) {
      setError("Please select a team for a Service Owner account.");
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

    setSubmitting(true);
    try {
      const auth = await signupWithBackend({
        fullName: trimmedName,
        email: trimmedEmail,
        password,
        role,
        teamId: teamId ? teamId : null,
        rememberMe: remember,
      });
      const session = buildOperatorSession(auth);
      saveStoredSession(session, remember);
      router.push("/");
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unable to create your account. Please try again.";
      setError(msg);
      setSubmitting(false);
    }
  }

  const hero = (
    <div className="liquid-glass-hero max-w-xl rounded-[28px] border border-white/25 p-7 text-white sm:p-10">
      <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/15 px-3.5 py-1.5 text-xs font-medium text-emerald-100 backdrop-blur-md">
        <TeaLeafMark className="h-4 w-4" />
        <span>Observe Better &bull; Remediate Safer</span>
      </div>

      <h1 className="text-4xl leading-[1.08] font-extrabold tracking-tight text-white drop-shadow-sm sm:text-5xl">
        Get started with
        <span className="mt-1 block text-[#7af08f]">CHA-BAGAN</span>
      </h1>

      <p className="mt-4 max-w-md text-base leading-relaxed text-white/90 sm:text-lg">
        Create your account to monitor service health, track SLOs, and manage
        incidents safely.
      </p>

      <div className="mt-6 h-1 w-10 rounded-full bg-[#7af08f]" />
    </div>
  );

  const card = (
    <div className="relative space-y-5">
      <div className="flex flex-col items-center text-center">
        <div
          className={`mb-3 flex h-12 w-12 items-center justify-center rounded-full border shadow-inner backdrop-blur-xl ${
            darkCard
              ? "border-white/20 bg-emerald-500/20"
              : "border-white/90 bg-emerald-100/75"
          }`}
        >
          <TeaLeafMark className="h-7 w-7" />
        </div>
        <h2
          className={`text-xl font-bold tracking-tight ${
            darkCard ? "text-white" : "text-slate-900"
          }`}
        >
          Create Account
        </h2>
        <p
          className={`mt-1 text-xs ${
            darkCard ? "text-zinc-300" : "text-slate-600"
          }`}
        >
          Set up your CHA-BAGAN workspace profile
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3" noValidate>
        {/* Full Name */}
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
            aria-label="Full Name"
            required
            value={fullName}
            onChange={(e) => {
              setFullName(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Full Name"
            className={`${authInputClass(darkCard)} py-2.5 pr-4 pl-10`}
          />
        </div>

        {/* Work Email */}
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
            aria-label="Work Email"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Work Email"
            className={`${authInputClass(darkCard)} py-2.5 pr-4 pl-10`}
          />
        </div>

        {/* Role & Team side-by-side */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="signup-role"
              className={`mb-1 block text-[11px] font-semibold ${
                darkCard ? "text-zinc-300" : "text-slate-700"
              }`}
            >
              Role
            </label>
            <div className="relative">
              <Briefcase
                className={`pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 ${
                  darkCard ? "text-zinc-400" : "text-slate-500"
                }`}
              />
              <select
                id="signup-role"
                value={role}
                onChange={(e) =>
                  handleRoleChange(e.target.value as BackendUserRole)
                }
                className={`${authInputClass(darkCard)} cursor-pointer pr-3 pl-9`}
              >
                {ROLE_OPTIONS.map((option) => (
                  <option
                    key={option.value}
                    value={option.value}
                    className={
                      darkCard
                        ? "bg-zinc-900 text-white"
                        : "bg-white text-slate-900"
                    }
                  >
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="signup-team"
                className={`text-[11px] font-semibold ${
                  darkCard ? "text-zinc-300" : "text-slate-700"
                }`}
              >
                Team
              </label>
              <span
                className={`text-[10px] ${
                  selectedRole.requiresTeam
                    ? darkCard
                      ? "text-amber-300"
                      : "text-amber-700"
                    : darkCard
                      ? "text-zinc-400"
                      : "text-slate-500"
                }`}
              >
                {selectedRole.requiresTeam ? "Required" : "Optional"}
              </span>
            </div>
            <div className="relative">
              <Users
                className={`pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 ${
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
                className={`${authInputClass(darkCard)} cursor-pointer pr-3 pl-9`}
              >
                {!selectedRole.requiresTeam && (
                  <option
                    value=""
                    className={
                      darkCard
                        ? "bg-zinc-900 text-white"
                        : "bg-white text-slate-900"
                    }
                  >
                    No specific team
                  </option>
                )}
                {TEAM_OPTIONS.map((t) => (
                  <option
                    key={t.id}
                    value={t.id}
                    className={
                      darkCard
                        ? "bg-zinc-900 text-white"
                        : "bg-white text-slate-900"
                    }
                  >
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Password */}
        <div>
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
              aria-label="Password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Password"
              className={`${authInputClass(darkCard)} py-2.5 pr-11 pl-10`}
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
              aria-label="Confirm Password"
              required
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Confirm Password"
              className={`${authInputClass(darkCard, passwordMismatch)} py-2.5 pr-11 pl-10`}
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

        <label
          className={`inline-flex cursor-pointer items-center gap-2 pt-0.5 text-xs select-none ${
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
          Keep me signed in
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
          <span>{submitting ? "Creating Account..." : "Sign Up"}</span>
        </button>
      </form>

      <p
        className={`pt-0.5 text-center text-xs ${
          darkCard ? "text-zinc-300" : "text-slate-600"
        }`}
      >
        Already have an account?{" "}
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
      cardMaxWidth="max-w-[460px]"
    />
  );
}
