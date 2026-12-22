// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";

import { initialProfile } from "../../../../apps/missionary/app/profile/profile-model";
import { ProfileHeaderActions } from "../../../../apps/missionary/app/profile/profile-primitives";
import { ProfilePreviewColumn } from "../../../../apps/missionary/app/profile/profile-preview";

afterEach(cleanup);

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const profile = { ...initialProfile, firstName: "Jane", lastName: "Doe" };

test("offers no copy-link or public-page action without a known public URL", () => {
  render(
    <ProfileHeaderActions
      hasChanges={false}
      isSaving={false}
      saveSuccess={false}
      onDiscard={vi.fn<() => void>()}
      onSave={vi.fn()}
    />,
  );
  expect(
    screen.queryByRole("button", { name: /copy profile link/i }),
  ).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(document.querySelector('a[href*="/workers/"]')).toBeNull();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
});

function renderPreview(
  previewMode: "mobile" | "desktop",
  overrides: Partial<typeof profile> = {},
) {
  render(
    <ProfilePreviewColumn
      profile={{ ...profile, ...overrides }}
      previewMode={previewMode}
      setPreviewMode={vi.fn<() => void>()}
    />,
  );

  const preview = document.querySelector<HTMLElement>(
    "[data-giving-page-preview]",
  );

  assert.isNotNull(preview);

  return preview;
}

test("says when supporters see the page without claiming it is unpublished", () => {
  renderPreview("mobile");
  expect(
    screen.getByText(
      "Supporters see your public name, photo, tagline and story only after your organization approves them and publishes your page.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/isn’t live|isn't live|not live/i)).toBeNull();
  expect(screen.getByText("Draft preview")).toBeTruthy();
  expect(
    document.querySelector(".animate-ping, [class*='animate-ping']"),
  ).toBeNull();
});

test.each(["mobile", "desktop"] as const)(
  "shows on the %s preview only what the public page can show",
  (previewMode) => {
    const preview = renderPreview(previewMode, {
      location: "Nairobi, Kenya",
      instagram: "https://instagram.com/jane",
      facebook: "https://facebook.com/jane",
      twitter: "https://x.com/jane",
      youtube: "https://youtube.com/@jane",
      website: "https://jane.example.org",
    });

    const frame = within(preview);

    expect(frame.getByRole("heading", { level: 2 }).textContent).toBe(
      "Support this work",
    );
    expect(frame.queryByText("Public display name")).toBeNull();
    expect(frame.queryAllByRole("tab")).toHaveLength(0);
    expect(preview.querySelector('[tabindex="0"]')).toBeNull();
    expect(frame.queryByText(/Our Story|Field Journal/)).toBeNull();
    expect(preview.querySelector(".lucide-check")).toBeNull();
    expect(preview.textContent).not.toMatch(/Nairobi|Jane|Doe|JD/);
    expect(preview.querySelector(".lucide-map-pin")).toBeNull();
    expect(
      preview.querySelector(
        ".lucide-instagram, .lucide-facebook, .lucide-twitter, .lucide-youtube, .lucide-globe",
      ),
    ).toBeNull();
  },
);

test.each(["mobile", "desktop"] as const)(
  "uses the public fallback for a whitespace-only name on %s",
  (previewMode) => {
    const preview = renderPreview(previewMode, { displayName: "   " });
    expect(within(preview).getByRole("heading", { level: 2 }).textContent).toBe(
      "Support this work",
    );
  },
);

test.each(["mobile", "desktop"] as const)(
  "names the %s preview by the public display name once one is set",
  (previewMode) => {
    const preview = renderPreview(previewMode, { displayName: "The Does" });
    expect(within(preview).getByRole("heading", { level: 2 }).textContent).toBe(
      "The Does",
    );
  },
);

test.each(["mobile", "desktop"] as const)(
  "shows the draft tagline and story without assuming public updates on %s",
  (previewMode) => {
    const preview = renderPreview(previewMode, {
      ministryFocus: "Teaching in the Rift Valley",
      bio: "We serve alongside local churches.",
    });

    const frame = within(preview);
    expect(frame.getByText("Teaching in the Rift Valley")).toBeTruthy();
    expect(frame.getByText("We serve alongside local churches.")).toBeTruthy();
    expect(preview.textContent).not.toMatch(/Updates|approved public posts/);
  },
);

test.each(["mobile", "desktop"] as const)(
  "keeps the %s preview inert and free of giving controls and currency",
  (previewMode) => {
    const preview = renderPreview(previewMode);
    expect(preview.hasAttribute("inert")).toBe(true);
    expect(preview.querySelector("input, button, a, form")).toBeNull();
    expect(preview.querySelector(".lucide-dollar-sign")).toBeNull();
    expect(preview.textContent).not.toMatch(/USD|\$|Give|Donation amount/i);

    const toggle = screen.getByRole("group", { name: "Draft preview" });

    for (const name of ["Mobile preview", "Desktop preview"]) {
      const button = within(toggle).getByRole<HTMLButtonElement>("button", {
        name,
      });

      expect(button.closest("[inert]")).toBeNull();
      expect(button.disabled).toBe(false);
    }
  },
);
