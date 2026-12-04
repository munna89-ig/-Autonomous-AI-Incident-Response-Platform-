"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  clearStoredSession,
  fetchCurrentUser,
  mapBackendRole,
  OPERATOR_SESSION_KEY,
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

      const result = await fetchCurrentUser(session.accessToken);
      if (!active) return;

      if (result.status === "unauthorized") {
        clearStoredSession();
        router.replace("/login");
        return;
      }

      if (result.status === "ok") {
        const remember = Boolean(
          window.localStorage.getItem(OPERATOR_SESSION_KEY),
        );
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
