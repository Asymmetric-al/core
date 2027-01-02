import { pageVideo, prose } from "../../fixtures/existing-page-text";
import { describe, expect, it } from "vitest";
import {
  videoFromLink,
  videoNode,
  videoUrls,
} from "../../../packages/database/cms-video";
import { serializePageForPublish } from "../../../apps/admin/src/cms/publish-serializer";
import { buildWebStudioPreviewModel } from "../../../apps/admin/src/cms/preview/authenticated-preview";
import { serializePublishedPageLike } from "../../../apps/admin/src/cms/preview/serialize-published-page";
import { pageProseRefusals } from "../../../apps/admin/src/cms/page-prose";
import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const title = "A visit to our library";

const youtube = pageVideo(title, "youtube", 83);

const vimeo = { ...pageVideo(title, "vimeo", 83), hash: "aabbcc1234" };

const options = {
  mediaAltById: new Map<string, string>(),
  sitePagePaths: new Map<string, string>(),
};

function page(...nodes: JsonBodyObject[]) {
  return {
    title: "Projects",
    slug: "project-news",
    layout: [{ blockType: "rich-text", body: prose(...nodes) }],
  };
}

describe("typed video", () => {
  it.each([
    ["https://www.youtube.com/watch?v=Qx9_rBdf-H0&t=83s", youtube],
    ["https://youtu.be/Qx9_rBdf-H0?si=share&t=1m23s", youtube],
    ["https://youtu.be/Qx9_rBdf-H0?t=1M23S", youtube],
    ["https://m.youtube.com/shorts/Qx9_rBdf-H0?start=83", youtube],
    ["https://youtube.com/live/Qx9_rBdf-H0#t=83", youtube],
    ["https://www.youtube-nocookie.com/embed/Qx9_rBdf-H0?start=83", youtube],
    ["https://vimeo.com/123456789/aabbcc1234#t=1m23s", vimeo],
    ["https://vimeo.com/manage/videos/123456789/aabbcc1234#t=83s", vimeo],
    ["https://player.vimeo.com/video/123456789?h=aabbcc1234#t=83s", vimeo],
    [
      "https://www.youtube.com/watch?v=Qx9_rBdf-H0&list=PL3A5&index=3&pp=ygUH&t=83s",
      youtube,
    ],
    ["https://youtube.com/watch?v=Qx9_rBdf-H0&autoplay=1&start=83", youtube],
    ["https://vimeo.com/123456789/aabbcc1234?fl=pl&fe=sh#t=83s", vimeo],
    [
      "https://www.vimeo.com/123456789?share=copy",
      { ...youtube, provider: "vimeo", videoId: "123456789", start: 0 },
    ],
  ] as const)("keeps only the canonical fields in %s", (link, expected) => {
    expect(videoFromLink(link, title, "captions")).toEqual(expected);
  });

  it.each([
    "manage/videos",
    "channels/library",
    "groups/library/videos",
    "showcase/512/video",
  ])("reads a Vimeo link from %s", (route) => {
    expect(
      videoFromLink(
        `https://vimeo.com/${route}/123456789#t=83S`,
        title,
        "captions",
      ),
    ).toEqual({ ...youtube, provider: "vimeo", videoId: "123456789" });
  });

  it.each([
    "http://youtu.be/Qx9_rBdf-H0",
    "https://youtube.com.example.com/watch?v=Qx9_rBdf-H0",
    "https://example.org@youtube.com/watch?v=Qx9_rBdf-H0",
    "https://youtu.be:8080/Qx9_rBdf-H0",
    "https://youtube.com/watch?v=Qx9_rBdf-H0&v=Qx9_rBdf-H0",
    "https://youtu.be/Qx9_rBdf-H0?t=5&t=9",
    "https://youtu.be/Qx9_rBdf-H0?t=86401",
    "https://youtu.be/Qx9_rBdf-H0?start=-1",
    "https://youtu.be/Qx9_rBdf-H0?start=1.5",
    "https://youtu.be/short",
    "https://vimeo.com/0012",
    "https://vimeo.com/123456789/no",
    "https://vimeo.com/123456789/aabbcc1234?h=abcdef1234",
    "https://vimeo.com/123456789/extra/path",
    "https://player.vimeo.com/video/123456789#autoplay=1",
    "<iframe src='https://vimeo.com/1'></iframe>",
  ])("refuses %s", (link) => {
    expect(videoFromLink(link, title, "captions")).toBeNull();
  });

  it("requires an accessible title and a disposition, allowing an explicit bounded start", () => {
    const link = "https://youtu.be/Qx9_rBdf-H0";
    expect(videoFromLink(link, "  ", "captions")).toBeNull();
    expect(videoFromLink(link, "\u3164", "captions")).toBeNull();
    expect(videoFromLink(link, title, "")).toBeNull();
    expect(videoFromLink(link, title, "equivalent", 86_400)).toEqual({
      ...youtube,
      disposition: "equivalent",
      start: 86_400,
    });
    expect(videoFromLink(link, title, "captions", 86_401)).toBeNull();
    expect(videoFromLink(`${link}?t=86401`, title, "captions", 1)).toBeNull();
  });

  it("uses no player parameters taken from the pasted link", () => {
    expect(videoUrls(videoNode.parse(youtube))).toMatchObject({
      embed: "https://www.youtube-nocookie.com/embed/Qx9_rBdf-H0?start=83",
      watch: "https://www.youtube.com/watch?v=Qx9_rBdf-H0&t=83s",
    });
    expect(videoUrls(videoNode.parse(vimeo))).toMatchObject({
      embed:
        "https://player.vimeo.com/video/123456789?h=aabbcc1234&dnt=1#t=83s",
      watch: "https://vimeo.com/123456789/aabbcc1234#t=83s",
    });
  });

  it.each([
    { fallback: true, sections: true, active: false },
    { fallback: false, sections: true, active: false },
    { fallback: false, sections: false, active: false },
    { fallback: undefined, sections: false, active: false },
    { fallback: true, sections: false, active: true },
  ])(
    "matches the published body with fallback=$fallback and sections=$sections",
    ({ fallback, sections, active }) => {
      const draft = page(vimeo);

      const doc = {
        ...draft,
        legacyContentFallback: fallback,
        layout: sections ? draft.layout : [],
        content: prose(youtube),
      };

      const preview = buildWebStudioPreviewModel({ collection: "pages", doc });
      const published = serializePageForPublish(doc, options).body;
      expect(published.content).toEqual(active ? prose(youtube) : null);
      expect(preview.content).toEqual(published.content);
      expect(preview.layout).toMatchObject(doc.layout);
    },
  );

  it.each([
    [
      { blockType: "media-feature", media: null, title: "Hello" },
      "Media Feature > Media",
    ],
    [
      { blockType: "testimonial", quote: "Thanks", attribution: "" },
      "Testimonial > Attribution",
    ],
    [
      { blockType: "testimonial", quote: "", attribution: "Jo" },
      "Testimonial > Quote",
    ],
    [{ blockType: "rich-text", body: null }, "Rich Text > Body"],
    [{ blockType: "hero", headline: "" }, "Hero > Headline"],
    [
      { blockType: "call-to-action", buttonLabel: "Help", buttonHref: "/help" },
      "Call To Action > Headline",
    ],
    [
      { blockType: "call-to-action", headline: "Join us", buttonHref: "/help" },
      "Call To Action > Button text",
    ],
    [
      { blockType: "call-to-action", headline: "Join us", buttonLabel: "Help" },
      "Call To Action > Button link",
    ],
  ] as const)(
    "refuses an incomplete %j instead of releasing the hidden Body",
    (section, field) => {
      const doc = {
        ...page(),
        legacyContentFallback: true,
        content: prose({
          type: "paragraph",
          version: 1,
          children: [{ type: "text", version: 1, text: "Old body" }],
        }),
        layout: [section],
      };

      const preview = buildWebStudioPreviewModel({ collection: "pages", doc });
      expect(preview.content).toBeNull();
      expect(preview.bodyNotice).toContain("Only the sections");
      expect(() => serializePageForPublish(doc, options)).toThrow(
        `Section 1 > ${field} —`,
      );
    },
  );

  it("keeps a complete Hero and refuses to drop an incomplete section after it", () => {
    const hero = { blockType: "hero", headline: "Welcome" };

    const doc = {
      ...page(),
      legacyContentFallback: true,
      content: prose(youtube),
      layout: [hero],
    };

    expect(
      buildWebStudioPreviewModel({ collection: "pages", doc }).content,
    ).toBeNull();
    expect(serializePageForPublish(doc, options).body).toMatchObject({
      blocks: [hero],
      content: null,
    });
    expect(() =>
      serializePageForPublish(
        {
          ...doc,
          layout: [hero, { blockType: "rich-text", body: null }],
        },
        options,
      ),
    ).toThrow("Section 2 > Rich Text > Body");
  });

  it("uses the same screened title and typed identity in preview, the body fallback and a released section", () => {
    const doc = page(vimeo);
    expect(pageProseRefusals(doc)).toEqual([]);
    expect(serializePageForPublish(doc, options).body.blocks).toMatchObject(
      doc.layout,
    );
    expect(serializePublishedPageLike(doc).layout).toMatchObject(doc.layout);
    expect(
      serializePageForPublish(
        {
          ...doc,
          layout: [],
          legacyContentFallback: true,
          content: prose(youtube),
        },
        options,
      ).body.content,
    ).toEqual(prose(youtube));
  });

  it.each([
    { version: 2 },
    { html: "<iframe>" },
    { url: "https://example.com" },
    { provider: "custom" },
    { videoId: "invalid" },
    { hash: "aabbcc1234" },
    { start: 86_401 },
    { start: 0.1 },
    { disposition: null },
    { children: [] },
    { children: [{ type: "text", version: 1, text: " " }] },
    { children: [{ type: "text", version: 1, text: "<img src=x>" }] },
    { autoplay: true },
    { style: "red" },
  ])("refuses forged video data on save and publish %j", (change) => {
    const node = { ...youtube, ...change };
    expect(videoNode.safeParse(node).success).toBe(false);
    const doc = page(node);
    expect(pageProseRefusals(doc)).not.toHaveLength(0);
    expect(() => serializePageForPublish(doc, options)).toThrow(/video|text/i);
    expect(pageProseRefusals({ content: prose(node) })).not.toHaveLength(0);
  });

  it("leaves unfamiliar nodes and long, deep or plentiful text to the editor, and to the size limits of a published page", () => {
    const written = (characters: number) => {
      let deep: JsonBodyObject = {
        type: "text",
        text: "a".repeat(characters),
      };

      for (let i = 0; i < 16; i += 1) {
        deep = { type: "paragraph", children: [deep] };
      }

      return page(
        youtube,
        deep,
        { type: "custom" },
        ...Array.from({ length: 5001 }, () => ({ type: "horizontalrule" })),
      );
    };

    expect(pageProseRefusals(written(270_000))).toEqual([]);
    expect(
      serializePageForPublish(written(90_000), options).body.blocks,
    ).toMatchObject([{ blockType: "rich-text" }]);
    expect(() => serializePageForPublish(written(270_000), options)).toThrow(
      "This page is too long to publish. Split it into two pages. The text in section 1 is too long.",
    );
  });

  it("gives a repair for each text with two videos, including the page body", () => {
    const doc = { ...page(youtube, vimeo), content: prose(vimeo, youtube) };

    const message =
      "Use one video here. For more videos, put one in each Rich Text section and copy any Body text into those sections before publishing.";

    expect(pageProseRefusals(doc)).toEqual([
      { path: "content", message },
      { path: "layout.0.body", message },
    ]);
    expect(() => serializePageForPublish(doc, options)).toThrow(message);
  });

  it("checks a video in body text even with sections active", () => {
    const doc = { ...page(youtube), content: prose({ ...youtube, start: -1 }) };
    expect(() => serializePageForPublish(doc, options)).toThrow(/video/i);
  });

  it("rejects a video below another node, even a second root", () => {
    for (const type of ["paragraph", "root", "custom"]) {
      const doc = page({ type, children: [youtube] });
      expect(pageProseRefusals(doc)).not.toHaveLength(0);
      expect(() => serializePageForPublish(doc, options)).toThrow(/video/i);
    }
  });
});
