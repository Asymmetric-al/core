/** @vitest-environment jsdom */

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RichTextViewer } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/rich-text-viewer";

afterEach(() => {
  cleanup();
});

describe("rich-text-editor/rich-text-viewer", () => {
  it.each(["json", "html"])(
    "adds the admin prefix to a care image in %s including empty variant queries",
    (kind) => {
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      try {
        const src = "/api/media/33333333-3333-4333-8333-333333333333";
        for (const saved of [src, `${src}?variant=`]) {
          const value =
            kind === "json"
              ? JSON.stringify({
                  type: "doc",
                  content: [
                    { type: "image", attrs: { src: saved, alt: "care" } },
                  ],
                })
              : `<p><img src="${saved}" alt="care"/></p>`;
          const { unmount } = render(<RichTextViewer value={value} />);
          expect(
            screen.getByRole("img", { name: "care" }).getAttribute("src"),
            saved,
          ).toBe("/admin" + src);
          unmount();
        }
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
  it("renders nothing for empty values", () => {
    const { container } = render(<RichTextViewer value="" />);
    expect(container.firstChild).toBeNull();
  });

  it("renders JSON content through static renderer output", () => {
    const value = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Heading" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hello " },
            { type: "text", marks: [{ type: "bold" }], text: "bold" },
            { type: "text", text: " and " },
            { type: "text", marks: [{ type: "italic" }], text: "italic" },
            { type: "text", text: " with " },
            {
              type: "text",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "https://example.com",
                    target: "_blank",
                    rel: "noopener noreferrer",
                  },
                },
              ],
              text: "link",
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
                  content: [{ type: "text", text: "Item" }],
                },
              ],
            },
          ],
        },
        {
          type: "blockquote",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Quote" }] },
          ],
        },
        {
          type: "image",
          attrs: { src: "https://example.com/a.jpg", alt: "alt text" },
        },
      ],
    });

    const { container } = render(
      <RichTextViewer value={value} className="custom-class" />,
    );

    expect(screen.getByRole("heading", { name: "Heading" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "link" })).toBeTruthy();
    expect(screen.getByText("Quote")).toBeTruthy();
    expect(screen.getByRole("img", { name: "alt text" })).toBeTruthy();
    expect(container.querySelector(".tiptap")).toBeTruthy();
    expect(container.querySelector(".custom-class")).toBeTruthy();
  });

  it("falls back to SafeHtml for legacy HTML strings", () => {
    render(
      <RichTextViewer value={"<h2>Legacy</h2><p><strong>Body</strong></p>"} />,
    );

    expect(screen.getByRole("heading", { name: "Legacy" })).toBeTruthy();
    expect(screen.getByText("Body")).toBeTruthy();
  });

  it("handles malformed or unsupported JSON safely", () => {
    const { container, rerender } = render(
      <RichTextViewer value='{"type":"doc","content":[{"type":"unknownNode"}]}' />,
    );

    expect(container.querySelector(".tiptap")).toBeTruthy();

    rerender(<RichTextViewer value='{"type":"doc"' />);
    expect(screen.getByText('{"type":"doc"')).toBeTruthy();
  });

  it("grows its type with the screen by default", () => {
    const { container } = render(
      <RichTextViewer value='{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Note"}]}]}' />,
    );
    const root = container.firstElementChild!;
    expect(root.classList.contains("prose-sm")).toBe(true);
    expect(root.classList.contains("sm:prose-base")).toBe(true);
  });

  it("keeps compact type at every width when size is sm", () => {
    const json =
      '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Note"}]}]}';
    for (const value of [json, "<p>Legacy note</p>"]) {
      const { container, unmount } = render(
        <RichTextViewer value={value} size="sm" className="custom-class" />,
      );
      const root = container.firstElementChild!;
      expect(root.classList.contains("prose-sm"), value).toBe(true);
      expect(root.classList.contains("sm:prose-base"), value).toBe(false);
      expect(root.classList.contains("custom-class"), value).toBe(true);
      unmount();
    }
  });

  it("drops external <img> and <image> elements under care imagePolicy in both HTML and TipTap JSON", () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    try {
      const id = "33333333-3333-4333-8333-333333333333";
      const htmlValue = `<p>Care</p><img alt=">" src="/api/media/${id}"/><img alt="x>y" src="https://evil.example/pixel"><image src="https://evil.example/pixel2"/><IMAGE SRC="https://evil.example/pixel3">`;
      const htmlRender = render(
        <RichTextViewer value={htmlValue} imagePolicy="care" />,
      );
      const htmlImgs = [...htmlRender.container.querySelectorAll("img")];
      expect(htmlImgs.map((img) => img.getAttribute("src"))).toEqual([
        `/admin/api/media/${id}`,
      ]);
      expect(htmlRender.container.innerHTML).not.toContain("evil.example");
      htmlRender.unmount();

      const jsonValue = JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Care JSON" }],
          },
          {
            type: "image",
            attrs: { src: `/api/media/${id}`, alt: "allowed" },
          },
          {
            type: "image",
            attrs: { src: "https://evil.example/pixel", alt: "blocked" },
          },
        ],
      });
      const jsonRender = render(
        <RichTextViewer value={jsonValue} imagePolicy="care" />,
      );
      const jsonImgs = [...jsonRender.container.querySelectorAll("img")];
      expect(jsonImgs.map((img) => img.getAttribute("src"))).toEqual([
        `/admin/api/media/${id}`,
      ]);
      expect(jsonRender.container.innerHTML).not.toContain("evil.example");
      jsonRender.unmount();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("handles null child nodes safely under care imagePolicy", () => {
    const { container } = render(
      <RichTextViewer
        value='{"type":"doc","content":[null]}'
        imagePolicy="care"
      />,
    );
    expect(container.querySelector(".tiptap")?.innerHTML).toBe("");
  });
});
