// @vitest-environment jsdom

import { newPublicForm } from "@asym/lib/cms/public-form";
import { PublicFormPreview } from "../../../../packages/ui/components/public/blocks/public-form-preview";
import { pageVideo, prose } from "../../../fixtures/existing-page-text";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { isObjectValue } from "../../../../packages/ui/lib/guards";

import {
  PUBLIC_BLOCK_TYPES,
  isPublicBlockType,
  publicBlockRegistry,
  renderPublicBlocks,
  renderPageProse,
} from "../../../../packages/ui/components/public/blocks";
import type { PublicBlockSurface } from "../../../../packages/ui/components/public/blocks";

afterEach(cleanup);

/** A surface that makes every adapter call visible in the DOM. */
const surface: PublicBlockSurface = {
  renderAction: ({ label, href, emphasis, openInNewTab }) => (
    <a
      href={href}
      data-emphasis={emphasis}
      data-new-tab={openInNewTab ? "yes" : "no"}
    >
      {label}
    </a>
  ),
  renderMedia: ({ media, slot }) => {
    if (!isObjectValue(media)) {
      return null;
    }

    const alt = "alt" in media ? media.alt : undefined;

    return <img alt={z.coerce.string().parse(alt ?? "")} data-slot={slot} />;
  },
};

function richText(text: string) {
  return {
    root: {
      type: "root",
      children: [{ type: "paragraph", children: [{ type: "text", text }] }],
    },
  };
}

const galleryImage = { id: "garden", alt: "School garden" };

/** One filled block of every registered type, keyed by type. */
const EXAMPLE_BLOCKS = {
  hero: {
    blockType: "hero",
    eyebrow: "Since 1990",
    headline: "Hero headline",
    subheading: "Hero subheading",
    backgroundImage: { alt: "Hero image" },
    primaryCtaLabel: "Give now",
    primaryCtaHref: "/give",
  },
  "rich-text": {
    blockType: "rich-text",
    heading: "Rich text heading",
    body: richText("Rich text body"),
  },
  "media-feature": {
    blockType: "media-feature",
    title: "Feature title",
    body: "Feature body",
    media: { alt: "Feature image" },
    mediaCaption: "Feature caption",
  },
  gallery: { blockType: "gallery", images: [galleryImage, galleryImage] },
  "call-to-action": {
    blockType: "call-to-action",
    headline: "Call headline",
    copy: "Call copy",
    buttonLabel: "Read more",
    buttonHref: "https://example.org/more",
    openInNewTab: true,
  },
  cards: {
    blockType: "cards",
    heading: "Projects",
    introduction: "How to help",
    items: [
      {
        title: "Water",
        text: "A well",
        buttonLabel: "Get involved",
        buttonHref: "/join",
        openInNewTab: true,
      },
      { title: "Books", text: "A library" },
    ],
  },
  faq: {
    blockType: "faq",
    heading: "Questions",
    items: [{ question: "Where do gifts go?", answer: "To the field." }],
  },
  "impact-stats": {
    blockType: "impact-stats",
    heading: "Our impact",
    items: [{ value: "40", label: "Countries", description: "Served" }],
  },
  testimonial: {
    blockType: "testimonial",
    quote: "They changed our town.",
    attribution: "A. Partner",
    role: "Pastor",
  },
} as const;

const { gallery, ...textBlocks } = EXAMPLE_BLOCKS;

/** Text that proves each block rendered its own content. */
const EXPECTED_TEXT: Record<keyof typeof textBlocks, string[]> = {
  hero: ["Since 1990", "Hero headline", "Hero subheading", "Give now"],
  "rich-text": ["Rich text heading", "Rich text body"],
  "media-feature": ["Feature title", "Feature body", "Feature caption"],
  "call-to-action": ["Call headline", "Call copy", "Read more"],
  cards: [
    "Projects",
    "How to help",
    "Water",
    "A well",
    "Get involved",
    "Books",
    "A library",
  ],
  faq: ["Questions", "Where do gifts go?", "To the field."],
  "impact-stats": ["Our impact", "40", "Countries", "Served"],
  testimonial: ["“They changed our town.”", "A. Partner", "Pastor"],
};

