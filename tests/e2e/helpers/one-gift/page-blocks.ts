import type { Locator, Page } from "@playwright/test";
import { z } from "zod";

import type { PublicBlockType } from "@asym/ui/components/public/blocks";

import { aboutBody, WORDS } from "../public-release";
import { requireValue } from "../require-value";

type PageFacts = { picture: string; workerId: string; workerName: string };

type PageBlock = {
  block: (facts: PageFacts) => { blockType: PublicBlockType };
  shows: (page: Page, facts: Pick<PageFacts, "workerName">) => Locator[];
  pictures?: readonly string[];
};

const aboutBlocks = z.array(z.looseObject({ blockType: z.string() }));

function aboutBlock<T extends PublicBlockType>(type: T, picture: string) {
  const block = requireValue(
    aboutBlocks
      .parse(aboutBody(picture).blocks)
      .find(({ blockType }) => blockType === type),
    `the "${type}" block`,
  );

  return { ...block, blockType: type };
}

const story = (name: string) => ({
  root: {
    type: "root",
    version: 1,
    children: [
      {
        type: "paragraph",
        version: 1,
        children: [
          {
            type: "text",
            version: 1,
            format: 0,
            text: `${name} writes about the year's work.`,
          },
        ],
      },
    ],
  },
});

const GALLERY_PICTURES = ["The village school", "The new well"] as const;

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

const words = (page: Page, text: string) =>
  page.getByText(text, { exact: true });

export const PAGE_BLOCKS: Record<PublicBlockType, PageBlock> = {
  hero: {
    block: ({ picture }) => aboutBlock("hero", picture),
    shows: (page) => [heading(page, WORDS.aboutHero)],
    pictures: ["A team at work"],
  },
  "rich-text": {
    block: ({ picture, workerName }) => ({
      ...aboutBlock("rich-text", picture),
      body: story(workerName),
    }),
    shows: (page, { workerName }) => [
      heading(page, WORDS.richHeading),
      words(page, `${workerName} writes about the year's work.`),
    ],
  },
  "media-feature": {
    block: ({ picture }) => aboutBlock("media-feature", picture),
    shows: (page) => [
      heading(page, WORDS.featureTitle),
      words(page, "In the field"),
    ],
    pictures: ["Workers in the field"],
  },
  gallery: {
    block: ({ picture }) => ({
      blockType: "gallery",
      images: GALLERY_PICTURES.map((mediaAlt) => ({
        mediaId: picture,
        mediaAlt,
      })),
    }),
    shows: () => [],
    pictures: GALLERY_PICTURES,
  },
  "call-to-action": {
    block: ({ picture, workerId }) => ({
      ...aboutBlock("call-to-action", picture),
      buttonHref: `/checkout?missionary_id=${workerId}&amount=100&coverFees=0`,
    }),
    shows: (page) => [
      heading(page, WORDS.ctaHeadline),
      page.getByRole("link", { name: WORDS.ctaLabel, exact: true }),
    ],
  },
  cards: {
    block: () => ({
      blockType: "cards",
      heading: "Ways to help",
      introduction: "Two projects need partners this year.",
      items: [
        {
          title: "Clean water",
          text: "A well for the village.",
          buttonLabel: "About the well",
          buttonHref: "/about-us",
          openInNewTab: false,
        },
        { title: "School books", text: "A shelf for every class." },
      ],
    }),
    shows: (page) => [
      heading(page, "Ways to help"),
      words(page, "Two projects need partners this year."),
      heading(page, "Clean water"),
      words(page, "A well for the village."),
      page.getByRole("link", { name: "About the well", exact: true }),
      heading(page, "School books"),
      words(page, "A shelf for every class."),
    ],
  },
  faq: {
    block: ({ picture }) => aboutBlock("faq", picture),
    shows: (page) => [
      heading(page, WORDS.faqQuestion),
      words(page, WORDS.faqAnswer),
    ],
  },
  "impact-stats": {
    block: ({ picture }) => aboutBlock("impact-stats", picture),
    shows: (page) => [
      words(page, WORDS.statValue),
      words(page, WORDS.statLabel),
    ],
  },
  testimonial: {
    block: ({ picture }) => aboutBlock("testimonial", picture),
    shows: (page) => [
      page.getByRole("blockquote").filter({ hasText: WORDS.quote }),
      words(page, WORDS.attribution),
    ],
  },
};

export const workerPageBlocks = (facts: PageFacts) =>
  Object.values(PAGE_BLOCKS).map(({ block }) => block(facts));
