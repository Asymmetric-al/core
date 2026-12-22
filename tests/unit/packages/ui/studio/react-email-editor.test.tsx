// @vitest-environment jsdom

import { createRef, useRef, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { z } from "zod";

import type { EmailStudioEditorHandle } from "../../../../../packages/email/email-builder-types";
import type { EmailJsonObject } from "../../../../../packages/email/types";
import {
  createDocument,
  getSchema,
} from "../../../../../packages/ui/node_modules/@tiptap/core";
import type {
  Content,
  Extensions,
} from "../../../../../packages/ui/node_modules/@tiptap/core";
import { AllSelection } from "../../../../../packages/ui/node_modules/@tiptap/pm/dist/state/index.js";
import { ReactEmailEditor } from "../../../../../packages/ui/components/studio/ReactEmailEditor";
import { EmailStudioEditor } from "../../../../../packages/ui/components/studio/EmailStudioEditor";

interface EditorCallbacks {
  fireReady: (() => void) | undefined;
  onUploadImage: ((file: File) => Promise<{ url: string }>) | undefined;
}

const { editorState } = vi.hoisted(() => {
  const callbacks: EditorCallbacks = {
    fireReady: undefined,
    onUploadImage: undefined,
  };

  return {
    editorState: {
      ...callbacks,
      receiveContent:
        vi.fn<(content: Content, extensions: Extensions) => void>(),
      getJSONMock: vi.fn<() => EmailJsonObject | undefined>(),
      getEmailMock: vi.fn(),
      setContentMock: vi.fn(),
      undoMock: vi.fn(),
      redoMock: vi.fn(),
      focusMock: vi.fn(),
      canUndoMock: vi.fn(),
      canRedoMock: vi.fn(),
      insertContentMock: vi.fn(),
      runMock: vi.fn(),
      deferReady: false,
      blankSelection: false,
      caret:
        vi.fn<
          (
            start: number,
            empty: boolean,
            history: unknown,
            trailing: unknown,
          ) => void
        >(),
    },
  };
});

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
  process.env.SKIP_ENV_VALIDATION ??= "1";
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Vitest resolves the Pages loader whose retry handle replaces the editor ref. Use the installed App Router loader so the editor exposes its own handle.
vi.mock("next/dynamic", async () => await import("next/dist/api/app-dynamic"));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: React Email owns asynchronous readiness and export. Control its ready callback to test queued loads while real Tiptap transactions place the caret.
vi.mock(
  "../../../../../packages/ui/node_modules/@react-email/editor/dist/index.mjs",
  async () => {
    const { Editor } = await import("@tiptap/react");

    const { StarterKit } =
      await import("../../../../../packages/ui/node_modules/@tiptap/starter-kit/dist/index.js");

    const React = await import("react");

    const createChain = () => {
      const chain = {
        focus: vi.fn(() => chain),
        insertContent: vi.fn((value: string) => {
          editorState.insertContentMock(value);

          return chain;
        }),
        run: vi.fn(() => {
          editorState.runMock();

          return true;
        }),
      };

      return chain;
    };

    const MockEmailEditor = React.forwardRef(
      (
        props: {
          content: Content;
          className?: string;
          extensions: Extensions;
          onReady?: () => void;
          onUpdate?: (editor: {
            getJSON: () => EmailJsonObject | undefined;
          }) => void;
          onUploadImage?: (file: File) => Promise<{ url: string }>;
          editable?: boolean;
        },
        ref,
      ) => {
        const readyRef = React.useRef(!editorState.deferReady);

        const [documentEditor] = React.useState(() => {
          const instance = new Editor({
            element: document.createElement("div"),
            extensions: [StarterKit],
            content: editorState.blankSelection ? "<p></p>" : "<p>Email</p>",
          });

          if (editorState.blankSelection) {
            instance.view.dispatch(
              instance.state.tr.setSelection(
                new AllSelection(instance.state.doc),
              ),
            );
          }

          instance.on("transaction", ({ transaction }) => {
            if (transaction.selectionSet && transaction.selection.empty) {
              editorState.caret(
                transaction.selection.from,
                transaction.selection.empty,
                transaction.getMeta("addToHistory"),
                transaction.getMeta("skipTrailingNode"),
              );
            }
          });

          return instance;
        });

        React.useEffect(() => () => documentEditor.destroy(), [documentEditor]);

        const editorApi = {
          get view() {
            return documentEditor.view;
          },
          getJSON: editorState.getJSONMock,
          extensionManager: { extensions: [] },
          schema: { marks: {} },
          commands: {
            setContent: (
              content: unknown,
              options?: { emitUpdate?: boolean },
            ) => {
              editorState.setContentMock(content, options);
              documentEditor.commands.selectAll();

              if (options?.emitUpdate !== false) {
                props.onUpdate?.({ getJSON: editorState.getJSONMock });
              }
            },
            undo: editorState.undoMock,
            redo: editorState.redoMock,
            focus: editorState.focusMock,
          },
          can: () => ({
            undo: editorState.canUndoMock,
            redo: editorState.canRedoMock,
          }),
          chain: createChain,
        };

        React.useImperativeHandle(ref, () => ({
          getJSON: editorState.getJSONMock,
          getEmail: editorState.getEmailMock,
          get editor() {
            return readyRef.current ? editorApi : undefined;
          },
        }));

        React.useEffect(() => {
          editorState.receiveContent(props.content, props.extensions);
          editorState.onUploadImage = props.onUploadImage;

          const fireReady = () => {
            readyRef.current = true;
            props.onReady?.();
            props.onUpdate?.({ getJSON: editorState.getJSONMock });
          };

          if (editorState.deferReady) {
            editorState.fireReady = fireReady;

            return;
          }

          fireReady();
        }, [props]);

        return React.createElement("div", {
          "data-testid": "mock-react-email-editor",
          "data-content": JSON.stringify(props.content),
          "data-editable": String(props.editable ?? true),
          className: props.className,
        });
      },
    );

    MockEmailEditor.displayName = "MockEmailEditor";

    return {
      EmailEditor: MockEmailEditor,
    };
  },
);

function EditorHarness({
  actions,
  onReady,
  onDesignUpdate,
  onExport,
}: {
  actions: Promise<void>[];
  onReady?: () => void;
  onDesignUpdate?: (design: EmailJsonObject) => void;
  onExport?: (result: unknown) => void;
}) {
  const editorRef = useRef<EmailStudioEditorHandle>(null);
  const [result, setResult] = useState("");
  const [uploadUrl, setUploadUrl] = useState("");

  async function exportEmail() {
    const exported = await editorRef.current?.exportEmail({
      subject: "May update",
      preheader: "A note",
    });

    setResult(JSON.stringify(exported));
  }

  async function uploadImage() {
    const uploaded = await editorState.onUploadImage?.(
      new File(["image"], "hero.png", { type: "image/png" }),
    );

    setUploadUrl(uploaded?.url ?? "");
  }

  return (
    <>
      <ReactEmailEditor
        ref={editorRef}
        templateId="template_1"
        initialDesign={{ type: "doc", content: [] }}
        onReady={onReady}
        onDesignUpdate={onDesignUpdate}
        onExport={onExport}
      />
      <button
        type="button"
        onClick={() => {
          actions.push(exportEmail());
        }}
      >
        export
      </button>
      <button
        type="button"
        onClick={() => editorRef.current?.insertMergeTag?.("first_name")}
      >
        insert tag
      </button>
      <button
        type="button"
        onClick={() => {
          actions.push(uploadImage());
        }}
      >
        upload
      </button>
      <output data-testid="export-result">{result}</output>
      <output data-testid="upload-url">{uploadUrl}</output>
    </>
  );
}

function LoadBeforeReadyHarness() {
  const editorRef = useRef<EmailStudioEditorHandle>(null);

  return (
    <>
      <ReactEmailEditor ref={editorRef} />
      <button
        type="button"
        onClick={() =>
          editorRef.current?.loadDesign({
            body: { rows: [{ id: "hero" }] },
          })
        }
      >
        queue design
      </button>
    </>
  );
}

function LoadAfterReadyHarness({
  onReady,
  onDesignUpdate,
}: {
  onReady?: () => void;
  onDesignUpdate?: (design: EmailJsonObject) => void;
}) {
  const editorRef = useRef<EmailStudioEditorHandle>(null);

  return (
    <>
      <ReactEmailEditor
        ref={editorRef}
        initialDesign={{ type: "doc", content: [] }}
        onReady={onReady}
        onDesignUpdate={onDesignUpdate}
      />
      <button
        type="button"
        onClick={() =>
          editorRef.current?.loadDesign({
            body: { rows: [{ id: "welcome" }] },
          })
        }
      >
        load design
      </button>
    </>
  );
}

describe("@asym/ui ReactEmailEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editorState.deferReady = false;
    editorState.blankSelection = false;
    editorState.fireReady = undefined;
    editorState.getJSONMock.mockReturnValue({ type: "doc", content: [] });
    editorState.getEmailMock.mockResolvedValue({
      html: "<p>fallback</p>",
      text: "fallback",
    });
    editorState.canUndoMock.mockReturnValue(true);
    editorState.canRedoMock.mockReturnValue(false);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps populated documents with nullable node and mark fields on initial load and reload", async () => {
    const ref = createRef<EmailStudioEditorHandle>();

    const design = {
      type: "doc",
      attrs: null,
      metadata: { revision: 0, flags: [false, null] },
      content: [
        {
          type: "paragraph",
          attrs: null,
          content: [
            {
              type: "text",
              marks: [{ type: "bold", attrs: null }],
              text: "Spring report",
            },
            { type: "text", marks: null, text: " from the field" },
          ],
        },
        { type: "paragraph", content: null },
      ],
    };

    const stored = JSON.stringify(design);
    const onDesignUpdate = vi.fn<(value: EmailJsonObject) => void>();
    editorState.getJSONMock.mockReturnValue(structuredClone(design));

    const { rerender } = render(
      <EmailStudioEditor
        ref={ref}
        initialDesign={design}
        onDesignUpdate={onDesignUpdate}
      />,
    );

    const editor = await screen.findByTestId("mock-react-email-editor");
    expect(editor.getAttribute("data-content")).toBe(stored);
    expect(onDesignUpdate).toHaveBeenCalledWith(design);
    await expect(ref.current?.exportDesign()).resolves.toStrictEqual(design);

    rerender(<EmailStudioEditor ref={ref} initialDesign={stored} />);
    expect(editor.getAttribute("data-content")).toBe(stored);
    ref.current?.loadDesign(stored);
    expect(editorState.setContentMock).toHaveBeenCalledExactlyOnceWith(design, {
      emitUpdate: false,
    });
    ref.current?.loadDesign(design);
    expect(editorState.setContentMock).toHaveBeenLastCalledWith(design, {
      emitUpdate: false,
    });
    ref.current?.loadDesign(JSON.stringify(design.content));
    expect(editorState.setContentMock).toHaveBeenLastCalledWith(
      design.content,
      {
        emitUpdate: false,
      },
    );
  });

  it("parses saved JSON and preserves provider-specific records", async () => {
    const valid = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
    });

    const { rerender } = render(<ReactEmailEditor initialDesign={valid} />);
    const editor = await screen.findByTestId("mock-react-email-editor");
    expect(editor.getAttribute("data-content")).toBe(valid);

    rerender(<ReactEmailEditor initialDesign={{ type: 42 }} />);
    expect(editor.getAttribute("data-content")).toBe('{"type":42}');
    rerender(<ReactEmailEditor initialDesign="{not valid json" />);
    expect(editor.getAttribute("data-content")).toBe(
      '{"type":"doc","content":[]}',
    );
  });

  it("returns an empty document for updates and exports without an editor snapshot", async () => {
    editorState.getJSONMock.mockReturnValue(undefined);
    const onDesignUpdate = vi.fn<(value: EmailJsonObject) => void>();
    const ref = createRef<EmailStudioEditorHandle>();
    render(<ReactEmailEditor ref={ref} onDesignUpdate={onDesignUpdate} />);
    await waitFor(() =>
      expect(onDesignUpdate).toHaveBeenCalledWith({ type: "doc", content: [] }),
    );
    await expect(ref.current?.exportDesign()).resolves.toEqual({
      type: "doc",
      content: [],
    });
  });

  it.each([
    { name: "non-content number", stored: "123", text: "" },
    {
      name: "paragraph with nullable attributes",
      stored: JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: null,
            content: [{ type: "text", text: "Field news" }],
          },
        ],
      }),
      text: "Field news",
    },
  ])(
    "retains the text Tiptap renders for a $name",
    async ({ stored, text }) => {
      render(<ReactEmailEditor initialDesign={stored} />);
      await screen.findByTestId("mock-react-email-editor");
      const input = editorState.receiveContent.mock.lastCall;
      assert.isDefined(input);
      const [content, extensions] = input;
      expect(createDocument(content, getSchema(extensions)).textContent).toBe(
        text,
      );
    },
  );

  it("exports React Email HTML and text through the neutral editor handle", async () => {
    const onReady = vi.fn<() => void>();
    const onDesignUpdate = vi.fn<() => void>();
    const onExport = vi.fn<() => void>();

    const actions: Promise<void>[] = [];

    render(
      <EditorHarness
        actions={actions}
        onReady={onReady}
        onDesignUpdate={onDesignUpdate}
        onExport={onExport}
      />,
    );

    await waitFor(() => expect(onReady).toHaveBeenCalledWith());
    await waitFor(() =>
      expect(onDesignUpdate).toHaveBeenCalledWith({
        type: "doc",
        content: [],
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "export" }));
      await Promise.all(actions);
    });

    await waitFor(() => {
      expect(screen.getByTestId("export-result").textContent).toContain(
        '"builder":"react_email"',
      );
    });
    expect(onExport).toHaveBeenCalledWith(
      expect.objectContaining({
        builder: "react_email",
        design: { type: "doc", content: [] },
        subject: "May update",
        preheader: "A note",
      }),
    );
  });

  it("inserts merge tags and uploads images through the configured API route", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (
        input !== "/api/email/assets/upload" ||
        init?.method !== "POST" ||
        !(init.body instanceof FormData)
      ) {
        throw new Error("Unexpected email upload request");
      }

      return Response.json(
        { url: "https://cdn.test/hero.png" },
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const actions: Promise<void>[] = [];

    render(<EditorHarness actions={actions} />);

    await waitFor(() =>
      expect(editorState.onUploadImage).toBeTypeOf("function"),
    );

    fireEvent.click(screen.getByRole("button", { name: "insert tag" }));
    expect(editorState.insertContentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "mergeTag",
        attrs: { key: "first_name", label: null },
      }),
    );
    expect(editorState.runMock).toHaveBeenCalledWith();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "upload" }));
      await Promise.all(actions);
    });

    await waitFor(() => {
      expect(screen.getByTestId("upload-url").textContent).toBe(
        "https://cdn.test/hero.png",
      );
    });
    const formData: unknown = expect.any(FormData);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/api/email/assets/upload",
      expect.objectContaining({
        method: "POST",
        body: formData,
      }),
    );

    const body = fetchMock.mock.calls[0]?.[1]?.body;
    assert.instanceOf(body, FormData);
    expect(body.get("templateId")).toBe("template_1");
    const file = body.get("file");
    assert.instanceOf(file, File);
    expect(file.name).toBe("hero.png");
  });

  it("renders the React Email editor (Unlayer removed from Email Studio)", async () => {
    render(<EmailStudioEditor />);

    await waitFor(() =>
      expect(screen.getByTestId("mock-react-email-editor")).toBeTruthy(),
    );
  });

  it("passes read-only through to React Email so the email cannot change", async () => {
    const { rerender } = render(<EmailStudioEditor />);
    const editor = await screen.findByTestId("mock-react-email-editor");
    expect(editor.getAttribute("data-editable")).toBe("true");

    rerender(<EmailStudioEditor readOnly />);
    await waitFor(() =>
      expect(
        screen
          .getByTestId("mock-react-email-editor")
          .getAttribute("data-editable"),
      ).toBe("false"),
    );
  });

  it("centres the canvas and the email body in the workspace", async () => {
    render(<EmailStudioEditor />);
    const editor = await screen.findByTestId("mock-react-email-editor");
    // React Email's theme injects an unlayered "margin: 0" on the canvas and
    // the email body. The shared stylesheet centres the canvas (see
    // react-email-theme.test.ts); the important modifier centres the body.
    expect(editor.className).not.toContain("[&_.tiptap]:mx-auto!");
    expect(editor.className).toContain("[&_.node-container]:mx-auto!");
  });

  it("keeps the formatting bubble hidden until someone works in the editor", async () => {
    render(<EmailStudioEditor />);
    const editor = await screen.findByTestId("mock-react-email-editor");
    // React Email paints its bubble menu visible before any selection, so a
    // "Multiple" toolbar floated over a blank email on first load.
    expect(editor.className).toContain("[&_[data-re-bubble-menu]]:invisible!");
    fireEvent.focusIn(editor);
    await waitFor(() =>
      expect(editor.className).not.toContain(
        "[&_[data-re-bubble-menu]]:invisible!",
      ),
    );
  });

  it("shows the starting prompt on a blank email without a click", async () => {
    editorState.blankSelection = true;
    render(<EmailStudioEditor />);
    const editor = await screen.findByTestId("mock-react-email-editor");
    // The prompt is revealed once the editor is ready, before any focus.
    await waitFor(() =>
      expect(editorState.caret).toHaveBeenCalledWith(1, true, false, true),
    );

    // The placeholder names real slash-menu blocks.
    const extensions = editorState.receiveContent.mock.calls.at(-1)?.[1];
    assert.isDefined(extensions);

    const prompt = z.function({
      input: [
        z.object({
          node: z.object({
            type: z.object({ name: z.string() }),
            attrs: z.object({}),
          }),
        }),
      ],
      output: z.string(),
    });

    const placeholder = z
      .object({
        options: z.object({ placeholder: prompt, emptyNodeClass: prompt }),
      })
      .parse(extensions.find((extension) => extension.name === "placeholder"));

    expect(
      placeholder.options.placeholder({
        node: { type: { name: "paragraph" }, attrs: {} },
      }),
    ).toBe("Start writing, or press '/' to add a heading, button or columns");
    // React Email paints `p.is-empty` at 30% opacity, too faint to read.
    // The empty paragraph takes its own class instead, drawn in the muted
    // text token at full strength, with no `!` override.
    expect(
      placeholder.options.emptyNodeClass({
        node: { type: { name: "paragraph" }, attrs: {} },
      }),
    ).toBe("is-email-prompt");
    expect(editor.className).toContain(
      "[&_p.is-email-prompt]:before:text-muted-foreground",
    );
    expect(editor.className).toContain(
      "[&_p.is-email-prompt]:before:content-[attr(data-placeholder)]",
    );
    expect(editor.className).not.toMatch(/opacity/);
    expect(editor.className).not.toMatch(/is-email-prompt\S*!/);
  });

  it("applies loadDesign queued before the nested editor is ready", async () => {
    editorState.deferReady = true;

    render(<LoadBeforeReadyHarness />);

    await screen.findByTestId("mock-react-email-editor");
    fireEvent.click(screen.getByRole("button", { name: "queue design" }));

    expect(editorState.setContentMock).not.toHaveBeenCalled();

    editorState.fireReady?.();

    await waitFor(() => {
      expect(editorState.setContentMock).toHaveBeenCalledWith(
        { body: { rows: [{ id: "hero" }] } },
        { emitUpdate: false },
      );
    });
    // Loaded content starts with a caret at the top, not a selection that
    // would open the formatting bubble.
    expect(editorState.caret).toHaveBeenCalledExactlyOnceWith(
      1,
      true,
      false,
      true,
    );
  });

  it("does not notify onDesignUpdate when loadDesign applies stored template content", async () => {
    const onReady = vi.fn<() => void>();
    const onDesignUpdate = vi.fn<() => void>();

    render(
      <LoadAfterReadyHarness
        onReady={onReady}
        onDesignUpdate={onDesignUpdate}
      />,
    );

    await waitFor(() => expect(onReady).toHaveBeenCalledWith());
    onDesignUpdate.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "load design" }));

    expect(editorState.setContentMock).toHaveBeenCalledWith(
      { body: { rows: [{ id: "welcome" }] } },
      { emitUpdate: false },
    );
    expect(onDesignUpdate).not.toHaveBeenCalled();
    expect(editorState.caret).toHaveBeenCalledExactlyOnceWith(
      1,
      true,
      false,
      true,
    );

    const callOrder = editorState.setContentMock.mock.invocationCallOrder[0];

    assert.isDefined(callOrder);
    expect(editorState.caret.mock.invocationCallOrder[0]).toBeGreaterThan(
      callOrder,
    );
  });
});
