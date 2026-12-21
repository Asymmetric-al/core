import * as React from "react";
import { createRoot } from "react-dom/client";

import { MotionProvider } from "../../../packages/lib/motion-provider";
import { initialProfile } from "../../../apps/missionary/app/profile/profile-model";
import type { PreviewMode } from "../../../apps/missionary/app/profile/profile-model";
import { ProfilePreviewColumn } from "../../../apps/missionary/app/profile/profile-preview";

const longDraft = document.body.hasAttribute("data-long-draft");

const draft = {
  ...initialProfile,
  firstName: "Sam",
  lastName: "Ortiz",
  location: "Nairobi, Kenya",
  ministryFocus: longDraft
    ? "Teaching in the Rift Valley and helping local churches as they train the next generation of leaders"
    : "Teaching in the Rift Valley",
  bio: longDraft
    ? `${"We serve alongside local churches.\n".repeat(30)}Thank you for joining us.`
    : "We serve alongside local churches.",
  instagram: "https://instagram.com/example",
  facebook: "https://facebook.com/example",
  twitter: "https://x.com/example",
  youtube: "https://youtube.com/@example",
  website: "https://example.org",
};

function GivingPagePreviewFixture() {
  const [previewMode, setPreviewMode] = React.useState<PreviewMode>(
    document.body.dataset.previewMode === "desktop" ? "desktop" : "mobile",
  );

  return (
    <MotionProvider>
      <main className="bg-background p-4 text-foreground">
        <ProfilePreviewColumn
          profile={draft}
          previewMode={previewMode}
          setPreviewMode={setPreviewMode}
        />
      </main>
    </MotionProvider>
  );
}

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(<GivingPagePreviewFixture />);
