// wrathnote: rebrand Silong -> WrathNote (P4)
import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AuthForm } from "./AuthForm";
import { AuthClient } from "./AuthClient";
import { DemoGuestEntry } from "./DemoGuestEntry";
import { SetupPointer } from "./SetupPointer";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in or create a WrathNote workspace",
  robots: { index: false, follow: false },
};

export default function AuthPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="w-full max-w-sm space-y-4 p-4">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition hover:text-foreground"
        >
          {/* wrathnote: translated to English (P5) */}
          <ArrowLeft className="size-3.5" />
          Back to home
        </Link>
        <div className="space-y-6 rounded-xl border p-8 shadow-sm">
          <DemoGuestEntry />
          <Suspense fallback={<AuthForm />}>
            <AuthClient>
              <AuthForm />
            </AuthClient>
          </Suspense>
        </div>
        <SetupPointer />
      </div>
    </div>
  );
}
