"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Leaf } from "lucide-react";
import {
  clearStoredSession,
  fetchCurrentUser,
  mapBackendRole,
  OPERATOR_SESSION_KEY,
  readStoredSession,
  saveStoredSession,
} from "@/lib/auth";
import { ConsoleProvider, useConsole } from "./ConsoleContext";
import { TopNav } from "./TopNav";

function Toast() {
  const { toast } = useConsole();
  if (!toast) return null;
  return (
    <div
      key={toast}
      role="status"
      className="h-toast fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#1b201b] px-5 py-2.5 text-sm text-[#f6f7f2] shadow-xl"
    >
      {toast}
    </div>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();

  // Signing out in another tab ends this tab's session too.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if ((e.key === OPERATOR_SESSION_KEY || e.key === null) && !readStoredSession()) {
        router.replace("/login");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [router]);

  return (
    <div suppressHydrationWarning className="harbor min-h-screen pb-16">
      <TopNav />
      {/* Keyed by route so each page plays its entrance animation. */}
      <main key={pathname} className="h-page mx-auto max-w-[1600px] px-3 pt-5 md:px-5">
        {children}
      </main>
      <Toast />
    </div>
  );
}

/** Verifies the operator session, then renders the console chrome around a page. */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      const session = readStoredSession();
      if (!session?.accessToken) {
        clearStoredSession();
        if (active) router.replace("/login");
        return;
      }
      const result = await fetchCurrentUser(session.accessToken);
      if (!active) return;
      if (result.status === "unauthorized") {
        clearStoredSession();
        router.replace("/login");
        return;
      }
      if (result.status === "ok") {
        const remember = Boolean(window.localStorage.getItem(OPERATOR_SESSION_KEY));
        saveStoredSession(
          {
            ...session,
            email: result.user.email,
            name: result.user.fullName,
            role: mapBackendRole(result.user.role),
            backendRole: result.user.role,
            userId: result.user.id,
            teamId: result.user.teamId,
            avatarUrl: result.user.avatarUrl,
          },
          remember,
        );
      }
      setAuthorized(true);
    };
    const timer = setTimeout(() => void bootstrap(), 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [router]);

  if (!authorized) {
    return (
      <div
        suppressHydrationWarning
        className="harbor flex min-h-screen flex-col items-center justify-center gap-4 text-sm text-[#5d665b]"
      >
        <span className="h-breathe flex h-14 w-14 items-center justify-center rounded-full bg-[#1b201b] text-[#f6f7f2]">
          <Leaf className="h-6 w-6" />
        </span>
        Verifying session
      </div>
    );
  }

  return (
    <ConsoleProvider>
      <Frame>{children}</Frame>
    </ConsoleProvider>
  );
}
