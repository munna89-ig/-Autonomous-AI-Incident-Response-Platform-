"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  clearStoredSession,
  fetchCurrentUser,
  mapBackendRole,
  readStoredSession,
  saveStoredSession,
} from "@/lib/auth";
import { OperatorDashboard } from "./OperatorDashboard";

export function ConsoleGate() {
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

      if (active) setAuthorized(true);

      // Revalidate session profile against /auth/me when backend is reachable.
      const profile = await fetchCurrentUser(session.accessToken);
      if (!active) return;
      if (profile) {
        const remember = Boolean(
          window.localStorage.getItem("cha_bagan_operator_session"),
        );
        saveStoredSession(
          {
            ...session,
            email: profile.email,
            name: profile.fullName,
            role: mapBackendRole(profile.role),
            backendRole: profile.role,
            userId: profile.id,
            teamId: profile.teamId,
          },
          remember,
        );
      }
    };
    const timer = setTimeout(() => {
      void bootstrap();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [router]);

  if (!authorized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#05080f] font-mono text-xs text-zinc-400">
        Verifying operator session...
      </div>
    );
  }

  return <OperatorDashboard />;
}
