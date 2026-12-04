import { Suspense } from "react";
import { LiquidGlassLogin } from "@/components/LiquidGlassLogin";

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#082211] font-mono text-xs text-emerald-200">
          Loading CHA-BAGAN login...
        </div>
      }
    >
      <LiquidGlassLogin />
    </Suspense>
  );
}
