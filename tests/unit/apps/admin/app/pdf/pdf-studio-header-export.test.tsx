// @vitest-environment jsdom

import type { LegacyUnlayerDocumentEditorProps } from "@asym/ui/components/studio/legacy/UnlayerDocumentEditor";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setPlatform } from "../../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
  process.env.SKIP_ENV_VALIDATION ??= "1";
});

type HeaderModule =
  typeof import("../../../../../../apps/admin/app/(app)/pdf/page-client");

let PDFStudioHeaderSection: HeaderModule["PDFStudioHeaderSection"];

beforeAll(async () => {
  ({ PDFStudioHeaderSection } =
    await import("../../../../../../apps/admin/app/(app)/pdf/page-client"));
}, 60_000);

beforeEach(() => setPlatform("other"));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setPlatform("other");
});

/** UI SDK wraps hints in left-to-right isolates so a right-to-left page never reorders them. */
const plain = (text: string | null | undefined) =>
  (text ?? "").replaceAll(/[⁦⁩]/g, "");

const noop = () => {};

const actions = {
  onUndo: noop,
  onRedo: noop,
  onPreview: noop,
  onExportPDF: vi.fn(),
  onExportHtml: vi.fn(),
  onSaveClick: noop,
  onNewTemplate: noop,
  onNewNativeTemplate: noop,
  onLoadTemplate: vi.fn(),
  onToggleFullscreen: noop,
  onOpenDeleteDialog: noop,
};

function renderHeader(
  pdfExportBlocked: boolean,
  engine: "unlayer" | "asym_pdf_document_builder" = "unlayer",
  openMenu = true,
  isFullscreen = false,
) {
  render(
    <PDFStudioHeaderSection
      metadata={{
        id: null,
        name: "Untitled document",
        description: "",
        category: "custom",
        pageSize: "Letter",
        orientation: "portrait",
        engine,
      }}
      status={{
        hasUnsavedChanges: false,
        isEditorReady: true,
        isSaving: false,
        isExporting: false,
        previewDevice: "desktop",
        isFullscreen,
        engine,
        nativeBuilderEnabled: false,
        pdfExportBlocked,
        exportsWithBranding: false,
      }}
      actions={actions}
    />,
  );

  if (openMenu) {
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
  }
}

describe("PDF Studio toolbar", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["Free mode", undefined, false, false],
    ["Configured", "123456", false, true],
    ["White Label", "123456", true, false],
  ] as const)(
    "shows %s as read-only status and keeps export disclosures",
    async (label, projectId, whiteLabel, branded) => {
      vi.resetModules();
      vi.stubEnv("SKIP_ENV_VALIDATION", "");
      vi.stubEnv("NEXT_PUBLIC_UNLAYER_PROJECT_ID", projectId);
      vi.stubEnv("NEXT_PUBLIC_UNLAYER_WHITE_LABEL", String(whiteLabel));

      const [{ PDFWorkspace }, { getPDFStudioConfig }] = await Promise.all([
        import("../../../../../../apps/admin/app/(app)/pdf/page-client"),
        import("@asym/config/pdf-studio"),
      ]);

      function DocumentEditor({ onReady }: LegacyUnlayerDocumentEditorProps) {
        React.useEffect(() => onReady?.(getPDFStudioConfig()), [onReady]);

        return null;
      }

      render(<PDFWorkspace DocumentEditor={DocumentEditor} />);

      const status = screen.getByText(new RegExp(`^${label}$`, "i"));
      expect(status.closest("button, a, [role=button]")).toBeNull();
      expect(
        screen.queryByRole("button", { name: /PDF Studio setup/i }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Export" }));

      const menu = await screen.findByRole("menu");

      const disclosure = screen.queryByText(
        "Exports include Unlayer branding.",
      );

      expect(menu.contains(disclosure)).toBe(branded);
      expect(menu.getAttribute("aria-describedby")).toBe(
        disclosure?.id ?? null,
      );
    },
  );
});

