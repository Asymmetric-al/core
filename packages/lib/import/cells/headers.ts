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
  "(?:bank|checking|chequing|savings|ach|eft|sepa|giro|wire|direct ?(?:deposit|debit)|standing ?order|routing)";

const ACCOUNT_KIND = "(?:chk|chkg|chq|cheque|sav|svgs?|pad)";

const OF_SOMETHING = "(?! of (?!the |your |donor))";

const LINKS = "(?:(?:for|of|at|in|with|and|or|the|your) )*";

const PLACE =
  "(?:entry|entrance|door|gate|building|house|home|garage|lobby|office|church|school|room|elevator|apartment|apt|lockbox|alarm|access|facility|property)";

const NEVER_REFUSED = [
  /\b(?:membership|member|library|gift|loyalty|christmas|greeting|id|report|business|punch|prayer) ?cards?\b/gu,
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

const PASSPORT = {
  named: /\bpassports?\b/u,
  number: new RegExp(
    String.raw`(?<!\byes )\b${NUMBER}\b(?! of passports\b)`,
    "u",
  ),
  phrase: [
    /^(?:(?:do|does) (?:you|they|he|she) (?:have|hold|own|need) |has |have |holds |owns |needs |got |with |valid |number of |any )(?:a |an |your )?(?:valid |current )?passports?$/u,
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
      new RegExp(String.raw`\bssns?(?: ?${NUMBER})?\b`, "u"),
      new RegExp(String.raw`\bss(?: ?${NUMBER}| last|an)\b`, "u"),
      /^ss\b|\bss$|^social$/u,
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
      /\bsec(?:urity)? ?codes?\b/u,
      /\b(?:3|4|three|four) ?digits? codes?\b/u,
      /\bcodes? on (?:the )?(?:back|front)\b/u,
    ],
  ],
  [
    "bank_account",
    [
      new RegExp(String.raw`\bbank ?${ACCOUNT}(?: ?${NUMBER})?\b`, "u"),
      new RegExp(
        String.raw`\b${ACCOUNT}(?: ?${NUMBER})? ${LINKS}(?:${BANKING}|${ACCOUNT_KIND})\b`,
        "u",
      ),
      new RegExp(
        String.raw`\b${BANKING}(?: (?:and|or))? ?(?:${ACCOUNT}|${NUMBER}${OF_SOMETHING})\b`,
        "u",
      ),
      new RegExp(String.raw`\b${ACCOUNT_KIND} ?${ACCOUNT}\b`, "u"),
      new RegExp(
        String.raw`\bbank (?:(?:address|and|branch|codes?|names?|or|routing|sort|transit) )+(?:${ACCOUNT}|${NUMBER})\b`,
        "u",
      ),
      /\bbank ?(?:codes?|ids?|identifiers?)\b/u,
      new RegExp(String.raw`\b(?:swift|bic) ?(?:codes?|${NUMBER})\b`, "u"),
      new RegExp(
        String.raw`\b(?:bank|direct ?(?:deposit|debit)|routing) ?${DETAILS}\b`,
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

export function refusedHeader(header: string): IdentifierHeader | undefined {
  const forms = writtenForms(header).map(withoutOtherNames);

  const refused = REFUSED.find(([, names]) =>
    names.some((name) => forms.some((form) => name.test(form))),
  )?.[0];

  if (refused !== undefined) {
    return refused;
  }

  const parted = forms.map((form) =>
    form
      .replaceAll(/passports?/gu, " $& ")
      .replaceAll(/\s+/gu, " ")
      .trim(),
  );

  return parted.some((form) => PASSPORT.named.test(form)) &&
    !isKnownPassportPhrase(header, parted)
    ? "passport"
    : undefined;
}

export function namesIdColumn(header: string): boolean {
  const forms = writtenForms(header);

  return ID_NAMES.some((name) => forms.some((form) => name.test(form)));
}
