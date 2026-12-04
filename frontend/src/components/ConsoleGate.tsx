"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { OPERATOR_SESSION_KEY } from "./LiquidGlassLogin";
import { OperatorDashboard } from "./OperatorDashboard";

export function ConsoleGate() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const raw =
          window.localStorage.getItem(OPERATOR_SESSION_KEY) ??
          window.sessionStorage.getItem(OPERATOR_SESSION_KEY);
        if (raw) {
          setAuthorized(true);
          return;
        }
      } catch {
        // Fall through to login when storage is inaccessible.
      }
      router.replace("/login");
    }, 0);
    return () => clearTimeout(timer);
  }, [router]);

  if (!authorized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#05080f] font-mono text-xs text-zinc-400">
        Loading operator session...
      </div>
    );
  }

  return <OperatorDashboard />;
}
