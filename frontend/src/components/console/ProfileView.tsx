"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Camera,
  Check,
  KeyRound,
  Loader2,
  Mail,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  Users,
} from "lucide-react";
import {
  clearStoredSession,
  fetchCurrentUser,
  mapBackendRole,
  readStoredSession,
  updateMyProfile,
  type AuthUserDto,
} from "@/lib/auth";
import { formatBst } from "@/lib/api";
import { useConsole } from "./ConsoleContext";
import { PageHeader } from "./PageHeader";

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
        let out = "";
        for (const quality of [0.84, 0.72, 0.6, 0.48]) {
          out = canvas.toDataURL("image/jpeg", quality);
          if (out.length <= 88_000) break;
        }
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
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [profile, setProfile] = useState<AuthUserDto | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [fullName, setFullName] = useState(c.operatorName ?? "");
  const [avatarUrl, setAvatarUrl] = useState<string>(c.operatorAvatarUrl ?? "");
  const [avatarLoadError, setAvatarLoadError] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [processingImage, setProcessingImage] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);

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
      if (res.status === "unauthorized") {
        clearStoredSession();
        router.replace("/login");
        return;
      }
      if (res.status === "ok") {
        setProfile(res.user);
        setFullName(res.user.fullName);
        setAvatarUrl(res.user.avatarUrl ?? "");
        setAvatarLoadError(false);
        c.syncSessionProfile(res.user);
      }
      setLoadingProfile(false);
    };
    void load();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount
  }, [router]);

  const displayName = (fullName || c.operatorName || c.operatorEmail || "Operator").trim();
  const initials = displayName.slice(0, 1).toUpperCase();
  const roleLabel = profile ? mapBackendRole(profile.role) : c.role;
  const trimmedName = fullName.trim();
  const normalizedAvatar = avatarUrl.trim();
  const hasChanges = profile
    ? trimmedName !== profile.fullName ||
      (normalizedAvatar || null) !== (profile.avatarUrl ?? null)
    : Boolean(trimmedName);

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
      setAvatarLoadError(false);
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
    if (trimmedName.length < 2 || trimmedName.length > 80) {
      setProfileError("Full name must be between 2 and 80 characters.");
      return;
    }
    if (
      normalizedAvatar &&
      !normalizedAvatar.startsWith("data:") &&
      !/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(normalizedAvatar)
    ) {
      setProfileError("Profile picture URL must start with http:// or https://.");
      return;
    }

    setSavingProfile(true);
    try {
      const updated = await updateMyProfile(session.accessToken, {
        fullName: trimmedName,
        avatarUrl: normalizedAvatar ? normalizedAvatar : null,
      });
      setProfile(updated);
      setFullName(updated.fullName);
      setAvatarUrl(updated.avatarUrl ?? "");
      setAvatarLoadError(false);
      c.syncSessionProfile(updated);
      setProfileSuccess("Personal information saved.");
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not update profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={UserIcon}
        title="Profile"
        hint="Name · Avatar · Role"
        right={
          <Link
            href="/change-password"
            className="h-chip inline-flex items-center gap-1.5"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Change Password
          </Link>
        }
      />

      <section className="h-card mx-auto max-w-3xl rounded-[28px] p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-black/5 pb-6">
          <div className="flex items-center gap-4">
            {normalizedAvatar && !avatarLoadError ? (
              // eslint-disable-next-line @next/next/no-img-element -- supports uploaded data URL or external HTTPS avatar
              <img
                src={normalizedAvatar}
                alt={displayName}
                onError={() => setAvatarLoadError(true)}
                className="h-20 w-20 rounded-full border border-black/10 object-cover shadow-sm"
              />
            ) : (
              <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[#dfe7da] text-2xl font-medium text-[var(--h-sage-deep)]">
                {initials}
              </div>
            )}
            <div>
              <h2 className="text-lg font-medium text-[var(--h-ink)]">{displayName}</h2>
              <p className="text-xs text-[var(--h-ink-3)]">
                {profile?.email ?? c.operatorEmail ?? "—"}
              </p>
              {avatarLoadError && (
                <p className="mt-1 text-xs text-[#b54728]">
                  Could not load image preview from that URL.
                </p>
              )}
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
            {normalizedAvatar && (
              <button
                type="button"
                onClick={() => {
                  setAvatarUrl("");
                  setAvatarLoadError(false);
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

        <form onSubmit={(e) => void handleProfileSubmit(e)} className="mt-6 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--h-ink-2)]">
                <UserIcon className="h-3.5 w-3.5" />
                Full name
              </span>
              <input
                type="text"
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  setProfileSuccess(null);
                }}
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
              type="url"
              value={avatarUrl.startsWith("data:") ? "" : avatarUrl}
              onChange={(e) => {
                setAvatarLoadError(false);
                setAvatarUrl(e.target.value);
                setProfileSuccess(null);
              }}
              placeholder={
                avatarUrl.startsWith("data:")
                  ? "Uploaded photo ready — click Save profile to apply"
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

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="submit"
              disabled={savingProfile || processingImage || !hasChanges}
              className="inline-flex items-center gap-2 rounded-full bg-[#1b201b] px-6 py-2.5 text-sm font-medium text-[#f6f7f2] transition hover:bg-[#2c342c] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {savingProfile && <Loader2 className="h-4 w-4 animate-spin" />}
              Save profile
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
