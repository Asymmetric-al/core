/** @vitest-environment jsdom */

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";

import { EditorContext } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/editor-context";
import { bubbleMenuShouldShowResults } from "../../../../../../../tests/mocks/tiptap-react-menus";
import { LinkBubbleMenu } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/link-bubble-menu";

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

function createEditor(overrides?: {
  href?: string;
  isEditable?: boolean;
  isLink?: boolean;
}) {
  const calls: string[] = [];

  function recordCommand(command: string) {
    calls.push(command);

    return chain;
  }

  const chain = {
    focus: () => chain,
    extendMarkRange: () => recordCommand("extendMarkRange"),
    setLink: ({ href }: { href: string }) => recordCommand(`setLink:${href}`),
    unsetLink: () => recordCommand("unsetLink"),
    run: () => {
      calls.push("run");

      return true;
    },
  };

  const editor = {
    isEditable: overrides?.isEditable ?? true,
    isActive: (name: string) =>
      name === "link" ? (overrides?.isLink ?? true) : false,
    getAttributes: (name: string) =>
      name === "link" ? { href: overrides?.href ?? "https://example.com" } : {},
    chain: () => chain,
    isDestroyed: false,
    on: (_event: string, _fn: () => void) => () => {},
    off: () => {},
    registerPlugin: () => {},
    unregisterPlugin: () => {},
  };

  return { editor, calls };
}

function InEditor({
  editor,
  children,
}: {
  editor: unknown;
  children: React.ReactNode;
}) {
  const value = React.useMemo(() => ({ editor: editor as never }), [editor]);

  return (
    <EditorContext.Provider value={value}>{children}</EditorContext.Provider>
  );
}

afterEach(() => {
  cleanup();
  toastError.mockReset();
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
      fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    });
    fireEvent.click(screen.getByLabelText("Save link"));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Enter a web address, like https://example.org",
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

    expect(bubbleMenuShouldShowResults.some((v) => v === false)).toBe(true);
  });
});
