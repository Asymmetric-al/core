// @vitest-environment jsdom

import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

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

test("tells the missionary their public giving page isn't published yet", () => {
  render(
    <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
      <ProfilePreviewColumn
        profile={profile}
        previewMode="mobile"
        initials="JD"
        setPreviewMode={vi.fn<() => void>()}
      />
    </AppRouterContext>,
  );
  expect(
    screen.getByText(/Your giving page isn’t live for supporters yet\./),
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
          initials="JD"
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
