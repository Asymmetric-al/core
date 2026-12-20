// @vitest-environment jsdom
/**
 * #2228 acceptance: the donor avatar help text names every format the real
 * upload control accepts (spec r1 §4 criteria 1-3).
 *
 * Owned by Acceptance; implementers must not edit this file.
 * Spec: https://github.com/Asymmetric-al/core/issues/2228#issuecomment-6389455234
 * Approval (all defaults, literal copy per OQ1):
 * https://github.com/Asymmetric-al/core/issues/2228#issuecomment-6389467471
 *
 * The page and shared upload control render with the real hooks. The page keeps
 * unsaved profile edits in the root retained-draft store, so renders use the
 * shared test provider the app layout supplies in production.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import type { ReactNode } from "react";

import DonorSettingsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client";
import { DraftTestProvider } from "../../fixtures/retained-drafts";

const portalKey = ["donor", "portal"];

beforeEach(() => {
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("matchMedia", (media: string) =>
    Object.assign(new EventTarget(), { matches: false, media }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected network request during avatar render");
    }),
  );
  getQueryClient().setQueryData(portalKey, {
    profile: {
      displayName: "Fixture Donor",
      email: "fixture@example.test",
      phone: null,
      avatarUrl: null,
    },
  });
});

afterEach(() => {
  cleanup();
  getQueryClient().removeQueries({ queryKey: portalKey, exact: true });
  vi.unstubAllGlobals();
});

function SettingsProvider({ children }: { children: ReactNode }) {
  return (
    <QueryProvider>
      <DraftTestProvider>{children}</DraftTestProvider>
    </QueryProvider>
  );
}

/** Spec r1 §4 criterion 1: the exact approved copy. */
const NEW_COPY = "JPG, PNG, WebP or GIF. Large files auto-optimized.";

/** The pre-fix copy (base 14f8f215, page-client.tsx:204). */
const OLD_COPY = "JPG, GIF or PNG. Large files auto-optimized.";

/** Spec r1 §4 criterion 2: the MIME -> user-facing label map. */
const MIME_LABEL = {
  "image/jpeg": "JPG",
  "image/png": "PNG",
  "image/webp": "WebP",
  "image/gif": "GIF",
};

/** Maps an `accept` value to labels; an unmapped type is an error. */
function acceptLabels(accept: string): string[] {
  return accept.split(",").map((raw) => {
    const type = raw.trim();

    const label = Object.entries(MIME_LABEL).find(
      ([mime]) => mime === type,
    )?.[1];

    if (label === undefined) {
      throw new Error(`unmapped accept type: ${JSON.stringify(type)}`);
    }

    return label;
  });
}

/** Format tokens from the text before the first ".", split on ", " and " or ". */
function copyTokens(copy: string): string[] {
  const head = copy.split(".")[0] ?? "";

  return head
    .split(/, | or /)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/** Set comparison of copy tokens against the accept labels. */
function formatMismatch(copy: string, accept: string) {
  const labels = new Set(acceptLabels(accept));
  const tokens = new Set(copyTokens(copy));

  return {
    missingFromCopy: [...labels].filter((l) => !tokens.has(l)).sort(),
    extraInCopy: [...tokens].filter((t) => !labels.has(t)).sort(),
  };
}

function renderedAccept(): string {
  render(<DonorSettingsPage />, { wrapper: SettingsProvider });
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');

  if (!input) {
    throw new Error("no input[type=file] rendered by the page");
  }

  return input.getAttribute("accept") ?? "";
}

function renderedCopy(): string {
  render(<DonorSettingsPage />, { wrapper: SettingsProvider });

  return screen.getByText(/Large files auto-optimized/).textContent ?? "";
}

describe("#2228 criterion 1: the avatar help text lists every accepted format", () => {
  it(`the settings page shows exactly "${NEW_COPY}"`, () => {
    render(<DonorSettingsPage />, { wrapper: SettingsProvider });
    expect(screen.getByText(NEW_COPY)).toBeTruthy();
  });

  it("the settings page shows no text matching /JPG, GIF or PNG/", () => {
    render(<DonorSettingsPage />, { wrapper: SettingsProvider });
    expect(screen.queryByText(/JPG, GIF or PNG/)).toBeNull();
  });
});

describe("#2228 criterion 2: the copy matches the rendered upload control", () => {
  it("every type in the rendered accept attribute maps to a known label", () => {
    const accept = renderedAccept();
    expect(() => acceptLabels(accept), accept).not.toThrow();
  });

  it("the rendered copy names exactly the formats the rendered accept lists", () => {
    const copy = renderedCopy();
    cleanup();
    const accept = renderedAccept();
    expect(formatMismatch(copy, accept), `${copy} vs ${accept}`).toEqual({
      missingFromCopy: [],
      extraInCopy: [],
    });
  });
});

describe("#2228 criterion 3: the comparison catches the old copy", () => {
  it("the old copy is reported as missing WebP against the rendered accept", () => {
    const accept = renderedAccept();
    expect(formatMismatch(OLD_COPY, accept)).toEqual({
      missingFromCopy: ["WebP"],
      extraInCopy: [],
    });
  });

  it("an accept type with no label fails the comparison", () => {
    const accept = "image/jpeg,image/png,image/webp,image/gif,image/avif";
    expect(() => formatMismatch(NEW_COPY, accept)).toThrow(
      /unmapped accept type: "image\/avif"/,
    );
  });
});
