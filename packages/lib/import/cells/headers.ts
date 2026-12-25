export type IdentifierHeader =
  | "bank_account"
  | "card_number"
  | "card_security_code"
  | "passport"
  | "sin"
  | "ssn";

const NUMBER = "(?:numbers?|nums?|nos?|nrs?|nbrs?)";
const ACCOUNT = "(?:accounts?|accts?|acc|ac)";

const REFUSED: readonly (readonly [IdentifierHeader, readonly RegExp[]])[] = [
  [
    "ssn",
    [
      new RegExp(String.raw`\bssns?(?: ?${NUMBER})?\b`, "u"),
      new RegExp(
        String.raw`\bsoc(?:ial)? ?sec(?:urity)?(?: ?${NUMBER})?\b`,
        "u",
      ),
    ],
  ],
  [
    "sin",
    [
      new RegExp(String.raw`\bsins?(?:$| ?${NUMBER}\b| last\b| \d)`, "u"),
      new RegExp(String.raw`\bsocial ?insurance(?: ?${NUMBER})?\b`, "u"),
    ],
  ],
  [
    "card_security_code",
    [
      new RegExp(
        String.raw`\b(?:cvv|cvc|cvn|csc)s?(?: ?${NUMBER}| ?codes?)?\b`,
        "u",
      ),
      /\bcard ?(?:security|verification|validation)\b/u,
      /\bsecurity ?codes?\b/u,
    ],
  ],
  [
    "bank_account",
    [
      new RegExp(String.raw`\bbank ?${ACCOUNT}(?: ?${NUMBER})?\b`, "u"),
      new RegExp(String.raw`\b${ACCOUNT}(?: ?${NUMBER})? bank\b`, "u"),
      new RegExp(
        String.raw`\b(?:checking|chequing|savings|ach|eft) ?${ACCOUNT}(?: ?${NUMBER})?\b`,
        "u",
      ),
      new RegExp(
        String.raw`\brouting(?:$| ?(?:${NUMBER}|codes?|transit)\b)`,
        "u",
      ),
      new RegExp(String.raw`\btransit ?${NUMBER}\b`, "u"),
      new RegExp(String.raw`\baba(?:$| ?${NUMBER}\b)`, "u"),
      new RegExp(String.raw`\b(?:iban|bsb)s?(?: ?${NUMBER})?\b`, "u"),
      /\bsort ?codes?\b/u,
      /\bbank ?details\b/u,
    ],
  ],
  [
    "card_number",
    [
      new RegExp(String.raw`(?:\b|credit|debit)cards? ?${NUMBER}\b`, "u"),
      new RegExp(String.raw`\bcard ?${ACCOUNT}(?: ?${NUMBER})?\b`, "u"),
      new RegExp(
        String.raw`\b${NUMBER} on (?:the )?(?:credit |debit )?card\b`,
        "u",
      ),
      new RegExp(String.raw`\bcc ?${NUMBER}\b`, "u"),
      new RegExp(String.raw`(?:^pan$|\bpan ?${NUMBER}\b)`, "u"),
      new RegExp(String.raw`\bprimary ?account ?${NUMBER}\b`, "u"),
    ],
  ],
  [
    "passport",
    [
      new RegExp(String.raw`\bpassports? ?(?:${NUMBER}|ids?)\b`, "u"),
      /^(?!(?:got|has|have|holds|needs|owns|valid|with|number of)\b).*\bpassports?(?: \d+)?$/u,
    ],
  ],
];

const ID_OF = [
  "account",
  "client",
  "constituent",
  "contact",
  "crm",
  "customer",
  "donor",
  "external",
  "family",
  "household",
  "import",
  "legacy",
  "member",
  "old",
  "original",
  "partner",
  "people",
  "person",
  "previous",
  "record",
  "source",
  "supporter",
  "system",
  "unique",
].join("|");

const ID_NAMES = [
  new RegExp(String.raw`^(?:(?:${ID_OF}) ?)*ids?(?: ?${NUMBER})?$`, "u"),
  new RegExp(
    String.raw`^(?:constituent|contact|customer|donor|member|person|record|supporter) ?${NUMBER}$`,
    "u",
  ),
];

const joinLetters = (words: string) =>
  words.replaceAll(
    /(?<![\p{L}\p{N}])\p{L}(?: \p{L}(?![\p{L}\p{N}]))+/gu,
    (letters) => letters.replaceAll(" ", ""),
  );

const inWords = (header: string) =>
  joinLetters(
    header
      .replaceAll(/(\p{L})(\p{N})/gu, "$1 $2")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
      .trim(),
  );

function writtenForms(header: string): readonly string[] {
  const plain = header
    .normalize("NFKD")
    .replaceAll(/[\p{M}\p{Cf}]/gu, "")
    .replaceAll("#", " number ")
    .replaceAll(/\bn\s?°/giu, " number ");

  const parted = plain
    .replaceAll(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replaceAll(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");

  return [inWords(plain), inWords(parted)];
}

export function refusedHeader(header: string): IdentifierHeader | undefined {
  const forms = writtenForms(header);

  return REFUSED.find(([, names]) =>
    names.some((name) => forms.some((form) => name.test(form))),
  )?.[0];
}

export function namesIdColumn(header: string): boolean {
  const forms = writtenForms(header);

  return ID_NAMES.some((name) => forms.some((form) => name.test(form)));
}
