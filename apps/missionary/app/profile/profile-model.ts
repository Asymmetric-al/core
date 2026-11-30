import { custodyImagePath } from "@asym/database/media-address";

export const TAGLINE_MAX_LENGTH = 100;
export const BIO_MIN_WORDS = 200;
export const BIO_MAX_WORDS = 600;
export const BIO_MAX_CHARS = 3500;

/** Live preview frame sizes (scaled to container in profile preview column). */
export const MOBILE_PREVIEW_WIDTH = 320;
export const MOBILE_PREVIEW_HEIGHT = 568;
export const DESKTOP_PREVIEW_WIDTH = 400;
export const DESKTOP_PREVIEW_HEIGHT = 300;

export type PreviewMode = "mobile" | "desktop";

export const PROFILE_REVIEW_LABELS = {
  submitted: "Waiting for review",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
} as const;

export interface ProfileData {
  displayName: string;
  revisionId: string;
  reviewState: keyof typeof PROFILE_REVIEW_LABELS | "";
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  location: string;
  ministryFocus: string;
  bio: string;
  facebook: string;
  instagram: string;
  twitter: string;
  youtube: string;
  website: string;
  avatarUrl: string;
  coverUrl: string;
}

export interface ValidationErrors {
  firstName?: string;
  lastName?: string;
  phone?: string;
  website?: string;
  ministryFocus?: string;
  bio?: string;
}

export const initialProfile: ProfileData = {
  displayName: "",
  revisionId: "",
  reviewState: "",
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  location: "",
  ministryFocus: "",
  bio: "",
  facebook: "",
  instagram: "",
  twitter: "",
  youtube: "",
  website: "",
  avatarUrl: "",
  coverUrl: "",
};

type JsonObject = Record<string, unknown>;

export function asObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null
    ? (value as JsonObject)
    : null;
}

export function asString(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function mapApiProfileToProfileData(apiProfile: unknown): ProfileData {
  const profile = asObject(apiProfile);
  const missionary = asObject(profile?.missionary);
  const revision = asObject(profile?.public_revision);
  const state = revision?.state;
  const socialLinks = asObject(missionary?.social_links);

  return {
    displayName: asString(profile?.display_name),
    revisionId: asString(revision?.id),
    reviewState:
      state === "submitted" ||
      state === "approved" ||
      state === "rejected" ||
      state === "withdrawn"
        ? state
        : "",
    firstName: asString(profile?.first_name),
    lastName: asString(profile?.last_name),
    email: asString(profile?.email),
    phone: asString(missionary?.phone),
    location: asString(missionary?.location),
    ministryFocus: asString(missionary?.tagline),
    bio: asString(missionary?.bio),
    facebook: asString(socialLinks?.facebook),
    instagram: asString(socialLinks?.instagram),
    twitter: asString(socialLinks?.twitter),
    youtube: asString(socialLinks?.youtube),
    website: asString(socialLinks?.website),
    avatarUrl: custodyImagePath(profile?.avatar_url) ?? "",
    coverUrl: "",
  };
}

export function countWords(text: string) {
  return text
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0).length;
}
