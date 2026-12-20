// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setPlatform } from "@ui-sdk/core/testing";
import { z } from "zod";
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

import { Editor, Extension } from "@tiptap/react";
import { toast } from "sonner";
import { createDefaultExtensions } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/extensions";

const editors = new Set<Editor>();
let initialToasts = 0;

function createEditor(overrides?: {
  isActive?: { bold: boolean };
  canUndo?: boolean;
  canRedo?: boolean;
  href?: string;
  editable?: boolean;
  selectionEmpty?: boolean;
}) {
  const calls: string[] = [];

  function record(command: string) {
    return () => {
      calls.push(command);

      return true;
    };
  }

  const commands = Extension.create({
    name: "commandRecorder",
    priority: 1,
    addCommands() {
      return {
        focus: () => () => true,
        extendMarkRange: () => record("extendMarkRange"),
        setLink: ({ href }) => record(`setLink:${href}`),
        unsetLink: () => record("unsetLink"),
        toggleBold: () => record("toggleBold"),
        toggleItalic: () => record("toggleItalic"),
        toggleUnderline: () => record("toggleUnderline"),
        toggleHeading: ({ level }) => record(`toggleHeading:${level}`),
        toggleBlockquote: () => record("toggleBlockquote"),
        toggleBulletList: () => record("toggleBulletList"),
        toggleOrderedList: () => record("toggleOrderedList"),
        undo:
          () =>
          ({ dispatch }) =>
            dispatch ? record("undo")() : (overrides?.canUndo ?? true),
        redo:
          () =>
          ({ dispatch }) =>
            dispatch ? record("redo")() : (overrides?.canRedo ?? true),
        setImage: ({ src }) => record(`setImage:${src}`),
        insertContent: (content) => {
          const linked = z
            .object({
              text: z.string(),
              marks: z.tuple([
                z.object({
                  type: z.literal("link"),
                  attrs: z.object({ href: z.string() }),
                }),
              ]),
            })
            .parse(content);

          return record(
            `insertLinkedText:${linked.text}->${linked.marks[0].attrs.href}`,
          );
        },
      };
    },
  });

  const href = overrides?.href;
  const links = href ? [{ type: "link", attrs: { href } }] : [];
  const marks = overrides?.isActive?.bold ? [{ type: "bold" }] : links;

  const editor = new Editor({
    editorProps: { handleScrollToSelection: () => true },
    extensions: [...createDefaultExtensions(), commands],
    editable: overrides?.editable ?? true,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Sam", marks },
            { type: "text", text: "ple", marks: href ? [] : marks },
          ],
        },
      ],
    },
  });

  editors.add(editor);
  editor.commands.setTextSelection(
    overrides?.selectionEmpty ? 1 : { from: 1, to: 7 },
  );
  initialToasts = toast.getHistory().length;

  return { editor, calls };
}

beforeEach(() => setPlatform("other"));

afterEach(() => {
  cleanup();
  setPlatform("other");
  document.body.replaceChildren();

  for (const editor of editors) {
    editor.destroy();
  }

  editors.clear();
});

