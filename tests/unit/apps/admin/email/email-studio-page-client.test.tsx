// @vitest-environment jsdom

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { getAdminSurfaceQueryKey } from "@asym/database/query-keys";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { setPlatform } from "../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import React from "react";
import { isObjectValue } from "../../../../../apps/admin/lib/value-guards";
import { isCallable } from "../../../../../packages/ui/lib/guards";
import { z } from "zod";
import type { EmailJsonObject } from "@asym/email/types";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  onTestFinished,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EmailStudioEditorProps } from "@asym/ui/components/studio/EmailStudioEditor";
import type { EmailStudioPreviewDialogProps } from "@asym/ui/components/studio/EmailStudioPreview";
import type { EmailStudioDesignDocument } from "@asym/email/email-builder-types";
import { EmailWorkspace } from "../../../../../apps/admin/app/(app)/email/page-client";
import { READ_FAILED_TOO } from "../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const editorHandle = vi.hoisted(() => {
  const appliedDesign: EmailStudioDesignDocument = {};

  const handle = {
    appliedDesign,
    canRedo: vi.fn(() => false),
    canUndo: vi.fn(() => false),
    exportDesign: vi.fn(async () => ({})),
    exportEmail: vi.fn(async () => ({
      builder: "react_email" as const,
      builderVersion: "1.5.3",
      design: handle.appliedDesign,
      html: "<p>Current editor</p>",
      text: "Current editor",
    })),
    focus: vi.fn(),
    getBuilderKind: vi.fn(() => "react_email" as const),
    insertMergeTag: vi.fn(),
    loadDesign: vi.fn((design: EmailStudioDesignDocument | string) => {
      if (!editorReadyControl.nestedReady) {
        return;
      }

      if (!isObjectValue(design)) {
        throw new TypeError("Expected an editor design object");
      }

      handle.appliedDesign = design;
    }),
    redo: vi.fn(),
    saveDesign: vi.fn(async () => ({})),
    undo: vi.fn(),
  };

  return handle;
});

const editorMount = vi.hoisted(() => ({ count: 0 }));

const editorReadyControl = vi.hoisted<{
  defer: boolean;
  nestedReady: boolean;
  fireReady: null | (() => void);
}>(() => ({
  defer: false,
  nestedReady: false,
  fireReady: null,
}));

let toastStart = 0;

function recentToasts() {
  return toast.getHistory().slice(toastStart);
}

function expectedToast(
  type: "success" | "error",
  title: string,
  description: string,
) {
  const generatedId: unknown = expect.any(Number);

  return { type, title, description, id: generatedId, dismissible: true };
}

function Preview({
  html,
  onOpenChange,
  open,
  preheader,
  subject,
}: EmailStudioPreviewDialogProps) {
  return open ? (
    <section aria-label="Email preview" role="dialog">
      <p>
        {subject} · {preheader}
      </p>
      <div>{html}</div>
      <button type="button" onClick={() => onOpenChange(false)}>
        Close preview
      </button>
    </section>
  ) : null;
}

function Editor({
  initialDesign,
  onReady,
  onDesignUpdate,
  templateId,
  ref,
}: EmailStudioEditorProps) {
  const currentDesign = React.useEffectEvent(() => initialDesign);
  React.useImperativeHandle(ref, () => editorHandle, []);
  React.useEffect(() => {
    const mountDesign = currentDesign();

    const applyInitialDesign = () => {
      if (isObjectValue(mountDesign)) {
        editorHandle.appliedDesign = mountDesign;
        editorHandle.loadDesign(mountDesign);
      }
    };

    editorMount.count += 1;

    const deferred = editorReadyControl.defer;

    if (deferred) {
      editorReadyControl.nestedReady = false;
      editorReadyControl.fireReady = () => {
        editorReadyControl.nestedReady = true;
        applyInitialDesign();
        onReady?.();
      };
    } else {
      editorReadyControl.nestedReady = true;
      applyInitialDesign();
      onReady?.();
    }

    return () => {
      if (deferred) {
        editorReadyControl.fireReady = null;
      }
    };
  }, [onReady]);

  return (
    <div data-testid="react-email-editor">
      React Email editor
      <span data-testid="editor-template-id">{templateId ?? "draft"}</span>
      <span data-testid="editor-design">
        {initialDesign === undefined
          ? "missing"
          : JSON.stringify(initialDesign)}
      </span>
      <button
        type="button"
        onClick={() => onDesignUpdate?.({ blocks: [{ id: "hero" }] })}
      >
        Simulate design update
      </button>
    </div>
  );
}

function EmailStudio() {
  return <EmailWorkspace Editor={Editor} Preview={Preview} />;
}

function templateRow(fields: {
  id?: string;
  name?: string;
  category?: string;
  builder?: string;
  builder_version?: string;
  default_preheader?: string;
  default_subject?: string;
  design_json?: EmailJsonObject;
  html_content?: string;
  text_content?: string;
  updated_at?: string;
  version?: number;
}) {
  return {
    id: "tmpl_1",
    tenant_id: "00000000-0000-0000-0000-000000000001",
    name: "Welcome",
    description: null,
    category: "campaign",
    builder: "react_email",
    builder_version: "1.5.3",
    design_json: {},
    html_content: null,
    html_exported_at: null,
    text_content: null,
    text_exported_at: null,
    editor_metadata: {},
    legacy_unlayer_project_id: null,
    default_subject: null,
    default_preheader: null,
    is_active: true,
    is_system: false,
    version: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by: null,
    ...fields,
  };
}

function savedAnswer(fields: { id: string; name: string }) {
  const template = templateRow(fields);

  return {
    success: true,
    template,
    version: {
      id: "version_1",
      template_id: template.id,
      tenant_id: template.tenant_id,
      version: template.version,
      builder: template.builder,
      builder_version: template.builder_version,
      design_json: template.design_json,
      html_content: template.html_content,
      text_content: template.text_content,
      subject: template.default_subject,
      preheader: template.default_preheader,
      editor_metadata: template.editor_metadata,
      created_at: template.created_at,
      created_by: null,
    },
  };
}

const legacyTemplatesResponse = {
  success: true,
  templates: [
    templateRow({
      builder: "unlayer",
      builder_version: "legacy",
      default_preheader: "Legacy preheader",
      default_subject: "Legacy subject",
      design_json: { legacy: true },
      html_content: "<p>Legacy body</p>",
      id: "legacy-template",
      name: "Legacy welcome",
      text_content: "Legacy body",
      updated_at: "2026-01-01T00:00:00.000Z",
      version: 3,
    }),
  ],
};

const reactWelcomeTemplate = templateRow({
  builder: "react_email",
  builder_version: "1.5.3",
  default_preheader: "Welcome preheader",
  default_subject: "Welcome subject",
  design_json: { body: { rows: [] } },
  html_content: "<p>welcome</p>",
  id: "react-welcome",
  name: "React welcome",
  text_content: "welcome",
  updated_at: "2026-02-01T00:00:00.000Z",
  version: 1,
});

function mixedTemplatesResponse() {
  return {
    success: true,
    templates: [...legacyTemplatesResponse.templates, reactWelcomeTemplate],
  };
}

function jsonOk<T>(body: T) {
  return {
    ok: true,
    json: async () => body,
  };
}

type StudioReply = {
  ok: boolean;
  status?: number;
  json: () => Promise<EmailJsonObject>;
};

function requestUrlOf(input: RequestInfo | URL) {
  return input instanceof Request ? input.url : String(input);
}

function submitRecipient(recipient: HTMLElement) {
  const form = recipient.closest("form");

  if (!form) {
    throw new Error("Recipient is outside the test send form");
  }

  fireEvent.submit(form);
}

function hasThenMethod(value: unknown) {
  return isObjectValue(value) && "then" in value && isCallable(value.then);
}

const unexpectedRequests: string[] = [];

function stubStudioFetch(
  overrides?: (
    url: string,
    method: string,
    init?: RequestInit,
  ) => EmailJsonObject | Promise<StudioReply> | null,
) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrlOf(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const override = overrides?.(url, method, init);

      if (override !== null && override !== undefined) {
        if (hasThenMethod(override)) {
          return await override;
        }

        return jsonOk(override);
      }

      if (method === "GET" && url === "/api/email/templates") {
        return jsonOk(legacyTemplatesResponse);
      }

      if (
        (method === "POST" && url === "/api/email/templates") ||
        (method === "PATCH" && /^\/api\/email\/templates\/[^/]+$/.test(url))
      ) {
        const body = z
          .object({ name: z.string().nullish() })
          .parse(JSON.parse(z.string().parse(init?.body ?? "{}")));

        const id = method === "PATCH" ? url.split("/").at(-1) : "tmpl_new";

        return jsonOk(
          savedAnswer({
            id: id ?? "tmpl_new",
            name: body.name ?? "Untitled email",
          }),
        );
      }

      if (method === "POST" && url === "/api/email/templates/test-send") {
        return jsonOk({ success: true, messageId: "msg_1", auditLogged: true });
      }

      unexpectedRequests.push(`${method} ${url}`);
      throw new Error(`Unexpected fetch ${method} ${url}`);
    },
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

