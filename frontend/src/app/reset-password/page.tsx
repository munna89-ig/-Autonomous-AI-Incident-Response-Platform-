import { Suspense } from "react";
import { LiquidGlassResetPassword } from "@/components/LiquidGlassResetPassword";

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#082211] font-mono text-xs text-emerald-200">
          Loading password reset...
        </div>
      }
    >
      <LiquidGlassResetPassword />
    </Suspense>
  );
}
