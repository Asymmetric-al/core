export type IdentifierHeader =
  | "bank_account"
  | "card_number"
  | "card_security_code"
  | "passport"
  | "sin"
  | "ssn";

const DATE_ASIDE = /\(\s?(?:[dmy]{1,4}[\s/.-]?){2,3}\)/giu;

const WORD_ASIDE = /\(\s?((?:as|must) [a-z ]{1,40})\)/giu;

const NUMBER = "(?:numbers?|nums?|nos?|nrs?|nbrs?)";
const ACCOUNT = "(?:accounts?|accts?|accnts?|acnts?|acc|ac)";
const BANK = "bank(?:ing)?";

const DETAILS = "(?:details?|info|information|data)";
const PAYMENT_CARD = "(?:credit|debit|payment|bank)";

const CARD_BRAND =
  "(?:visa|master ?card|amex|american ?express|discover|diners(?: ?club)?|jcb|maestro|union ?pay)";

const BANKING = `(?:${BANK}|checking|chequing|savings|ach|eft|sepa|giro|wire|direct ?(?:deposit|debit)|standing ?order|routing)`;

const ACCOUNT_KIND = "(?:chk|chkg|chkng|ckng|chq|cheque|sav|svgs?|pad)";

const OF_SOMETHING = "(?! of (?!the |your |donor))";

const LINKS = "(?:(?:for|of|at|in|with|and|or|the|your) )*";

const PLACE =
  "(?:entry|entrance|door|gate|building|house|home|garage|lobby|office|church|school|room|elevator|apartment|apt|lockbox|alarm|access|facility|property|child(?:ren)?(?: s)?|check ?in|kids?|pick ?up|family|nursery|guardian|parent)";

const NEVER_REFUSED = [
  /\b(?:membership|member|library|gift|loyalty|christmas|greeting|id|report|business|punch|prayer|visitor|connection|connect|welcome|guest) ?cards?\b/gu,
  new RegExp(
    String.raw`\b(?:mail|email|call) ?routing(?: ?(?:${NUMBER}|codes?))?\b`,
    "gu",
  ),
  new RegExp(String.raw`\b${PLACE} ?(?:security ?)?codes?\b`, "gu"),
  new RegExp(
    String.raw`\bsecurity ?codes? ${LINKS}(?:(?:front|back|side|main) )?${PLACE}\b`,
    "gu",
  ),
  /\b(?:food|blood|milk|diaper) ?banks?\b/gu,
];

const SEVERAL_BRANDS = new RegExp(
  String.raw`\b${CARD_BRAND}(?: (?:and|or|${CARD_BRAND})\b)+`,
  "gu",
);

const BANK_PHRASE = new RegExp(
  String.raw`^(?:has (?:a )?bank ${ACCOUNT}|(?:type|kind|status|currency) of (?:the )?bank ${ACCOUNT}|bank ${ACCOUNT} (?:type|kind|status|currency))$`,
  "u",
);

const PASSPORT = {
  named: /\bpassports?\b/u,
  otherSpelling: new RegExp(
    String.raw`\bpass ports?\b|\bpsprts?\b|\bppt(?= ?${NUMBER}\b)`,
    "gu",
  ),
  number: new RegExp(
    String.raw`(?<!\byes )\b${NUMBER}\b(?! of passports\b)`,
    "u",
  ),
  phrase: [
    /^(?:(?:do|does) (?:you|they|he|she) (?:have|hold|own|need) |has |have |holds |owns |needs |got |with |valid |number of |any )(?:a |an |your )?(?:valid |current )?passports?$/u,
    /^(?:(?:full |first |last |legal |given |family )?names?(?: as(?: it appears| shown| written)?)?|countr(?:y|ies)|nationality|type) (?:on|in|of) (?:the |your )?passports?$/u,
    /^(?:(?:full|legal) )?names? must match (?:the |your )?passports?$/u,
    /^passports? (?:y ?n|yes ?no|on file|received|returned|required|needed|status|type|holders?|names?|nationality|(?:size )?(?:photos?|pictures?)|valid(?: (?:until|to|from))?|validity|renewal(?: date)?|exp(?: date)?|expir(?:y|es|ed|ation)(?: date)?|countr(?:y|ies)(?: of issue)?|place of issue|issued?(?: (?:date|country|place|by))?|issuing (?:authority|country)|date of (?:issue|expiry))$/u,
  ],
  question: /^(?:are|can|did|do|does|has|have|is|will)\b/u,
  joined: /[^\p{L}\p{N}\p{M}\p{Cf}\s_]/u,
  yesOrNo: /[\s(]*\by(?:es)?\s*\/\s*no?\b[\s)]*$/iu,
};

