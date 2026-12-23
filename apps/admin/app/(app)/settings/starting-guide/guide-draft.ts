import { GUIDE_LIMITS } from "@asym/api/starting-guide/answer";

import type { GuideContent } from "@asym/api/starting-guide/answer";

export interface EditedSuggestion {
  readonly key: string;
  readonly heading: string;
  readonly advice: string;
}

export interface EditedGuide {
  readonly title: string;
  readonly introduction: string;
  readonly suggestions: readonly EditedSuggestion[];
}

export const EMPTY_GUIDE: GuideContent = {
  title: "",
  introduction: "",
  suggestions: [],
};

export const newSuggestion = (): EditedSuggestion => ({
  key: crypto.randomUUID(),
  heading: "",
  advice: "",
});

export const startEditing = (content: GuideContent): EditedGuide => ({
  ...content,
  suggestions: content.suggestions.map((suggestion) => ({
    ...newSuggestion(),
    ...suggestion,
  })),
});

export const contentOf = (guide: EditedGuide): GuideContent => ({
  title: guide.title,
  introduction: guide.introduction,
  suggestions: guide.suggestions.map(({ heading, advice }) => ({
    heading,
    advice,
  })),
});

export const sameContent = (one: GuideContent, other: GuideContent) =>
  one.title === other.title &&
  one.introduction === other.introduction &&
  one.suggestions.length === other.suggestions.length &&
  one.suggestions.every(
    ({ heading, advice }, index) =>
      heading === other.suggestions[index]?.heading &&
      advice === other.suggestions[index].advice,
  );

export const lengthOf = (text: string) => [...text].length;

export const isTooLong = ({ title, introduction, suggestions }: GuideContent) =>
  lengthOf(title) > GUIDE_LIMITS.title ||
  lengthOf(introduction) > GUIDE_LIMITS.introduction ||
  suggestions.some(
    ({ heading, advice }) =>
      lengthOf(heading) > GUIDE_LIMITS.heading ||
      lengthOf(advice) > GUIDE_LIMITS.advice,
  );

export function missingToOffer(guide: GuideContent): string | null {
  if (!guide.title.trim()) {
    return "Add a title before you publish.";
  }

  if (guide.suggestions.length === 0) {
    return "Add at least one suggestion before you publish.";
  }

  return guide.suggestions.every(
    ({ heading, advice }) => heading.trim() && advice.trim(),
  )
    ? null
    : "Give every suggestion a heading and advice before you publish.";
}

export function moved<Entry>(
  entries: readonly Entry[],
  from: number,
  to: number,
): Entry[] {
  const next = [...entries];
  next.splice(to, 0, ...next.splice(from, 1));

  return next;
}
