export type SerializedPublicMedia = {
  id: string | null;
  alt: string | null;
  url: string | null;
  thumbnailURL: string | null;
  cardURL: string | null;
  width: number | null;
  height: number | null;
  mimeType: string | null;
  filename?: string;
  caption?: string;
};

export type SerializedPublicMediaValue =
  | SerializedPublicMedia
  | string
  | number
  | null;

export type SerializedPublicBlockBase = {
  id: string | null;
  blockName: string | null;
};

export type SerializedPublicHeroBlock = SerializedPublicBlockBase & {
  blockType: "hero";
  eyebrow: string | null;
  headline: string;
  subheading: string | null;
  backgroundImage: SerializedPublicMediaValue;
  primaryCtaLabel: string | null;
  primaryCtaHref: string | null;
};

export type SerializedPublicCallToActionBlock = SerializedPublicBlockBase & {
  blockType: "call-to-action";
  headline: string;
  copy: string | null;
  buttonLabel: string | null;
  buttonHref: string | null;
  openInNewTab: boolean;
};

export type SerializedPublicRichTextBlock = SerializedPublicBlockBase & {
  blockType: "rich-text";
  heading: string | null;
  body: unknown;
};

export type SerializedPublicMediaFeatureBlock = SerializedPublicBlockBase & {
  blockType: "media-feature";
  title: string | null;
  body: string | null;
  media: SerializedPublicMediaValue;
  mediaCaption: string | null;
};

export type SerializedPublicFaqItem = {
  id: string | null;
  question: string;
  answer: string;
};

export type SerializedPublicFaqBlock = SerializedPublicBlockBase & {
  blockType: "faq";
  heading: string | null;
  items: SerializedPublicFaqItem[];
};

export type SerializedPublicImpactStat = {
  id: string | null;
  value: string;
  label: string;
  description: string | null;
};

export type SerializedPublicImpactStatsBlock = SerializedPublicBlockBase & {
  blockType: "impact-stats";
  heading: string | null;
  items: SerializedPublicImpactStat[];
};

export type SerializedPublicTestimonialBlock = SerializedPublicBlockBase & {
  blockType: "testimonial";
  quote: string;
  attribution: string | null;
};

export type SerializedPublicLayoutBlock =
  | SerializedPublicHeroBlock
  | SerializedPublicCallToActionBlock
  | SerializedPublicRichTextBlock
  | SerializedPublicMediaFeatureBlock
  | SerializedPublicFaqBlock
  | SerializedPublicImpactStatsBlock
  | SerializedPublicTestimonialBlock;

export type SerializedPublicPage = {
  id: string;
  title: string;
  slug: string;
  summary: string | null;
  content: unknown;
  layout: SerializedPublicLayoutBlock[] | null;
  pageType: string | null;
  missionaryId: string | null;
  fundId: string | null;
  legacyContentFallback: boolean | null;
  updatedAt?: string;
};

export type SerializedPublicNavigationItem = {
  id: string | null;
  label: string;
  href: string | null;
  openInNewTab: boolean;
};

export type SerializedPublicNavigation = {
  id: string;
  label: string;
  items: SerializedPublicNavigationItem[];
  updatedAt?: string;
};

export type SerializedPublicUpdate = {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  content: unknown;
  missionaryId: string | null;
  publishedAt: string | null;
  updatedAt?: string;
};

export type SerializedPublicTenantSummary = {
  slug: string | null;
};
