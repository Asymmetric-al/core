// @vitest-environment jsdom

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
import { z } from "zod";

import { READ_FAILED_TOO } from "../../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
  process.env.SKIP_ENV_VALIDATION ??= "1";
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Mounting the studio would load Unlayer's hosted editor while these cases replay unreadable save and archive responses offline.
vi.mock(
  "../../../../../../packages/ui/node_modules/react-email-editor/dist/index.mjs",
  () => ({
    default: () => <iframe title="Offline document editor" sandbox="" />,
  }),
);

type StudioModule =
  typeof import("../../../../../../apps/admin/app/(app)/pdf/page-client");

let studio: StudioModule;

beforeAll(async () => {
  studio =
    await import("../../../../../../apps/admin/app/(app)/pdf/page-client");
}, 60_000);

let beforeStudio: number;

beforeEach(() => {
  beforeStudio = toast.getHistory().length;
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

function templateRow(
  fields: {
    id?: string;
    name?: string;
    category?: string;
    status?: string;
  } = {},
) {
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

function answering(...answers: (Response | Error)[]) {
  const fetchMock = vi.fn<typeof fetch>();

  for (const answer of answers) {
    if (answer instanceof Error) {
      fetchMock.mockRejectedValueOnce(answer);
    } else {
      fetchMock.mockResolvedValueOnce(answer);
    }
  }

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

function mountController(
  engine: "unlayer" | "asym_pdf_document_builder" = "unlayer",
) {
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

  if (engine === "asym_pdf_document_builder") {
    act(() => hook.result.current.handleNewNativeTemplate());
  }

  return hook;
}

const readFailed = () =>
  Response.json({ error: "Unavailable" }, { status: 503 });

function savedBody(init?: RequestInit) {
  return z
    .object({
      id: z.uuid(),
      design: z.object({ id: z.string().optional() }),
    })
    .parse(JSON.parse(z.string().parse(init?.body)));
}

describe.each(["unlayer", "asym_pdf_document_builder"] as const)(
  "%s first save",
  (engine) => {
    const stored = (id: string) => ({
      ...templateRow({ id, name: "Untitled document", category: "custom" }),
      engine,
    });

    const success = (id: string) =>
      Response.json({ success: true, template: stored(id) });

    it("accepts one confirmation, keeps later edits and saves them by PUT", async () => {
      const pending = Promise.withResolvers<Response>();
      const fetchMock = answering().mockReturnValueOnce(pending.promise);
      const { result } = mountController(engine);

      const saves: Promise<void>[] = [];
      act(() => {
        saves.push(
          result.current.handleConfirmSave(),
          result.current.handleConfirmSave(),
        );
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      const { id } = savedBody(fetchMock.mock.calls[0]?.[1]);

      const edited =
        engine === "asym_pdf_document_builder"
          ? result.current.nativeTemplateText.replace(
              '"keywords": []',
              '"keywords": ["Revised"]',
            )
          : result.current.nativeTemplateText;

      act(() => {
        if (engine === "asym_pdf_document_builder") {
          result.current.handleNativeTemplateTextChange(edited);
        } else {
          result.current.handleDesignUpdate({ body: { rows: [], values: {} } });
        }
      });
      await act(async () => {
        pending.resolve(success(id));
        await Promise.all(saves);
      });
      expect(result.current.nativeTemplateText).toBe(edited);
      expect(result.current.hasUnsavedChanges).toBe(true);
      fetchMock.mockResolvedValueOnce(success(id));
      await act(() => result.current.handleConfirmSave());
      expect(fetchMock).toHaveBeenLastCalledWith(
        `/api/pdf-templates/${id}`,
        expect.objectContaining({ method: "PUT" }),
      );
      expect(result.current.hasUnsavedChanges).toBe(false);
    });

    it("finds a late commit by ID after a refused retry without claiming the retry succeeded", async () => {
      const fetchMock = answering(
        new Response('{"template":', { status: 201 }),
        Response.json({ success: true, templates: [] }),
        Response.json({ error: "PDF template storage error" }, { status: 400 }),
      );

      const { result } = mountController(engine);
      await act(() => result.current.handleConfirmSave());
      await waitFor(() =>
        expect(result.current.draftMatch).toEqual({ template: null }),
      );
      const { id } = savedBody(fetchMock.mock.calls[0]?.[1]);
      const sameName = stored(crypto.randomUUID());
      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          templates: [sameName, stored(id)],
        }),
      );
      await act(() => result.current.handleConfirmSave());
      await waitFor(() =>
        expect(result.current.draftMatch?.template?.id).toBe(id),
      );
      expect(result.current.metadata.id).toBeNull();
      expect(savedBody(fetchMock.mock.calls[2]?.[1]).id).toBe(id);
      expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
        "POST",
        "GET",
        "POST",
        "GET",
      ]);
      expect(toast.getHistory().slice(beforeStudio)).not.toContainEqual(
        expect.objectContaining({ type: "success" }),
      );
    });

    it("uses a fresh ID for Save another anyway and retains it after a lost answer", async () => {
      const fetchMock = answering(new TypeError("Failed to fetch"));
      const { result } = mountController(engine);
      fetchMock.mockImplementationOnce(async () => {
        const { id } = savedBody(fetchMock.mock.calls[0]?.[1]);

        return Response.json({
          success: true,
          templates: [stored(id)],
        });
      });
      await act(() => result.current.handleConfirmSave());
      const original = savedBody(fetchMock.mock.calls[0]?.[1]);
      await waitFor(() =>
        expect(result.current.draftMatch?.template?.id).toBe(original.id),
      );
      fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      fetchMock.mockResolvedValueOnce(
        Response.json({ success: true, templates: [] }),
      );
      await act(() => result.current.handleConfirmSave());
      const another = savedBody(fetchMock.mock.calls[2]?.[1]);
      expect(another.id).not.toBe(original.id);
      expect(another.design.id).toBe(
        engine === "asym_pdf_document_builder" ? another.id : undefined,
      );
      await waitFor(() =>
        expect(result.current.draftMatch).toEqual({ template: null }),
      );
      fetchMock.mockResolvedValueOnce(success(another.id));
      await act(() => result.current.handleConfirmSave());
      expect(savedBody(fetchMock.mock.calls[4]?.[1]).id).toBe(another.id);
    });
  },
);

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
      expect(toast.getHistory().slice(beforeStudio)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Template may have been saved",
          description: UNKNOWN_SAVE,
        }),
      );
      expect(toast.getHistory().slice(beforeStudio)).not.toContainEqual(
        expect.objectContaining({ type: "success" }),
      );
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

  it("keeps the unknown save held when the studio is mounted again, and the new mount reads the templates at once", async () => {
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

    expect(second.result.current.heldWrite).toBeDefined();
    await waitFor(() =>
      expect(second.result.current.heldWrite).toBeUndefined(),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("holds only the template whose save is unknown: another template can still be saved and archived while the read fails (note 8)", async () => {
    const first = "6f7a1c2e-0000-4000-8000-00000000000a";
    const second = "6f7a1c2e-0000-4000-8000-00000000000b";

    const fetchMock = answering(
      Response.json({ error: "Internal server error" }, { status: 500 }),
      readFailed(),
      Response.json({ success: true, template: templateRow({ id: second }) }),
      new Response(null, { status: 204 }),
    );

    const { result } = mountController();
    act(() =>
      result.current.setMetadata((previous) => ({ ...previous, id: first })),
    );
    await act(() => result.current.handleConfirmSave());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(result.current.isWriteHeld).toBe(true);

    act(() =>
      result.current.setMetadata((previous) => ({ ...previous, id: second })),
    );
    expect(result.current.isWriteHeld).toBe(false);
    await act(() => result.current.handleConfirmSave());
    await act(() => result.current.handleDelete());
    expect(
      fetchMock.mock.calls.slice(2).map(([url, init]) => [url, init?.method]),
    ).toEqual([
      [`/api/pdf-templates/${second}`, "PUT"],
      [`/api/pdf-templates/${second}`, "DELETE"],
    ]);
    expect(result.current.heldWrite).toBeDefined();
  });

  it("holds only the template whose archive is unknown: another template can still be archived (note 8)", async () => {
    const first = "6f7a1c2e-0000-4000-8000-00000000000a";
    const second = "6f7a1c2e-0000-4000-8000-00000000000b";

    const fetchMock = answering(
      Response.json({ error: "Internal server error" }, { status: 500 }),
      readFailed(),
      new Response(null, { status: 204 }),
    );

    const { result } = mountController();
    act(() =>
      result.current.setMetadata((previous) => ({ ...previous, id: first })),
    );
    await act(() => result.current.handleDelete());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    act(() =>
      result.current.setMetadata((previous) => ({ ...previous, id: second })),
    );
    expect(result.current.isWriteHeld).toBe(false);
    await act(() => result.current.handleDelete());
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/pdf-templates/${second}`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("after an unknown first save, keeps the stored template the read found for that draft (note 9)", async () => {
    const stored = templateRow({
      id: "6f7a1c2e-0000-4000-8000-00000000000c",
      name: "Untitled document",
      category: "custom",
    });

    answering(
      Response.json({ error: "Internal server error" }, { status: 500 }),
      Response.json({ success: true, templates: [templateRow(), stored] }),
    );
    const { result } = mountController();
    await act(() => result.current.handleConfirmSave());
    await waitFor(() => expect(result.current.isWriteHeld).toBe(false));

    const matchingTemplate: unknown = expect.objectContaining({
      id: stored.id,
    });

    expect(result.current.draftMatch).toEqual({
      template: matchingTemplate,
    });
  });

  it("after an unknown first save whose read finds no stored match, says so for that draft (note 9)", async () => {
    answering(
      Response.json({ error: "Internal server error" }, { status: 500 }),
      Response.json({ success: true, templates: [templateRow()] }),
    );
    const { result } = mountController();
    await act(() => result.current.handleConfirmSave());
    await waitFor(() => expect(result.current.isWriteHeld).toBe(false));
    expect(result.current.draftMatch).toEqual({ template: null });
  });

  it("offers Save another anyway, never a plain Save, when the read found the draft stored (note 9)", () => {
    render(
      <studio.PDFSaveDialogSection
        open
        onOpenChange={() => undefined}
        metadata={{
          id: null,
          name: "Untitled document",
          description: "",
          category: "custom",
          pageSize: "Letter",
          orientation: "portrait",
          engine: "unlayer",
        }}
        setMetadata={() => undefined}
        isSaving={false}
        saveAnother
        onConfirmSave={() => undefined}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Save another anyway" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /save template/i })).toBeNull();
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

      await expect(screen.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(message)).toBeTruthy();

      fetchMock.mockResolvedValueOnce(
        Response.json({ success: true, templates: [templateRow()] }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Read again" }));

      await waitFor(() => expect(screen.queryByText(title)).toBeNull());
      expect(screen.queryByText(READ_FAILED_TOO)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      await screen.findByTitle("Offline document editor");
      expect(
        document.querySelector('script[src*="editor.unlayer.com"]'),
      ).toBeNull();
    },
  );

  it("keeps a refused save a failure in the route's words, with Save still available", async () => {
    const fetchMock = answering(
      Response.json({ error: "Template name is required" }, { status: 400 }),
      Response.json({ error: "Template name is required" }, { status: 400 }),
    );

    const { result } = mountController();
    await act(() => result.current.handleConfirmSave());
    expect(toast.getHistory().slice(beforeStudio)).toContainEqual(
      expect.objectContaining({
        type: "error",
        title: "Save failed",
        description: "Template name is required",
      }),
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
      expect(toast.getHistory().slice(beforeStudio)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Template may have been archived",
          description: UNKNOWN_ARCHIVE,
        }),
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
    expect(toast.getHistory().slice(beforeStudio)).not.toContainEqual(
      expect.objectContaining({ type: "error" }),
    );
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

  it("keeps the last native preview and shows a later refusal in the route's words", async () => {
    answering(
      Response.json({
        success: true,
        preflight: { diagnostics: [] },
        preview: { diagnostics: [], snapshots: { html: "<p>Receipt</p>" } },
      }),
      Response.json(
        { error: "Template content is not valid" },
        { status: 400 },
      ),
    );
    const { result } = mountController();
    act(() => result.current.handleNewNativeTemplate());
    await act(() => result.current.handlePreview("desktop"));
    expect(result.current.nativePreview).toEqual({
      diagnostics: [],
      error: null,
      html: "<p>Receipt</p>",
      status: "success",
    });
    await act(() => result.current.handlePreview("desktop"));
    expect(result.current.nativePreview).toEqual({
      diagnostics: [],
      error: "Template content is not valid",
      html: "<p>Receipt</p>",
      status: "error",
    });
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
      expect(toast.getHistory().slice(beforeStudio)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Test render couldn’t be read",
          description:
            "The render may have finished, but its answer couldn’t be read. No file was saved or downloaded.",
        }),
      );
      expect(toast.getHistory().slice(beforeStudio)).not.toContainEqual(
        expect.objectContaining({ type: "success" }),
      );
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
    expect(toast.getHistory().slice(beforeStudio)).toContainEqual(
      expect.objectContaining({
        type: "error",
        title: "Test render unavailable",
        description: "Template content is not valid",
      }),
    );
  });
});
