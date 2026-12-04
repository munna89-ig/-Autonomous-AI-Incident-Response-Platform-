"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  Camera,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Mail,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  Users,
} from "lucide-react";
import {
  changeMyPassword,
  fetchCurrentUser,
  mapBackendRole,
  readStoredSession,
  updateMyProfile,
  type AuthUserDto,
} from "@/lib/auth";
import { formatBst } from "@/lib/api";
import { useConsole } from "./ConsoleContext";
import { PageHeader } from "./PageHeader";

const PASSWORD_RULES = [
  { id: "len", label: "At least 8 characters", test: (p: string) => p.length >= 8 },
  { id: "upper", label: "One uppercase letter", test: (p: string) => /[A-Z]/.test(p) },
  { id: "lower", label: "One lowercase letter", test: (p: string) => /[a-z]/.test(p) },
  { id: "num", label: "One number", test: (p: string) => /[0-9]/.test(p) },
  { id: "spec", label: "One special character", test: (p: string) => /[^A-Za-z0-9]/.test(p) },
] as const;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read the selected image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Selected file is not a valid image."));
      img.onload = () => {
        const size = 224;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas is unavailable in this browser."));
          return;
        }
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        const x = (size - w) / 2;
        const y = (size - h) / 2;
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, x, y, w, h);
        const out = canvas.toDataURL("image/jpeg", 0.84);
        if (out.length > 88_000) {
          reject(new Error("Compressed image is still too large. Please pick a smaller image."));
          return;
        }
        resolve(out);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function formatDateBst(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return formatBst(d);
}