/**
 * A real key press goes to the focused element, or the page when nothing has
 * focus. Returns whether the studio took the key from the browser.
 */
function pressKey(init: KeyboardEventInit) {
  return !fireEvent.keyDown(document.activeElement ?? document.body, init);
}

/** UI SDK wraps hints in left-to-right isolates so a right-to-left page never reorders them. */
const plain = (text: string | null | undefined) =>
  (text ?? "").replaceAll(/[⁦⁩]/g, "");

async function shownHint(name: string) {
  const trigger = () => screen.getByRole("button", { name });
  await waitFor(() => expect(trigger()).toHaveProperty("disabled", false));
  fireEvent.keyDown(document.body, { key: "Tab" });
  trigger().focus();

  const hints = await waitFor(() => {
    const shown = Array.from(document.querySelectorAll("kbd"), (kbd) =>
      plain(kbd.textContent),
    );

    expect(shown).toHaveLength(1);

    return shown;
  });

  trigger().blur();
  await waitFor(() => expect(document.querySelector("kbd")).toBeNull());

  return hints[0];
}

async function openMoreActions() {
  fireEvent.click(
    screen.getByRole("button", { name: /more email template actions/i }),
  );

  return await screen.findByRole("menu");
}

async function closeMenu(menu: HTMLElement) {
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

function dialogCloseButton() {
  return within(screen.getByRole("dialog")).getByRole("button", {
    name: "Close",
  });
}

function sendTestEmailButton() {
  return within(
    screen.getByRole("dialog", { name: "Send test email" }),
  ).getByRole("button", { name: "Send test email" });
}

async function dismissDialog() {
  fireEvent.click(dialogCloseButton());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

describe("EmailStudio page", () => {
  beforeEach(() => {
    // Control is `mod` unless a test picks Apple.
    setPlatform("other");
    getQueryClient().clear();
    editorHandle.appliedDesign = {};
    editorHandle.exportEmail.mockClear();
    editorHandle.loadDesign.mockClear();
    editorHandle.undo.mockClear();
    editorHandle.redo.mockClear();
    editorHandle.canUndo.mockReturnValue(false);
    editorHandle.canRedo.mockReturnValue(false);
    editorMount.count = 0;
    editorReadyControl.defer = false;
    editorReadyControl.nestedReady = false;
    editorReadyControl.fireReady = null;
    toastStart = toast.getHistory().length;
    onTestFinished(() => {
      if (unexpectedRequests.length > 0) {
        throw new Error(
          `Unexpected network requests: ${unexpectedRequests.splice(0).join(", ")}`,
        );
      }
    });
    stubStudioFetch();
  });

  afterEach(() => {
    cleanup();
    getQueryClient().clear();
    forgetUnconfirmedWrites();
    vi.unstubAllGlobals();
    setPlatform("other");
  });

  it("tracks available editor history after changes and after undo", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");
    expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty(
      "disabled",
      true,
    );
    editorHandle.canUndo.mockReturnValue(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Simulate design update" }),
    );
    expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty(
      "disabled",
      false,
    );
    editorHandle.canUndo.mockReturnValue(false);
    editorHandle.canRedo.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(editorHandle.undo).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("button", { name: "Redo" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("keeps undoing and redoing while the keys are held", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(pressKey({ key: "z", ctrlKey: true })).toBe(true);
    expect(pressKey({ key: "z", ctrlKey: true, repeat: true })).toBe(true);
    expect(pressKey({ key: "z", ctrlKey: true, repeat: true })).toBe(true);
    expect(editorHandle.undo).toHaveBeenCalledTimes(3);
    expect(
      pressKey({ key: "z", ctrlKey: true, shiftKey: true, repeat: true }),
    ).toBe(true);
    expect(editorHandle.redo).toHaveBeenCalledOnce();
  });

  it("cancels or confirms a new template without prematurely replacing the draft", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");
    fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
      target: { value: "Keep this draft" },
    });
    fireEvent.click(
      within(await openMoreActions()).getByRole("menuitem", {
        name: "New template",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByPlaceholderText("Untitled email")).toHaveProperty(
      "value",
      "Keep this draft",
    );
    fireEvent.click(
      within(await openMoreActions()).getByRole("menuitem", {
        name: "New template",
      }),
    );
    const discard = screen.getByRole("button", { name: "Discard changes" });
    expect(discard.getAttribute("data-variant")).toBe("destructive");
    fireEvent.click(discard);
    expect(screen.getByPlaceholderText("Untitled email")).toHaveProperty(
      "value",
      "Untitled email",
    );
    expect(recentToasts()).not.toContainEqual(
      expect.objectContaining({
        type: "success",
        title: "New template created",
      }),
    );
  });

  it("keeps legacy templates in read-only mode after preview closes", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");

    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /legacy welcome/i }),
    );

    expect(screen.getByText("Legacy subject · Legacy preheader")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /close preview/i }));

    expect(
      screen.getByRole("status", {
        name: /legacy template selected read-only/i,
      }),
    ).toBeTruthy();

    const saveButton = screen.getByRole<HTMLButtonElement>("button", {
      name: /^save$/i,
    });

    expect(saveButton.disabled).toBe(true);
    const menu = await openMoreActions();
    expect(
      within(menu)
        .getByRole("menuitem", { name: /^export as html/i })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await closeMenu(menu);

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    // Save keeps the key so the browser's "Save page" stays closed; undo and
    // export go back to the browser while nothing can be edited.
    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(pressKey({ key: "z", ctrlKey: true })).toBe(false);
    expect(pressKey({ key: "e", ctrlKey: true })).toBe(false);
    await waitFor(() => {
      expect(screen.queryByText("Save email template")).toBeNull();
    });
    expect(editorHandle.undo).not.toHaveBeenCalled();
    expect(editorHandle.exportEmail).not.toHaveBeenCalled();
    expect(screen.queryByTestId("react-email-editor")).toBeNull();
  });

  it("remounts a loaded React Email template with its design JSON, not an empty editor", async () => {
    const reactDesign = { body: { rows: [{ cells: [1], columns: [{}] }] } };
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return {
          success: true,
          templates: [
            ...legacyTemplatesResponse.templates,
            templateRow({
              builder: "react_email",
              builder_version: "1.5.3",
              default_preheader: "Welcome preheader",
              default_subject: "Welcome subject",
              design_json: reactDesign,
              html_content: "<p>welcome</p>",
              id: "react-welcome",
              name: "React welcome",
              text_content: "welcome",
              updated_at: "2026-02-01T00:00:00.000Z",
              version: 1,
            }),
          ],
        };
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    const mountsBeforeLoad = editorMount.count;

    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "react-welcome",
      );
    });
    expect(editorMount.count).toBeGreaterThan(mountsBeforeLoad);
    expect(screen.getByTestId("editor-design").textContent).toBe(
      JSON.stringify(reactDesign),
    );
  });

  it("keeps editor-gated controls enabled when reselecting the already-open React Email template", async () => {
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "react-welcome",
      );
    });
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
          .disabled,
      ).toBe(false);
    });

    fireEvent.click(
      screen.getByRole("button", { name: /simulate design update/i }),
    );
    expect(screen.getByText("Unsaved")).toBeTruthy();

    editorHandle.loadDesign.mockClear();
    const mountsBeforeReselect = editorMount.count;

    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );

    expect(screen.getByTestId("react-email-editor")).toBeTruthy();
    expect(screen.getByTestId("editor-template-id").textContent).toBe(
      "react-welcome",
    );
    expect(editorMount.count).toBe(mountsBeforeReselect);
    expect(screen.getByText("Unsaved")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
        .disabled,
    ).toBe(false);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^undo$/i })
        .disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^redo$/i })
        .disabled,
    ).toBe(true);
    const menu = await openMoreActions();
    expect(
      within(menu)
        .getByRole("menuitem", { name: /export as html/i })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    await closeMenu(menu);
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: /send test email/i,
      }).disabled,
    ).toBe(false);
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: /^merge tag$/i,
      }).disabled,
    ).toBe(false);
    expect(editorHandle.loadDesign).not.toHaveBeenCalled();

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    await expect(
      screen.findByText("Save email template"),
    ).resolves.toBeTruthy();
  });

  it("keeps Save disabled until the remounted editor is ready when switching React Email templates", async () => {
    const digestDesign = { body: { rows: [{ cells: [1], columns: [{}] }] } };
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return {
          success: true,
          templates: [
            reactWelcomeTemplate,
            {
              ...reactWelcomeTemplate,
              design_json: digestDesign,
              id: "react-digest",
              name: "React digest",
            },
          ],
        };
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "react-welcome",
      );
    });
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
          .disabled,
      ).toBe(false);
    });

    editorReadyControl.defer = true;
    const mountsBeforeSwitch = editorMount.count;
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react digest/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "react-digest",
      );
    });
    expect(editorMount.count).toBeGreaterThan(mountsBeforeSwitch);
    expect(screen.getByTestId("editor-design").textContent).toBe(
      JSON.stringify(digestDesign),
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
        .disabled,
    ).toBe(true);

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(screen.queryByText("Save email template")).toBeNull();

    editorReadyControl.fireReady?.();
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
          .disabled,
      ).toBe(false);
    });
  });

  it("keeps Save disabled until ready when a dirty draft loads a React Email template", async () => {
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
      target: { value: "April campaign" },
    });
    expect(screen.getByText("Unsaved")).toBeTruthy();

    editorReadyControl.defer = true;
    const mountsBeforeLoad = editorMount.count;
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /discard changes/i }));

    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "react-welcome",
      );
    });
    expect(editorMount.count).toBeGreaterThan(mountsBeforeLoad);
    expect(screen.queryByText("Unsaved")).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
        .disabled,
    ).toBe(true);

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(screen.queryByText("Save email template")).toBeNull();

    editorReadyControl.fireReady?.();
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
          .disabled,
      ).toBe(false);
    });
  });

  it("keeps the editor unmounted when reselecting the already-open legacy template", async () => {
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /legacy welcome/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /close preview/i }));

    expect(screen.queryByTestId("react-email-editor")).toBeNull();
    expect(
      screen.getByRole("status", {
        name: /legacy template selected read-only/i,
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /legacy welcome/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /close preview/i }));

    expect(screen.queryByTestId("react-email-editor")).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
        .disabled,
    ).toBe(true);
    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(screen.queryByText("Save email template")).toBeNull();
  });

  it("keeps the dirty draft when the template picker is dismissed without a selection", async () => {
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
      target: { value: "April campaign" },
    });
    expect(screen.getByText("Unsaved")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    await screen.findByRole("heading", { name: "Open template" });
    await dismissDialog();

    expect(screen.queryByRole("heading", { name: "Open template" })).toBeNull();
    expect(screen.getByText("Unsaved")).toBeTruthy();
    expect(screen.getByTestId("editor-template-id").textContent).toBe("draft");
    expect(
      screen.getByPlaceholderText<HTMLInputElement>("Untitled email").value,
    ).toBe("April campaign");
  });

  it("remounts the editor when loading a different React Email template", async () => {
    const digestDesign = { body: { rows: [{ cells: [1], columns: [{}] }] } };
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return {
          success: true,
          templates: [
            reactWelcomeTemplate,
            {
              ...reactWelcomeTemplate,
              design_json: digestDesign,
              id: "react-digest",
              name: "React digest",
            },
          ],
        };
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "react-welcome",
      );
    });

    const mountsBeforeSwitch = editorMount.count;
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react digest/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "react-digest",
      );
    });
    expect(editorMount.count).toBeGreaterThan(mountsBeforeSwitch);
    expect(screen.getByTestId("editor-design").textContent).toBe(
      JSON.stringify(digestDesign),
    );
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
          .disabled,
      ).toBe(false);
    });
  });

  it("sends one persist request when Save template is clicked twice", async () => {
    const { promise: persistPromise, resolve: resolvePersist } =
      Promise.withResolvers<StudioReply>();

    const fetchMock = stubStudioFetch((url, method) => {
      if (method === "POST" && url === "/api/email/templates") {
        return persistPromise;
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await screen.findByText("Save email template");
    fireEvent.change(screen.getByPlaceholderText("e.g., Monthly newsletter"), {
      target: { value: "April campaign" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save template/i }));
    fireEvent.click(screen.getByRole("button", { name: /save template/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(
          ([requestUrl, init]) =>
            requestUrlOf(requestUrl) === "/api/email/templates" &&
            String(init?.method) === "POST",
        ),
      ).toHaveLength(1);
    });

    resolvePersist(
      jsonOk(savedAnswer({ id: "tmpl_new", name: "April campaign" })),
    );

    await waitFor(() => {
      expect(screen.queryByText("Save email template")).toBeNull();
    });
  });

  it("does not open save from the keyboard shortcut while a test send is in flight", async () => {
    const { promise: testSendPromise, resolve: resolveTestSend } =
      Promise.withResolvers<StudioReply>();

    stubStudioFetch((url, method) => {
      if (method === "POST" && url === "/api/email/templates/test-send") {
        return testSendPromise;
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
    const recipient = screen.getByLabelText(/recipient/i);
    fireEvent.change(recipient, { target: { value: "qa@example.com" } });
    submitRecipient(recipient);

    await waitFor(() => {
      const saveButton = screen.getByRole<HTMLButtonElement>("button", {
        name: /^save$/i,
        hidden: true,
      });

      expect(saveButton.disabled).toBe(true);
      expect(saveButton.getAttribute("aria-disabled")).toBeNull();
    });

    recipient.focus();
    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(screen.queryByText("Save email template")).toBeNull();

    resolveTestSend(
      jsonOk({
        success: true,
        messageId: "msg_1",
        auditLogged: true,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByLabelText(/recipient/i)).toBeNull();
    });
  });

  it("does not start a test send while a save is in flight", async () => {
    const { promise: persistPromise, resolve: resolvePersist } =
      Promise.withResolvers<StudioReply>();

    const fetchMock = stubStudioFetch((url, method) => {
      if (method === "POST" && url === "/api/email/templates") {
        return persistPromise;
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    fireEvent.change(screen.getByPlaceholderText("e.g., Monthly newsletter"), {
      target: { value: "April campaign" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save template/i }));

    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: /send test email/i,
          hidden: true,
        }).disabled,
      ).toBe(true);
    });

    fireEvent.click(
      screen.getByRole("button", { name: /send test email/i, hidden: true }),
    );
    expect(screen.queryByLabelText(/recipient/i)).toBeNull();
    expect(
      fetchMock.mock.calls.filter(
        ([requestUrl, init]) =>
          requestUrlOf(requestUrl) === "/api/email/templates/test-send" &&
          String(init?.method) === "POST",
      ),
    ).toHaveLength(0);

    resolvePersist(
      jsonOk(savedAnswer({ id: "tmpl_new", name: "April campaign" })),
    );
    await waitFor(() => {
      expect(screen.queryByText("Save email template")).toBeNull();
    });
  });

  it("does not intercept native undo when the template name input is focused", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    const nameInput = screen.getByPlaceholderText("Untitled email");
    nameInput.focus();
    expect(pressKey({ key: "z", ctrlKey: true })).toBe(false);
    expect(pressKey({ key: "Z", ctrlKey: true, shiftKey: true })).toBe(false);
    expect(pressKey({ key: "e", ctrlKey: true })).toBe(false);

    expect(editorHandle.undo).not.toHaveBeenCalled();
    expect(editorHandle.redo).not.toHaveBeenCalled();
    expect(editorHandle.exportEmail).not.toHaveBeenCalled();
  });

  it("runs undo, redo and export from the page with this platform's modifier only", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    expect(pressKey({ key: "z", metaKey: true })).toBe(false);
    expect(editorHandle.undo).not.toHaveBeenCalled();

    editorHandle.canRedo.mockReturnValue(true);
    expect(pressKey({ key: "z", ctrlKey: true })).toBe(true);
    expect(editorHandle.undo).toHaveBeenCalledOnce();
    expect(editorHandle.redo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Redo" })).toHaveProperty(
      "disabled",
      false,
    );

    expect(pressKey({ key: "Z", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(editorHandle.redo).toHaveBeenCalledOnce();
    expect(editorHandle.undo).toHaveBeenCalledOnce();

    expect(pressKey({ key: "e", ctrlKey: true })).toBe(true);
    await expect(screen.findByText("Exported HTML")).resolves.toBeTruthy();
  });

  it("takes Save from the browser while typing in a field and while a dialog holds focus", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    screen.getByPlaceholderText("Untitled email").focus();
    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    await expect(
      screen.findByText("Save email template"),
    ).resolves.toBeTruthy();
    await dismissDialog();
    expect(screen.queryByText("Save email template")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    });

    const preview = await screen.findByRole("dialog", {
      name: "Email preview",
    });

    const closePreview = screen.getByRole("button", { name: "Close preview" });
    expect(preview.contains(closePreview)).toBe(true);
    closePreview.focus();
    // The dialog pauses undo; Save keeps the key but never opens a second
    // dialog beside it.
    expect(pressKey({ key: "z", ctrlKey: true })).toBe(false);
    expect(editorHandle.undo).not.toHaveBeenCalled();
    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(screen.queryByText("Save email template")).toBeNull();
  });

  it("never opens Save over a studio dialog or the leave-page alert", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    const expectSaveStaysClosed = (focusTarget: HTMLElement) => {
      focusTarget.focus();
      expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
      expect(screen.queryByText("Save email template")).toBeNull();
    };

    const dismiss = () => dismissDialog();

    fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
    expectSaveStaysClosed(screen.getByLabelText(/recipient/i));
    await dismiss();

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(pressKey({ key: "e", ctrlKey: true })).toBe(true);
    await screen.findByText("Exported HTML");
    expectSaveStaysClosed(dialogCloseButton());
    await dismiss();

    fireEvent.click(screen.getByRole("button", { name: "Open template" }));
    await screen.findByText(
      "Choose a saved email template to load into the editor.",
    );
    expectSaveStaysClosed(dialogCloseButton());
    await dismiss();

    fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
      target: { value: "Keep this draft" },
    });
    fireEvent.click(
      within(await openMoreActions()).getByRole("menuitem", {
        name: "New template",
      }),
    );
    expectSaveStaysClosed(
      await screen.findByRole("button", { name: "Keep editing" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() =>
      expect(
        screen.queryByRole<HTMLButtonElement>("button", {
          name: "Keep editing",
        }),
      ).toBeNull(),
    );

    // The shell's leave-page alert is a sibling alert dialog, not studio state.
    const shellAlert = render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Leave this page?</AlertDialogTitle>
          <AlertDialogCancel>Stay on page</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>,
    );

    expectSaveStaysClosed(
      await screen.findByRole("button", { name: "Stay on page" }),
    );
    shellAlert.unmount();

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    await expect(
      screen.findByText("Save email template"),
    ).resolves.toBeTruthy();
  });

  it("never opens Save over a dialog the studio does not track", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    // The shell's Eve sheet is a real Base UI dialog outside the studio's own
    // state, like the studio's own dialogs here.
    const outsideDialog = render(
      <Sheet open>
        <SheetContent>
          <SheetTitle>Eve</SheetTitle>
          <input aria-label="Ask Eve" />
        </SheetContent>
      </Sheet>,
    );

    (await screen.findByRole("textbox", { name: "Ask Eve" })).focus();
    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(screen.queryByText("Save email template")).toBeNull();

    outsideDialog.unmount();

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    await expect(
      screen.findByText("Save email template"),
    ).resolves.toBeTruthy();
  });

  it("submits the open Save dialog from the keyboard instead of opening another", async () => {
    const fetchMock = stubStudioFetch();
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    await screen.findByText("Save email template");
    const name = screen.getByPlaceholderText("e.g., Monthly newsletter");
    fireEvent.change(name, { target: { value: "April campaign" } });
    name.focus();
    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(
          ([requestUrl, init]) =>
            requestUrlOf(requestUrl) === "/api/email/templates" &&
            String(init?.method) === "POST",
        ),
      ).toHaveLength(1);
    });
    await waitFor(() => {
      expect(screen.queryByText("Save email template")).toBeNull();
    });
  });

  it("chooses the preview device in the header without opening the preview", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    const mobile = () => screen.getByRole("button", { name: "Mobile preview" });
    await waitFor(() => expect(mobile()).toHaveProperty("disabled", false));
    fireEvent.click(mobile());
    await waitFor(() =>
      expect(mobile().getAttribute("aria-pressed")).toBe("true"),
    );
    expect(
      screen
        .getByRole("button", { name: "Desktop preview" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.queryByRole("dialog", { name: "Email preview" })).toBeNull();
    expect(editorHandle.exportEmail).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await expect(
      screen.findByRole("dialog", { name: "Email preview" }),
    ).resolves.toBeTruthy();
  });

  it("keeps Save from the browser while the key is held down", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    await expect(
      screen.findByText("Save email template"),
    ).resolves.toBeTruthy();
    expect(pressKey({ key: "s", ctrlKey: true, repeat: true })).toBe(true);
  });

  it("leaves fullscreen on Escape, and takes Escape only while fullscreen and not typing", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");
    expect(pressKey({ key: "Escape" })).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /^full screen$/i }));

    const exitFullscreen = screen.getByRole("button", {
      name: /^exit full screen$/i,
    });

    expect(exitFullscreen.getAttribute("aria-keyshortcuts")).toBe("Escape");

    screen.getByPlaceholderText("Untitled email").focus();
    expect(pressKey({ key: "Escape" })).toBe(false);
    expect(screen.getByRole("button", { name: /^exit full screen$/i })).toBe(
      exitFullscreen,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByRole("dialog", { name: "Email preview" });
    screen.getByRole("button", { name: "Close preview" }).focus();
    expect(pressKey({ key: "Escape" })).toBe(false);
    expect(
      screen.getByRole("button", { name: /^exit full screen$/i }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close preview" }));

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    expect(pressKey({ key: "Escape" })).toBe(true);
    const fullscreen = screen.getByRole("button", { name: /^full screen$/i });
    expect(fullscreen.hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it.each([
    ["other", "ctrlKey", "metaKey", "Control", ["Ctrl+Z", "Ctrl+Shift+Z"]],
    ["apple", "metaKey", "ctrlKey", "Meta", ["⌘Z", "⌘⇧Z"]],
  ] as const)(
    "advertises and runs the same keys on the %s platform",
    async (platform, modifier, otherModifier, ariaModifier, historyHints) => {
      setPlatform(platform);
      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await screen.findByTestId("react-email-editor");

      const save = screen.getByRole("button", { name: /^save$/i });
      await waitFor(() =>
        expect(save.getAttribute("aria-keyshortcuts")).toBe(
          `${ariaModifier}+S`,
        ),
      );
      expect(
        screen
          .getByRole("button", { name: "Undo" })
          .getAttribute("aria-keyshortcuts"),
      ).toBe(`${ariaModifier}+Z`);
      expect(
        screen
          .getByRole("button", { name: "Redo" })
          .getAttribute("aria-keyshortcuts"),
      ).toBe(`${ariaModifier}+Shift+Z`);
      editorHandle.canUndo.mockReturnValue(true);
      editorHandle.canRedo.mockReturnValue(true);
      fireEvent.click(
        screen.getByRole("button", { name: "Simulate design update" }),
      );
      expect([await shownHint("Undo"), await shownHint("Redo")]).toEqual(
        historyHints,
      );

      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }

      expect(pressKey({ key: "s", [otherModifier]: true })).toBe(false);
      expect(screen.queryByText("Save email template")).toBeNull();
      expect(pressKey({ key: "s", [modifier]: true })).toBe(true);
      await expect(
        screen.findByText("Save email template"),
      ).resolves.toBeTruthy();
    },
  );

  it("exposes accessible names on icon-only toolbar controls", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");

    expect(screen.getByRole("button", { name: /^undo$/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^redo$/i })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /desktop preview/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /mobile preview/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /more email template actions/i }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^full screen$/i })).toBeTruthy();
  });

  it("marks the current draft unsaved when the editor reports a design update", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    expect(screen.queryByText("Unsaved")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /simulate design update/i }),
    );

    expect(screen.getByText("Unsaved")).toBeTruthy();
  });

  it("marks the draft unsaved when the header template name changes", async () => {
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    expect(screen.queryByText("Unsaved")).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
      target: { value: "April campaign" },
    });

    expect(screen.getByText("Unsaved")).toBeTruthy();
  });

  it("keeps the dirty draft until discarding before loading a legacy template", async () => {
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
      target: { value: "April campaign" },
    });
    expect(screen.getByText("Unsaved")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /legacy welcome/i }),
    );
    expect(screen.getByText("Unsaved")).toBeTruthy();
    expect(screen.getByPlaceholderText("Untitled email")).toHaveProperty(
      "value",
      "April campaign",
    );
    fireEvent.click(screen.getByRole("button", { name: /discard changes/i }));
    fireEvent.click(screen.getByRole("button", { name: /close preview/i }));

    expect(screen.queryByText("Unsaved")).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
        .disabled,
    ).toBe(true);
  });

  it("keeps Save disabled after switching from legacy to React Email until the editor is ready", async () => {
    stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /legacy welcome/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /close preview/i }));

    editorReadyControl.defer = true;
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );

    await screen.findByTestId("react-email-editor");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
        .disabled,
    ).toBe(true);

    expect(pressKey({ key: "s", ctrlKey: true })).toBe(true);
    expect(screen.queryByText("Save email template")).toBeNull();

    editorReadyControl.fireReady?.();
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
          .disabled,
      ).toBe(false);
    });
  });

  it("replays a selected React Email design after the nested editor becomes ready", async () => {
    editorReadyControl.defer = true;

    const fetchMock = stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /open template/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );

    expect(editorHandle.appliedDesign).toEqual({});

    editorReadyControl.fireReady?.();

    await waitFor(() => {
      expect(editorHandle.appliedDesign).toEqual(
        reactWelcomeTemplate.design_json,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    fireEvent.click(screen.getByRole("button", { name: /save template/i }));

    await waitFor(() => {
      const persistCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          requestUrlOf(url) === "/api/email/templates/react-welcome" &&
          String(init?.method) === "PATCH",
      );

      expect(persistCall).toBeTruthy();

      const body = z
        .object({ designJson: z.unknown() })
        .parse(JSON.parse(z.string().parse(persistCall?.[1]?.body)));

      expect(body.designJson).toEqual(reactWelcomeTemplate.design_json);
    });
  });

  it("does not persist a default design from a leftover save dialog before nested ready", async () => {
    const fetchMock = stubStudioFetch((url, method) => {
      if (method === "GET" && url === "/api/email/templates") {
        return mixedTemplatesResponse();
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await screen.findByText("Save email template");

    fireEvent.click(
      screen.getByRole("button", { name: /open template/i, hidden: true }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /legacy welcome/i }),
    );

    editorReadyControl.defer = true;
    editorHandle.appliedDesign = {};
    fireEvent.click(
      screen.getByRole("button", { name: /open template/i, hidden: true }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /react welcome/i }),
    );

    const leftoverConfirm = screen.queryByRole<HTMLButtonElement>("button", {
      name: /save template/i,
    });

    if (leftoverConfirm && !leftoverConfirm.disabled) {
      fireEvent.click(leftoverConfirm);
    }

    await waitFor(() => {
      expect(screen.getByTestId("react-email-editor")).toBeTruthy();
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: /^save$/i,
          hidden: true,
        }).disabled,
      ).toBe(true);
    });
    expect(editorHandle.appliedDesign).toEqual({});
    expect(editorHandle.exportEmail).not.toHaveBeenCalled();
    expect(
      fetchMock.mock.calls.filter(([url, init]) => {
        const method = String(init?.method);
        const path = requestUrlOf(url);

        return (
          (method === "POST" && path === "/api/email/templates") ||
          (method === "PATCH" && /^\/api\/email\/templates\/[^/]+$/.test(path))
        );
      }),
    ).toEqual([]);
  });

  it("keeps the exported design after the first save remounts the editor onto a template id", async () => {
    const exportedDesign = {
      type: "doc",
      content: [{ type: "heading", attrs: { level: 1 } }],
    };

    editorHandle.appliedDesign = exportedDesign;
    editorHandle.exportEmail.mockResolvedValue({
      builder: "react_email",
      builderVersion: "1.5.3",
      design: exportedDesign,
      html: "<h1>Campaign</h1>",
      text: "Campaign",
    });
    const fetchMock = stubStudioFetch();

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    const mountsBeforeSave = editorMount.count;

    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    fireEvent.change(screen.getByPlaceholderText("e.g., Monthly newsletter"), {
      target: { value: "April campaign" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save template/i }));

    await waitFor(() => {
      const persistCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          requestUrlOf(url) === "/api/email/templates" &&
          String(init?.method) === "POST",
      );

      expect(persistCall).toBeTruthy();

      const body = z
        .object({ name: z.unknown() })
        .parse(JSON.parse(z.string().parse(persistCall?.[1]?.body)));

      expect(body.name).toBe("April campaign");
    });

    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "tmpl_new",
      );
    });
    expect(editorMount.count).toBeGreaterThan(mountsBeforeSave);
    expect(screen.getByTestId("editor-design").textContent).toBe(
      JSON.stringify(exportedDesign),
    );
    await waitFor(() => {
      expect(screen.queryByText("Unsaved")).toBeNull();
    });
  });

  it("does not persist empty HTML while the remounted editor is not ready", async () => {
    const fetchMock = stubStudioFetch();

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    editorReadyControl.defer = true;
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    fireEvent.click(screen.getByRole("button", { name: /save template/i }));

    await waitFor(() => {
      expect(screen.getByTestId("editor-template-id").textContent).toBe(
        "tmpl_new",
      );
    });

    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^save$/i })
        .disabled,
    ).toBe(true);

    editorHandle.exportEmail.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

    const leftoverConfirm = screen.queryByRole<HTMLButtonElement>("button", {
      name: /save template/i,
    });

    if (leftoverConfirm && !leftoverConfirm.disabled) {
      fireEvent.click(leftoverConfirm);
    }

    expect(editorHandle.exportEmail).not.toHaveBeenCalled();
    expect(
      fetchMock.mock.calls.filter(([url, init]) => {
        const method = String(init?.method);
        const path = requestUrlOf(url);

        return (
          method === "PATCH" && /^\/api\/email\/templates\/[^/]+$/.test(path)
        );
      }),
    ).toEqual([]);
  });

  it("identifies a real test send and confirms Resend acceptance even without a message ID", async () => {
    stubStudioFetch((_url, method) => {
      if (method === "POST" && _url === "/api/email/templates/test-send") {
        return { success: true, auditLogged: true };
      }

      return null;
    });

    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );

    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /send test email/i }));

    expect(
      screen.getByRole("dialog", {
        name: "Send test email",
        description: /send .*template to a real inbox .*Resend connection/i,
      }),
    ).toBeTruthy();
    expect(sendTestEmailButton().hasAttribute("disabled")).toBe(true);
    const recipient = screen.getByLabelText(/recipient/i);
    fireEvent.change(recipient, { target: { value: "qa@example.com" } });
    fireEvent.click(sendTestEmailButton());

    await waitFor(() => {
      expect(recentToasts()).toContainEqual(
        expectedToast(
          "success",
          "Test email sent",
          "Resend accepted the message for qa@example.com.",
        ),
      );
    });

    await waitFor(() => {
      expect(screen.queryByLabelText(/recipient/i)).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
    expect(screen.getByLabelText<HTMLInputElement>(/recipient/i).value).toBe(
      "",
    );
  });

  it("keeps a failed test send in the dialog and clears the error on retry and reopen", async () => {
    let fail = true;
    stubStudioFetch((url, method) => {
      if (method === "POST" && url === "/api/email/templates/test-send") {
        return Promise.resolve(
          fail
            ? {
                ok: false,
                json: async () => ({ error: "Resend is not connected" }),
              }
            : jsonOk({
                success: true,
                messageId: "provider-secret-id",
                auditLogged: true,
              }),
        );
      }

      return null;
    });
    render(
      <QueryProvider>
        <EmailStudio />
      </QueryProvider>,
    );
    await screen.findByTestId("react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
    fireEvent.change(screen.getByLabelText(/recipient/i), {
      target: { value: "qa@example.com" },
    });
    submitRecipient(screen.getByLabelText(/recipient/i));
    await expect(
      screen.findByText("Resend is not connected"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("The test email could not be sent")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Check Resend connection" })
        .getAttribute("href"),
    ).toBe("/settings/integrations/resend");
    expect(screen.getByLabelText(/recipient/i)).toBeTruthy();
    fail = false;
    submitRecipient(screen.getByLabelText(/recipient/i));
    await waitFor(() =>
      expect(screen.queryByLabelText(/recipient/i)).toBeNull(),
    );
    expect(recentToasts()).toContainEqual(
      expectedToast(
        "success",
        "Test email sent",
        "Resend accepted the message for qa@example.com.",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
    expect(screen.queryByText("Resend is not connected")).toBeNull();
  });

  describe("a write whose outcome is unknown is never offered again until what is stored has been read (rule A)", () => {
    const UNKNOWN_SAVE =
      "The template may have been saved, but its answer couldn’t be read. The saved templates are being read again: check them before you save again.";

    const UNKNOWN_TEST_SEND =
      "The test email may have been sent, but its answer couldn’t be read. Check the inbox before you send another.";

    function unavailable(element: HTMLElement) {
      return (
        element.hasAttribute("disabled") ||
        element.getAttribute("aria-disabled") === "true"
      );
    }

    function callsTo(
      fetchMock: ReturnType<typeof stubStudioFetch>,
      method: string,
      path: string,
    ) {
      return fetchMock.mock.calls.filter(
        ([url, init]) =>
          requestUrlOf(url) === path && (init?.method ?? "GET") === method,
      ).length;
    }

    async function saveAs(name: string) {
      await screen.findByTestId("react-email-editor");
      fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
      await screen.findByText("Save email template");
      fireEvent.change(
        screen.getByPlaceholderText("e.g., Monthly newsletter"),
        { target: { value: name } },
      );
      fireEvent.click(screen.getByRole("button", { name: /save template/i }));
    }

    function openPicker() {
      fireEvent.click(screen.getByRole("button", { name: "Open template" }));
    }

    const templatesKey = getAdminSurfaceQueryKey("emailTemplates");
    const failed = () => new Response(null, { status: 500 });

    function mountPicker(...replies: Response[]) {
      getQueryClient().setQueryDefaults(templatesKey, { retry: false });
      const fetchMock = vi.fn<typeof fetch>();

      for (const reply of replies) {
        fetchMock.mockResolvedValueOnce(reply);
      }

      vi.stubGlobal("fetch", fetchMock);
      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      openPicker();

      return fetchMock;
    }

    it("keeps the email list after a save and a failed refresh, then withdraws it until access returns", async () => {
      const fetchMock = mountPicker(
        Response.json(mixedTemplatesResponse()),
        Response.json(savedAnswer({ id: "april", name: "April" })),
        failed(),
        new Response(null, { status: 403 }),
        failed(),
        Response.json(legacyTemplatesResponse),
      );

      await screen.findByText("React welcome");
      await dismissDialog();
      await saveAs("April");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      openPicker();
      await screen.findByText(/may be out of date/);
      expect(
        screen.getByRole("button", { name: /React welcome/ }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: /April/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByText(/Templates couldn’t be loaded/);
      expect(screen.queryByText("React welcome")).toBeNull();
      expect(getQueryClient().getQueryData(templatesKey)).toBeUndefined();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      expect(screen.queryByText("React welcome")).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await screen.findByText("Legacy welcome");
      expect(screen.queryByText("React welcome")).toBeNull();
      expect(screen.queryByText(/may be out of date/)).toBeNull();
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method !== "GET"),
      ).toHaveLength(1);
    });

    it("reopens the confirmed edit after New while the list refresh is slow and then fails", async () => {
      const saved = {
        ...reactWelcomeTemplate,
        name: "Revised welcome",
        design_json: { blocks: [{ id: "revised" }] },
        version: 2,
      };

      const refresh = Promise.withResolvers<Response>();

      const fetchMock = mountPicker(
        Response.json(mixedTemplatesResponse()),
        Response.json(savedAnswer(saved)),
      );

      fetchMock.mockReturnValueOnce(refresh.promise);
      fireEvent.click(
        await screen.findByRole("button", { name: /React welcome/ }),
      );
      editorHandle.exportEmail.mockResolvedValueOnce({
        builder: "react_email",
        builderVersion: "1.5.3",
        design: saved.design_json,
        html: "<p>Revised</p>",
        text: "Revised",
      });
      await saveAs("Revised welcome");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.click(
        within(await openMoreActions()).getByRole("menuitem", {
          name: "New template",
        }),
      );
      openPicker();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      expect(screen.queryByText("React welcome")).toBeNull();
      expect(screen.getByText("Revised welcome")).toBeTruthy();
      refresh.resolve(failed());

      await screen.findByText(/may be out of date/);
      expect(screen.getByText("Legacy welcome")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: /Revised welcome.*Version 2/ }),
      );
      expect(screen.getByPlaceholderText("Untitled email")).toHaveProperty(
        "value",
        "Revised welcome",
      );
      expect(editorHandle.appliedDesign).toEqual({
        blocks: [{ id: "revised" }],
      });
    });

    async function saveDuringRefresh(reply: Response) {
      const earlier = Promise.withResolvers<Response>();
      const fetchMock = mountPicker(Response.json(mixedTemplatesResponse()));
      await screen.findByText("React welcome");
      fetchMock
        .mockReturnValueOnce(earlier.promise)
        .mockResolvedValueOnce(
          Response.json(savedAnswer({ id: "react-welcome", name: "Revised" })),
        )
        .mockResolvedValueOnce(failed());

      const refreshing = getQueryClient().invalidateQueries({
        queryKey: templatesKey,
      });

      fireEvent.click(screen.getByRole("button", { name: /React welcome/ }));
      await saveAs("Revised");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      openPicker();
      earlier.resolve(reply);
      await refreshing;
    }

    it("does not roll back a confirmed save when an older refresh arrives late", async () => {
      await saveDuringRefresh(Response.json(mixedTemplatesResponse()));
      await screen.findByText(/may be out of date/);
      expect(screen.queryByText("React welcome")).toBeNull();
      expect(screen.getByText("Revised")).toBeTruthy();
    });

    it("withdraws the list when a pending refresh refuses access after a confirmed save", async () => {
      await saveDuringRefresh(new Response(null, { status: 403 }));
      await screen.findByText(/Templates couldn’t be loaded/);
      expect(screen.queryByText("Revised")).toBeNull();
      expect(getQueryClient().getQueryData(templatesKey)).toBeUndefined();
    });

    it("does not recreate a withdrawn list from one confirmed save", async () => {
      mountPicker(
        Response.json(mixedTemplatesResponse()),
        new Response(null, { status: 403 }),
        Response.json(savedAnswer({ id: "april", name: "April" })),
        failed(),
      );
      await screen.findByText("React welcome");
      await getQueryClient().invalidateQueries({ queryKey: templatesKey });
      await screen.findByText(/Templates couldn’t be loaded/);
      await dismissDialog();
      await saveAs("April");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      openPicker();
      await screen.findByText(/Templates couldn’t be loaded/);
      expect(screen.queryByText("April")).toBeNull();
      expect(getQueryClient().getQueryData(templatesKey)).toBeUndefined();
    });

    it("checks an uncertain save with a fresh read even when a retry was already pending", async () => {
      const earlier = Promise.withResolvers<Response>();
      const fresh = Promise.withResolvers<Response>();
      const fetchMock = mountPicker(Response.json(mixedTemplatesResponse()));
      await screen.findByText("React welcome");
      fetchMock
        .mockResolvedValueOnce(failed())
        .mockReturnValueOnce(earlier.promise)
        .mockResolvedValueOnce(failed())
        .mockReturnValueOnce(fresh.promise);
      await getQueryClient().invalidateQueries({ queryKey: templatesKey });
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      await dismissDialog();
      await saveAs("April");
      const save = await screen.findByRole("dialog");
      await within(save).findByText("Template may have been saved");
      await act(async () => {
        earlier.resolve(Response.json(mixedTemplatesResponse()));
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
      expect(
        unavailable(
          within(save).getByRole("button", { name: "Save template" }),
        ),
      ).toBe(true);
      fresh.resolve(
        Response.json({
          success: true,
          templates: [templateRow({ name: "April" })],
        }),
      );
      await within(save).findByRole("button", { name: "Save another anyway" });
      expect(
        within(save).getByRole("button", { name: "Open it" }),
      ).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    it("withdraws choices when a pending refresh refuses access during an unconfirmed save", async () => {
      const refusal = Promise.withResolvers<Response>();
      const fetchMock = mountPicker(Response.json(mixedTemplatesResponse()));
      await screen.findByText("React welcome");
      fetchMock
        .mockReturnValueOnce(refusal.promise)
        .mockResolvedValueOnce(failed())
        .mockResolvedValueOnce(failed())
        .mockResolvedValueOnce(failed())
        .mockResolvedValueOnce(Response.json(legacyTemplatesResponse));

      const refreshing = getQueryClient().invalidateQueries({
        queryKey: templatesKey,
      });

      await dismissDialog();
      fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
        target: { value: "April" },
      });
      await saveAs("April");
      const save = await screen.findByRole("dialog");
      await within(save).findByText("Template may have been saved");
      refusal.resolve(new Response(null, { status: 403 }));
      await refreshing;
      await within(save).findByText(READ_FAILED_TOO);
      expect(
        unavailable(
          within(save).getByRole("button", { name: "Save template" }),
        ),
      ).toBe(true);
      await dismissDialog();
      openPicker();
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      expect(screen.queryByText("React welcome")).toBeNull();
      expect(getQueryClient().getQueryData(templatesKey)).toBeUndefined();
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await screen.findByText("Legacy welcome");
      expect(screen.queryByText("React welcome")).toBeNull();
      await dismissDialog();
      expect(screen.queryByText("Template may have been saved")).toBeNull();
      expect(screen.getByPlaceholderText("Untitled email")).toHaveProperty(
        "value",
        "April",
      );
      expect(screen.getByText("Unsaved")).toBeTruthy();
    });

    it("keeps a pending refusal authoritative when Retry is clicked twice", async () => {
      const refusal = Promise.withResolvers<Response>();
      const fetchMock = mountPicker(Response.json(mixedTemplatesResponse()));
      await screen.findByText("React welcome");
      fetchMock
        .mockResolvedValueOnce(failed())
        .mockReturnValueOnce(refusal.promise)
        .mockResolvedValueOnce(failed());
      await getQueryClient().invalidateQueries({ queryKey: templatesKey });
      const retry = await screen.findByRole("button", { name: "Retry" });
      fireEvent.click(retry);
      fireEvent.click(retry);
      refusal.resolve(new Response(null, { status: 403 }));

      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      expect(getQueryClient().getQueryData(templatesKey)).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      expect(screen.queryByText("React welcome")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    async function confirmSelectionAfterRefresh(reply: Response) {
      const refresh = Promise.withResolvers<Response>();
      const fetchMock = mountPicker(Response.json(mixedTemplatesResponse()));
      await screen.findByText("React welcome");
      await dismissDialog();
      fireEvent.change(screen.getByPlaceholderText("Untitled email"), {
        target: { value: "Keep this draft" },
      });
      await getQueryClient().invalidateQueries({ queryKey: templatesKey });
      fetchMock.mockReturnValueOnce(refresh.promise);
      openPicker();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      fireEvent.click(screen.getByRole("button", { name: /React welcome/ }));

      const discard = await screen.findByRole("button", {
        name: "Discard changes",
      });

      refresh.resolve(reply);
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      fireEvent.click(discard);
    }

    it.each([
      ["access is refused", () => new Response(null, { status: 403 })],
      [
        "the template is archived",
        () => Response.json(legacyTemplatesResponse),
      ],
    ] as const)(
      "keeps the dirty draft when %s before discard confirmation",
      async (_, reply) => {
        await confirmSelectionAfterRefresh(reply());
        expect(screen.getByTestId("editor-template-id").textContent).toBe(
          "draft",
        );
        expect(screen.getByPlaceholderText("Untitled email")).toHaveProperty(
          "value",
          "Keep this draft",
        );
        expect(screen.getByText("Unsaved")).toBeTruthy();
      },
    );

    it("opens the latest permitted revision at discard confirmation", async () => {
      await confirmSelectionAfterRefresh(
        Response.json({
          success: true,
          templates: [
            {
              ...reactWelcomeTemplate,
              design_json: { blocks: [{ id: "new revision" }] },
              version: 2,
            },
          ],
        }),
      );
      expect(editorHandle.appliedDesign).toEqual({
        blocks: [{ id: "new revision" }],
      });
      expect(screen.queryByText("Unsaved")).toBeNull();
    });

    it("keeps a loaded empty email list without treating it as confirmation of a later save", async () => {
      const fetchMock = mountPicker(
        failed(),
        Response.json({ success: true, templates: [] }),
        failed(),
        failed(),
        failed(),
        Response.json({
          success: true,
          templates: [templateRow({ name: "April" })],
        }),
      );

      await screen.findByText(/Templates couldn’t be loaded/);
      expect(screen.queryByText("No saved templates yet")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText("No saved templates yet");
      await dismissDialog();
      await saveAs("April");
      const save = await screen.findByRole("dialog");
      await within(save).findByText(READ_FAILED_TOO);
      expect(
        unavailable(
          within(save).getByRole("button", { name: "Save template" }),
        ),
      ).toBe(true);
      await dismissDialog();
      openPicker();
      await screen.findByText(/may be out of date/);
      expect(screen.getByText("No saved templates yet")).toBeTruthy();
      expect(screen.getByText("Template may have been saved")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByText("April");
      await dismissDialog();
      expect(screen.queryByText("Template may have been saved")).toBeNull();
      expect(
        screen.getByText(/A stored template matches this draft/),
      ).toBeTruthy();
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
      await getQueryClient().invalidateQueries({ queryKey: templatesKey });
      openPicker();
      await screen.findByText(/Templates couldn’t be loaded/);
      await dismissDialog();
      expect(screen.queryByRole("button", { name: "Open it" })).toBeNull();
      expect(screen.queryByText(/A stored template matches/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await screen.findByRole("button", { name: "Save another anyway" });
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method !== "GET"),
      ).toHaveLength(1);
    });

    const unknownSaves: [string, () => Promise<StudioReply>][] = [
      [
        "an answer cut off",
        async () => ({
          ok: true,
          status: 201,
          json: async () => {
            throw new SyntaxError("Unexpected end of JSON input");
          },
        }),
      ],
      [
        "a 2xx that is not the save's receipt",
        async () =>
          jsonOk({ success: true, template: { name: "April campaign" } }),
      ],
      [
        "a server failure",
        async () => ({
          ok: false,
          status: 500,
          json: async () => ({ error: "Internal error" }),
        }),
      ],
      [
        "a request that threw after it was sent",
        () => Promise.reject(new TypeError("Failed to fetch")),
      ],
    ];

    it.each(unknownSaves)(
      "after %s, says the template may have been saved, reads the saved templates again at once, and keeps Save unavailable until that read succeeds",
      async (_, reply) => {
        toastStart = toast.getHistory().length;
        let releaseRead: (() => void) | undefined;

        const fetchMock = stubStudioFetch((url, method) => {
          if (method === "POST" && url === "/api/email/templates") {
            return reply();
          }

          if (method === "GET" && url === "/api/email/templates") {
            return new Promise<StudioReply>((resolve) => {
              releaseRead = () => resolve(jsonOk(mixedTemplatesResponse()));
            });
          }

          return null;
        });

        render(
          <QueryProvider>
            <EmailStudio />
          </QueryProvider>,
        );
        await saveAs("April campaign");

        await waitFor(() =>
          expect(recentToasts()).toContainEqual(
            expectedToast(
              "error",
              "Template may have been saved",
              UNKNOWN_SAVE,
            ),
          ),
        );
        expect(recentToasts()).not.toContainEqual(
          expect.objectContaining({ type: "error", title: "Save failed" }),
        );
        await waitFor(() =>
          expect(callsTo(fetchMock, "GET", "/api/email/templates")).toBe(1),
        );
        expect(
          unavailable(screen.getByRole("button", { name: /save template/i })),
        ).toBe(true);

        releaseRead?.();

        await waitFor(() =>
          expect(
            unavailable(screen.getByRole("button", { name: /save template/i })),
          ).toBe(false),
        );
      },
    );

    it("leaves Save available after a definite refusal, in the route's words, and reads nothing again", async () => {
      toastStart = toast.getHistory().length;

      const fetchMock = stubStudioFetch((url, method) => {
        if (method === "POST" && url === "/api/email/templates") {
          return Promise.resolve({
            ok: false,
            status: 409,
            json: async () => ({
              error: "A template with this name already exists.",
            }),
          });
        }

        return null;
      });

      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await saveAs("April campaign");

      await waitFor(() =>
        expect(recentToasts()).toContainEqual(
          expectedToast(
            "error",
            "Save failed",
            "A template with this name already exists.",
          ),
        ),
      );
      expect(callsTo(fetchMock, "GET", "/api/email/templates")).toBe(0);
      expect(
        unavailable(screen.getByRole("button", { name: /save template/i })),
      ).toBe(false);
    });

    it("shows the unconfirmed save in the dialog and on the page until email templates reload", async () => {
      getQueryClient().setQueryDefaults(
        getAdminSurfaceQueryKey("emailTemplates"),
        { retry: false },
      );
      let readable = false;

      const fetchMock = stubStudioFetch((url, method) => {
        if (method === "POST" && url === "/api/email/templates") {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: async () => ({ error: "Internal error" }),
          });
        }

        if (method === "GET" && url === "/api/email/templates") {
          return Promise.resolve(
            readable
              ? jsonOk(mixedTemplatesResponse())
              : {
                  ok: false,
                  status: 503,
                  json: async () => ({ error: "Unavailable" }),
                },
          );
        }

        return null;
      });

      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await saveAs("April campaign");

      const dialog = await screen.findByRole("dialog");
      await expect(
        within(dialog).findByText(READ_FAILED_TOO),
      ).resolves.toBeTruthy();
      expect(
        within(dialog).getByText("Template may have been saved"),
      ).toBeTruthy();
      expect(within(dialog).getByText(UNKNOWN_SAVE)).toBeTruthy();
      expect(
        unavailable(
          within(dialog).getByRole("button", { name: /save template/i }),
        ),
      ).toBe(true);

      await dismissDialog();
      await expect(screen.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
      expect(screen.getByText("Template may have been saved")).toBeTruthy();

      readable = true;
      fireEvent.click(
        screen.getByRole("button", { name: "Reload email templates" }),
      );

      await waitFor(() =>
        expect(screen.queryByText("Template may have been saved")).toBeNull(),
      );
      expect(callsTo(fetchMock, "GET", "/api/email/templates")).toBe(2);
      fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
      expect(
        unavailable(
          await screen.findByRole("button", { name: /save template/i }),
        ),
      ).toBe(false);
    });

    const unknownTestSends: [string, () => Promise<StudioReply>][] = [
      [
        "the provider's unanswered reply",
        async () => ({
          ok: false,
          status: 502,
          json: async () => ({
            success: false,
            error:
              "The mail provider did not answer. The test email may still arrive; if it does not, send another test.",
            code: "provider_unanswered",
            auditLogged: true,
          }),
        }),
      ],
      [
        "a request that threw after it was sent",
        () => Promise.reject(new TypeError("Failed to fetch")),
      ],
    ];

    it.each(unknownTestSends)(
      "after %s, says the test email may have been sent and keeps Send unavailable in that dialog",
      async (_, reply) => {
        const fetchMock = stubStudioFetch((url, method) =>
          method === "POST" && url === "/api/email/templates/test-send"
            ? reply()
            : null,
        );

        render(
          <QueryProvider>
            <EmailStudio />
          </QueryProvider>,
        );
        await screen.findByTestId("react-email-editor");
        fireEvent.click(
          screen.getByRole("button", { name: /send test email/i }),
        );
        const recipient = screen.getByLabelText(/recipient/i);
        fireEvent.change(recipient, { target: { value: "qa@example.com" } });
        submitRecipient(recipient);

        await expect(
          screen.findByText("The test email may have been sent"),
        ).resolves.toBeTruthy();
        expect(screen.getByText(UNKNOWN_TEST_SEND)).toBeTruthy();
        expect(
          screen.queryByText("The test email could not be sent"),
        ).toBeNull();
        expect(screen.queryByText(/Failed to fetch|did not answer/)).toBeNull();
        expect(unavailable(sendTestEmailButton())).toBe(true);
        submitRecipient(recipient);
        expect(
          callsTo(fetchMock, "POST", "/api/email/templates/test-send"),
        ).toBe(1);
      },
    );

    it("after an unknown test send, opening the dialog again still says the first may arrive and holds Send, and only Send another anyway offers a second send (note 7; red: reopening cleared it and sent again as if nothing had been sent)", async () => {
      const fetchMock = stubStudioFetch((url, method) =>
        method === "POST" && url === "/api/email/templates/test-send"
          ? Promise.reject(new TypeError("Failed to fetch"))
          : null,
      );

      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await screen.findByTestId("react-email-editor");
      fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
      fireEvent.change(screen.getByLabelText(/recipient/i), {
        target: { value: "qa@example.com" },
      });
      submitRecipient(screen.getByLabelText(/recipient/i));
      await expect(
        screen.findByText("The test email may have been sent"),
      ).resolves.toBeTruthy();
      await dismissDialog();

      fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
      const dialog = await screen.findByRole("dialog");
      expect(
        within(dialog).getByText("The test email may have been sent"),
      ).toBeTruthy();
      expect(within(dialog).getByText(UNKNOWN_TEST_SEND)).toBeTruthy();
      fireEvent.change(within(dialog).getByLabelText(/recipient/i), {
        target: { value: "qa@example.com" },
      });
      expect(unavailable(sendTestEmailButton())).toBe(true);

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Send another anyway" }),
      );
      expect(
        within(dialog).queryByText("The test email may have been sent"),
      ).toBeNull();
      expect(unavailable(sendTestEmailButton())).toBe(false);
      submitRecipient(within(dialog).getByLabelText(/recipient/i));
      await waitFor(() =>
        expect(
          callsTo(fetchMock, "POST", "/api/email/templates/test-send"),
        ).toBe(2),
      );
    });

    it("holds only the draft whose save is unknown: another template opened while its read fails can still be saved (note 8)", async () => {
      getQueryClient().setQueryDefaults(
        getAdminSurfaceQueryKey("emailTemplates"),
        { retry: false },
      );
      let reads = 0;
      stubStudioFetch((url, method) => {
        if (method === "POST" && url === "/api/email/templates") {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: async () => ({ error: "Internal error" }),
          });
        }

        if (method === "GET" && url === "/api/email/templates") {
          reads += 1;

          return Promise.resolve(
            reads === 1
              ? {
                  ok: false,
                  status: 503,
                  json: async () => ({ error: "Unavailable" }),
                }
              : jsonOk(mixedTemplatesResponse()),
          );
        }

        return null;
      });
      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await saveAs("April campaign");
      const dialog = await screen.findByRole("dialog");
      await expect(
        within(dialog).findByText(READ_FAILED_TOO),
      ).resolves.toBeTruthy();
      await dismissDialog();

      fireEvent.click(screen.getByRole("button", { name: /open template/i }));
      fireEvent.click(
        await screen.findByRole("button", { name: /react welcome/i }),
      );
      await waitFor(() =>
        expect(screen.getByTestId("editor-template-id").textContent).toBe(
          "react-welcome",
        ),
      );
      await waitFor(() =>
        expect(
          unavailable(screen.getByRole("button", { name: /^save$/i })),
        ).toBe(false),
      );
      expect(screen.getByText("Template may have been saved")).toBeTruthy();
    });

    it("after an unknown first save, shows the stored template the read found and offers no plain Save that would make a second (note 9)", async () => {
      stubStudioFetch((url, method) => {
        if (method === "POST" && url === "/api/email/templates") {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: async () => ({ error: "Internal error" }),
          });
        }

        if (method === "GET" && url === "/api/email/templates") {
          return {
            success: true,
            templates: [
              reactWelcomeTemplate,
              templateRow({
                id: "tmpl_april",
                name: "April campaign",
                design_json: { body: { rows: [] } },
              }),
            ],
          };
        }

        return null;
      });
      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await saveAs("April campaign");

      const dialog = await screen.findByRole("dialog");
      await expect(
        within(dialog).findByRole("button", {
          name: "Save another anyway",
        }),
      ).resolves.toBeTruthy();
      expect(
        within(dialog).queryByRole("button", { name: /save template/i }),
      ).toBeNull();
      expect(
        within(dialog).getByText(
          "A stored template matches this draft: “April campaign”.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Open it" }),
      ).toBeTruthy();
    });

    it("after an unknown first save whose read finds no match, says so and keeps a plain Save (note 9)", async () => {
      stubStudioFetch((url, method) =>
        method === "POST" && url === "/api/email/templates"
          ? Promise.resolve({
              ok: false,
              status: 500,
              json: async () => ({ error: "Internal error" }),
            })
          : null,
      );
      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await saveAs("April campaign");

      const dialog = await screen.findByRole("dialog");
      await expect(
        within(dialog).findByText("No stored template matches this draft."),
      ).resolves.toBeTruthy();
      expect(
        unavailable(
          within(dialog).getByRole("button", { name: /save template/i }),
        ),
      ).toBe(false);
    });

    it("still holds Send after an unknown test send when the studio is left and opened again, and offers Send another anyway (note 10)", async () => {
      stubStudioFetch((url, method) =>
        method === "POST" && url === "/api/email/templates/test-send"
          ? Promise.reject(new TypeError("Failed to fetch"))
          : null,
      );

      const first = render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );

      await screen.findByTestId("react-email-editor");
      fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
      fireEvent.change(screen.getByLabelText(/recipient/i), {
        target: { value: "qa@example.com" },
      });
      submitRecipient(screen.getByLabelText(/recipient/i));
      await expect(
        screen.findByText("The test email may have been sent"),
      ).resolves.toBeTruthy();
      first.unmount();

      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );
      await screen.findByTestId("react-email-editor");
      fireEvent.click(screen.getByRole("button", { name: /send test email/i }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(UNKNOWN_TEST_SEND)).toBeTruthy();
      fireEvent.change(within(dialog).getByLabelText(/recipient/i), {
        target: { value: "qa@example.com" },
      });
      expect(unavailable(sendTestEmailButton())).toBe(true);
      expect(
        within(dialog).getByRole("button", { name: "Send another anyway" }),
      ).toBeTruthy();
    });

    it("rereads the first email template list when a save finishes while that initial load is still pending", async () => {
      const firstGet = Promise.withResolvers<StudioReply>();
      let getCount = 0;

      stubStudioFetch((url, method) => {
        if (method === "GET" && url === "/api/email/templates") {
          getCount += 1;

          if (getCount === 1) {
            return firstGet.promise;
          }

          return {
            success: true,
            templates: [
              templateRow({
                id: "tmpl_new",
                name: "Saved during first load",
              }),
            ],
          };
        }

        return null;
      });

      render(
        <QueryProvider>
          <EmailStudio />
        </QueryProvider>,
      );

      await screen.findByTestId("react-email-editor");
      openPicker();
      await waitFor(() => expect(getCount).toBe(1));
      await dismissDialog();

      await saveAs("Saved during first load");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      await act(async () => {
        firstGet.resolve(jsonOk({ success: true, templates: [] }));
        await firstGet.promise;
      });

      await waitFor(() => expect(getCount).toBe(2));
      openPicker();
      await expect(
        screen.findByText("Saved during first load"),
      ).resolves.toBeTruthy();
    });
  });
});
