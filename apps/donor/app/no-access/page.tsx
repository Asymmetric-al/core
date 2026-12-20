import { SwitchAccountButton } from "@asym/ui/components/auth/SwitchAccountButton";
import { connection } from "next/server";
import { Suspense } from "react";

import type { Metadata } from "next";

import { hostLeafMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostLeafMetadata({
    title: "No access",
    description: "Your account does not have permission to view this page.",
  });
}

async function RequestHostMetadataMarker() {
  await connection();

  return null;
}

export default function NoAccessPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted px-4 py-8">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight">No access</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Your account does not have permission to view this page.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          {/* The portal sends the people it refuses here, so the way out is
              never back to the portal (AL-2675) but another account, which
              needs this one signed out first: the sign-in screen sends a
              signed-in person straight on (BR8). */}
          <SwitchAccountButton />
        </div>
        <Suspense fallback={null}>
          <RequestHostMetadataMarker />
        </Suspense>
      </div>
    </main>
  );
}
