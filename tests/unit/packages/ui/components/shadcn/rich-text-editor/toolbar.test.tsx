/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setPlatform } from "@ui-sdk/core/testing";
import React from "react";
import { flushSync } from "react-dom";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  listShortcuts,
  useShortcut,
} from "../../../../../../../packages/ui/components/primitives/shortcut";
import { EditorContext } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/editor-context";
import { EditorToolbar } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/toolbar";

const { toastError } = vi.hoisted(() => ({
  toastError: vi.fn<(...args: unknown[]) => void>(),
}));

vi.mock("@tiptap/react", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@tiptap/react")>();

  return {
    ...mod,
    useEditorState: <Editor, Result>({
      editor,
      selector,
    }: {
      editor: Editor;
      selector: (arg: { editor: Editor }) => Result;
    }): Result => selector({ editor }),
  };
});

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  Object.assign(actual.toast, {
    error: (...args: unknown[]) => toastError(...args),
  });

  return actual;
});

function createEditorMock(overrides?: {
  isActive?: Record<string, boolean>;
  canUndo?: boolean;
  canRedo?: boolean;
  href?: string;
  editable?: boolean;
  selectionEmpty?: boolean;
}) {
  const calls: string[] = [];

  function recordCommand(command: string) {
    calls.push(command);

    return chain;
  }

  const chain = {
    focus: () => chain,
    toggleBold: () => recordCommand("toggleBold"),
    toggleItalic: () => recordCommand("toggleItalic"),
    toggleUnderline: () => recordCommand("toggleUnderline"),
    toggleHeading: ({ level }: { level: number }) =>
      recordCommand(`toggleHeading:${level}`),
    toggleBlockquote: () => recordCommand("toggleBlockquote"),
    toggleBulletList: () => recordCommand("toggleBulletList"),
    toggleOrderedList: () => recordCommand("toggleOrderedList"),
    extendMarkRange: () => recordCommand("extendMarkRange"),
    setLink: ({ href }: { href: string }) => recordCommand(`setLink:${href}`),
    unsetLink: () => recordCommand("unsetLink"),
    insertContent: (content: {
      text: string;
      marks: { attrs: { href: string } }[];
    }) =>
      recordCommand(
        `insertLinkedText:${content.text}->${content.marks[0]?.attrs.href}`,
      ),
    setImage: ({ src }: { src: string }) => recordCommand(`setImage:${src}`),
    undo: () => recordCommand("undo"),
    redo: () => recordCommand("redo"),
    run: () => {
      calls.push("run");

      return true;
    },
  };

  const isActive = overrides?.isActive ?? {};

  const editor = {
    chain: () => chain,
    isActive: (name: string, attrs?: { level?: number }) => {
      if (name === "heading") {
        return Boolean(isActive[`heading:${attrs?.level}`]);
      }

      return Boolean(isActive[name]);
    },
    can: () => ({
      undo: () => overrides?.canUndo ?? true,
      redo: () => overrides?.canRedo ?? true,
    }),
    getAttributes: (name: string) =>
      name === "link" ? { href: overrides?.href } : {},
    isEditable: overrides?.editable ?? true,
    state: { selection: { empty: overrides?.selectionEmpty ?? false } },
    view: { dom: document.createElement("div") },
    isDestroyed: false,
    on: (_event: string, _fn: () => void) => () => {},
    off: () => {},
    registerPlugin: () => {},
    unregisterPlugin: () => {},
  };

  return { editor, calls };
}

beforeEach(() => setPlatform("other"));

afterEach(() => {
  cleanup();
  setPlatform("other");
  document.body.replaceChildren();
  toastError.mockReset();
});

/** Mounts the mock editor's text so a key press reaches the document from it. */
function focusEditorText(editor: { view: { dom: HTMLElement } }) {
  const dom = editor.view.dom;
  dom.contentEditable = "true";
  dom.tabIndex = 0;
  document.body.append(dom);
  dom.focus();

  return dom;
}

function PageSearchShortcut({ onRun }: { onRun: () => void }) {
  useShortcut("mod+k", onRun, { description: "Search pages" });

  return null;
}

