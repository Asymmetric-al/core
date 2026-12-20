// @vitest-environment jsdom

import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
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

// The donor app has no published page per missionary yet, so a copied
// `/workers/jane-doe` link or a "View Public Page" tab would lead supporters
// to a missing page. The profile says so plainly instead.
test("offers no copy-link or public-page action while no public page exists", () => {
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
    <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
      <ProfilePreviewColumn
        profile={{ ...profile, ...overrides }}
        previewMode={previewMode}
        setPreviewMode={vi.fn<() => void>()}
      />
    </AppRouterContext>,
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
  "names the %s preview by the public display name once one is set",
  (previewMode) => {
    const preview = renderPreview(previewMode, { displayName: "The Does" });
    expect(within(preview).getByRole("heading", { level: 2 }).textContent).toBe(
      "The Does",
    );
  },
);

test("keeps the newest public posts as a section, not a tab", () => {
  const preview = renderPreview("mobile");
  expect(
    within(preview).getByRole("heading", { level: 3, name: "Updates" }),
  ).toBeTruthy();
});

// The preview shows how the page will look; its give box and tabs must not
// act (there is no checkout in the missionary app), while the size toggle
// stays usable.
test.each(["mobile", "desktop"] as const)(
  "keeps the %s preview look-only",
  (previewMode) => {
    render(
      <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
        <ProfilePreviewColumn
          profile={profile}
          previewMode={previewMode}
          setPreviewMode={vi.fn<() => void>()}
        />
      </AppRouterContext>,
    );
    const preview = document.querySelector("[data-giving-page-preview]");
    expect(preview?.hasAttribute("inert")).toBe(true);
    // The give box is inside the look-only preview…
    expect(preview?.querySelector("input")).not.toBeNull();

    // …and every control outside it (the size toggle) stays usable.
    const controls = [...document.querySelectorAll("button")].filter(
      (button) => !preview?.contains(button),
    );

    expect(controls.length).toBeGreaterThan(0);

    for (const button of controls) {
      expect(button.closest("[inert]")).toBeNull();
    }
  },
);
