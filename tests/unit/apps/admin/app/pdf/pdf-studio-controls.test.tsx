// @vitest-environment jsdom

import { getPDFStudioConfig } from "@asym/config/pdf-studio";
import { starterPdfTemplateFixtureByCategory } from "@asym/pdf-template-schema";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useImperativeHandle, useLayoutEffect } from "react";
import type { Ref } from "react";
import { toast } from "sonner";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { setPlatform } from "../../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import {
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  UnlayerDesignJSON,
  UnlayerExportHTML,
} from "@asym/email/email-studio-types";
import type { LegacyUnlayerDocumentEditorHandle } from "@asym/ui/components/studio/legacy/UnlayerDocumentEditor";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
  process.env.SKIP_ENV_VALIDATION ??= "1";
});

type DesignListener = (data: { design: UnlayerDesignJSON }) => void;

const design: UnlayerDesignJSON = { body: { rows: [], values: {} } };
const listeners = new Map<string, DesignListener>();

const documentEditor = {
  undo: vi.fn<() => void>(),
  redo: vi.fn<() => void>(),
  loadDesign: vi.fn<LegacyUnlayerDocumentEditorHandle["loadDesign"]>(),
  exportHtml: vi.fn((receive: (result: UnlayerExportHTML) => void) =>
    receive({ design, html: "<p>Receipt</p>" }),
  ),
  addEventListener(event: string, listener: DesignListener) {
    listeners.set(event, listener);
  },
  removeEventListener(event: string) {
    listeners.delete(event);
  },
};

function updateDesign(updated = design) {
  const listener = listeners.get("design:updated");
  assert.isDefined(listener);
  act(() => listener({ design: updated }));
}

let signalReady: (() => void) | undefined;

function finishLoadingEditor() {
  assert.isDefined(signalReady);
  act(signalReady);
}

function OfflineEmailEditor({
  ref,
  onReady,
}: {
  ref: Ref<{ editor: typeof documentEditor }>;
  onReady: (editor: typeof documentEditor) => void;
}) {
  useImperativeHandle(ref, () => ({ editor: documentEditor }), []);

  useLayoutEffect(() => {
    signalReady = () => onReady(documentEditor);

    return () => {
      signalReady = undefined;
    };
  }, [onReady]);

  return <iframe title="Legacy PDF editor mock" sandbox="" />;
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: jsdom needs the App Router loader to forward the editor ref through next/dynamic.
vi.mock("next/dynamic", async () => ({
  default: (await import("next/dist/shared/lib/app-dynamic")).default,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The controls need a manually released onReady and design-update events through the editor ref. Unlayer would load a remote iframe and choose its own timing.
vi.mock(
  "../../../../../../packages/ui/node_modules/react-email-editor/dist/index.mjs",
  () => ({
    default: OfflineEmailEditor,
  }),
);

type StudioModule =
  typeof import("../../../../../../apps/admin/app/(app)/pdf/page-client");

let studio: StudioModule;

beforeAll(async () => {
  studio =
    await import("../../../../../../apps/admin/app/(app)/pdf/page-client");
}, 60_000);

// Control is `mod` unless a test picks Apple.
beforeEach(() => setPlatform("other"));

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  listeners.clear();
  vi.unstubAllGlobals();
  setPlatform("other");
});

function savedTemplateRow(id: string) {
  return {
    id,
    tenant_id: "tenant_1",
    name: "Receipt template",
    description: null,
    thumbnail: null,
    design: { body: { rows: [], values: {} } },
    html: null,
    category: "custom",
    page_size: "Letter",
    orientation: "portrait",
    margins: { top: 72, right: 72, bottom: 72, left: 72 },
    tags: [],
    status: "draft",
    is_default: false,
    engine: "unlayer",
    native_schema_version: null,
    native_template_current_draft_version_id: null,
    native_template_current_published_version_id: null,
    legacy_unlayer_project_id: null,
    migration_status: "not_started",
    migration_report: {},
    created_by: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

/** A real key press goes to the focused element, or the page when nothing has focus. */
function press(init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });

  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(event);
  });

  return event;
}

function typingField() {
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();

  return field;
}

function editorHandle() {
  return {
    undo: vi.fn<LegacyUnlayerDocumentEditorHandle["undo"]>(),
    redo: vi.fn<LegacyUnlayerDocumentEditorHandle["redo"]>(),
    loadDesign: vi.fn<LegacyUnlayerDocumentEditorHandle["loadDesign"]>(),
    exportHtml: vi.fn(async () => ({ design, html: "<p>Receipt</p>" })),
    exportPdf: vi.fn(async () => ({ design, url: null })),
    exportDesign: vi.fn(async () => design),
    saveDesign: vi.fn(async () => design),
    getConfig: getPDFStudioConfig,
    setMergeTags: vi.fn<LegacyUnlayerDocumentEditorHandle["setMergeTags"]>(),
    showPreview: vi.fn<LegacyUnlayerDocumentEditorHandle["showPreview"]>(),
  } satisfies LegacyUnlayerDocumentEditorHandle;
}

