// wrathnote: rebrand Silong -> WrathNote (P4)
import type { Metadata } from "next";
import { SetupClient } from "./SetupClient";
import { SetupGate } from "./SetupGate";

export const metadata: Metadata = {
  title: "Setup",
  description: "First-run setup: create the owner account for this workspace.",
  robots: { index: false, follow: false },
};

export default function SetupPage() {
  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto flex min-h-screen max-w-lg flex-col justify-center p-6">
        <div className="space-y-2 pb-6">
          <h1 className="text-2xl font-semibold tracking-tight">Setup workspace</h1>
          {/* wrathnote: translated to English (P5) */}
          <p className="text-sm text-muted-foreground">
            A new WrathNote instance. Four steps and this workspace is yours —
            complete with sample data.
          </p>
        </div>
        <SetupGate>
          <SetupClient />
        </SetupGate>
      </div>
    </main>
  );
}
