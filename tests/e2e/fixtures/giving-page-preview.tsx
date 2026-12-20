import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import * as React from "react";
import { createRoot } from "react-dom/client";

import { MotionProvider } from "../../../packages/lib/motion-provider";
import { initialProfile } from "../../../apps/missionary/app/profile/profile-model";
import type { PreviewMode } from "../../../apps/missionary/app/profile/profile-model";
import { ProfilePreviewColumn } from "../../../apps/missionary/app/profile/profile-preview";

const draft = {
  ...initialProfile,
  firstName: "Sam",
  lastName: "Ortiz",
  location: "Nairobi, Kenya",
  ministryFocus: "Teaching in the Rift Valley",
  bio: "We serve alongside local churches.",
  instagram: "https://instagram.com/example",
  facebook: "https://facebook.com/example",
  twitter: "https://x.com/example",
  youtube: "https://youtube.com/@example",
  website: "https://example.org",
};

const ignore = () => undefined;

const inertRouter = {
  back: ignore,
  forward: ignore,
  refresh: ignore,
  push: ignore,
  replace: ignore,
  prefetch: ignore,
};

function GivingPagePreviewFixture() {
  const [previewMode, setPreviewMode] = React.useState<PreviewMode>(
    document.body.dataset.previewMode === "desktop" ? "desktop" : "mobile",
  );

  return (
    <AppRouterContext value={inertRouter}>
      <MotionProvider>
        <main className="bg-background p-4 text-foreground">
          <ProfilePreviewColumn
            profile={draft}
            previewMode={previewMode}
            setPreviewMode={setPreviewMode}
          />
        </main>
      </MotionProvider>
    </AppRouterContext>
  );
}

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(<GivingPagePreviewFixture />);
