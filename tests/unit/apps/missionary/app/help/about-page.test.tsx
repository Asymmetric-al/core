// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

async function loadPage() {
  vi.resetModules();

  const { default: AboutPage } =
    await import("../../../../../../apps/missionary/app/help/about/page");

  return AboutPage;
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

test("explains the app in plain words and links its source and license", async () => {
  for (const name of [
    "NEXT_PUBLIC_APP_VERSION",
    "APP_VERSION",
    "NEXT_PUBLIC_GIT_REF",
    "GIT_REF",
    "NEXT_PUBLIC_GIT_SHA",
    "GIT_SHA",
    "VERCEL_GIT_COMMIT_SHA",
    "GITHUB_SHA",
    "RENDER_GIT_COMMIT",
    "FLY_IMAGE_REF",
    "NEXT_PUBLIC_BUILD_DATE",
    "BUILD_DATE",
    "SOURCE_DATE_EPOCH",
  ]) {
    vi.stubEnv(name, undefined);
  }

  const AboutPage = await loadPage();
  render(<AboutPage />);
  expect(
    screen.getByRole("heading", { level: 1, name: "About this app" }),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: /View the source code/ })
      .getAttribute("href"),
  ).toBe("https://github.com/Asymmetric-al/core/tree/develop");
  expect(
    screen.getByRole("link", { name: /Read the license/ }).getAttribute("href"),
  ).toBe("https://github.com/Asymmetric-al/core/blob/develop/LICENSE");
  // No developer shorthand when the build didn't record its version.
  expect(screen.queryByText(/`|unknown/)).toBeNull();
  expect(screen.getByText("Development build")).toBeTruthy();
  expect(screen.queryByText("Built")).toBeNull();
});

test("shows the recorded version and build date when there is one", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "3f9c2b1aa");
  vi.stubEnv("NEXT_PUBLIC_BUILD_DATE", "2026-11-10");
  const AboutPage = await loadPage();
  render(<AboutPage />);
  expect(screen.getByText("3f9c2b1")).toBeTruthy();
  expect(screen.getByText("2026-11-10")).toBeTruthy();
});
