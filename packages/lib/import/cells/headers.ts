export type IdentifierHeader =
  | "bank_account"
  | "card_number"
  | "card_security_code"
  | "passport"
  | "sin"
  | "ssn";

const NUMBER = "(?:numbers?|nums?|nos?|nrs?|nbrs?)";
const ACCOUNT = "(?:accounts?|accts?|acc|ac)";

const DETAILS = "(?:details?|info|information|data)";
const PAYMENT_CARD = "(?:credit|debit|payment|bank)";

const CARD_BRAND =
  "(?:visa|master ?card|amex|american ?express|discover|diners(?: ?club)?|jcb|maestro|union ?pay)";

const BANKING =
  "(?:bank|checking|chequing|savings|ach|eft|wire|direct ?deposit|routing)";

const LINKS = "(?:(?:for|of|at|in|with|and|or|the|your) )*";

const PLACE =
  "(?:entry|entrance|door|gate|building|house|home|garage|lobby|office|church|school|room|elevator|apartment|apt|lockbox|alarm|access|facility|property|front|back)";

const NEVER_REFUSED = [
  /\b(?:membership|member|library|gift|loyalty|christmas|greeting|id|report|business|punch) ?cards?\b/gu,
  new RegExp(
    String.raw`\b(?:mail|email|call) ?routing(?: ?(?:${NUMBER}|codes?))?\b`,
    "gu",
  ),
  new RegExp(String.raw`\b${PLACE} ?(?:security ?)?codes?\b`, "gu"),
  new RegExp(String.raw`\bsecurity ?codes? ${LINKS}${PLACE}\b`, "gu"),
  /\b(?:food|blood|milk|diaper) ?banks?\b/gu,
];

const PASSPORT = {
  named: /\bpassports?\b/u,
  number: new RegExp(
    String.raw`\bpassports? ?(?:${NUMBER}|ids?)\b|\b(?:numbers?|nums?|nrs?|nbrs?)\b(?! of\b)`,
    "u",
  ),
  aboutHaving:
    /^(?:any|are|current|do|does|got|has|have|holds|is|needs|number of|owns|valid|with)\b/u,
  aboutIt:
    /\b(?:authority|countr(?:y|ies)|dates?|exp|expir\w*|held|holders?|issued?|issuer|issuing|names?|nationality|needed|on file|place|received|renew\w*|required|returned|status|type|valid\w*|y ?n|yes)\b/u,
};

const REFUSED: readonly (readonly [IdentifierHeader, readonly RegExp[]])[] = [
  [
    "ssn",
    [
      new RegExp(String.raw`\bssns?(?: ?${NUMBER})?\b`, "u"),
      new RegExp(String.raw`\bss(?: ?${NUMBER}| last|an)\b`, "u"),
      new RegExp(String.raw`\bsoc(?:ial)? ?${NUMBER}\b`, "u"),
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
      new RegExp(
        String.raw`\b${ACCOUNT}(?: ?${NUMBER})? ${LINKS}${BANKING}\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b${BANKING}(?: (?:and|or))? ?(?:${ACCOUNT}|${NUMBER})\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b(?:bank|direct ?deposit|routing) ?${DETAILS}\b`,
        "u",
      ),
      new RegExp(
        String.raw`^rtns?$|\brtn ?${NUMBER}\b|\b(?:bank|aba|ach) rtn\b|\brtn(?: and)? ${ACCOUNT}\b`,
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
    ],
  ],
  [
    "card_number",
    [
      new RegExp(String.raw`(?:\b|credit|debit)cards? ?${NUMBER}\b`, "u"),
      new RegExp(
        String.raw`\b(?:${PAYMENT_CARD} ?cards?|cc) ?${DETAILS}\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b${CARD_BRAND}(?: (?:and|or|${CARD_BRAND}))* ?${NUMBER}\b`,
        "u",
      ),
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

function withoutOtherNames(form: string): string {
  let rest = form;

  for (const other of NEVER_REFUSED) {
    rest = rest.replaceAll(other, " ; ");
  }

  return rest;
}

const namesPassport = (form: string, isQuestion: boolean) =>
  PASSPORT.named.test(form.replace(/passports?/u, " passport ")) &&
  (PASSPORT.number.test(form) ||
    !(
      isQuestion ||
      PASSPORT.aboutHaving.test(form) ||
      PASSPORT.aboutIt.test(form)
    ));

export function refusedHeader(header: string): IdentifierHeader | undefined {
  const forms = writtenForms(header).map(withoutOtherNames);

  const refused = REFUSED.find(([, names]) =>
    names.some((name) => forms.some((form) => name.test(form))),
  )?.[0];

  if (refused !== undefined) {
    return refused;
  }

  const isQuestion = header.trimEnd().endsWith("?");

  return forms.some((form) => namesPassport(form, isQuestion))
    ? "passport"
    : undefined;
}

export function namesIdColumn(header: string): boolean {
  const forms = writtenForms(header);

  return ID_NAMES.some((name) => forms.some((form) => name.test(form)));
}