describe("PDF Studio export menu", () => {
  it("forwards history action names through the tooltip triggers", () => {
    renderHeader(false, "unlayer", false);
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Redo" })).toBeTruthy();
  });

  it.each([
    ["other", "Control", "Ctrl+Z", "Ctrl+E"],
    ["apple", "Meta", "⌘Z", "⌘E"],
  ] as const)(
    "writes each shortcut on its control in the %s platform's keys",
    async (platform, modifier, undoHint, exportHint) => {
      setPlatform(platform);
      renderHeader(false, "unlayer", false);
      const undo = screen.getByRole("button", { name: "Undo" });
      await waitFor(() =>
        expect(undo.getAttribute("aria-keyshortcuts")).toBe(`${modifier}+Z`),
      );
      expect(
        screen
          .getByRole("button", { name: "Redo" })
          .getAttribute("aria-keyshortcuts"),
      ).toBe(`${modifier}+Shift+Z`);
      expect(
        screen
          .getByRole("button", { name: "Save" })
          .getAttribute("aria-keyshortcuts"),
      ).toBe(`${modifier}+S`);
      // Keyboard focus opens the tooltip, which prints the same keys.
      act(() => undo.focus());

      const tooltipHint = await waitFor(() => {
        const hint = document.querySelector(
          '[data-slot="tooltip-content"] kbd',
        );

        expect(plain(hint?.textContent)).toBe(undoHint);

        if (!hint) {
          throw new Error("Missing shortcut hint");
        }

        return hint;
      });

      expect(tooltipHint.getAttribute("aria-hidden")).toBe("true");
      act(() => undo.blur());

      fireEvent.click(screen.getByRole("button", { name: "Export" }));

      const exportItem = await screen.findByRole("menuitem", {
        name: /Export as HTML/,
      });

      expect(exportItem.getAttribute("aria-keyshortcuts")).toBe(
        `${modifier}+E`,
      );
      expect(plain(exportItem.textContent)).toContain(exportHint);
    },
  );

  it("advertises Escape on the fullscreen action only while it exits fullscreen", async () => {
    const openMore = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "More PDF template actions" }),
      );

    renderHeader(false, "unlayer", false);
    openMore();

    const enter = await screen.findByRole("menuitem", {
      name: /^Full screen/,
    });

    expect(enter.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(plain(enter.textContent)).not.toContain("Esc");
    expect(
      enter.querySelector('[data-slot="dropdown-menu-shortcut"]'),
    ).toBeNull();
    cleanup();

    renderHeader(false, "unlayer", false, true);
    openMore();

    const exit = await screen.findByRole("menuitem", {
      name: /^Exit full screen/,
    });

    expect(exit.getAttribute("aria-keyshortcuts")).toBe("Escape");
    expect(plain(exit.textContent)).toContain("Esc");
  });

  it("names native actions as a sample test render and JSON export, not a download", async () => {
    renderHeader(false, "asym_pdf_document_builder", false);
    expect(
      screen.queryByText(/^(Free mode|Configured|White label)$/i),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await expect(
      screen.findByRole("menuitem", {
        name: /Test render with sample data/,
      }),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: /Export as JSON/ }),
    ).toBeTruthy();
    expect(screen.queryByText("⌘P")).toBeNull();
    expect(screen.queryByText(/Unlayer branding/)).toBeNull();
    expect(
      screen.queryByText(/Scroll left or right within the editor below/),
    ).toBeNull();
  });

  it("warns before export in free mode that no PDF can be made", async () => {
    renderHeader(true, "unlayer", false);
    expect(
      screen
        .getByText(/Free mode can't make PDFs/)
        .closest('[data-slot="alert"]'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    const pdfItem = await screen.findByRole("menuitem", {
      name: /Export as PDF/,
    });

    expect(pdfItem.getAttribute("aria-disabled")).toBe("true");

    const note = screen.getByText(
      "Free mode can't make PDFs: Unlayer only exports PDFs on a paid plan. Export as HTML still works.",
    );

    // The reason is tied to the dimmed item, so a screen reader hears it
    // when arrow keys land on "Export as PDF".
    const describedBy = pdfItem.getAttribute("aria-describedby") ?? "";
    expect(describedBy.split(/\s+/)).toContain(note.id);
    expect(note.id).not.toBe("");
    // The persistent banner is also the disabled item's explanation.
    const menu = screen.getByRole("menu");
    expect(menu.contains(note)).toBe(false);
    expect(screen.getAllByText(/Free mode can't make PDFs/)).toHaveLength(1);
    const htmlItem = screen.getByRole("menuitem", { name: /Export as HTML/ });
    expect(htmlItem.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(pdfItem);
    expect(actions.onExportPDF).not.toHaveBeenCalled();
    fireEvent.click(htmlItem);
    expect(actions.onExportHtml).toHaveBeenCalledOnce();
  });

  it("keeps the free-mode restriction and horizontal guidance in one note", () => {
    renderHeader(true, "unlayer", false);
    const note = screen.getByRole("note");
    expect(note.textContent).toContain("Free mode can't make PDFs");
    expect(note.textContent).toMatch(/Scroll left or right.*editor.*tools/);
  });

  it("keeps the horizontal guidance when classic PDF export is available", () => {
    renderHeader(false, "unlayer", false);
    expect(screen.getByRole("note").textContent).toMatch(
      /Scroll left or right.*editor.*tools/,
    );
  });

  it("leaves the native editor free of screen-size and classic export notices", () => {
    renderHeader(false, "asym_pdf_document_builder", false);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("opens saved templates directly from the toolbar", () => {
    renderHeader(false, "unlayer", false);
    const open = screen.getByRole("button", { name: "Open template" });
    fireEvent.click(open);
    expect(actions.onLoadTemplate).toHaveBeenCalledOnce();
  });

  it("offers PDF export with no warning once Unlayer is set up", async () => {
    renderHeader(false);

    const pdfItem = await screen.findByRole("menuitem", {
      name: /Export as PDF/,
    });

    expect(pdfItem.getAttribute("aria-disabled")).not.toBe("true");
    expect(pdfItem.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByText(/Free mode can't make PDFs/)).toBeNull();
  });
});
