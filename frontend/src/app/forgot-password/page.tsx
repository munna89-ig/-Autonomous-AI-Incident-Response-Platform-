import { Suspense } from "react";
import { LiquidGlassForgotPassword } from "@/components/LiquidGlassForgotPassword";

export default function ForgotPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#082211] font-mono text-xs text-emerald-200">
          Loading password recovery...
        </div>
      }
    >
      <LiquidGlassForgotPassword />
    </Suspense>
  );
}
