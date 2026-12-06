/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { READ_FAILED_TOO } from "../../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
  process.env.SKIP_ENV_VALIDATION ??= "1";
});
vi.mock("@asym/ui/components/studio/legacy/UnlayerDocumentEditor", () => ({
  LegacyUnlayerDocumentEditor: () => null,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

type StudioModule =
  typeof import("../../../../../../apps/admin/app/(app)/pdf/page-client");
let studio: StudioModule;
beforeAll(async () => {
  studio =
    await import("../../../../../../apps/admin/app/(app)/pdf/page-client");
}, 60_000);
beforeEach(() => {
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});
afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

const UNKNOWN_SAVE =
  "The template may have been saved, but its answer couldn’t be read. The saved templates are being read again: check them before you save again.";
const UNKNOWN_ARCHIVE =
  "The template may have been archived, but its answer couldn’t be read. The saved templates are being read again: check them before you try again.";

function templateRow(fields: Record<string, unknown> = {}) {
  return {
    id: "6f7a1c2e-0000-4000-8000-000000000001",
    tenant_id: "00000000-0000-0000-0000-000000000001",
    name: "Receipt template",
    description: null,
    thumbnail: null,
    design: { body: { rows: [] } },
    html: "<p>Receipt</p>",
    category: "donation_receipt",
    page_size: "Letter",
    orientation: "portrait",
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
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
    created_at: "2026-12-06T00:00:00.000Z",
    updated_at: "2026-12-06T00:00:00.000Z",
    ...fields,
  };
}

function answering(...answers: Array<Response | Error>) {
  const fetchMock = vi.fn();
  for (const answer of answers) {
    if (answer instanceof Error) fetchMock.mockRejectedValueOnce(answer);
    else fetchMock.mockResolvedValueOnce(answer);
  }
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function mountController() {
  const hook = renderHook(() => studio.usePDFStudioController());
  Object.assign(hook.result.current.editorRef, {
    current: {
      exportHtml: vi.fn(async () => ({
        design: { body: { rows: [] } },
        html: "<p>Receipt</p>",
      })),
      loadDesign: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      showPreview: vi.fn(),
    },
  });
  return hook;
}

const readFailed = () =>
  Response.json({ error: "Unavailable" }, { status: 503 });

describe("The PDF studio reads each answer through its route's schema, and an unknown write holds Save and Archive (rule A)", () => {
  it("says saved templates of the wrong shape couldn't be read", async () => {
    answering(Response.json({ success: true, templates: "none" }));
    const { result } = mountController();
    await act(() => result.current.handleOpenTemplatePicker());
    expect(result.current.templateLoadFailed).toBe(true);
    expect(result.current.templates).toEqual([]);
  });

  it("keeps a template whose status the studio does not know, with its status unavailable", async () => {
    answering(
      Response.json({
        success: true,
        templates: [templateRow({ status: "retired" })],
      }),
    );
    const { result } = mountController();
    await act(() => result.current.handleOpenTemplatePicker());
    expect(result.current.templateLoadFailed).toBe(false);
    expect(result.current.templates).toHaveLength(1);
    expect(result.current.templates[0]?.status).toBeNull();
  });

  it.each([
    [
      "its answer is not the saved template",
      () => Response.json({ success: true, template: { id: 5 } }),
    ],
    [
      "the route fails with a 5xx",
      () => Response.json({ error: "Internal server error" }, { status: 500 }),
    ],
    ["the request threw", () => new TypeError("Failed to fetch")],
  ])(
    "says a save may have been made when %s, and holds Save until the templates are read",
    async (_case, answer) => {
      const fetchMock = answering(answer(), readFailed());
      const { result } = mountController();
      await act(() => result.current.handleConfirmSave());
      expect(toast.error).toHaveBeenCalledWith(
        "Template may have been saved",
        expect.objectContaining({ description: UNKNOWN_SAVE }),
      );
      expect(toast.success).not.toHaveBeenCalled();
      expect(result.current.metadata.id).toBeNull();
      expect(result.current.isWriteHeld).toBe(true);
      await act(() => result.current.handleConfirmSave());
      expect(fetchMock).toHaveBeenCalledTimes(2);

      fetchMock.mockResolvedValueOnce(
        Response.json({ success: true, templates: [templateRow()] }),
      );
      await act(() => result.current.handleOpenTemplatePicker());
      expect(result.current.isWriteHeld).toBe(false);
    },
  );

  it("keeps Save held when the studio is mounted again after an unknown save, and the new mount reads the templates at once", async () => {
    const fetchMock = answering(
      Response.json({ error: "Internal server error" }, { status: 500 }),
      readFailed(),
    );
    const first = mountController();
    await act(() => first.result.current.handleConfirmSave());
    expect(first.result.current.isWriteHeld).toBe(true);
    first.unmount();

    fetchMock.mockResolvedValueOnce(
      Response.json({ success: true, templates: [templateRow()] }),
    );
    const second = mountController();

    expect(second.result.current.isWriteHeld).toBe(true);
    await waitFor(() => expect(second.result.current.isWriteHeld).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      "save",
      "Template may have been saved",
      UNKNOWN_SAVE,
      async (controller: ReturnType<typeof mountController>) => {
        await act(() => controller.result.current.handleConfirmSave());
      },
    ],
    [
      "archive",
      "Template may have been archived",
      UNKNOWN_ARCHIVE,
      async (controller: ReturnType<typeof mountController>) => {
        act(() =>
          controller.result.current.setMetadata((previous) => ({
            ...previous,
            id: "6f7a1c2e-0000-4000-8000-000000000001",
          })),
        );
        await act(() => controller.result.current.handleDelete());
      },
    ],
  ])(
    "says on the page that an unknown %s is still not confirmed while the templates cannot be read, and Read again releases it",
    async (_thing, title, message, write) => {
      const fetchMock = answering(
        Response.json({ error: "Internal server error" }, { status: 500 }),
        readFailed(),
      );
      const controller = mountController();
      await write(controller);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      controller.unmount();

      fetchMock.mockResolvedValueOnce(readFailed());
      render(<studio.default />);

      expect(await screen.findByText(READ_FAILED_TOO)).toBeTruthy();
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(message)).toBeTruthy();

      fetchMock.mockResolvedValueOnce(
        Response.json({ success: true, templates: [templateRow()] }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Read again" }));

      await waitFor(() => expect(screen.queryByText(title)).toBeNull());
      expect(screen.queryByText(READ_FAILED_TOO)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(4);
    },
  );

  it("keeps a refused save a failure in the route's words, with Save still available", async () => {
    const fetchMock = answering(
      Response.json({ error: "Template name is required" }, { status: 400 }),
      Response.json({ error: "Template name is required" }, { status: 400 }),
    );
    const { result } = mountController();
    await act(() => result.current.handleConfirmSave());
    expect(toast.error).toHaveBeenCalledWith(
      "Save failed",
      expect.objectContaining({ description: "Template name is required" }),
    );
    expect(result.current.isWriteHeld).toBe(false);
    await act(() => result.current.handleConfirmSave());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "the route fails with a 5xx",
      () => Response.json({ error: "Internal server error" }, { status: 500 }),
    ],
    [
      "a 200 answers with an HTML page",
      () =>
        new Response("<!doctype html><title>Sign in</title>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    ],
    [
      "a 200 answer is cut off",
      () =>
        new Response('{"archived":', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ],
    ["a 200 answers with nothing", () => new Response(null, { status: 200 })],
  ])(
    "says an archive may have been made when %s, keeps the template open and holds Archive",
    async (_case, answer) => {
      const fetchMock = answering(answer(), readFailed());
      const { result } = mountController();
      act(() =>
        result.current.setMetadata((previous) => ({
          ...previous,
          id: "6f7a1c2e-0000-4000-8000-000000000001",
        })),
      );
      await act(() => result.current.handleDelete());
      expect(toast.error).toHaveBeenCalledWith(
        "Template may have been archived",
        expect.objectContaining({ description: UNKNOWN_ARCHIVE }),
      );
      expect(result.current.metadata.id).toBe(
        "6f7a1c2e-0000-4000-8000-000000000001",
      );
      expect(result.current.isWriteHeld).toBe(true);
      await act(() => result.current.handleDelete());
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("archives on the route's empty 204 and closes the template", async () => {
    answering(
      new Response(null, { status: 204 }),
      Response.json({ success: true, templates: [] }),
    );
    const { result } = mountController();
    act(() =>
      result.current.setMetadata((previous) => ({
        ...previous,
        id: "6f7a1c2e-0000-4000-8000-000000000001",
      })),
    );
    await act(() => result.current.handleDelete());
    expect(toast.error).not.toHaveBeenCalled();
    expect(result.current.metadata.id).toBeNull();
    expect(result.current.isWriteHeld).toBe(false);
  });

  it("says the preview couldn't be read when its diagnostics are of the wrong shape", async () => {
    answering(
      Response.json({
        success: true,
        preflight: { diagnostics: "none" },
        preview: { diagnostics: [], snapshots: { html: "<p>Receipt</p>" } },
      }),
    );
    const { result } = mountController();
    act(() => result.current.handleNewNativeTemplate());
    await act(() => result.current.handlePreview("desktop"));
    expect(result.current.nativePreview.status).toBe("error");
    expect(result.current.nativePreview.error).toBe(
      "The preview couldn’t be read.",
    );
  });

  it("says the same of a diagnostic severity the studio does not know", async () => {
    answering(
      Response.json({
        success: true,
        preflight: {
          diagnostics: [
            { code: "x", severity: "fatal", message: "Broken", path: [] },
          ],
        },
        preview: { diagnostics: [], snapshots: { html: "<p>Receipt</p>" } },
      }),
    );
    const { result } = mountController();
    act(() => result.current.handleNewNativeTemplate());
    await act(() => result.current.handlePreview("desktop"));
    expect(result.current.nativePreview.status).toBe("error");
  });

  it.each([
    [
      "is of the wrong shape",
      () =>
        Response.json({
          success: true,
          render: { status: "success", errors: "none" },
        }),
    ],
    [
      "is not JSON",
      () =>
        new Response("<!doctype html><title>Gateway</title>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    ],
  ])(
    "says the test render's result couldn't be read when its 200 answer %s, never that it did not finish",
    async (_case, answer) => {
      answering(answer());
      const { result } = mountController();
      act(() => result.current.handleNewNativeTemplate());
      await act(() => result.current.handleExportPDF());
      expect(toast.error).toHaveBeenCalledWith(
        "Test render couldn’t be read",
        expect.objectContaining({
          description:
            "The render may have finished, but its answer couldn’t be read. No file was saved or downloaded.",
        }),
      );
      expect(toast.success).not.toHaveBeenCalled();
    },
  );

  it("keeps a refused test render in the route's words", async () => {
    answering(
      Response.json(
        { error: "Template content is not valid" },
        { status: 400 },
      ),
    );
    const { result } = mountController();
    act(() => result.current.handleNewNativeTemplate());
    await act(() => result.current.handleExportPDF());
    expect(toast.error).toHaveBeenCalledWith(
      "Test render unavailable",
      expect.objectContaining({
        description: "Template content is not valid",
      }),
    );
  });
});