async function mountStudioWithEditor() {
  render(<studio.default />);
  await screen.findByTitle("Legacy PDF editor mock");
  finishLoadingEditor();
  expect(
    document.querySelector('script[src*="editor.unlayer.com"]'),
  ).toBeNull();
  expect(documentEditor.loadDesign).toHaveBeenCalledOnce();

  return documentEditor;
}

async function openReceiptTemplate(
  format: "HTML" | "JSON",
  ...others: ReturnType<typeof savedTemplateRow>[]
) {
  const receipt = savedTemplateRow("tmpl_receipt");

  const template =
    format === "HTML"
      ? receipt
      : {
          ...receipt,
          engine: "asym_pdf_document_builder",
          design: starterPdfTemplateFixtureByCategory.donation_receipt.template,
        };

  const fetchTemplates = vi.fn(async () =>
    Response.json({ success: true, templates: [template, ...others] }),
  );

  vi.stubGlobal("fetch", fetchTemplates);
  await mountStudioWithEditor();
  fireEvent.click(screen.getByRole("button", { name: "Open template" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Receipt template/ }),
  );

  return fetchTemplates;
}

async function saveDuringTemplateRefresh(outcome: "confirmed" | "unknown") {
  const fetchMock = await openReceiptTemplate("HTML", {
    ...savedTemplateRow("report"),
    name: "Other document",
  });

  const beforeSave = Promise.withResolvers<Response>();
  const afterSave = Promise.withResolvers<Response>();
  fetchMock
    .mockReturnValueOnce(beforeSave.promise)
    .mockResolvedValueOnce(
      outcome === "confirmed"
        ? Response.json({
            success: true,
            template: savedTemplateRow("tmpl_receipt"),
          })
        : new Response(null, { status: 500 }),
    )
    .mockReturnValueOnce(afterSave.promise);

  const open = await screen.findByRole("button", { name: "Open template" });
  fireEvent.click(open);
  await screen.findByRole("button", { name: /Other document/ });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const save = await screen.findByRole("button", { name: "Save" });
  updateDesign();
  fireEvent.click(save);
  fireEvent.click(
    await screen.findByRole("button", { name: "Update template" }),
  );
  await screen.findByRole("button", { name: "Save" });
  expect(save.hasAttribute("disabled")).toBe(outcome === "unknown");
  expect(fetchMock).toHaveBeenCalledTimes(outcome === "unknown" ? 4 : 3);

  return { beforeSave, afterSave, open, save, fetchMock };
}

async function answerTemplateRead(
  read: PromiseWithResolvers<Response>,
  response: Response,
) {
  await act(async () => {
    read.resolve(response);
    await read.promise;
  });
}

async function confirmSelectionAfterRefresh(response: Response) {
  const refresh = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          templates: [savedTemplateRow("receipt")],
        }),
      )
      .mockReturnValueOnce(refresh.promise),
  );
  await mountStudioWithEditor();
  const open = screen.getByRole("button", { name: "Open template" });
  fireEvent.click(open);
  await screen.findByText("Receipt template");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  updateDesign();
  fireEvent.click(open);
  fireEvent.click(
    await screen.findByRole("button", { name: /Receipt template/ }),
  );

  const discard = await screen.findByRole("button", {
    name: "Discard changes",
  });

  await act(async () => {
    refresh.resolve(response);
    await refresh.promise;
  });
  fireEvent.click(discard);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
}

