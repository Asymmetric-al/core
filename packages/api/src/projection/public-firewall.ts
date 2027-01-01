import { isIdentityProtected, effectiveSensitivity } from "./security-level";

import type { FieldPolicySet } from "../field-policies/reader";

export const WITHHELD_WORKER_FUND_NAME = "Project";

type Text = string | null | undefined;

export type PublicationSubject = Readonly<{
  security_level?: Text;
  do_not_publish?: boolean | null;
  public_alias?: Text;
  public_name?: Text;
  display_name?: Text;
  legal_name?: Text;
  bio?: Text;
  photo?: Text;
  country?: Text;
  location?: Text;
}>;

export type PublicReachCeiling = "not_public" | "link_only" | "listed";

export type PublicProjection =
  | Readonly<{ publishable: false; reachCeiling: "not_public" }>
  | Readonly<{
      publishable: true;
      reachCeiling: Exclude<PublicReachCeiling, "not_public">;
      name: string;
      bio?: string;
      photo?: string;
      country?: string;
      location?: string;
    }>;

export type PublicFundFacts = Readonly<{
  name: string;
  slug?: string | null;
  statement_descriptor?: string | null;
}>;

const NOT_PUBLIC = Object.freeze({
  publishable: false,
  reachCeiling: "not_public",
} as const);

const NAME_PART_MIN = 3;
const IDENTIFYING_FIELDS = ["photo", "country", "location"] as const;

type PublicDetails = Partial<
  Record<"bio" | (typeof IDENTIFYING_FIELDS)[number], string>
>;

function words(value: Text): string[] {
  return (value ?? "")
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function namesInFull(value: string, legal: readonly string[]): boolean {
  const shown = words(value);
  const joined = shown.join("");

  return (
    legal.length > 0 &&
    (legal.every((part) => shown.includes(part)) ||
      (legal.length > 1 &&
        (joined.includes(legal.join("")) ||
          joined.includes([...legal].reverse().join("")))))
  );
}

function leaksLegalName(value: string, legalName: Text, alias: Text): boolean {
  const legal = words(legalName);
  const approved = new Set(words(alias));
  const shown = words(value);

  return (
    namesInFull(value, legal) ||
    legal.some(
      (part) =>
        part.length >= NAME_PART_MIN &&
        !approved.has(part) &&
        shown.includes(part),
    )
  );
}

function publicName(subject: PublicationSubject): string | null {
  const isProtected = isIdentityProtected(subject.security_level);

  const name = [
    subject.public_alias,
    subject.public_name,
    isProtected ? null : subject.display_name,
  ]
    .map((candidate) => candidate?.trim())
    .find(Boolean);

  return name && !(isProtected && namesInFull(name, words(subject.legal_name)))
    ? name
    : null;
}

function publicCategory(
  policies: FieldPolicySet | undefined,
  field: string,
): string | null {
  if (!policies) {
    return "public";
  }

  const policy =
    policies.surface === "public" ? policies.get(field) : undefined;

  return policy?.surface === "public" &&
    policy.fieldKey === field &&
    policy.visible
    ? policy.sensitivityCategory
    : null;
}

export function toPublicProjection(
  subject: PublicationSubject,
  policies?: FieldPolicySet,
): PublicProjection {
  const name = publicName(subject);

  if (
    subject.do_not_publish !== false ||
    name === null ||
    publicCategory(policies, "public_name") !== "public"
  ) {
    return NOT_PUBLIC;
  }

  const level = subject.security_level;
  const isProtected = isIdentityProtected(level);
  const shown: PublicDetails = {};
  const bio = subject.bio?.trim();

  if (
    bio &&
    publicCategory(policies, "bio") === "public" &&
    !(isProtected && leaksLegalName(bio, subject.legal_name, name))
  ) {
    shown.bio = bio;
  }

  for (const field of IDENTIFYING_FIELDS) {
    const value = subject[field]?.trim();

    if (
      value &&
      effectiveSensitivity(publicCategory(policies, field), level) === "public"
    ) {
      shown[field] = value;
    }
  }

  return {
    publishable: true,
    reachCeiling: isProtected ? "link_only" : "listed",
    name,
    ...shown,
  };
}

export function assertNoRestrictedLegalNameLeak(
  subject: PublicationSubject,
  values: readonly Text[],
): void {
  if (
    !isIdentityProtected(subject.security_level) &&
    subject.do_not_publish === false
  ) {
    return;
  }

  if (words(subject.legal_name).length === 0) {
    throw new Error(
      "The legal name needed to check this public text was not supplied.",
    );
  }

  const alias = subject.do_not_publish === false ? publicName(subject) : null;

  if (
    values.some((value) =>
      leaksLegalName(value ?? "", subject.legal_name, alias),
    )
  ) {
    throw new Error("Public text contains a protected worker's legal name.");
  }
}

type PublicFundDraft = {
  -readonly [Key in keyof PublicFundFacts]: PublicFundFacts[Key];
};

function fundFacts(
  fund: PublicFundFacts,
  name: string,
  show: (value: string) => string | null,
): PublicFundFacts {
  const shown: PublicFundDraft = { name };

  for (const key of ["slug", "statement_descriptor"] as const) {
    const value = fund[key];

    if (value !== undefined) {
      shown[key] = value === null ? null : show(value);
    }
  }

  return shown;
}

export function toPublicFundProjection(
  fund: PublicFundFacts,
  owner: PublicationSubject | "organization",
): PublicFundFacts {
  if (
    owner === "organization" ||
    (owner.do_not_publish === false &&
      !isIdentityProtected(owner.security_level))
  ) {
    return fundFacts(fund, fund.name, (value) => value);
  }

  const worker = toPublicProjection(owner);

  if (!worker.publishable) {
    return fundFacts(fund, WITHHELD_WORKER_FUND_NAME, () => null);
  }

  return fundFacts(fund, worker.name, (value) =>
    words(owner.legal_name).length > 0 &&
    !leaksLegalName(value, owner.legal_name, worker.name)
      ? value
      : null,
  );
}
