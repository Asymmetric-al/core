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

const WHOLE_WORD_MIN = 3;
const INSIDE_WORD_MIN = 4;
const PUBLIC_DETAILS = ["bio", "photo", "country", "location"] as const;

type PublicDetails = Partial<Record<(typeof PUBLIC_DETAILS)[number], string>>;

const INVISIBLE =
  /(?:(?![\t-\r\u0085])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}])+/gu;

const PLAIN_LETTERS: Readonly<Record<string, string>> = Object.freeze({
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  ħ: "h",
  ŧ: "t",
  ı: "i",
  ς: "σ",
});

type Words = readonly string[];

function wordsOf(text: string, thorn: string): Words {
  return text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[ßæœøłđðħŧıς]/g, (letter) => PLAIN_LETTERS[letter] ?? letter)
    .replaceAll("þ", thorn)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function readingsOf(value: Text): readonly Words[] {
  return ["", " "]
    .map((gap) => (value ?? "").replaceAll(INVISIBLE, gap))
    .flatMap((visible) => ["th", "t"].map((thorn) => wordsOf(visible, thorn)))
    .filter((words) => words.length > 0);
}

function includesAll(words: Words, others: Words): boolean {
  return others.every((word) => words.includes(word));
}

function isJoinedFrom(word: string, parts: Words, used = 0): boolean {
  return word === ""
    ? used > 1
    : parts.some(
        (part, index) =>
          part.length > 1 &&
          word.startsWith(part) &&
          isJoinedFrom(
            word.slice(part.length),
            parts.filter((_, other) => other !== index),
            used + 1,
          ),
      );
}

function repeatsName(shown: Words, legal: Words): boolean {
  const joined = shown.join("");

  return (
    joined === legal.join("") ||
    (shown.length > 1 && includesAll(legal, shown)) ||
    includesAll(shown, legal) ||
    (legal.length > 1 &&
      (joined.includes(legal.join("")) ||
        joined.includes([...legal].reverse().join("")))) ||
    shown.some((word) => isJoinedFrom(word, legal))
  );
}

function holdsNamePart(shown: Words, legal: Words, approved: Words): boolean {
  const joined = shown.join("");
  const parts = legal.filter((part) => !approved.includes(part));

  return (
    parts.some(
      (part) =>
        (part.length >= WHOLE_WORD_MIN && shown.includes(part)) ||
        (part.length >= INSIDE_WORD_MIN && joined.includes(part)),
    ) ||
    legal.some((first, index) =>
      legal.some(
        (second, other) =>
          index !== other &&
          first.length + second.length >= INSIDE_WORD_MIN &&
          joined.includes(first + second),
      ),
    )
  );
}

function namesInFull(value: string, legalName: Text): boolean {
  const legalReadings = readingsOf(legalName);

  return readingsOf(value).some((shown) =>
    legalReadings.some((legal) => repeatsName(shown, legal)),
  );
}

function leaksLegalName(value: string, legalName: Text, alias: Text): boolean {
  const legalReadings = readingsOf(legalName);
  const approved = readingsOf(alias).flat();

  return readingsOf(value).some((shown) =>
    legalReadings.some(
      (legal) =>
        repeatsName(shown, legal) || holdsNamePart(shown, legal, approved),
    ),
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

  return name && !(isProtected && namesInFull(name, subject.legal_name))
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
  const shown: PublicDetails = {};

  for (const field of PUBLIC_DETAILS) {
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
    reachCeiling: isIdentityProtected(level) ? "link_only" : "listed",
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

  if (readingsOf(subject.legal_name).length === 0) {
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
    readingsOf(owner.legal_name).length > 0 &&
    !leaksLegalName(value, owner.legal_name, worker.name)
      ? value
      : null,
  );
}