const REFUSED: readonly (readonly [IdentifierHeader, readonly RegExp[]])[] = [
  [
    "ssn",
    [
      new RegExp(String.raw`\bssns?(?: ?${NUMBER}| ?last)?\b`, "u"),
      new RegExp(String.raw`\bss(?: ?${NUMBER}| last|an)\b`, "u"),
      /\bss$|\bss (?:card|ein|itin|tax|tin)\b/u,
      /(?:^|\blast (?:4|four) (?:digits )?(?:of )?)social$/u,
      /\bsoc(?:ial)? last (?:4|four)\b/u,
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
      new RegExp(
        String.raw`\bsins?(?:$| ?${NUMBER}\b| (?:last|bn|ca|canada|canadian|card|child|for|husband|nas|of|partner|spouse|wife)\b| \d)`,
        "u",
      ),
      new RegExp(
        String.raw`\bsoc(?:ial)? ?ins(?:urance)?(?: ?${NUMBER})?\b`,
        "u",
      ),
    ],
  ],
  [
    "card_security_code",
    [
      new RegExp(
        String.raw`\b(?:cvv|cvc|cvn|csc|ccv)s?(?: ?${NUMBER}| ?codes?)?\b`,
        "u",
      ),
      /\bc(?:av|v) ?2\b/u,
      /\bcard ?(?:security|verification|validation)\b/u,
      /\bcc ?sec(?:urity)?\b/u,
      /\bsec(?:urity)? ?codes?\b/u,
      /\b(?:3|4|three|four) ?digits? codes?\b/u,
      /\bcodes? on (?:the )?(?:back|front)\b/u,
    ],
  ],
  [
    "bank_account",
    [
      new RegExp(
        String.raw`\b(?:${BANK}|bnk|bk) ?${ACCOUNT}(?: ?${NUMBER})?\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b${ACCOUNT}(?: ?${NUMBER})? ${LINKS}(?:${BANKING}|${ACCOUNT_KIND})\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b${BANKING}(?: (?:and|or))? ?(?:${ACCOUNT}(?: ?${NUMBER})?|${NUMBER}${OF_SOMETHING})\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b${ACCOUNT_KIND} ?${ACCOUNT}(?: ?${NUMBER})?\b`,
        "u",
      ),
      new RegExp(
        String.raw`\bbank (?:(?:address|and|branch|codes?|names?|or|routing|sort|transit) )+(?:${ACCOUNT}|${NUMBER})\b`,
        "u",
      ),
      /\bbank ?(?:codes?|ids?|identifiers?)\b/u,
      new RegExp(String.raw`\b(?:swift|bic) ?(?:codes?|${NUMBER})\b`, "u"),
      new RegExp(
        String.raw`\b(?:${BANK}|direct ?(?:deposit|debit)|routing) ?${DETAILS}\b`,
        "u",
      ),
      new RegExp(
        String.raw`^rtns?$|\brtn ?${NUMBER}\b|\b(?:bank|aba|ach) rtn\b|\brtn(?: and)? ${ACCOUNT}\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b(?:bank)?routing(?:$| ?(?:${NUMBER}|codes?|transit)\b)`,
        "u",
      ),
      new RegExp(String.raw`\btransit ?(?:${NUMBER}|${ACCOUNT})\b`, "u"),
      new RegExp(String.raw`\baba(?:$| ?${NUMBER}\b)`, "u"),
      new RegExp(String.raw`\b(?:iban|bsb)s?(?: ?${NUMBER})?\b`, "u"),
      /\bsort ?codes?\b/u,
      /\b(?:dda|micr)\b/u,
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
      new RegExp(String.raw`\b${CARD_BRAND} ?${NUMBER}\b`, "u"),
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

const BANK_WORD = new RegExp(
  String.raw`\b(?:bank|routing|transit|sort ?codes?|aba|ibans?|bsbs?|swift|checking|chequing|savings|institution ?${NUMBER})\b`,
  "u",
);

const CARD_WORD = new RegExp(
  String.raw`\b(?:${CARD_BRAND}|${PAYMENT_CARD} ?cards?)\b`,
  "u",
);

const LAST_FOUR = "last ?(?:4|four)(?: digits?)?";

const BARE = {
  account: new RegExp(
    String.raw`^(?:(?:(?:the|your) )?${ACCOUNT}(?: ?${NUMBER})*(?: ${LAST_FOUR})?|rt ?${NUMBER})$`,
    "u",
  ),
  card_code: new RegExp(
    String.raw`^(?:cid|cvd|card ?codes?|verification ?codes?)(?: ?${NUMBER}| ?codes?)*$`,
    "u",
  ),
  other: new RegExp(
    String.raw`^(?:${NUMBER}(?: ${NUMBER})*|${LAST_FOUR})?$`,
    "u",
  ),
} as const;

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
  new RegExp(
    String.raw`^(?:(?:${ID_OF}) ?)*(?:ids?|cid)(?: ?${NUMBER})?$`,
    "u",
  ),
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
  let rest = form
    .replace(BANK_PHRASE, "bank")
    .replaceAll(SEVERAL_BRANDS, "visa");

  for (const other of NEVER_REFUSED) {
    rest = rest.replaceAll(other, " ; ");
  }

  return rest;
}

function isKnownPassportPhrase(
  header: string,
  forms: readonly string[],
): boolean {
  const typed = header.trim();
  const isQuestion = typed.endsWith("?");
  const words = typed.replace(PASSPORT.yesOrNo, "").replace(/\?$/u, "");

  return (
    !PASSPORT.joined.test(words) &&
    !forms.some((form) => PASSPORT.number.test(form)) &&
    forms.some(
      (form) =>
        PASSPORT.phrase.some((phrase) => phrase.test(form)) ||
        (isQuestion &&
          (/^passports?$/u.test(form) ||
            (PASSPORT.question.test(form) && !/\band\b/u.test(form)))),
    )
  );
}

function refusedForm(
  header: string,
  forms: readonly string[],
): IdentifierHeader | undefined {
  const refused = REFUSED.find(([, names]) =>
    names.some((name) => forms.some((form) => name.test(form))),
  )?.[0];

  if (refused !== undefined) {
    return refused;
  }

  const parted = forms.map((form) =>
    form
      .replaceAll(PASSPORT.otherSpelling, "passport")
      .replaceAll(/passports?/gu, " $& ")
      .replaceAll(/\s+/gu, " ")
      .trim(),
  );

  return parted.some((form) => PASSPORT.named.test(form)) &&
    !isKnownPassportPhrase(header, parted)
    ? "passport"
    : undefined;
}

export interface Heading {
  readonly kind: IdentifierHeader | undefined;
  readonly bare: keyof typeof BARE | undefined;
  readonly isBankName: boolean;
  readonly isCardName: boolean;
}

const BLANK_HEADING: Heading = {
  kind: undefined,
  bare: "other",
  isBankName: false,
  isCardName: false,
};

export function readHeading(cell: string): Heading {
  if (cell.trim() === "") {
    return BLANK_HEADING;
  }

  const header = cell
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/([()])(?: ?\1)+/gu, "$1")
    .replaceAll(DATE_ASIDE, " ")
    .replaceAll(WORD_ASIDE, " $1 ")
    .replaceAll(/\bexp\./giu, "exp");

  const forms = writtenForms(header).map(withoutOtherNames);
  const isAny = (name: RegExp) => forms.some((form) => name.test(form));
  const kind = refusedForm(header, forms);

  return {
    kind,
    bare: (["account", "card_code", "other"] as const).find((bare) =>
      isAny(BARE[bare]),
    ),
    isBankName: kind === "bank_account" || isAny(BANK_WORD),
    isCardName: kind === "card_number" || isAny(CARD_WORD),
  };
}

export const refusedHeader = (header: string): IdentifierHeader | undefined =>
  readHeading(header).kind;

export function namesIdColumn(header: string): boolean {
  const forms = writtenForms(header);

  return ID_NAMES.some((name) => forms.some((form) => name.test(form)));
}