describe("rich-text-editor/toolbar", () => {
  it("provides one named toolbar with arrow navigation across control groups", async () => {
    const { editor } = createEditorMock();
    render(
      <EditorToolbar
        editor={editor as never}
        tools={["bold", "italic", "link", "image"]}
        onImageClick={() => {}}
      />,
    );
    expect(
      screen.getByRole("toolbar", { name: "Text formatting" }),
    ).toBeTruthy();
    const bold = screen.getByRole("button", { name: "Bold" });
    bold.focus();
    fireEvent.keyDown(bold, { key: "ArrowRight" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Italic" }),
      ),
    );
    const italic = document.activeElement;
    assert.isNotNull(italic);
    fireEvent.keyDown(italic, { key: "ArrowRight" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add link" }),
      ),
    );
    const link = document.activeElement;
    assert.isNotNull(link);
    fireEvent.keyDown(link, { key: "ArrowRight" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Insert image" }),
      ),
    );
    expect(
      screen.getAllByRole("button").filter((button) => button.tabIndex === 0),
    ).toHaveLength(1);
  });

  it("wraps its tools onto more lines instead of hiding them off-screen", () => {
    const { editor } = createEditorMock();
    render(
      <EditorToolbar
        editor={editor as never}
        tools={["bold", "italic", "link", "image", "undo", "redo"]}
        onImageClick={() => {}}
      />,
    );
    const toolbar = screen.getByRole("toolbar", { name: "Text formatting" });
    const row = toolbar.querySelector("[data-toolbar-row]");
    expect(row?.className).toContain("flex-wrap");
    expect(row?.contains(screen.getByRole("button", { name: "Undo" }))).toBe(
      true,
    );
    expect(toolbar.closest("[data-slot=scroll-area]")).toBeNull();
  });

  it("exposes history commands as actions and blocks disabled activation", () => {
    const { editor, calls } = createEditorMock({
      canUndo: false,
      canRedo: false,
    });

    render(<EditorToolbar editor={editor as never} tools={["undo", "redo"]} />);
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.hasAttribute("aria-pressed")).toBe(false);
    fireEvent.click(undo);
    expect(calls).not.toContain("undo");
  });

  it("names each control plainly and announces its keyboard shortcut", () => {
    const { editor } = createEditorMock();
    render(
      <EditorToolbar
        editor={editor as never}
        tools={["bold", "heading", "bulletList", "redo"]}
      />,
    );
    // The tests pin a non-Apple platform, so shortcuts use Control.
    expect(
      screen
        .getByRole("button", { name: "Bold" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Control+B");
    expect(
      screen
        .getByRole("button", { name: "Heading 1" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Control+Alt+1");
    expect(
      screen
        .getByRole("button", { name: "Bullet list" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Control+Shift+8");
    expect(
      screen
        .getByRole("button", { name: "Redo" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Control+Shift+Z");
  });

  it("renders default tools and hides image without image handlers", () => {
    const { editor } = createEditorMock();
    render(<EditorToolbar editor={editor as never} />);

    expect(screen.getByLabelText("Bold")).toBeTruthy();
    expect(screen.queryByLabelText("Insert image")).toBeNull();
    expect(screen.queryByLabelText("Upload image")).toBeNull();
  });

  it("respects tools prop and command wiring for text/list/history actions", () => {
    const { editor, calls } = createEditorMock({
      canUndo: false,
      canRedo: false,
    });

    render(
      <EditorToolbar
        editor={editor as never}
        tools={[
          "bold",
          "italic",
          "underline",
          "heading",
          "blockquote",
          "bulletList",
          "orderedList",
          "undo",
          "redo",
        ]}
      />,
    );

    fireEvent.click(screen.getByLabelText("Bold"));
    fireEvent.click(screen.getByLabelText("Italic"));
    fireEvent.click(screen.getByLabelText("Underline"));
    fireEvent.click(screen.getByLabelText("Heading 1"));
    fireEvent.click(screen.getByLabelText("Heading 2"));
    fireEvent.click(screen.getByLabelText("Quote"));
    fireEvent.click(screen.getByLabelText("Bullet list"));
    fireEvent.click(screen.getByLabelText("Numbered list"));

    expect(calls).toEqual(
      expect.arrayContaining([
        "toggleBold",
        "toggleItalic",
        "toggleUnderline",
        "toggleHeading:1",
        "toggleHeading:2",
        "toggleBlockquote",
        "toggleBulletList",
        "toggleOrderedList",
      ]),
    );

    expect(screen.getByLabelText("Undo").getAttribute("data-disabled")).toBe(
      "",
    );
    expect(screen.getByLabelText("Redo").getAttribute("data-disabled")).toBe(
      "",
    );
  });

  it("supports link add/update/remove and rejects invalid links", async () => {
    const { editor, calls } = createEditorMock({ href: "https://example.com" });

    render(<EditorToolbar editor={editor as never} tools={["link"]} />);

    fireEvent.click(screen.getByLabelText("Add link"));

    const input = screen.getByLabelText("Link URL");
    fireEvent.change(input, { target: { value: "example.org/path" } });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));

    await waitFor(() => {
      expect(calls).toContain("setLink:https://example.org/path");
    });

    fireEvent.click(screen.getByLabelText("Add link"));
    await waitFor(() => {
      const linkInput = screen.getByLabelText("Link URL");
      assert.instanceOf(linkInput, HTMLInputElement);
      expect(linkInput.value).toBe("https://example.com");
    });
    flushSync(() => {
      fireEvent.change(screen.getByLabelText("Link URL"), {
        target: { value: "javascript:alert(1)" },
      });
    });
    const form = screen.getByLabelText("Link URL").closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);

    const error = await screen.findByRole("alert");
    expect(error.textContent).toBe(
      "Enter a web address, like https://example.org",
    );
    expect(screen.getByLabelText("Link URL").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(calls).not.toContain("setLink:javascript:alert(1)");

    fireEvent.click(screen.getByRole("button", { name: "Remove link" }));
    expect(calls).toContain("unsetLink");
  });

  it("supports image click and upload flows, with upload errors surfaced", async () => {
    const { editor, calls } = createEditorMock();
    const onImageClick = vi.fn<() => void>();

    const { rerender, container } = render(
      <EditorToolbar
        editor={editor as never}
        onImageClick={onImageClick}
        tools={["image"]}
      />,
    );

    fireEvent.click(screen.getByLabelText("Insert image"));
    expect(onImageClick).toHaveBeenCalledOnce();

    const onImageUpload = vi
      .fn()
      .mockResolvedValue("https://cdn.example.com/img.png");

    rerender(
      <EditorToolbar
        editor={editor as never}
        onImageUpload={onImageUpload}
        tools={["image"]}
      />,
    );

    const uploadInput = container.querySelector('input[type="file"]');
    assert.instanceOf(uploadInput, HTMLInputElement);

    const file = new File(["abc"], "avatar.png", { type: "image/png" });
    fireEvent.change(uploadInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(onImageUpload).toHaveBeenCalledWith(file);
      expect(calls).toContain("setImage:https://cdn.example.com/img.png");
      expect(uploadInput.value).toBe("");
    });

    const failingUpload = vi.fn().mockRejectedValue(new Error("upload failed"));
    rerender(
      <EditorToolbar
        editor={editor as never}
        onImageUpload={failingUpload}
        tools={["image"]}
      />,
    );

    const file2 = new File(["xyz"], "avatar2.png", { type: "image/png" });
    const retryInput = container.querySelector('input[type="file"]');
    assert.instanceOf(retryInput, HTMLInputElement);
    fireEvent.change(retryInput, {
      target: { files: [file2] },
    });

    await waitFor(() => {
      expect(failingUpload).toHaveBeenCalledWith(file2);
      expect(toastError).toHaveBeenCalledWith("upload failed");
    });
  });

  it("names each control plainly and exposes its keyboard shortcut", () => {
    const { editor } = createEditorMock();
    render(<EditorToolbar editor={editor as never} tools={["bold", "redo"]} />);

    expect(
      screen
        .getByRole("button", { name: "Bold" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Control+B");
    expect(
      screen
        .getByRole("button", { name: "Redo" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Control+Shift+Z");
  });

  it("shows the active format as pressed without a primary fill", () => {
    const { editor } = createEditorMock({ isActive: { bold: true } });
    render(
      <EditorToolbar editor={editor as never} tools={["bold", "italic"]} />,
    );

    const bold = screen.getByRole("button", { name: "Bold" });
    expect(bold.getAttribute("aria-pressed")).toBe("true");
    expect(bold.className).not.toContain("bg-primary");
    expect(
      screen
        .getByRole("button", { name: "Italic" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("turns every control off while the editor cannot be edited", () => {
    const { editor, calls } = createEditorMock({ editable: false });
    render(
      <EditorToolbar
        editor={editor as never}
        tools={["bold", "bulletList", "link", "undo"]}
      />,
    );

    for (const name of ["Bold", "Bullet list", "Add link", "Undo"]) {
      expect(
        screen.getByRole("button", { name }).hasAttribute("data-disabled"),
      ).toBe(true);
    }

    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(calls).not.toContain("toggleBold");
  });

  it("inserts the address as linked text when nothing is selected", async () => {
    const { editor, calls } = createEditorMock({ selectionEmpty: true });
    render(<EditorToolbar editor={editor as never} tools={["link"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Add link" }));
    fireEvent.change(await screen.findByLabelText("Link URL"), {
      target: { value: "example.org" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));

    await waitFor(() => {
      expect(calls).toContain(
        "insertLinkedText:example.org->https://example.org/",
      );
    });
    expect(calls.some((call) => call.startsWith("setLink:"))).toBe(false);
  });

  it("opens the link form with Ctrl+K from the text", async () => {
    const { editor } = createEditorMock();
    render(<EditorToolbar editor={editor as never} tools={["link"]} />);
    const text = focusEditorText(editor);

    fireEvent.keyDown(text, { key: "k", metaKey: true });
    expect(screen.queryByLabelText("Link URL")).toBeNull();

    expect(fireEvent.keyDown(text, { key: "k", ctrlKey: true })).toBe(false);

    await expect(screen.findByLabelText("Link URL")).resolves.toBeTruthy();
  });

  it("registers the link key on the shared owner, outranking the page's mod+K in the text only", async () => {
    const pageSearch = vi.fn<() => void>();
    const { editor } = createEditorMock();
    render(
      <>
        <PageSearchShortcut onRun={pageSearch} />
        <EditorToolbar editor={editor as never} tools={["link"]} />
      </>,
    );
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    fireEvent.keyDown(outside, { key: "k", ctrlKey: true });
    expect(pageSearch).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Link URL")).toBeNull();

    const text = focusEditorText(editor);
    expect(
      listShortcuts().find(({ keys }) => keys === "mod+k")?.description,
    ).toBe("Add or edit link");
    fireEvent.keyDown(text, { key: "k", ctrlKey: true });
    await expect(screen.findByLabelText("Link URL")).resolves.toBeTruthy();
    expect(pageSearch).toHaveBeenCalledOnce();
  });

  it("keeps the page's mod+K working while the editor view is not mounted", () => {
    const pageSearch = vi.fn<() => void>();
    const { editor } = createEditorMock();
    // Tiptap's view throws until the editor mounts, and reports destroyed.
    Object.defineProperty(editor, "view", {
      get: () => {
        throw new Error("The editor view is not available.");
      },
    });
    editor.isDestroyed = true;
    render(
      <>
        <PageSearchShortcut onRun={pageSearch} />
        <EditorToolbar editor={editor as never} tools={["link"]} />
      </>,
    );
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();

    fireEvent.keyDown(outside, { key: "k", ctrlKey: true });

    expect(pageSearch).toHaveBeenCalledOnce();
  });

  it("leaves Ctrl+K alone while the editor cannot be edited", () => {
    const { editor } = createEditorMock({ editable: false });
    render(<EditorToolbar editor={editor as never} tools={["link"]} />);
    const text = focusEditorText(editor);

    expect(fireEvent.keyDown(text, { key: "k", ctrlKey: true })).toBe(true);
    expect(screen.queryByLabelText("Link URL")).toBeNull();
  });

  it("writes shortcut hints the way the shared owner does on Apple platforms", () => {
    setPlatform("apple");
    const { editor } = createEditorMock();
    render(<EditorToolbar editor={editor as never} tools={["bold", "link"]} />);

    expect(
      screen
        .getByRole("button", { name: "Bold" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Meta+B");
    expect(
      screen
        .getByRole("button", { name: "Add link" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Meta+K");
  });

  it("draws its divider above the content when placed at the bottom", () => {
    const { editor } = createEditorMock();

    const { container, rerender } = render(
      <EditorToolbar editor={editor as never} tools={["bold"]} />,
    );

    const bar = () => {
      const element = container.querySelector('[data-slot="editor-toolbar"]');
      assert.isNotNull(element);

      return element;
    };

    expect(bar().className.split(" ")).toEqual(
      expect.arrayContaining(["sticky", "border-b"]),
    );

    rerender(
      <EditorToolbar
        editor={editor as never}
        tools={["bold"]}
        position="bottom"
      />,
    );
    expect(bar().className.split(" ")).toContain("border-t");
    expect(bar().className.split(" ")).not.toContain("sticky");
  });

  describe("read-only", () => {
    function InEditor({
      editor,
      readOnly,
      children,
    }: {
      editor: unknown;
      readOnly: boolean;
      children: React.ReactNode;
    }) {
      const value = React.useMemo(
        () => ({ editor: editor as never, readOnly: readOnly || undefined }),
        [editor, readOnly],
      );

      return (
        <EditorContext.Provider value={value}>
          {children}
        </EditorContext.Provider>
      );
    }

    function renderInEditor(
      editor: unknown,
      readOnly: boolean,
      toolbar: React.ReactElement,
    ) {
      return (
        <InEditor editor={editor} readOnly={readOnly}>
          {toolbar}
        </InEditor>
      );
    }

    it("shows nothing when there are no actions to keep", () => {
      const { editor } = createEditorMock({ editable: false });

      const { container } = render(
        renderInEditor(editor, true, <EditorToolbar tools={["bold"]} />),
      );

      expect(container.innerHTML).toBe("");
    });

    it("keeps the actions row and drops only the formatting controls", () => {
      const { editor } = createEditorMock({ editable: false });

      const { container } = render(
        renderInEditor(
          editor,
          true,
          <EditorToolbar
            tools={["bold", "link", "undo"]}
            position="bottom"
            actions={<button type="button">Save draft</button>}
          />,
        ),
      );

      expect(screen.queryByRole("toolbar")).toBeNull();
      expect(screen.queryByRole("button", { name: "Bold" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Add link" })).toBeNull();
      const save = screen.getByRole("button", { name: "Save draft" });

      const bar = container.querySelector('[data-slot="editor-toolbar"]');
      assert.isNotNull(bar);

      expect(bar.contains(save)).toBe(true);
      // One divider above the row: the bar's own, not a second one for the actions.
      expect(bar.className.split(" ")).toContain("border-t");
      expect(container.querySelectorAll(".border-t")).toHaveLength(1);
    });

    it("leaves the page's mod+K alone, since no link control is shown", () => {
      const { editor } = createEditorMock({ editable: false });
      render(
        renderInEditor(
          editor,
          true,
          <EditorToolbar
            tools={["link"]}
            actions={<button type="button">Publish</button>}
          />,
        ),
      );
      expect(
        listShortcuts().filter((shortcut) => shortcut.keys === "mod+k"),
      ).toHaveLength(0);
    });

    it("keeps the same action, and its focus, when the editor turns read-only", () => {
      const { editor } = createEditorMock();

      const toolbar = (
        <EditorToolbar
          tools={["bold"]}
          position="bottom"
          actions={<button type="button">Save draft</button>}
        />
      );

      const { rerender } = render(renderInEditor(editor, false, toolbar));
      expect(
        screen.getByRole("toolbar", { name: "Text formatting" }),
      ).toBeTruthy();
      const save = screen.getByRole("button", { name: "Save draft" });
      act(() => save.focus());

      rerender(renderInEditor(editor, true, toolbar));
      expect(screen.queryByRole("toolbar")).toBeNull();
      expect(screen.getByRole("button", { name: "Save draft" })).toBe(save);
      expect(document.activeElement).toBe(save);
    });
  });
});