describe("public block registry", () => {
  it.each(["youtube", "vimeo"])(
    "loads %s only on request, retains the fallback and focuses the frame",
    (provider) => {
      const name = provider === "youtube" ? "YouTube" : "Vimeo";

      const video = pageVideo("A library visit", provider, 12);

      const body = prose(video, { ...video, url: "https://example.org" });

      const { container } = render(
        <div>
          {renderPublicBlocks([{ blockType: "rich-text", body }], {
            keyPrefix: "page",
            surface,
          })}
        </div>,
      );

      expect(container.querySelector("iframe,img,video,source")).toBeNull();
      expect(screen.getByText("A library visit")).toBeTruthy();
      expect(screen.getByText(new RegExp(`${name}.*data`))).toBeTruthy();

      const link = screen.getByRole("link", {
        name: `Watch on ${name}: A library visit`,
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Play video: A library visit" }),
      );
      const frame = screen.getByTitle("A library visit");

      expect(frame.getAttribute("src")).toBe(
        provider === "youtube"
          ? "https://www.youtube-nocookie.com/embed/Qx9_rBdf-H0?start=12"
          : "https://player.vimeo.com/video/123456789?dnt=1#t=12s",
      );
      expect(frame.getAttribute("sandbox")).toBe(
        "allow-scripts allow-same-origin allow-presentation",
      );
      expect(frame.getAttribute("referrerpolicy")).toBe("origin");
      expect(document.activeElement).toBe(frame);
      expect(
        screen.getByRole("link", { name: `Watch on ${name}: A library visit` }),
      ).toBe(link);
    },
  );

  it.each([
    {
      change: "provider",
      original: { ...pageVideo("Visit"), videoId: "12345678901" },
      replacement: { ...pageVideo("Visit", "vimeo"), videoId: "12345678901" },
    },
    {
      change: "video ID",
      original: pageVideo("Visit"),
      replacement: { ...pageVideo("Visit"), videoId: "Qx9_rBdf-H1" },
    },
    {
      change: "Vimeo share address",
      original: { ...pageVideo("Visit", "vimeo"), hash: "aabbcc1234" },
      replacement: { ...pageVideo("Visit", "vimeo"), hash: "aabbcc5678" },
    },
  ])(
    "requires a new click when a release changes the $change",
    ({ original, replacement }) => {
      const release = (video: typeof original) => (
        <main>{renderPageProse(prose(video), "release-content")}</main>
      );

      const play = () =>
        screen.getByRole("button", { name: "Play video: Visit" });

      const { container, rerender } = render(release(original));

      fireEvent.click(play());
      const current = screen.getByTitle("Visit");
      rerender(release({ ...original }));
      expect(screen.getByTitle("Visit")).toBe(current);

      const observer = new MutationObserver(() => undefined);
      observer.observe(container, {
        subtree: true,
        childList: true,
        attributeFilter: ["src"],
      });
      rerender(release(replacement));
      const changes = observer.takeRecords();
      observer.disconnect();

      expect(
        changes.filter(
          (record) =>
            record.target instanceof HTMLIFrameElement ||
            [...record.addedNodes].some(
              (node) => node instanceof HTMLIFrameElement,
            ),
        ),
      ).toEqual([]);
      expect(container.querySelector("iframe")).toBeNull();
      fireEvent.click(play());
      expect(screen.getByTitle("Visit").getAttribute("src")).not.toBe(
        current.getAttribute("src"),
      );
      rerender(release(original));
      expect(play()).toBeTruthy();
    },
  );

  it("declares each block type once, as a registry key", () => {
    expect([...PUBLIC_BLOCK_TYPES].sort()).toEqual(
      Object.keys(EXAMPLE_BLOCKS).sort(),
    );
    expect(PUBLIC_BLOCK_TYPES).toEqual(Object.keys(publicBlockRegistry));
    expect(new Set(PUBLIC_BLOCK_TYPES).size).toBe(PUBLIC_BLOCK_TYPES.length);
  });

  it.each(Object.values(textBlocks).map((block) => block.blockType))(
    "renders a %s block through the registry",
    (type) => {
      render(
        <div>
          {renderPublicBlocks([EXAMPLE_BLOCKS[type]], {
            keyPrefix: "page",
            surface,
          })}
        </div>,
      );

      for (const text of EXPECTED_TEXT[type]) {
        expect(screen.getByText(text)).toBeTruthy();
      }
    },
  );

  it("renders a gallery with both occurrences of a repeated picture and no key warning", () => {
    using errors = vi.spyOn(console, "error");

    render(
      <>
        {renderPublicBlocks([gallery], {
          keyPrefix: "page",
          surface,
        })}
      </>,
    );

    expect(screen.getAllByRole("img", { name: "School garden" })).toHaveLength(
      2,
    );
    expect(errors.mock.calls.flat().join(" ")).not.toContain("same key");
  });

  it("uses a list, nested headings and safe links in cards", () => {
    render(
      <>
        {renderPublicBlocks(
          [
            EXAMPLE_BLOCKS.cards,
            {
              blockType: "cards",
              items: [
                {
                  title: "No heading",
                  text: "安全",
                  buttonLabel: "Unsafe",
                  buttonHref: "data:text/html,hello",
                },
              ],
            },
          ],
          { keyPrefix: "page", surface },
        )}
      </>,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(
      screen.getByRole("heading", { name: "Water", level: 3 }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "No heading", level: 2 }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Get involved" })
        .getAttribute("data-new-tab"),
    ).toBe("yes");
    expect(screen.queryByText("Unsafe")).toBeNull();
  });

  it("retains the original FAQ HTML and gives new questions native keyboard controls", () => {
    const original = {
      blockType: "faq",
      items: [{ question: "When?", answer: "Today." }],
    };

    const { container } = render(
      <>
        {renderPublicBlocks([original, { ...original, schemaVersion: 1 }], {
          keyPrefix: "page",
          surface,
        })}
      </>,
    );

    expect(container.firstElementChild?.outerHTML).toBe(
      '<section class="rounded-lg border border-border bg-card p-6"><div class="space-y-4"><div class="space-y-1"><h3 class="font-semibold">When?</h3><p class="text-muted-foreground">Today.</p></div></div></section>',
    );
    expect(container.querySelector("details summary")?.textContent).toBe(
      "When?",
    );
    expect(container.querySelector("details p")?.textContent).toBe("Today.");
  });

  it("opens and closes a question from static markup without hydrating the page", () => {
    const faq = {
      blockType: "faq",
      schemaVersion: 1,
      items: [{ question: "When?", answer: "Today." }],
    };

    const article = document.createElement("article");

    article.innerHTML = renderToStaticMarkup(
      <>{renderPublicBlocks([faq], { keyPrefix: "page", surface })}</>,
    );

    const details = article.querySelector("details");
    const summary = article.querySelector("summary");
    expect(details?.open).toBe(false);
    summary?.click();
    expect(details?.open).toBe(true);
    summary?.click();
    expect(details?.open).toBe(false);
  });

  it("passes published hero and feature asset IDs and their alt text to the surface", () => {
    const assetId = "00000000-0000-4000-8000-0000000000af";
    const slots: unknown[] = [];
    render(
      <>
        {renderPublicBlocks(
          [
            {
              blockType: "hero",
              backgroundImageId: assetId,
              backgroundImageAlt: "On the hill",
            },
            {
              blockType: "media-feature",
              mediaId: assetId,
              mediaAlt: "The village",
            },
            { blockType: "hero", backgroundImageId: assetId.toUpperCase() },
            {
              blockType: "media-feature",
              mediaId: "https://example.org/photo",
            },
          ],
          {
            keyPrefix: "release",
            surface: {
              ...surface,
              renderMedia: ({ releaseImage, slot }) => {
                slots.push([slot, releaseImage]);

                return null;
              },
            },
          },
        )}
      </>,
    );
    expect(slots).toEqual([
      ["banner", { assetId, alt: "On the hill" }],
      ["feature", { assetId, alt: "The village" }],
      ["banner", null],
      ["feature", null],
    ]);
  });

  it("hands media and calls to action to the surface", () => {
    render(
      <div>
        {renderPublicBlocks(
          [
            EXAMPLE_BLOCKS.hero,
            EXAMPLE_BLOCKS["media-feature"],
            EXAMPLE_BLOCKS["call-to-action"],
          ],
          { keyPrefix: "page", surface },
        )}
      </div>,
    );

    expect(screen.getByRole("img", { name: "Hero image" }).dataset.slot).toBe(
      "banner",
    );
    expect(
      screen.getByRole("img", { name: "Feature image" }).dataset.slot,
    ).toBe("feature");

    const give = screen.getByRole("link", { name: "Give now" });
    expect(give.getAttribute("href")).toBe("/give");
    expect(give.dataset.emphasis).toBe("primary");
    expect(give.dataset.newTab).toBe("no");

    const more = screen.getByRole("link", { name: "Read more" });
    expect(more.getAttribute("href")).toBe("https://example.org/more");
    expect(more.dataset.emphasis).toBe("secondary");
    expect(more.dataset.newTab).toBe("yes");
  });

  it("drops unknown types and malformed entries without failing", () => {
    const rendered = renderPublicBlocks(
      [
        null,
        "hero",
        { blockType: "carousel", headline: "Not a block" },
        { blockType: "__proto__" },
        { blockType: "toString" },
        { headline: "No type" },
        EXAMPLE_BLOCKS.testimonial,
      ],
      { keyPrefix: "page", surface },
    );

    expect(rendered).toHaveLength(1);
    render(<div>{rendered}</div>);
    expect(screen.queryByText("Not a block")).toBeNull();
    expect(screen.getByText("A. Partner")).toBeTruthy();
  });

  it("renders nothing for a layout that is not a list", () => {
    expect(renderPublicBlocks(undefined, { keyPrefix: "p", surface })).toEqual(
      [],
    );
    expect(
      renderPublicBlocks({ blockType: "hero" }, { keyPrefix: "p", surface }),
    ).toEqual([]);
  });

  it("keeps an incomplete draft block visible instead of dropping it", () => {
    render(
      <div>
        {renderPublicBlocks(
          [
            {
              blockType: "hero",
              eyebrow: "Draft eyebrow",
              headline: 42,
              primaryCtaLabel: "Give",
            },
            {
              blockType: "faq",
              items: [null, { question: "Only a question", answer: "  " }],
            },
          ],
          { keyPrefix: "draft", surface },
        )}
      </div>,
    );

    expect(screen.getByText("Draft eyebrow")).toBeTruthy();
    expect(screen.getByText("Only a question")).toBeTruthy();
    // No empty heading is announced for a missing headline.
    expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
    // A call to action with no destination is not offered.
    expect(screen.queryByRole("link", { name: "Give" })).toBeNull();
  });

  it("recognises only registered types", () => {
    expect(isPublicBlockType("hero")).toBe(true);
    expect(isPublicBlockType("carousel")).toBe(false);
    expect(isPublicBlockType("constructor")).toBe(false);
    expect(isPublicBlockType(undefined)).toBe(false);
  });
});

// Council round 2, B6: stored hrefs are untrusted. The parse step keeps only
// what `sanitizePublicCmsHref` accepts, so no surface, today's preview or
// WP7's public renderer, is ever handed a script link, or a path that a
// browser would resolve to another host. A full https address is allowed.
describe("stored links", () => {
  function actionsFor(href: string) {
    const rendered = renderPublicBlocks(
      [
        { ...EXAMPLE_BLOCKS.hero, primaryCtaHref: href },
        { ...EXAMPLE_BLOCKS["call-to-action"], buttonHref: href },
      ],
      { keyPrefix: "links", surface },
    );

    render(<div>{rendered}</div>);

    const links = screen
      .queryAllByRole("link")
      .map((link) => link.getAttribute("href"));

    cleanup();

    return links;
  }

  it.each([
    // oxlint-disable-next-line no-script-url -- AL-2728: Both public block actions must drop the literal script URL.
    ["a javascript: URL", "javascript:alert(1)"],
    ["a javascript: URL with spacing and case", "  JavaScript:alert(1)"],
    ["a protocol-relative URL", "//evil.example/give"],
    [
      "a protocol-relative URL written with a backslash",
      "/\\evil.example/give",
    ],
    ["a data: URL", "data:text/html,<script>alert(1)</script>"],
  ])("drops %s", (_label, href) => {
    expect(actionsFor(href)).toEqual([]);
  });

  it.each([
    ["a site path", "/give/monthly"],
    ["an https URL", "https://example.org/more"],
    ["an anchor", "#ways-to-give"],
  ])("keeps %s", (_label, href) => {
    expect(actionsFor(href)).toEqual([href, href]);
  });

  it.each([
    ["https: with no host", "https:team"],
    ["https: with no host and a dot", "https:./team"],
    ["https: with one slash", "https:/team"],
  ])("writes %s as the root address the parse step judged", (_label, href) => {
    expect(actionsFor(href)).toEqual(["/team", "/team"]);
  });
});

describe("Private form preview", () => {
  it("does not render a form from release data", () => {
    expect(
      renderPublicBlocks(
        [{ blockType: "form", definition: newPublicForm("general_inquiry") }],
        { keyPrefix: "p", surface },
      ),
    ).toEqual([]);
  });

  it("links errors, focuses the summary, keeps values and never sends a valid answer", () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response());

    const { container } = render(
      <PublicFormPreview
        title="Contact"
        definition={newPublicForm("general_inquiry")}
      />,
    );

    const email = screen.getByLabelText("Email for our reply");
    const message = screen.getByLabelText("How can we help?");
    const send = screen.getByRole("button", { name: "Send message" });

    expect(screen.getByLabelText(/Name .*optional/)).toBeTruthy();
    expect(container.querySelector("form")?.getAttribute("method")).toBe(
      "dialog",
    );
    fireEvent.change(message, { target: { value: "A private question" } });
    fireEvent.click(send);
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    expect(
      screen
        .getByRole("link", { name: /Email for our reply/ })
        .getAttribute("href"),
    ).toBe(`#${email.id}`);
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(message).toHaveProperty("value", "A private question");
    fireEvent.change(email, { target: { value: "sam@example.org" } });
    fireEvent.click(send);
    expect(screen.getByText("Preview only. Nothing was sent.")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    request.mockRestore();
  });

  it.each(["short", "long", "single", "multiple", "date", "checkbox"] as const)(
    "associates the label, help and error for %s",
    (type) => {
      const definition = newPublicForm("general_inquiry");

      definition.questions.push({
        id: crypto.randomUUID(),
        label: "Extra question",
        type,
        help: "Some help",
        required: true,
        choices:
          type === "single" || type === "multiple"
            ? [
                { id: crypto.randomUUID(), label: "First" },
                { id: crypto.randomUUID(), label: "Second" },
              ]
            : undefined,
      });
      render(<PublicFormPreview title="Contact" definition={definition} />);
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));

      const target = screen
        .getByRole("link", { name: /Extra question/ })
        .getAttribute("href");

      const control = document.querySelector(target ?? "missing");

      expect(control?.getAttribute("aria-describedby")).toContain(
        screen.getByText("Some help").id,
      );
      expect(control?.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByText("Extra question")).toBeTruthy();
    },
  );
});