describe("PDF Studio controls", () => {
  it("keeps the legacy iframe in a named focusable viewport through readiness and unsaved updates", async () => {
    render(<studio.default />);

    const viewport = screen.getByRole("region", {
      name: "PDF editor canvas",
    });

    const iframe = await screen.findByTitle("Legacy PDF editor mock");
    expect(viewport.contains(iframe)).toBe(true);
    expect(viewport.tabIndex).toBe(0);
    viewport.focus();
    expect(document.activeElement).toBe(viewport);
    expect(
      screen.getByRole("button", { name: "Export" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(
      screen.queryByText(/Scroll left or right within the editor below/),
    ).toBeNull();

    finishLoadingEditor();
    expect(
      document.querySelector('script[src*="editor.unlayer.com"]'),
    ).toBeNull();
    expect(
      screen.getByText(/Scroll left or right within the editor below/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Export" }).hasAttribute("disabled"),
    ).toBe(false);

    updateDesign();
    expect(
      screen.getByText("Unsaved changes").closest('[role="status"]'),
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "PDF editor canvas" })).toBe(
      viewport,
    );
    expect(screen.getByTitle("Legacy PDF editor mock")).toBe(iframe);
  });

  it("names required save fields with unique IDs and describes the optional description", () => {
    const { result } = renderHook(() => studio.usePDFStudioController());

    const props = {
      open: true,
      onOpenChange: vi.fn(),
      metadata: result.current.metadata,
      setMetadata: vi.fn(),
      isSaving: false,
      onConfirmSave: vi.fn(),
    };

    const view = render(<studio.PDFSaveDialogSection {...props} />);
    const name = screen.getByRole("textbox", { name: /Template name/i });
    expect(name.getAttribute("aria-required")).toBe("true");
    expect(name.id).not.toBe("name");
    const description = screen.getByRole("textbox", { name: /Description/i });

    const hint = document.querySelector(
      `[id="${description.getAttribute("aria-describedby")}"]`,
    );

    expect(hint?.textContent).toContain("team members");
    expect(description.hasAttribute("placeholder")).toBe(false);
    view.rerender(<studio.PDFSaveDialogSection {...props} isSaving />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });

  it.each(["HTML", "JSON"] as const)(
    "offers the %s source without claiming it was optimized",
    async (format) => {
      await openReceiptTemplate(format);
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
      fireEvent.click(
        await screen.findByRole("menuitem", {
          name: new RegExp(`Export as ${format}`),
        }),
      );

      const dialog = await screen.findByRole("dialog", {
        name: new RegExp(`Export.*${format}`),
        description: new RegExp(`copy or download.*${format}`, "i"),
      });

      expect(
        within(dialog).getByRole("button", { name: `Copy ${format}` }),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Download" }),
      ).toBeTruthy();
      expect(within(dialog).queryByText("Optimized")).toBeNull();
    },
  );

  it("preserves a dirty document until replacement is confirmed", () => {
    const { result } = renderHook(() => studio.usePDFStudioController());
    act(() =>
      result.current.handleNativeTemplateTextChange('{"draft":"keep"}'),
    );
    act(() => result.current.handleNewNativeTemplate());
    expect(result.current.nativeTemplateText).toBe('{"draft":"keep"}');
    expect(result.current.hasUnsavedChanges).toBe(true);
    act(() => result.current.discardGuard.cancel());
    expect(result.current.nativeTemplateText).toBe('{"draft":"keep"}');
    act(() => result.current.handleNewNativeTemplate());
    act(() => result.current.discardGuard.confirm());
    expect(result.current.hasUnsavedChanges).toBe(false);
  });

  it("leaves browser print and text undo alone, including uppercase composing shortcuts", () => {
    const { result } = renderHook(() => studio.usePDFStudioController());
    const editor = editorHandle();
    const { undo } = editor;
    act(() => {
      result.current.editorRef.current = editor;
    });
    expect(press({ key: "p", ctrlKey: true }).defaultPrevented).toBe(false);
    const input = typingField();
    expect(press({ key: "z", ctrlKey: true }).defaultPrevented).toBe(false);
    expect(undo).not.toHaveBeenCalled();
    input.remove();
    expect(
      press({ key: "Z", ctrlKey: true, isComposing: true }).defaultPrevented,
    ).toBe(false);
    expect(undo).not.toHaveBeenCalled();
    expect(press({ key: "Z", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(undo).toHaveBeenCalledOnce();
  });

  it("saves from the keyboard, also while typing, and keeps the key when it cannot save", () => {
    const { result } = renderHook(() => studio.usePDFStudioController());
    act(() => {
      result.current.editorRef.current = editorHandle();
    });
    // The editor is still loading: nothing saves, and the browser's own
    // "Save page" stays closed.
    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(result.current.showSaveDialog).toBe(false);

    act(() => result.current.handleEditorReady(getPDFStudioConfig()));
    const input = typingField();
    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(result.current.showSaveDialog).toBe(true);
    input.remove();
  });

  it("keeps Save from the browser while a studio menu holds focus", async () => {
    await mountStudioWithEditor();
    fireEvent.click(
      screen.getByRole("button", { name: "More PDF template actions" }),
    );
    const item = (await screen.findAllByRole("menuitem"))[0];
    assert.isDefined(item);
    item.focus();
    expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();

    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    await expect(
      screen.findByRole("dialog", { name: /Save PDF Template/ }),
    ).resolves.toBeTruthy();
  });

  it("runs undo, redo and export from the page with this platform's modifier only", async () => {
    const { result } = renderHook(() => studio.usePDFStudioController());

    const editor = editorHandle();

    act(() => {
      result.current.editorRef.current = editor;
    });
    expect(press({ key: "z", metaKey: true }).defaultPrevented).toBe(false);
    expect(editor.undo).not.toHaveBeenCalled();

    expect(press({ key: "z", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(editor.undo).toHaveBeenCalledOnce();
    expect(editor.redo).not.toHaveBeenCalled();
    expect(
      press({ key: "Z", ctrlKey: true, shiftKey: true }).defaultPrevented,
    ).toBe(true);
    expect(editor.redo).toHaveBeenCalledOnce();
    expect(editor.undo).toHaveBeenCalledOnce();

    // A held key keeps stepping, as it did before the shared owner.
    press({ key: "z", ctrlKey: true, repeat: true });
    press({ key: "z", ctrlKey: true, repeat: true });
    expect(editor.undo).toHaveBeenCalledTimes(3);
    press({ key: "Z", ctrlKey: true, shiftKey: true, repeat: true });
    expect(editor.redo).toHaveBeenCalledTimes(2);

    const input = typingField();
    expect(press({ key: "e", ctrlKey: true }).defaultPrevented).toBe(false);
    expect(editor.exportHtml).not.toHaveBeenCalled();
    input.remove();
    expect(press({ key: "e", ctrlKey: true }).defaultPrevented).toBe(true);
    await waitFor(() => expect(result.current.showExportDialog).toBe(true));
    expect(result.current.exportedHtml).toBe("<p>Receipt</p>");
  });

  it("leaves fullscreen on Escape, and takes Escape only while fullscreen and not typing", () => {
    const { result } = renderHook(() => studio.usePDFStudioController());
    expect(press({ key: "Escape" }).defaultPrevented).toBe(false);

    act(() => result.current.dispatchUi({ type: "toggle_fullscreen" }));
    expect(result.current.isFullscreen).toBe(true);
    const input = typingField();
    expect(press({ key: "Escape" }).defaultPrevented).toBe(false);
    expect(result.current.isFullscreen).toBe(true);
    input.remove();

    expect(press({ key: "Escape" }).defaultPrevented).toBe(true);
    expect(result.current.isFullscreen).toBe(false);
  });

  it("pauses shortcuts in all five dialogs and warns what archiving will discard before confirmation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          templates: [savedTemplateRow("tmpl_receipt")],
        }),
      })),
    );
    const editor = await mountStudioWithEditor();

    const chooseMoreAction = async (name: RegExp) => {
      fireEvent.click(
        screen.getByRole("button", { name: "More PDF template actions" }),
      );
      fireEvent.click(await screen.findByRole("menuitem", { name }));
    };

    // Focus sits inside the dialog, as it does for a real key press there.
    const expectUndoPaused = async (
      role: "dialog" | "alertdialog",
      name: RegExp,
    ) => {
      const dialog = await screen.findByRole(role, { name });
      const entry = within(dialog).getAllByRole("button")[0];
      assert.isDefined(entry);
      entry.focus();
      expect(press({ key: "z", ctrlKey: true }).defaultPrevented).toBe(false);
      expect(editor.undo).not.toHaveBeenCalled();

      return dialog;
    };

    const expectPaused = async (
      role: "dialog" | "alertdialog",
      name: RegExp,
    ) => {
      const dialog = await expectUndoPaused(role, name);
      expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
      expect(
        screen.queryByRole("dialog", { name: /Save PDF Template/ }),
      ).toBeNull();

      return dialog;
    };

    const leave = async (dialog: HTMLElement, button: HTMLElement) => {
      fireEvent.click(button);
      await waitFor(() => expect(dialog.isConnected).toBe(false));
    };

    const buttonIn = (dialog: HTMLElement, name: string | RegExp) => {
      const button = within(dialog).getAllByRole("button", { name })[0];
      assert.isDefined(button);

      return button;
    };

    press({ key: "s", ctrlKey: true });

    const save = await expectUndoPaused("dialog", /Save PDF Template/);
    await leave(save, buttonIn(save, "Cancel"));

    press({ key: "e", ctrlKey: true });
    const exported = await expectPaused("dialog", /Export HTML/);
    expect(
      screen.queryByRole("dialog", { name: /Save PDF Template/ }),
    ).toBeNull();
    await leave(exported, buttonIn(exported, "Close"));

    fireEvent.click(screen.getByRole("button", { name: "Open template" }));
    const picker = await expectPaused("dialog", /Open PDF template/);
    await leave(
      picker,
      await within(picker).findByRole("button", { name: /Receipt template/ }),
    );

    updateDesign();
    await chooseMoreAction(/Archive template/);
    const archive = await expectPaused("alertdialog", /Archive template/);
    expect(archive.textContent).toContain("Receipt template");
    expect(archive.textContent).toContain(
      "can’t reopen or restore it in PDF Studio",
    );
    expect(archive.textContent).toContain("discards any unsaved changes");
    await leave(archive, buttonIn(archive, "Cancel"));

    await chooseMoreAction(/^New template$/);

    const discard = await expectPaused(
      "alertdialog",
      /Discard unsaved changes/,
    );

    await leave(discard, buttonIn(discard, "Keep editing"));

    await waitFor(() =>
      expect(document.querySelector('[role="menu"]')).toBeNull(),
    );
    expect(press({ key: "z", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(editor.undo).toHaveBeenCalledOnce();
  });

  it("submits the open Save dialog from the keyboard instead of leaving the key to the browser", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        template: savedTemplateRow("tmpl_saved"),
      }),
    }));

    vi.stubGlobal("fetch", fetchMock);
    const editor = await mountStudioWithEditor();

    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);

    const dialog = await screen.findByRole("dialog", {
      name: /Save PDF Template/,
    });

    within(dialog)
      .getByRole("textbox", { name: /Template name/i })
      .focus();
    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);

    await waitFor(() => expect(dialog.isConnected).toBe(false));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        "/api/pdf-templates",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(editor.exportHtml).toHaveBeenCalledOnce();
    expect(screen.queryAllByRole("dialog")).toHaveLength(0);
  });

  it("starts one export and POST when the form is submitted again before React commits", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        success: true,
        template: savedTemplateRow("tmpl_saved"),
      }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const editor = await mountStudioWithEditor();
    press({ key: "s", ctrlKey: true });
    const submit = await screen.findByRole("button", { name: "Save template" });
    const form = submit.closest("form");
    assert.isNotNull(form);

    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(editor.exportHtml).toHaveBeenCalledOnce();
  });

  it("ignores another click while export is pending and consumes only one provider callback", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        success: true,
        template: savedTemplateRow("tmpl_saved"),
      }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const editor = await mountStudioWithEditor();
    editor.exportHtml.mockReturnValueOnce(undefined);
    press({ key: "s", ctrlKey: true });
    const submit = await screen.findByRole("button", { name: "Save template" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    press({ key: "s", ctrlKey: true });
    expect(editor.exportHtml).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    const receive = editor.exportHtml.mock.calls[0]?.[0];
    assert.isDefined(receive);
    await act(async () => {
      receive({ design, html: "<p>Receipt</p>" });
      receive({ design, html: "<p>Receipt</p>" });
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("never opens Save over the shell's leave-page alert", async () => {
    await mountStudioWithEditor();

    const shellAlert = render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Leave this page?</AlertDialogTitle>
          <AlertDialogCancel>Stay on page</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>,
    );

    (await screen.findByRole("button", { name: "Stay on page" })).focus();
    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(
      screen.queryByRole("dialog", { name: /Save PDF Template/ }),
    ).toBeNull();

    shellAlert.unmount();

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    await expect(
      screen.findByRole("dialog", { name: /Save PDF Template/ }),
    ).resolves.toBeTruthy();
  });

  it("never opens Save over a dialog the studio does not track", async () => {
    await mountStudioWithEditor();

    // The setup badge, the shell's page search and the Eve sheet are dialogs
    // outside the studio's own state.
    const outsideDialog = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Search pages</DialogTitle>
          <input aria-label="Search pages" />
        </DialogContent>
      </Dialog>,
    );

    (await screen.findByRole("textbox", { name: "Search pages" })).focus();
    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(
      screen.queryByRole("dialog", { name: /Save PDF Template/ }),
    ).toBeNull();

    outsideDialog.unmount();

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    await expect(
      screen.findByRole("dialog", { name: /Save PDF Template/ }),
    ).resolves.toBeTruthy();
  });

  it("saves from a form: Enter submits once, never blank or busy", () => {
    const { result } = renderHook(() => studio.usePDFStudioController());

    const props = {
      open: true,
      onOpenChange: vi.fn(),
      metadata: result.current.metadata,
      setMetadata: vi.fn(),
      isSaving: false,
      onConfirmSave: vi.fn(),
    };

    const view = render(<studio.PDFSaveDialogSection {...props} />);
    const name = screen.getByRole("textbox", { name: /Template name/i });
    const form = name.closest("form");
    assert.isNotNull(form);
    const save = screen.getByRole("button", { name: "Save template" });
    expect(save.getAttribute("type")).toBe("submit");
    expect(form.contains(save)).toBe(true);
    fireEvent.submit(form);
    expect(props.onConfirmSave).toHaveBeenCalledOnce();
    props.onConfirmSave.mockClear();

    view.rerender(
      <studio.PDFSaveDialogSection
        {...props}
        metadata={{ ...props.metadata, name: "   " }}
      />,
    );
    fireEvent.submit(form);
    expect(props.onConfirmSave).not.toHaveBeenCalled();

    view.rerender(<studio.PDFSaveDialogSection {...props} isSaving />);
    expect(
      screen.getByRole("button", { name: /Saving/ }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.submit(form);
    expect(props.onConfirmSave).not.toHaveBeenCalled();
  });

  it("lets an open dialog or menu take Escape before fullscreen does", async () => {
    await mountStudioWithEditor();

    const openMore = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "More PDF template actions" }),
      );

    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^Full screen/ }),
    );
    await waitFor(() =>
      expect(document.querySelector('[role="menu"]')).toBeNull(),
    );

    press({ key: "s", ctrlKey: true });

    const save = await screen.findByRole("dialog", {
      name: /Save PDF Template/,
    });

    within(save).getByRole("button", { name: "Cancel" }).focus();
    press({ key: "Escape" });
    await waitFor(() => expect(save.isConnected).toBe(false));

    openMore();

    const exit = await screen.findByRole("menuitem", {
      name: /^Exit full screen/,
    });

    exit.focus();
    press({ key: "Escape" });
    await waitFor(() => expect(exit.isConnected).toBe(false));

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(press({ key: "Escape" }).defaultPrevented).toBe(true);
    openMore();
    await expect(
      screen.findByRole("menuitem", { name: /^Full screen/ }),
    ).resolves.toBeTruthy();
  });

  it.each([
    ["other", "ctrlKey", "metaKey", "Control+Z"],
    ["apple", "metaKey", "ctrlKey", "Meta+Z"],
  ] as const)(
    "advertises and runs the same undo keys on the %s platform",
    async (platform, modifier, otherModifier, keys) => {
      setPlatform(platform);
      const editor = await mountStudioWithEditor();
      const undo = screen.getByRole("button", { name: "Undo" });
      await waitFor(() =>
        expect(undo.getAttribute("aria-keyshortcuts")).toBe(keys),
      );
      expect(press({ key: "z", [otherModifier]: true }).defaultPrevented).toBe(
        false,
      );
      expect(editor.undo).not.toHaveBeenCalled();
      expect(press({ key: "z", [modifier]: true }).defaultPrevented).toBe(true);
      expect(editor.undo).toHaveBeenCalledOnce();
    },
  );

  it("keeps PDF choices after a failed save recheck, withdraws on refusal and holds Save until a new read succeeds", async () => {
    const failed = () => new Response(null, { status: 500 });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          templates: [savedTemplateRow("receipt")],
        }),
      )
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          templates: [
            { ...savedTemplateRow("stored"), name: "Untitled document" },
          ],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }));

    vi.stubGlobal("fetch", fetchMock);
    await mountStudioWithEditor();
    const open = screen.getByRole("button", { name: "Open template" });
    fireEvent.click(open);
    await screen.findByText("Receipt template");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const save = await screen.findByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(
      await screen.findByRole("button", { name: "Save template" }),
    );
    await screen.findByRole("button", { name: "Reload PDF templates" });
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.click(open);
    await screen.findByText(/may be out of date/);
    expect(
      screen.getByRole("button", { name: /Receipt template/ }),
    ).toBeTruthy();
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText(/Templates couldn’t be loaded/);
    expect(screen.queryByText("Receipt template")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(/Templates couldn’t be loaded/);
    expect(screen.queryByText("Receipt template")).toBeNull();
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: /Untitled document/ });
    expect(screen.queryByText(/may be out of date/)).toBeNull();
    expect(save.hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await screen.findByRole("button", { name: "Open it" });
    fireEvent.click(open);
    await screen.findByText(/Templates couldn’t be loaded/);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: "Open it" })).toBeNull();
    expect(screen.queryByText(/A stored template matches/)).toBeNull();
    fireEvent.click(save);
    await screen.findByRole("button", { name: "Save another anyway" });
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method !== "GET"),
    ).toHaveLength(1);
  });

  it("distinguishes an initial PDF failure from a failed refresh of an empty list on reopen", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockResolvedValueOnce(Response.json({ success: true, templates: [] }))
        .mockResolvedValueOnce(
          Response.json({ success: true, templates: "unreadable" }),
        ),
    );
    await mountStudioWithEditor();
    const open = screen.getByRole("button", { name: "Open template" });
    fireEvent.click(open);
    await screen.findByText(/Templates couldn’t be loaded/);
    expect(screen.queryByText("No saved PDF templates yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No saved PDF templates yet.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(open);
    await screen.findByText(/may be out of date/);
    expect(screen.getByText("No saved PDF templates yet.")).toBeTruthy();
  });

  it("shows picker retry on a failed read and can recover", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({ ok: false, json: async () => ({}) })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ success: true, templates: [] }),
        }),
    );
    const { result } = renderHook(() => studio.usePDFStudioController());
    await act(() => result.current.handleOpenTemplatePicker());
    expect(result.current.templateLoadFailed).toBe(true);
    await act(() => result.current.handleOpenTemplatePicker());
    expect(result.current.templateLoadFailed).toBe(false);
  });

  it.each([
    ["access is refused", () => new Response(null, { status: 403 })],
    [
      "the template is archived",
      () => Response.json({ success: true, templates: [] }),
    ],
  ] as const)(
    "keeps the dirty document when %s before Discard is confirmed",
    async (_reason, answer) => {
      await confirmSelectionAfterRefresh(answer());
      expect(documentEditor.loadDesign).toHaveBeenCalledOnce();
      expect(screen.getByText("Untitled document")).toBeTruthy();
      expect(screen.getByText("Unsaved changes")).toBeTruthy();
    },
  );

  it("opens the refreshed design when Discard is confirmed for a still available PDF", async () => {
    const revised = {
      ...savedTemplateRow("receipt"),
      name: "Revised receipt",
      design: { body: { rows: [], values: { contentWidth: "740px" } } },
    };

    await confirmSelectionAfterRefresh(
      Response.json({ success: true, templates: [revised] }),
    );
    expect(documentEditor.loadDesign).toHaveBeenLastCalledWith(revised.design);
    expect(screen.getByText("Revised receipt")).toBeTruthy();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  it("shares a pending PDF refresh on reopen so a later outage cannot hide a refusal", async () => {
    const fetchMock = await openReceiptTemplate("HTML");
    const refusal = Promise.withResolvers<Response>();
    const outage = Promise.withResolvers<Response>();
    fetchMock
      .mockReturnValueOnce(refusal.promise)
      .mockReturnValueOnce(outage.promise);

    const open = await screen.findByRole("button", { name: "Open template" });
    fireEvent.click(open);
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(open);
    await screen.findByRole("button", { name: /Receipt template/ });
    await act(async () => {
      refusal.resolve(new Response(null, { status: 403 }));
      await refusal.promise;
    });
    await act(async () => {
      outage.resolve(new Response(null, { status: 500 }));
      await outage.promise;
    });
    expect(
      screen.queryByRole("button", { name: /Receipt template/ }),
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(/Templates couldn’t be loaded/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(
      screen.queryByRole("button", { name: /Receipt template/ }),
    ).toBeNull();
  });

  it.each(["confirmed", "unknown"] as const)(
    "withdraws other PDFs on a late refusal followed by an outage (save outcome %s)",
    async (outcome) => {
      const { beforeSave, afterSave, open, save, fetchMock } =
        await saveDuringTemplateRefresh(outcome);

      await answerTemplateRead(beforeSave, new Response(null, { status: 403 }));
      fireEvent.click(open);
      await screen.findByRole("dialog", { name: "Open PDF template" });
      expect(
        screen.queryByRole("button", { name: /Other document/ }),
      ).toBeNull();
      await answerTemplateRead(afterSave, new Response(null, { status: 500 }));
      expect(
        screen.queryByRole("button", { name: /Other document/ }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Receipt template/ }),
      ).toBeNull();
      expect(save.hasAttribute("disabled")).toBe(outcome === "unknown");
      fetchMock.mockResolvedValueOnce(
        Response.json({ success: true, templates: [] }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText("No saved PDF templates yet.");
      expect(save.hasAttribute("disabled")).toBe(false);
    },
  );

  it("keeps a newer authorized PDF list when the pre-save refusal arrives last", async () => {
    const { beforeSave, afterSave, open, save } =
      await saveDuringTemplateRefresh("unknown");

    fireEvent.click(open);
    await answerTemplateRead(
      afterSave,
      Response.json({
        success: true,
        templates: [{ ...savedTemplateRow("new"), name: "Fresh document" }],
      }),
    );
    await answerTemplateRead(beforeSave, new Response(null, { status: 403 }));
    expect(screen.getByRole("button", { name: /Fresh document/ })).toBeTruthy();
    expect(save.hasAttribute("disabled")).toBe(false);
  });

  it("holds an uncertain PDF save through a successful pre-save read", async () => {
    const { beforeSave, afterSave, open, save } =
      await saveDuringTemplateRefresh("unknown");

    fireEvent.click(open);
    await answerTemplateRead(
      beforeSave,
      Response.json({ success: true, templates: [] }),
    );
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /Other document/ })).toBeTruthy();
    await answerTemplateRead(
      afterSave,
      Response.json({ success: true, templates: [] }),
    );
    expect(screen.getByText("No saved PDF templates yet.")).toBeTruthy();
    expect(save.hasAttribute("disabled")).toBe(false);
  });

  it("ignores a late PDF list from an earlier open after the post-save read refused access", async () => {
    const earlier = Promise.withResolvers<Response>();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));

    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => studio.usePDFStudioController());
    let pending: Promise<void> | undefined;
    act(() => {
      result.current.editorRef.current = editorHandle();
      pending = result.current.handleOpenTemplatePicker();
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    act(() => result.current.setShowTemplatePicker(false));
    await act(() => result.current.handleConfirmSave());
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "POST",
      "GET",
    ]);
    expect(result.current.templateLoadFailed).toBe(true);
    await act(async () => {
      earlier.resolve(
        Response.json({ success: true, templates: [savedTemplateRow("old")] }),
      );
      await pending;
    });
    expect(result.current.templates).toEqual([]);
    expect(result.current.templateLoadFailed).toBe(true);
    expect(result.current.isWriteHeld).toBe(true);
  });

  it.each(["pending", "failed"])(
    "reopens the confirmed design after New while the PDF refresh is %s",
    async (refresh) => {
      const fetchMock = await openReceiptTemplate("HTML");
      const beforeSave = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(beforeSave.promise);
      const open = await screen.findByRole("button", { name: "Open template" });
      fireEvent.click(open);
      fireEvent.click(await screen.findByRole("button", { name: "Close" }));
      const saved = { body: { rows: [], values: { contentWidth: "640px" } } };
      updateDesign(saved);
      documentEditor.exportHtml.mockImplementationOnce((receive) =>
        receive({ design: saved, html: "<p>Revised receipt</p>" }),
      );
      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          template: { ...savedTemplateRow("tmpl_receipt"), design: saved },
        }),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Save" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Update template" }),
      );
      await waitFor(() =>
        expect(screen.queryByText("Unsaved changes")).toBeNull(),
      );
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/pdf-templates/tmpl_receipt",
        expect.objectContaining({ method: "PUT" }),
      );
      await act(async () => {
        beforeSave.resolve(
          Response.json({
            success: true,
            templates: [savedTemplateRow("tmpl_receipt")],
          }),
        );
        await beforeSave.promise;
      });
      fireEvent.click(
        screen.getByRole("button", { name: "More PDF template actions" }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "New template" }),
      );
      await screen.findByText("Untitled document");
      const next = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(next.promise);
      fireEvent.click(open);

      if (refresh === "failed") {
        next.resolve(new Response(null, { status: 500 }));
        await screen.findByText(/may be out of date/);
      }

      fireEvent.click(
        await screen.findByRole("button", { name: /Receipt template/ }),
      );
      expect(documentEditor.loadDesign).toHaveBeenLastCalledWith(saved);
    },
  );

  it("never offers an archived PDF template when the next refresh fails", async () => {
    const fetchMock = await openReceiptTemplate("HTML");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fireEvent.click(
      await screen.findByRole("button", { name: "More PDF template actions" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Archive template" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Archive template" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Receipt template")).toBeNull(),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Open template" }),
    );
    await screen.findByText(/may be out of date/);
    expect(
      screen.queryByRole("button", { name: /Receipt template/ }),
    ).toBeNull();
  });

  it("rereads the PDF library instead of showing empty when archiving finishes during the first picker load", async () => {
    const deleteReply = Promise.withResolvers<Response>();
    const staleList = Promise.withResolvers<Response>();
    const freshList = Promise.withResolvers<Response>();
    let listCalls = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (method === "POST" && url === "/api/pdf-templates") {
        return Response.json({
          success: true,
          template: savedTemplateRow("tmpl_saved"),
        });
      }

      if (method === "DELETE" && url === "/api/pdf-templates/tmpl_saved") {
        return await deleteReply.promise;
      }

      if (method === "GET" && url === "/api/pdf-templates") {
        listCalls += 1;

        return listCalls === 1
          ? await staleList.promise
          : await freshList.promise;
      }

      throw new Error(`Unexpected fetch ${method} ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);
    await mountStudioWithEditor();
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Save template" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(true),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "More PDF template actions" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Archive template" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Archive template" }),
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE"),
      ).toBe(true),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Open template" }),
    );
    await screen.findByRole("dialog", { name: "Open PDF template" });
    await waitFor(() => expect(listCalls).toBe(1));

    await act(async () => {
      deleteReply.resolve(new Response(null, { status: 204 }));
      await deleteReply.promise;
    });

    expect(screen.queryByText("No saved PDF templates yet.")).toBeNull();

    await act(async () => {
      staleList.resolve(
        Response.json({
          success: true,
          templates: [
            savedTemplateRow("tmpl_saved"),
            { ...savedTemplateRow("tmpl_other"), name: "Annual report" },
          ],
        }),
      );
      await staleList.promise;
    });

    await waitFor(() => expect(listCalls).toBe(2));

    await act(async () => {
      freshList.resolve(
        Response.json({
          success: true,
          templates: [
            { ...savedTemplateRow("tmpl_other"), name: "Annual report" },
          ],
        }),
      );
      await freshList.promise;
    });

    await expect(
      screen.findByRole("button", { name: /Annual report/ }),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Receipt template/ }),
    ).toBeNull();
  });

  it.each(["replacement-first", "stale-first"] as const)(
    "follows a write-triggered PDF replacement read through an unconfirmed-save recheck (%s)",
    async (order) => {
      const recheckRead = Promise.withResolvers<Response>();
      const replacementRead = Promise.withResolvers<Response>();
      let postCalls = 0;
      let listCalls = 0;

      const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = (init?.method ?? "GET").toUpperCase();

        if (method === "POST" && url === "/api/pdf-templates") {
          postCalls += 1;

          if (postCalls === 1) {
            return new Response(null, { status: 500 });
          }

          return Response.json({
            success: true,
            template: {
              ...savedTemplateRow("tmpl_second"),
              name: "Second document",
            },
          });
        }

        if (method === "GET" && url === "/api/pdf-templates") {
          listCalls += 1;

          return listCalls === 1
            ? await recheckRead.promise
            : await replacementRead.promise;
        }

        throw new Error(`Unexpected fetch ${method} ${url}`);
      });

      vi.stubGlobal("fetch", fetchMock);
      await mountStudioWithEditor();

      fireEvent.click(await screen.findByRole("button", { name: "Save" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Save template" }),
      );
      await waitFor(() => expect(listCalls).toBe(1));

      fireEvent.click(
        screen.getByRole("button", { name: "More PDF template actions" }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "New template" }),
      );

      fireEvent.click(await screen.findByRole("button", { name: "Save" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Save template" }),
      );
      await waitFor(() => expect(listCalls).toBe(2));

      const answer = () =>
        Response.json({
          success: true,
          templates: [
            { ...savedTemplateRow("tmpl_first"), name: "Untitled document" },
            { ...savedTemplateRow("tmpl_second"), name: "Second document" },
          ],
        });

      if (order === "replacement-first") {
        await act(async () => {
          replacementRead.resolve(answer());
          await replacementRead.promise;
        });
        await act(async () => {
          recheckRead.resolve(Response.json({ success: true, templates: [] }));
          await recheckRead.promise;
        });
      } else {
        await act(async () => {
          recheckRead.resolve(Response.json({ success: true, templates: [] }));
          await recheckRead.promise;
        });
        await act(async () => {
          replacementRead.resolve(answer());
          await replacementRead.promise;
        });
      }

      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Reload PDF templates" }),
        ).toBeNull(),
      );
      expect(screen.queryByText(/couldn’t reload/i)).toBeNull();
    },
  );

  it("keeps failed reads distinct from empty lists in the picker", () => {
    const retry = vi.fn<() => void>();
    render(
      <studio.PDFTemplatePickerDialog
        open
        onOpenChange={vi.fn<() => void>()}
        templates={[]}
        isLoading={false}
        loadFailed
        onRetry={retry}
        onSelect={vi.fn<() => void>()}
      />,
    );
    expect(screen.queryByText("No saved PDF templates yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("announces JSON downloaded for native templates and HTML downloaded for Unlayer templates", () => {
    const toastSuccess = vi.spyOn(toast, "success");

    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:pdf-studio-download");

    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockReturnValue(undefined);

    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockReturnValue(undefined);

    try {
      const { result } = renderHook(() => studio.usePDFStudioController());

      act(() => result.current.handleDownloadHtml());
      expect(toastSuccess).toHaveBeenLastCalledWith("HTML downloaded");

      act(() => result.current.handleNewNativeTemplate());
      act(() => result.current.handleDownloadHtml());
      expect(toastSuccess).toHaveBeenLastCalledWith("JSON downloaded");
    } finally {
      toastSuccess.mockRestore();
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    }
  });
});
