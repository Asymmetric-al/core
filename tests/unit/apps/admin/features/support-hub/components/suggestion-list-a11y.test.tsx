// @vitest-environment jsdom

import {
  EditorContent,
  EditorRoot,
  useEditorContext,
} from "@asym/ui/components/shadcn/rich-text-editor";
import type { Editor } from "@asym/ui/components/shadcn/rich-text-editor";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildMentionExtension } from "../../../../../../../apps/admin/features/support-hub/components/detail/composer/extensions/mention-suggestion";
import { SuggestionList } from "../../../../../../../apps/admin/features/support-hub/components/detail/composer/extensions/SuggestionList";
import type { SuggestionListHandle } from "../../../../../../../apps/admin/features/support-hub/components/detail/composer/extensions/SuggestionList";

const agents = [
  {
    id: "alice",
    name: "Alice",
    email: "alice@example.test",
    avatarUrl: null,
    title: null,
  },
  {
    id: "bob",
    name: "Bob",
    email: "bob@example.test",
    avatarUrl: null,
    title: null,
  },
];

const rangeRectDescriptor = Object.getOwnPropertyDescriptor(
  Range.prototype,
  "getBoundingClientRect",
);

const rangeRectsDescriptor = Object.getOwnPropertyDescriptor(
  Range.prototype,
  "getClientRects",
);

beforeEach(() => {
  // jsdom has no text layout; the editor, suggestion renderer and DOM stay real.
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => document.createElement("span").getClientRects(),
  });
});

function CaptureEditor({ capture }: { capture: (editor: Editor) => void }) {
  const { editor } = useEditorContext();
  React.useEffect(() => {
    if (editor) {
      capture(editor);
    }
  }, [capture, editor]);

  return null;
}

afterEach(async () => {
  cleanup();
  await waitFor(() => {
    if (screen.queryByRole("listbox") !== null) {
      throw new Error("Listbox still mounted after cleanup");
    }
  });

  for (const [name, descriptor] of [
    ["getBoundingClientRect", rangeRectDescriptor],
    ["getClientRects", rangeRectsDescriptor],
  ] as const) {
    if (descriptor) {
      Object.defineProperty(Range.prototype, name, descriptor);
    } else {
      Reflect.deleteProperty(Range.prototype, name);
    }
  }
});

describe("SuggestionList active option exposure", () => {
  it("derives complete option names from visible labels, descriptions and hints", () => {
    render(
      <SuggestionList
        items={[
          { id: "person", label: "Morgan", description: "Care" },
          {
            id: "response",
            label: "Thank you",
            description: "Gift received",
            hint: "thanks",
          },
        ]}
        command={vi.fn<() => void>()}
      />,
    );
    expect(screen.getByRole("option", { name: "Morgan Care" })).toBeTruthy();
    expect(
      screen.getByRole("option", { name: "Thank you Gift received thanks" }),
    ).toBeTruthy();
  });

  it("scrolls the active option back into view on navigation and new results at the same index", () => {
    const items = agents.map(({ id, name }) => ({ id, label: name }));
    const ref = React.createRef<SuggestionListHandle>();
    const command = () => expect.unreachable("Navigation must not insert");

    const { rerender } = render(
      <SuggestionList ref={ref} items={items} command={command} />,
    );

    const viewport = screen
      .getByRole("option", { name: "Alice" })
      .closest("ul");

    if (!viewport) {
      throw new Error("Missing suggestion viewport");
    }

    viewport.scrollTop = 32;
    rerender(<SuggestionList ref={ref} items={[...items]} command={command} />);
    expect(viewport.scrollTop).toBe(0);

    viewport.scrollTop = 32;
    act(() => {
      ref.current?.onKeyDown({
        event: new KeyboardEvent("keydown", { key: "ArrowDown" }),
      });
    });
    expect(screen.getByRole("option", { selected: true })).toBe(
      screen.getByRole("option", { name: "Bob" }),
    );
    expect(viewport.scrollTop).toBe(0);
  });

  it("connects the focused editor to the highlighted option and updates keyboard selection", async () => {
    let editor: Editor | undefined;

    const capture = (instance: Editor) => {
      editor = instance;
    };

    const selected = vi.fn<() => void>();
    const extensions = [buildMentionExtension({ agents, onMention: selected })];
    render(
      <EditorRoot
        aria-label="Reply message"
        value=""
        onChange={vi.fn<() => void>()}
        extraExtensions={extensions}
      >
        <CaptureEditor capture={capture} />
        <EditorContent />
      </EditorRoot>,
    );
    await waitFor(() => expect(editor).toBeDefined());
    const focusOwner = screen.getByRole("textbox", { name: "Reply message" });
    await act(async () => {
      focusOwner.focus();
      editor?.commands.insertContent("@");
    });

    const listbox = await screen.findByRole("listbox", {
      name: "Mention agent",
    });

    const activeOption = screen.getByRole("option", { name: "Alice" });
    const nextOption = screen.getByRole("option", { name: "Bob" });

    expect(activeOption.id).toBeTruthy();
    expect(document.querySelector(`[id="${activeOption.id}"]`)).toBe(
      activeOption,
    );
    expect(nextOption.id).not.toBe(activeOption.id);
    expect(document.activeElement).toBe(focusOwner);
    expect(focusOwner.getAttribute("aria-controls")).toBe(listbox.id);
    expect(focusOwner.getAttribute("aria-activedescendant")).toBe(
      activeOption.id,
    );
    expect(listbox.hasAttribute("aria-activedescendant")).toBe(false);
    expect(activeOption.getAttribute("aria-selected")).toBe("true");
    expect(nextOption.getAttribute("aria-selected")).toBe("false");

    fireEvent.keyDown(focusOwner, { key: "ArrowDown" });
    await waitFor(() =>
      expect(focusOwner.getAttribute("aria-activedescendant")).toBe(
        nextOption.id,
      ),
    );
    expect(nextOption.getAttribute("aria-selected")).toBe("true");
    expect(activeOption.getAttribute("aria-selected")).toBe("false");
    expect(document.activeElement).toBe(focusOwner);
    fireEvent.keyDown(focusOwner, { key: "Enter" });
    await waitFor(() => expect(selected).toHaveBeenCalledWith(agents[1]));
    expect(focusOwner.textContent).toContain("Bob");
    await waitFor(() => {
      if (screen.queryByRole("listbox") !== null) {
        throw new Error("Listbox still mounted after cleanup");
      }
    });
  });
});
