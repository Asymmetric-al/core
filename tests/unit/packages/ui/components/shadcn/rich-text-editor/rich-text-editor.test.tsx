// @vitest-environment jsdom

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EditorContent,
  EditorRoot,
  EditorToolbar,
  LegacyRichTextEditor,
  useEditorContext,
} from "../../../../../../../packages/ui/components/shadcn/rich-text-editor";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function ContextProbe() {
  const { editor } = useEditorContext();

  return <div data-testid="has-editor">{String(Boolean(editor))}</div>;
}

function EditorSetContentProbe() {
  const { editor } = useEditorContext();

  return (
    <button
      type="button"
      onClick={() => {
        editor?.commands.setContent("<p>updated from command</p>", {
          emitUpdate: true,
        });
      }}
    >
      set content
    </button>
  );
}

function EditorRoundTripProbe({
  onRoundTrip,
}: {
  onRoundTrip: (before: unknown, after: unknown) => void;
}) {
  const { editor } = useEditorContext();

  return (
    <button
      type="button"
      onClick={() => {
        if (!editor) {
          return;
        }

        const before = editor.getJSON();
        editor.commands.setContent(editor.getHTML());
        onRoundTrip(before, editor.getJSON());
      }}
    >
      round trip
    </button>
  );
}

describe("rich-text-editor/rich-text-editor", () => {
  it("keeps resize bounds and keyboard steps on the live image handles", async () => {
    const value = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "image",
          attrs: {
            src: "https://example.com/photo.jpg",
            alt: "Photo",
            width: "240px",
          },
        },
      ],
    });

    render(
      <EditorRoot value={value} onChange={vi.fn<() => void>()}>
        <EditorContent />
      </EditorRoot>,
    );

    const right = await screen.findByRole("separator", {
      name: "Resize image from the right",
    });

    const left = screen.getByRole("separator", {
      name: "Resize image from the left",
    });

    const picture = screen.getByRole("img", { name: "Photo" });

    const container = picture.closest(".image-resizable")?.parentElement;

    if (!container) {
      throw new Error("Expected the image container");
    }

    Object.defineProperty(container, "offsetWidth", {
      value: 280,
      configurable: true,
    });
    Object.defineProperty(picture, "offsetWidth", {
      value: 240,
      configurable: true,
    });
    expect(right.getAttribute("aria-valuenow")).toBe("240");
    expect(right.getAttribute("aria-valuemax")).toBe("240");
    right.focus();
    fireEvent.keyDown(right, { key: "ArrowRight", shiftKey: true });
    await waitFor(() =>
      expect(right.getAttribute("aria-valuenow")).toBe("280"),
    );
    expect(left.getAttribute("aria-valuemax")).toBe("280");
    expect(picture.closest(".image-resizable")).toHaveProperty(
      "style.width",
      "280px",
    );
    expect(document.activeElement).toBe(right);
    fireEvent.keyDown(left, { key: "ArrowRight" });
    await waitFor(() => expect(left.getAttribute("aria-valuenow")).toBe("230"));
  });

  it("mounts with immediate render disabled and renders editor content", () => {
    const onChange = vi.fn<() => void>();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <EditorRoot value="" onChange={onChange}>
        <EditorContent />
      </EditorRoot>,
    );

    expect(document.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
  });

  it("initializes from JSON and legacy HTML input", async () => {
    const jsonValue = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "json value" }] },
      ],
    });

    const onChange = vi.fn<() => void>();

    const { rerender } = render(
      <EditorRoot value={jsonValue} onChange={onChange}>
        <EditorContent />
      </EditorRoot>,
    );

    expect(screen.getByText("json value")).toBeTruthy();

    rerender(
      <EditorRoot value="<p>legacy value</p>" onChange={onChange}>
        <EditorContent />
      </EditorRoot>,
    );

    await waitFor(() => {
      expect(screen.getByText("legacy value")).toBeTruthy();
    });
  });

  it("calls onChange with JSON when content changes", async () => {
    const onChange = vi.fn<(value: string) => void>();

    render(
      <EditorRoot value="" onChange={onChange}>
        <EditorSetContentProbe />
        <EditorContent />
      </EditorRoot>,
    );
    screen.getByRole("button", { name: "set content" }).click();

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(expect.any(String));
      expect(() => {
        JSON.parse(onChange.mock.calls.at(-1)?.[0] ?? "");
      }).not.toThrow();
    });
  });

  it("preserves formatted stored content through a real JSON to HTML round trip", () => {
    const onRoundTrip = vi.fn<(before: unknown, after: unknown) => void>();

    const value = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Field update" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", marks: [{ type: "bold" }], text: "News " },
            {
              type: "text",
              marks: [{ type: "link", attrs: { href: "https://example.com" } }],
              text: "Details",
            },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Prayer request" }],
                },
              ],
            },
          ],
        },
        {
          type: "image",
          attrs: { src: "https://example.com/photo.jpg", alt: "Field photo" },
        },
        { type: "paragraph", content: [{ type: "text", text: "Thank you" }] },
      ],
    });

    render(
      <EditorRoot value={value} onChange={vi.fn<() => void>()}>
        <EditorRoundTripProbe onRoundTrip={onRoundTrip} />
        <EditorContent />
      </EditorRoot>,
    );
    screen.getByRole("button", { name: "round trip" }).click();

    const [before, after] = onRoundTrip.mock.calls[0] ?? [];
    expect(before).toBeDefined();
    expect(after).toEqual(before);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Field update",
    );
    expect(
      screen.getByRole("link", { name: "Details" }).getAttribute("href"),
    ).toBe("https://example.com");
    expect(JSON.stringify(after)).toContain("https://example.com/photo.jpg");
  });

  it("syncs external value changes and avoids update loops", async () => {
    const onChange = vi.fn<() => void>();

    const initial = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "one" }] },
      ],
    });

    const next = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "two" }] },
      ],
    });

    const { rerender } = render(
      <EditorRoot value={initial} onChange={onChange}>
        <EditorContent />
      </EditorRoot>,
    );

    expect(screen.getByText("one")).toBeTruthy();

    rerender(
      <EditorRoot value={next} onChange={onChange}>
        <EditorContent />
      </EditorRoot>,
    );

    await waitFor(() => {
      expect(screen.getByText("two")).toBeTruthy();
    });

    expect(onChange).toHaveBeenCalledTimes(0);

    rerender(
      <EditorRoot value="" onChange={onChange}>
        <EditorContent />
      </EditorRoot>,
    );

    await waitFor(() => {
      expect(screen.queryByText("two")).toBeNull();
    });
  });

  it("respects disabled/editable transitions and classNames", async () => {
    const onChange = vi.fn<() => void>();

    const { container, rerender } = render(
      <EditorRoot
        value=""
        onChange={onChange}
        disabled
        className="wrapper-class"
        editorClassName="editor-class"
        proseInvert={false}
      >
        <EditorContent />
      </EditorRoot>,
    );

    const root = container.querySelector(".wrapper-class");
    expect(root).toBeTruthy();
    const editor = container.querySelector(".editor-class");
    expect(editor).toBeTruthy();
    expect(editor?.className.includes("dark:prose-invert")).toBe(false);

    const disabledEditable = container.querySelector(
      '[contenteditable="false"]',
    );

    expect(disabledEditable).toBeTruthy();

    rerender(
      <EditorRoot value="" onChange={onChange} disabled={false}>
        <EditorContent />
      </EditorRoot>,
    );

    await waitFor(() => {
      expect(container.querySelector('[contenteditable="true"]')).toBeTruthy();
    });
  });

  it("provides editor context to child components", () => {
    render(
      <EditorRoot value="" onChange={vi.fn<() => void>()}>
        <ContextProbe />
        <EditorContent />
      </EditorRoot>,
    );

    expect(screen.getByTestId("has-editor").textContent).toBe("true");
  });

  it("shows read-only content at full strength with no formatting controls", async () => {
    const { container } = render(
      <EditorRoot
        aria-label="Care note"
        value="<p>Visited on Tuesday</p>"
        onChange={vi.fn<() => void>()}
        readOnly
      >
        <EditorToolbar />
        <EditorContent />
      </EditorRoot>,
    );

    const textbox = await screen.findByRole("textbox", { name: "Care note" });
    expect(textbox.getAttribute("contenteditable")).toBe("false");
    expect(textbox.getAttribute("aria-readonly")).toBe("true");
    expect(screen.queryByRole("toolbar")).toBeNull();
    const root = container.querySelector('[data-slot="rich-text-editor"]');
    expect(root?.className).not.toContain("opacity-50");
  });

  it("describes the editable textbox, not its wrapper, and follows a changed description", async () => {
    const editor = (describedBy?: string) => (
      <EditorRoot
        aria-label="Care note"
        aria-describedby={describedBy}
        value="<p>Visited on Tuesday</p>"
        onChange={vi.fn<() => void>()}
      >
        <EditorContent />
      </EditorRoot>
    );

    const { container, rerender } = render(editor("care-note-help"));

    const textbox = await screen.findByRole("textbox", { name: "Care note" });
    expect(textbox.getAttribute("aria-describedby")).toBe("care-note-help");
    expect(
      container
        .querySelector('[data-slot="rich-text-editor"]')
        ?.hasAttribute("aria-describedby"),
    ).toBe(false);

    rerender(editor());
    await waitFor(() => {
      expect(textbox.hasAttribute("aria-describedby")).toBe(false);
    });
    rerender(editor("care-note-locked"));
    await waitFor(() => {
      expect(textbox.getAttribute("aria-describedby")).toBe("care-note-locked");
    });
  });

  it("says on the editable textbox, not its wrapper, whether an answer is required", async () => {
    const editor = (required?: boolean) => (
      <EditorRoot
        aria-label="Reply message"
        aria-required={required}
        value=""
        onChange={vi.fn<() => void>()}
      >
        <EditorContent />
      </EditorRoot>
    );

    const { container, rerender } = render(editor(true));

    const textbox = await screen.findByRole("textbox", {
      name: "Reply message",
    });

    expect(textbox.getAttribute("aria-required")).toBe("true");
    expect(container.querySelectorAll("[aria-required]")).toHaveLength(1);

    rerender(editor());
    await waitFor(() => {
      expect(textbox.hasAttribute("aria-required")).toBe(false);
    });
  });

  it("passes a description through the legacy editor and keeps its read-only text undimmed", async () => {
    const { container } = render(
      <LegacyRichTextEditor
        aria-label="Update"
        aria-describedby="update-locked"
        value="<p>Kept draft</p>"
        onChange={vi.fn<() => void>()}
        readOnly
        variant="feed"
        toolbarPosition="bottom"
      />,
    );

    const textbox = await screen.findByRole("textbox", { name: "Update" });
    expect(textbox.getAttribute("aria-describedby")).toBe("update-locked");
    expect(textbox.textContent).toBe("Kept draft");
    expect(container.querySelector(".opacity-50")).toBeNull();
  });

  it("marks a disabled editor for assistive tech and keeps its prompt readable", async () => {
    render(
      <EditorRoot
        aria-label="Reply"
        value=""
        onChange={vi.fn<() => void>()}
        disabled
        placeholder="Write a reply…"
      >
        <EditorToolbar tools={["bold"]} />
        <EditorContent />
      </EditorRoot>,
    );

    const textbox = await screen.findByRole("textbox", { name: "Reply" });
    expect(textbox.getAttribute("aria-disabled")).toBe("true");
    expect(textbox.getAttribute("aria-placeholder")).toBe("Write a reply…");
    expect(
      screen
        .getByRole("button", { name: "Bold" })
        .hasAttribute("data-disabled"),
    ).toBe(true);
  });

  it("does not report a change when only the disabled state flips", async () => {
    const onChange = vi.fn<() => void>();

    const { rerender } = render(
      <EditorRoot value="<p>Legacy note</p>" onChange={onChange}>
        <EditorContent />
      </EditorRoot>,
    );

    await screen.findByText("Legacy note");

    rerender(
      <EditorRoot value="<p>Legacy note</p>" onChange={onChange} disabled>
        <EditorContent />
      </EditorRoot>,
    );
    await waitFor(() => {
      expect(document.querySelector('[contenteditable="false"]')).toBeTruthy();
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("dims a disabled legacy editor once, not twice", async () => {
    const { container } = render(
      <LegacyRichTextEditor value="" onChange={vi.fn<() => void>()} disabled />,
    );

    await waitFor(() => {
      expect(container.querySelector('[contenteditable="false"]')).toBeTruthy();
    });

    const dimmed = [...container.querySelectorAll("div")].filter((node) =>
      node.classList.contains("opacity-50"),
    );

    expect(dimmed).toHaveLength(1);
  });
});
