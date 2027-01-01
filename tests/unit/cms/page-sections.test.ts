import { describe, expect, it } from "vitest";
import { serializePublishedPageLike } from "../../../apps/admin/src/cms/preview/serialize-published-page";
import {
  readLinkAddresses,
  serializePageForPublish,
} from "../../../apps/admin/src/cms/publish-serializer";
import { sectionRefusals } from "../../../apps/admin/src/cms/section-rules";
import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const fund = "77777777-7777-4777-8777-777777777777";
const href = `/checkout?fund_id=${fund}`;
const card = { title: "Water", text: "A new well" };
const faq = { question: "Where?", answer: "Near the school" };
const number = { label: "Villages", value: "Nearly 20" };

function page(block: JsonBodyObject) {
  return { title: "Our work", slug: "our-work", layout: [block] };
}

function publish(block: JsonBodyObject) {
  return serializePageForPublish(page(block), {
    mediaAltById: new Map(),
    sitePagePaths: new Map(),
  });
}

describe("Page sections", () => {
  it.each([
    [
      { blockType: "faq", items: [faq, { ...faq, answer: " " }] },
      "FAQ > Item 2 > Answer — Write some visible text.",
    ],
    [
      { blockType: "impact-stats", items: [number, { ...number, value: "" }] },
      "Impact Stats > Item 2 > Value — Write some visible text.",
    ],
    [
      { blockType: "cards", items: [{ ...card, buttonHref: "/about" }] },
      "Card 1 > Link label — Write some visible text.",
    ],
    [
      { blockType: "cards", items: [card], heading: "x".repeat(121) },
      "Cards > Heading — Use 120 characters or fewer.",
    ],
    [
      { blockType: "cards", items: [] },
      "Cards > Items — Add at least one item.",
    ],
  ])("names the visible section and field for %j", (section, reason) => {
    expect(() => publish(section)).toThrow(`Section 1 > ${reason}`);
  });

  it("records the current path for repaired and replaced card links and keeps their query and fragment", () => {
    const section = {
      blockType: "cards",
      items: [
        { ...card, buttonLabel: "Read", buttonHref: "/fixed?view=full#dates" },
        { ...card, buttonLabel: "Visit", buttonHref: "/camp#news" },
        { ...card, buttonLabel: "Give", buttonHref: href },
        card,
      ],
    };

    const result = serializePageForPublish(page(section), {
      mediaAltById: new Map(),
      sitePagePaths: new Map(),
      oldLinks: new Map([
        ["/fixed?view=full#dates", "/guide?view=full#dates"],
        ["/camp#news", "/guide#news"],
      ]),
    });

    expect(readLinkAddresses(result.body)).toEqual([
      "/guide?view=full#dates",
      "/guide#news",
      href,
    ]);
    expect(result.referencedPagePaths).toEqual(["/guide"]);
    expect(result.referencedFundIds).toEqual([fund]);
  });

  it("uses the same card links in draft checks, preview and the screened release without private identities", () => {
    const section = {
      blockType: "cards",
      heading: "Our teams",
      introduction: "Join us",
      items: [
        {
          id: "private",
          ...card,
          buttonLabel: "Give",
          buttonHref: href,
          openInNewTab: true,
        },
        { ...card, buttonLabel: "About", buttonHref: "/about" },
      ],
    };

    const result = publish(section);

    const projected = {
      blockType: "cards",
      schemaVersion: 1,
      heading: "Our teams",
      introduction: "Join us",
      items: [
        { ...card, buttonLabel: "Give", buttonHref: href, openInNewTab: true },
        {
          ...card,
          buttonLabel: "About",
          buttonHref: "/about",
          openInNewTab: false,
        },
      ],
    };

    expect(result.body.blocks).toEqual([projected]);
    expect(serializePublishedPageLike(page(section)).layout).toEqual([
      { ...projected, id: null, blockName: null },
    ]);
    expect(result.referencedFundIds).toEqual([fund]);
    expect(result.referenceSources.funds.get(fund)).toEqual(['Card "Water"']);
    expect(result.referencedPagePaths).toContain("/about");
    expect(readLinkAddresses(result.body)).toEqual([href, "/about"]);
  });

  it.each([
    ["cards", card, "title"],
    ["cards", card, "text"],
    ["faq", faq, "question"],
    ["faq", faq, "answer"],
    ["impact-stats", number, "label"],
    ["impact-stats", number, "value"],
  ] as const)(
    "names a blank or invisible field in %s %j %s",
    (blockType, row, field) => {
      for (const blank of [null, undefined, "  ", "\u200B\u2060\uFE0F\u3164"]) {
        const section = { blockType, items: [{ ...row, [field]: blank }] };
        const [problem] = sectionRefusals([section]);
        expect(problem?.path).toBe(`layout.0.items.0.${field}`);
        expect(problem?.message).toMatch(
          new RegExp(`${field}.*Write some visible text`, "i"),
        );
        expect(() => publish(section)).toThrow(/Write some visible text/);
      }
    },
  );

  it("distinguishes unknown fields from blank link labels", () => {
    const errors = (extra: JsonBodyObject) =>
      sectionRefusals([{ blockType: "cards", items: [{ ...card, ...extra }] }]);

    expect(errors({ unknown: "yes" })[0]?.message).toContain(
      "Use only the fields shown in this section.",
    );
    expect(
      errors({ buttonHref: "/about", buttonLabel: "\u200B" })[0]?.message,
    ).toMatch(/link label.*Write some visible text/i);
  });

  it("limits a card address to 2048 characters", () => {
    const errors = (extra: JsonBodyObject) =>
      sectionRefusals([{ blockType: "cards", items: [{ ...card, ...extra }] }]);

    const link = { buttonLabel: "Read", buttonHref: `/${"a".repeat(2047)}` };
    expect(errors(link)).toEqual([]);
    expect(
      errors({ ...link, buttonHref: `${link.buttonHref}a` })[0]?.message,
    ).toContain("2048");
  });

  it.each([
    { title: " " },
    { text: "" },
    { title: "a".repeat(121) },
    { text: "a".repeat(601) },
    { buttonLabel: "Read" },
    { buttonHref: "/read" },
    { buttonLabel: "Read", buttonHref: "//example.org" },
    { buttonLabel: "a".repeat(121), buttonHref: "/read" },
    { openInNewTab: "yes" },
    { picture: "x" },
    { columns: [] },
    { style: "red" },
  ])(
    "refuses incomplete, unsafe and unbounded cards in drafts and publication %j",
    (change) => {
      const section = { blockType: "cards", items: [{ ...card, ...change }] };
      expect(sectionRefusals([section])).not.toHaveLength(0);
      expect(() => publish(section)).toThrow(/card/i);
    },
  );

  it.each([
    ["cards", 12, card],
    ["faq", 30, faq],
    ["impact-stats", 8, number],
  ] as const)("bounds %s without cutting off a row", (blockType, max, row) => {
    const section = (length: number) => ({
      blockType,
      items: Array.from({ length }, (_, i) => ({ ...row, id: String(i) })),
    });

    expect(sectionRefusals([section(0)])[0]?.message).toMatch(/at least one/i);
    expect(sectionRefusals([section(1)])).toEqual([]);
    expect(sectionRefusals([section(max)])).toEqual([]);
    expect(sectionRefusals([section(max + 1)])[0]?.message).toContain(
      String(max),
    );
    expect(() => publish(section(0))).toThrow(/at least one/i);
  });

  it.each([
    ["faq", faq, "question", 300],
    ["faq", faq, "answer", 2000],
    ["impact-stats", number, "label", 120],
    ["impact-stats", number, "value", 40],
    ["impact-stats", number, "description", 300],
  ] as const)(
    "respects the saved %s row when %s has an overlong %s",
    (blockType, row, key, max) => {
      const original = {
        id: "saved",
        blockType,
        items: [
          { ...row, id: "old", [key]: "a".repeat(max + 2) },
          { ...row, id: "other" },
        ],
      };

      const adjusted = (size: number) => ({
        ...original,
        items: [
          { ...row, id: "other" },
          { ...row, id: "old", [key]: "a".repeat(size) },
        ],
      });

      expect(sectionRefusals([adjusted(max)])).toEqual([]);
      expect(sectionRefusals([adjusted(max + 1)])[0]?.message).toContain(
        String(max),
      );
      expect(sectionRefusals([adjusted(max + 1)], [original])).toEqual([]);
      expect(
        sectionRefusals([adjusted(max + 3)], [original])[0]?.message,
      ).toContain(String(max));
      expect(JSON.stringify(publish(original).body)).toContain(
        "a".repeat(max + 2),
      );
    },
  );

  it("retains all of a long saved list after reordering and refuses to extend it or copy its allowance", () => {
    const old = {
      blockType: "faq",
      id: "saved",
      heading: "字".repeat(140),
      items: Array.from({ length: 31 }, (_, i) => ({ ...faq, id: String(i) })),
    };

    const next = {
      ...old,
      items: Array.from({ length: 31 }, (_, i) => ({
        ...faq,
        id: String(30 - i),
      })),
    };

    expect(sectionRefusals([next], [old])).toEqual([]);
    expect(
      sectionRefusals([{ ...next, items: [...next.items, faq] }], [old])[0]
        ?.message,
    ).toContain("30");
    expect(sectionRefusals([{ ...next, id: "copy" }], [old])).not.toHaveLength(
      0,
    );
    expect(publish(next).body.blocks).toEqual([
      {
        blockType: "faq",
        schemaVersion: 1,
        heading: old.heading,
        items: Array.from({ length: 31 }, () => faq),
      },
    ]);
    expect(serializePublishedPageLike(page(next)).layout).toMatchObject([
      { heading: old.heading, items: Array.from({ length: 31 }, () => faq) },
    ]);
  });

  it("publishes the full answer of a historical question without a row identity", () => {
    const old = {
      blockType: "faq",
      items: [{ question: "When?", answer: "字".repeat(2500) }],
    };

    expect(publish(old).body.blocks).toMatchObject([old]);
  });

  it("refuses to save an unsupported section in a new draft", () => {
    expect(sectionRefusals([{ blockType: "carousel" }])[0]?.message).toMatch(
      /carousel.*replace/i,
    );
  });

  it("keeps the Hero first and singular and section identities distinct", () => {
    const hero = { blockType: "hero", headline: "Welcome" };
    const section = { blockType: "cards", id: "one", items: [card] };
    expect(sectionRefusals([hero, hero])[0]?.message).toMatch(/hero/i);
    expect(sectionRefusals([section, hero])[0]?.message).toMatch(/first/i);
    expect(sectionRefusals([section, section])).not.toHaveLength(0);
    expect(sectionRefusals([section, { ...section, id: "two" }])).toEqual([]);
  });
});
