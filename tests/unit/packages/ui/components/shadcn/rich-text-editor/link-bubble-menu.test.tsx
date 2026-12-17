// @vitest-environment jsdom

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { assert, afterEach, describe, expect, it } from "vitest";
import { flushSync } from "react-dom";

import { EditorContext } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/editor-context";
import { bubbleMenuShouldShowResults } from "../../../../../../../tests/mocks/tiptap-react-menus";
import { LinkBubbleMenu } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/link-bubble-menu";

import { Editor, Extension } from "@tiptap/react";
import { toast } from "sonner";
import { createDefaultExtensions } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/extensions";

const editors = new Set<Editor>();
let initialToasts = 0;

function createEditor(overrides?: {
  href?: string;
  isEditable?: boolean;
  isLink?: boolean;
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
      };
    },
  });

  const href = overrides?.href ?? "https://example.com";

  const marks =
    overrides?.isLink === false ? [] : [{ type: "link", attrs: { href } }];

  const editor = new Editor({
    extensions: [...createDefaultExtensions(), commands],
    editable: overrides?.isEditable ?? true,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Sample", marks }],
        },
      ],
    },
  });

  editors.add(editor);
  editor.commands.setTextSelection(3);
  initialToasts = toast.getHistory().length;

  return { editor, calls };
}

function InEditor({
  editor,
  children,
}: {
  editor: Editor;
  children: React.ReactNode;
}) {
  const value = React.useMemo(() => ({ editor }), [editor]);

  return (
    <EditorContext.Provider value={value}>{children}</EditorContext.Provider>
  );
}

afterEach(() => {
  cleanup();

  for (const editor of editors) {
    editor.destroy();
  }

  editors.clear();
  bubbleMenuShouldShowResults.length = 0;
});

describe("rich-text-editor/link-bubble-menu", () => {
  it("does not render without an active link", () => {
    const { editor } = createEditor({ isLink: false });

    render(
      <InEditor editor={editor}>
        <LinkBubbleMenu />
      </InEditor>,
    );

    expect(screen.queryByTestId("bubble-menu")).toBeNull();
  });

  it("renders preview with safe href and supports open/edit/remove", async () => {
    const { editor, calls } = createEditor({ href: "example.com" });

    render(
      <InEditor editor={editor}>
        <LinkBubbleMenu />
      </InEditor>,
    );

    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("https://example.com/");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");

    fireEvent.click(screen.getByLabelText("Edit link"));
    const input = screen.getByLabelText("Edit link URL");
    assert.instanceOf(input, HTMLInputElement);
    expect(input.value).toBe("example.com");

    fireEvent.change(input, { target: { value: "https://new.example.com" } });
    fireEvent.click(screen.getByLabelText("Save link"));

    await waitFor(() => {
      expect(
        calls.some((call) =>
          call.startsWith("setLink:https://new.example.com"),
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByLabelText("Remove link"));
    expect(calls).toContain("unsetLink");
  });

  it("rejects invalid edits, keeps focus, and supports cancel", async () => {
    const { editor, calls } = createEditor({ href: "https://example.com" });

    render(
      <InEditor editor={editor}>
        <LinkBubbleMenu />
      </InEditor>,
    );

    fireEvent.click(screen.getByLabelText("Edit link"));
    const input = screen.getByLabelText("Edit link URL");
    assert.instanceOf(input, HTMLInputElement);
    await waitFor(() => {
      expect(input.value).toBe("https://example.com");
    });
    flushSync(() => {
      // oxlint-disable-next-line eslint/no-script-url -- AL-2728: Saving this script URL must show an error toast and never call setLink with it.
      fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    });
    fireEvent.click(screen.getByLabelText("Save link"));

    await waitFor(() => {
      expect(toast.getHistory().slice(initialToasts)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Enter a web address, like https://example.org",
        }),
      );
    });
    expect(document.activeElement).toBe(input);

    fireEvent.click(screen.getByLabelText("Cancel link edit"));
    expect(screen.queryByLabelText("Edit link URL")).toBeNull();
    expect(calls).not.toContain("setLink:javascript:alert(1)");
  });

  it("shouldShow requires editable + focused + active link", () => {
    const { editor: readOnlyEditor } = createEditor({
      isEditable: false,
      isLink: true,
    });

    render(
      <InEditor editor={readOnlyEditor}>
        <LinkBubbleMenu />
      </InEditor>,
    );

    expect(bubbleMenuShouldShowResults).toContain(false);
  });
});
