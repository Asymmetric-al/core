import { RESOURCE_LIMITS } from "@asym/api/resource-library/answer";
import { characterCount } from "@asym/api/starting-guide/answer";

import type {
  ResourceDraft,
  ResourceStanding,
} from "@asym/api/resource-library/answer";

export const EMPTY_RESOURCE: ResourceDraft = {
  title: "",
  description: "",
  link: "",
  category: "",
  language: "",
  format: "",
  size: "",
  audience: [],
};

export const WORDS = [
  "title",
  "description",
  "link",
  "category",
  "language",
  "format",
  "size",
] as const;

export const sameResource = (one: ResourceDraft, other: ResourceDraft) =>
  WORDS.every((word) => one[word] === other[word]) &&
  one.audience.length === other.audience.length;

export const isTooLong = (resource: ResourceDraft) =>
  WORDS.some((word) => characterCount(resource[word]) > RESOURCE_LIMITS[word]);

export function missingToPublish(resource: ResourceDraft): string | null {
  if (!resource.title.trim()) {
    return "Add a title before you publish.";
  }

  if (!resource.description.trim()) {
    return "Add a description before you publish.";
  }

  if (!resource.link) {
    return "Add a web address before you publish.";
  }

  return resource.audience.length > 0
    ? null
    : "Choose who can see it before you publish.";
}

export function publishBlock(
  standing: ResourceStanding,
  saved: ResourceDraft,
  unsaved: boolean,
) {
  if (unsaved) {
    return "Save your draft before you publish.";
  }

  if (standing.state === "published" && !standing.unpublishedChanges) {
    return "Missionaries already see this version.";
  }

  return missingToPublish(saved);
}
