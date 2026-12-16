// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PDFStudioSetupStatus } from "../../../../../packages/ui/components/studio/PDFStudioSetupStatus";

vi.mock("@asym/config/pdf-studio", () => ({
  getPDFStudioSetupStatus: () => ({
    status: "not_configured",
    message: "Configure the PDF editor",
    features: [],
    missingFeatures: [],
    setupUrl: "https://example.com/setup",
  }),
  getUnlayerAccountConfig: () => ({
    environment: "development",
    projectId: null,
    allowedDomains: [],
    isConfigured: false,
    isWhiteLabel: false,
  }),
  PDF_STUDIO_SETUP_INSTRUCTIONS: {
    steps: [
      {
        step: 1,
        title: "Set project ID",
        description: "Add the project setting",
        code: "NEXT_PUBLIC_UNLAYER_PROJECT_ID=123456",
      },
    ],
    whiteLabelSteps: [],
  },
}));

const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  if (clipboard) {
    Object.defineProperty(navigator, "clipboard", clipboard);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }

  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openSetup() {
  render(<PDFStudioSetupStatus />);
  fireEvent.click(
    screen.getByRole("button", { name: "Free mode: open PDF Studio setup" }),
  );
  await screen.findByRole("dialog", { name: "PDF Studio setup" });
}

describe("PDF Studio clipboard feedback", () => {
  it("names the copy action and reports success only after the clipboard resolves", async () => {
    let resolveCopy!: () => void;

    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await openSetup();
    fireEvent.click(
      screen.getByRole("button", { name: "Copy Set project ID setting" }),
    );
    expect(writeText).toHaveBeenCalledWith(
      "NEXT_PUBLIC_UNLAYER_PROJECT_ID=123456",
    );
    expect(screen.queryByText("Setting copied to clipboard.")).toBeNull();
    await act(async () => resolveCopy());
    await expect(
      screen.findByText("Setting copied to clipboard."),
    ).resolves.toBeTruthy();
  });

  it("reports clipboard failure without a successful copy announcement", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await openSetup();
    fireEvent.click(
      screen.getByRole("button", { name: "Copy Set project ID setting" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Could not copy the setting. Select the code and copy it manually.",
      ),
    );
    expect(screen.queryByText("Setting copied to clipboard.")).toBeNull();
  });
});

describe("PDF Studio setup status badge", () => {
  it("says what it opens, so the free-mode note needs no toast on every load", async () => {
    render(<PDFStudioSetupStatus />);

    const badge = screen.getByRole("button", {
      name: "Free mode: open PDF Studio setup",
    });

    expect(badge.textContent?.trim()).toBe("Free mode");
  });
});

describe("PDF Studio page", () => {
  it("does not repeat the free-mode badge as a toast each time the editor loads", async () => {
    const { readFileSync } = await import("node:fs");

    const source = readFileSync(
      "apps/admin/app/(app)/pdf/page-client.tsx",
      "utf-8",
    );

    expect(source).not.toContain("PDF Studio is using the free editor");
  });
});
