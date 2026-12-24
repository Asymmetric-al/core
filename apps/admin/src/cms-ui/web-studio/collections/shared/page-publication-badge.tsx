import { Badge } from "@asym/ui/components/shadcn/badge";

import type {
  PagePublicationState,
  PageVisibility,
} from "@asym/api/cms/publish/page-publication";

type PublicationBadge = {
  label: string;
  variant: "info" | "outline" | "success" | "warning";
};

export const NOT_SHOWN_LABEL = "Not showing to visitors";
export const UNCHECKED_LABEL = "Couldn’t check if visitors see it";

export const givingOffLabel = (label: string) => `${label} · Giving is off`;

const UNKNOWN: PublicationBadge = {
  label: "Couldn’t check",
  variant: "outline",
};

const LIVE = {
  public: { label: "Public", variant: "success" },
  shared_by_link: { label: "Shared by link", variant: "success" },
  older_version_public: { label: "Older version public", variant: "warning" },
  older_version_shared_by_link: {
    label: "Older version shared by link",
    variant: "warning",
  },
} as const satisfies Partial<Record<PagePublicationState, PublicationBadge>>;

const NOT_LIVE = {
  editors_only: { label: "Editors only", variant: "info" },
  withdrawn: { label: "Withdrawn", variant: "info" },
  withdrawn_automatically: {
    label: "Withdrawn automatically",
    variant: "warning",
  },
} as const satisfies Record<
  Exclude<PagePublicationState, keyof typeof LIVE>,
  PublicationBadge
>;

function badgeOf(
  state: PagePublicationState | undefined,
  visibility: PageVisibility | undefined,
): PublicationBadge {
  if (!state) {
    return UNKNOWN;
  }

  if (
    state === "editors_only" ||
    state === "withdrawn" ||
    state === "withdrawn_automatically"
  ) {
    return NOT_LIVE[state];
  }

  if (visibility === "shown") {
    return LIVE[state];
  }

  if (visibility === "giving_off") {
    return { label: givingOffLabel(LIVE[state].label), variant: "warning" };
  }

  return visibility === "not_shown"
    ? { label: NOT_SHOWN_LABEL, variant: "warning" }
    : { label: UNCHECKED_LABEL, variant: "outline" };
}

export function PagePublicationStateBadge({
  state,
  visibility,
}: {
  state: PagePublicationState | undefined;
  visibility: PageVisibility | undefined;
}) {
  const { label, variant } = badgeOf(state, visibility);

  return <Badge variant={variant}>{label}</Badge>;
}