export function ProfileView() {
  const c = useConsole();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [profile, setProfile] = useState<AuthUserDto | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [fullName, setFullName] = useState(c.operatorName ?? "");
  const [avatarUrl, setAvatarUrl] = useState<string>(c.operatorAvatarUrl ?? "");
  const [savingProfile, setSavingProfile] = useState(false);
  const [processingImage, setProcessingImage] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const session = readStoredSession();
      if (!session?.accessToken) {
        if (active) setLoadingProfile(false);
        return;
      }
      const res = await fetchCurrentUser(session.accessToken);
      if (!active) return;
      if (res.status === "ok") {
        setProfile(res.user);
        setFullName(res.user.fullName);
        setAvatarUrl(res.user.avatarUrl ?? "");
        c.syncSessionProfile(res.user);
      }
      setLoadingProfile(false);
    };
    void load();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount
  }, []);

  const displayName = (fullName || c.operatorName || c.operatorEmail || "Operator").trim();
  const initials = displayName.slice(0, 1).toUpperCase();
  const roleLabel = profile ? mapBackendRole(profile.role) : c.role;
  const passwordValid = PASSWORD_RULES.every((r) => r.test(newPassword));
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;

  async function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setProfileError(null);
    setProfileSuccess(null);
    if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
      setProfileError("Please choose a PNG, JPEG, WebP, or GIF image.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileError("Image file must be under 5 MB.");
      return;
    }
    setProcessingImage(true);
    try {
      const dataUrl = await resizeImageToDataUrl(file);
      setAvatarUrl(dataUrl);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not process image.");
    } finally {
      setProcessingImage(false);
    }
  }

  async function handleProfileSubmit(e: FormEvent) {
    e.preventDefault();
    setProfileError(null);
    setProfileSuccess(null);

    const session = readStoredSession();
    if (!session?.accessToken) {
      setProfileError("Your session is not authenticated. Please sign in again.");
      return;
    }
    const trimmedName = fullName.trim();
    if (trimmedName.length < 2) {
      setProfileError("Full name must be at least 2 characters long.");
      return;
    }

    setSavingProfile(true);
    try {
      const updated = await updateMyProfile(session.accessToken, {
        fullName: trimmedName,
        avatarUrl: avatarUrl.trim() ? avatarUrl.trim() : null,
      });
      setProfile(updated);
      setFullName(updated.fullName);
      setAvatarUrl(updated.avatarUrl ?? "");
      c.syncSessionProfile(updated);
      setProfileSuccess("Profile updated and saved.");
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not update profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    const session = readStoredSession();
    if (!session?.accessToken) {
      setPasswordError("Your session is not authenticated. Please sign in again.");
      return;
    }
    if (!currentPassword) {
      setPasswordError("Please enter your current password.");
      return;
    }
    if (!passwordValid) {
      setPasswordError("New password does not meet all security requirements.");
      return;
    }
    if (!passwordsMatch) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }

    setSavingPassword(true);
    try {
      const res = await changeMyPassword(session.accessToken, {
        currentPassword,
        newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSuccess(res.message || "Password updated successfully.");
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : "Could not change password.");
    } finally {
      setSavingPassword(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={UserIcon}
        title="Operator Profile"
        hint="Manage your display identity, profile picture, and password credentials."
      />

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Personal Info & Avatar Card */}
        <section className="h-card rounded-[28px] p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/5 pb-5">
            <div className="flex items-center gap-4">
              {avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- supports uploaded data URL or external HTTPS avatar
                <img
                  src={avatarUrl}
                  alt={displayName}
                  className="h-16 w-16 rounded-full border border-black/10 object-cover shadow-sm"
                />
              ) : (
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[#dfe7da] text-xl font-medium text-[var(--h-sage-deep)]">
                  {initials}
                </div>
              )}
              <div>
                <h2 className="text-lg font-medium text-[var(--h-ink)]">{displayName}</h2>
                <p className="text-xs text-[var(--h-ink-3)]">
                  {profile?.email ?? c.operatorEmail ?? "—"}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => void handleFileSelect(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={processingImage || savingProfile}
                className="h-chip inline-flex items-center gap-1.5"
              >
                {processingImage ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Camera className="h-3.5 w-3.5" />
                )}
                Upload photo
              </button>
              {avatarUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setAvatarUrl("");
                    setProfileSuccess(null);
                  }}
                  disabled={savingProfile}
                  className="h-chip inline-flex items-center gap-1.5 text-[#b54728]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              )}
            </div>
          </div>

          <form onSubmit={(e) => void handleProfileSubmit(e)} className="mt-5 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--h-ink-2)]">
                  <UserIcon className="h-3.5 w-3.5" />
                  Full name
                </span>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  minLength={2}
                  maxLength={80}
                  required
                  placeholder="Your full name"
                  className="w-full rounded-2xl border border-black/10 bg-white/80 px-4 py-2.5 text-sm text-[var(--h-ink)] outline-none transition focus:border-[#4f7a5f]"
                />
              </label>

              <div className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--h-ink-2)]">
                  <Mail className="h-3.5 w-3.5" />
                  Email (read-only)
                </span>
                <div className="rounded-2xl border border-black/5 bg-black/[0.03] px-4 py-2.5 text-sm text-[var(--h-ink-2)]">
                  {profile?.email ?? c.operatorEmail ?? "—"}
                </div>
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[var(--h-ink-2)]">
                Profile picture URL (or use Upload photo above)
              </span>
              <input
                type="text"
                value={avatarUrl.startsWith("data:") ? "" : avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                placeholder={
                  avatarUrl.startsWith("data:")
                    ? "Uploaded image ready — click Save profile to apply"
                    : "https://example.com/avatar.png"
                }
                className="w-full rounded-2xl border border-black/10 bg-white/80 px-4 py-2.5 text-sm text-[var(--h-ink)] outline-none transition focus:border-[#4f7a5f]"
              />
            </label>

            <div className="grid gap-3 rounded-2xl border border-black/5 bg-black/[0.02] p-4 text-xs text-[var(--h-ink-2)] sm:grid-cols-3">
              <div>
                <span className="flex items-center gap-1 text-[11px] uppercase tracking-wider text-[var(--h-ink-3)]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Role
                </span>
                <p className="mt-1 font-medium text-[var(--h-ink)]">{roleLabel}</p>
              </div>
              <div>
                <span className="flex items-center gap-1 text-[11px] uppercase tracking-wider text-[var(--h-ink-3)]">
                  <Users className="h-3.5 w-3.5" />
                  Team
                </span>
                <p className="mt-1 font-medium text-[var(--h-ink)]">
                  {profile?.teamId ?? c.operatorTeamId ?? "Global"}
                </p>
              </div>
              <div>
                <span className="block text-[11px] uppercase tracking-wider text-[var(--h-ink-3)]">
                  Last login (BST)
                </span>
                <p className="mt-1 font-mono text-[11px] text-[var(--h-ink)]">
                  {loadingProfile ? "Loading..." : formatDateBst(profile?.lastLoginAt)}
                </p>
              </div>
            </div>

            {profileError && (
              <div
                role="alert"
                className="rounded-2xl border border-[#d9622f]/30 bg-[#d9622f]/10 px-4 py-2.5 text-xs text-[#9c3d16]"
              >
                {profileError}
              </div>
            )}
            {profileSuccess && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-2xl border border-[#4f7a5f]/30 bg-[#4f7a5f]/10 px-4 py-2.5 text-xs text-[#2e523c]"
              >
                <Check className="h-4 w-4 shrink-0" />
                {profileSuccess}
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={savingProfile || processingImage}
                className="inline-flex items-center gap-2 rounded-full bg-[#1b201b] px-5 py-2.5 text-sm font-medium text-[#f6f7f2] transition hover:bg-[#2c342c] disabled:opacity-50"
              >
                {savingProfile && <Loader2 className="h-4 w-4 animate-spin" />}
                Save profile
              </button>
            </div>
          </form>
        </section>

        {/* Change Password Card */}
        <section className="h-card rounded-[28px] p-6 lg:col-span-5">
          <div className="flex items-center gap-2.5 border-b border-black/5 pb-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#dfe7da] text-[var(--h-sage-deep)]">
              <KeyRound className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-medium text-[var(--h-ink)]">Change password</h2>
              <p className="text-xs text-[var(--h-ink-3)]">
                Verify your current password before setting a new one.
              </p>
            </div>
          </div>

          <form onSubmit={(e) => void handlePasswordSubmit(e)} className="mt-5 space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[var(--h-ink-2)]">Current password</span>
              <div className="relative">
                <input
                  type={showCurrent ? "text" : "password"}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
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
                  onChange={(e) => setNewPassword(e.target.value)}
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

            <ul className="grid grid-cols-1 gap-1 rounded-2xl border border-black/5 bg-black/[0.02] p-3 text-xs sm:grid-cols-2">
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
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                autoComplete="new-password"
                className="w-full rounded-2xl border border-black/10 bg-white/80 px-4 py-2.5 text-sm text-[var(--h-ink)] outline-none transition focus:border-[#4f7a5f]"
              />
            </label>

            {passwordError && (
              <div
                role="alert"
                className="rounded-2xl border border-[#d9622f]/30 bg-[#d9622f]/10 px-4 py-2.5 text-xs text-[#9c3d16]"
              >
                {passwordError}
              </div>
            )}
            {passwordSuccess && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-2xl border border-[#4f7a5f]/30 bg-[#4f7a5f]/10 px-4 py-2.5 text-xs text-[#2e523c]"
              >
                <Check className="h-4 w-4 shrink-0" />
                {passwordSuccess}
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={savingPassword}
                className="inline-flex items-center gap-2 rounded-full bg-[#1b201b] px-5 py-2.5 text-sm font-medium text-[#f6f7f2] transition hover:bg-[#2c342c] disabled:opacity-50"
              >
                {savingPassword && <Loader2 className="h-4 w-4 animate-spin" />}
                Update password
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