/** Mounts the mock editor's text so a key press reaches the document from it. */
function focusEditorText(editor: Editor) {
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
    const { editor } = createEditor();
    render(
      <EditorToolbar
        editor={editor}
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
    const { editor } = createEditor();
    render(
      <EditorToolbar
        editor={editor}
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
    const { editor, calls } = createEditor({
      canUndo: false,
      canRedo: false,
    });

    render(<EditorToolbar editor={editor} tools={["undo", "redo"]} />);
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.hasAttribute("aria-pressed")).toBe(false);
    fireEvent.click(undo);
    expect(calls).not.toContain("undo");
  });

  it("names each control plainly and announces its keyboard shortcut", () => {
    const { editor } = createEditor();
    render(
      <EditorToolbar
        editor={editor}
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
    const { editor } = createEditor();
    render(<EditorToolbar editor={editor} />);

    expect(screen.getByLabelText("Bold")).toBeTruthy();
    expect(screen.queryByLabelText("Insert image")).toBeNull();
    expect(screen.queryByLabelText("Upload image")).toBeNull();
  });

  it("respects tools prop and command wiring for text/list/history actions", () => {
    const { editor, calls } = createEditor({
      canUndo: false,
      canRedo: false,
    });

    render(
      <EditorToolbar
        editor={editor}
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
    const { editor, calls } = createEditor({ href: "https://example.com" });

    render(<EditorToolbar editor={editor} tools={["link"]} />);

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
        // oxlint-disable-next-line eslint/no-script-url -- AL-2728: Submitting this script URL must mark the field invalid and never call setLink with it.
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
    const { editor, calls } = createEditor();
    const onImageClick = vi.fn<() => void>();

    const { rerender, container } = render(
      <EditorToolbar
        editor={editor}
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
        editor={editor}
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
        editor={editor}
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
      expect(toast.getHistory().slice(initialToasts)).toContainEqual(
        expect.objectContaining({ type: "error", title: "upload failed" }),
      );
    });
  });

  it("names each control plainly and exposes its keyboard shortcut", () => {
    const { editor } = createEditor();
    render(<EditorToolbar editor={editor} tools={["bold", "redo"]} />);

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
    const { editor } = createEditor({ isActive: { bold: true } });
    render(<EditorToolbar editor={editor} tools={["bold", "italic"]} />);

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
    const { editor, calls } = createEditor({ editable: false });
    render(
      <EditorToolbar
        editor={editor}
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
    const { editor, calls } = createEditor({ selectionEmpty: true });
    render(<EditorToolbar editor={editor} tools={["link"]} />);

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
    const { editor } = createEditor();
    render(<EditorToolbar editor={editor} tools={["link"]} />);
    const text = focusEditorText(editor);

    fireEvent.keyDown(text, { key: "k", metaKey: true });
    expect(screen.queryByLabelText("Link URL")).toBeNull();

    expect(fireEvent.keyDown(text, { key: "k", ctrlKey: true })).toBe(false);

    await expect(screen.findByLabelText("Link URL")).resolves.toBeTruthy();
  });

  it("registers the link key on the shared owner, outranking the page's mod+K in the text only", async () => {
    const pageSearch = vi.fn<() => void>();
    const { editor } = createEditor();
    render(
      <>
        <PageSearchShortcut onRun={pageSearch} />
        <EditorToolbar editor={editor} tools={["link"]} />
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
    const { editor } = createEditor();
    // Tiptap's view throws until the editor mounts, and reports destroyed.
    editor.unmount();
    expect(editor.isDestroyed).toBe(true);
    render(
      <>
        <PageSearchShortcut onRun={pageSearch} />
        <EditorToolbar editor={editor} tools={["link"]} />
      </>,
    );
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();

    fireEvent.keyDown(outside, { key: "k", ctrlKey: true });

    expect(pageSearch).toHaveBeenCalledOnce();
  });

  it("leaves Ctrl+K alone while the editor cannot be edited", () => {
    const { editor } = createEditor({ editable: false });
    render(<EditorToolbar editor={editor} tools={["link"]} />);
    const text = focusEditorText(editor);

    expect(fireEvent.keyDown(text, { key: "k", ctrlKey: true })).toBe(true);
    expect(screen.queryByLabelText("Link URL")).toBeNull();
  });

  it("writes shortcut hints the way the shared owner does on Apple platforms", () => {
    setPlatform("apple");
    const { editor } = createEditor();
    render(<EditorToolbar editor={editor} tools={["bold", "link"]} />);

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
    const { editor } = createEditor();

    const { container, rerender } = render(
      <EditorToolbar editor={editor} tools={["bold"]} />,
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
      <EditorToolbar editor={editor} tools={["bold"]} position="bottom" />,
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
      editor: Editor;
      readOnly: boolean;
      children: React.ReactNode;
    }) {
      const value = React.useMemo(
        () => ({ editor, readOnly: readOnly || undefined }),
        [editor, readOnly],
      );

      return (
        <EditorContext.Provider value={value}>
          {children}
        </EditorContext.Provider>
      );
    }

    function renderInEditor(
      editor: Editor,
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
      const { editor } = createEditor({ editable: false });

      const { container } = render(
        renderInEditor(editor, true, <EditorToolbar tools={["bold"]} />),
      );

      expect(container.innerHTML).toBe("");
    });

    it("keeps the actions row and drops only the formatting controls", () => {
      const { editor } = createEditor({ editable: false });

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
      const { editor } = createEditor({ editable: false });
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
      const { editor } = createEditor();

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
