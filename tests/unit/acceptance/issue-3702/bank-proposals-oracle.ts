export interface BankFact {
  name: string;
  day: number;
  cents: number;
  reference: string | null;
  isPending: boolean;
  stands: boolean;
  match: string | null;
}

export interface BookFact {
  name: string;
  entry: string;
  day: number;
  cents: number;
  reference: string | null;
  chain: string;
  match: string | null;
}

export interface StatementDays {
  opening: number;
  first: number;
  last: number;
}

const WEEK = 7;

const isNumber = (text: string) => /^\d+$/u.test(text);

const spelled = (reference: string | null) => {
  const text = reference?.trim() ?? "";

  return isNumber(text) ? String(BigInt(text)) : text;
};

const isSaid = (reference: string | null) => spelled(reference) !== "";

type Side = Pick<BankFact, "day" | "cents" | "reference">;

const haveSameReference = (one: Side, other: Side) =>
  isSaid(one.reference) && spelled(one.reference) === spelled(other.reference);

const areTwoNumbers = (one: Side, other: Side) =>
  isNumber(spelled(one.reference)) &&
  isNumber(spelled(other.reference)) &&
  !haveSameReference(one, other);

const couldBelong = (one: Side, other: Side) =>
  one.cents === other.cents && Math.abs(one.day - other.day) <= WEEK;

const isTheSamePayment = (one: Side, other: Side) =>
  one.cents === other.cents && haveSameReference(one, other);

interface Claim extends Side {
  line: BookFact | null;
  isWhatTheBankSaw: boolean;
}

const total = (lines: BookFact[]) =>
  lines.reduce((sum, { cents }) => sum + cents, 0);

const standsForItsChain = (
  one: BookFact,
  lines: BookFact[],
  open: BookFact[],
) =>
  [lines, open].every(
    (counted) =>
      total(
        counted.filter(
          ({ chain, entry }) => chain === one.chain && entry !== one.entry,
        ),
      ) === 0,
  );

function chainClaims(
  lines: BookFact[],
  open: BookFact[],
  inReach: BookFact[],
): Claim[] {
  return [...new Set(inReach.map(({ chain }) => chain))].flatMap((chain) => {
    const left = open.filter((line) => line.chain === chain);
    const cents = total(left);

    const isOneEntry = new Set(left.map(({ entry }) => entry)).size < 2;

    const isStoodFor = lines.some(
      (line) => line.chain === chain && standsForItsChain(line, lines, open),
    );

    if (isOneEntry || isStoodFor || cents === 0) {
      return [];
    }

    return inReach.flatMap((line, index) => {
      const isFirst =
        inReach.findIndex(
          (one) =>
            one.chain === chain &&
            one.day === line.day &&
            one.reference === line.reference,
        ) === index;

      return isFirst
        ? [
            {
              day: line.day,
              reference: line.reference,
              cents,
              line: null,
              isWhatTheBankSaw: true,
            },
          ]
        : [];
    });
  });
}

function claimsOf(lines: BookFact[], open: BookFact[]): Claim[] {
  const alone = (line: BookFact) =>
    lines.filter(({ entry }) => entry === line.entry).length === 1;

  const single = open.map((line) => ({
    ...line,
    line,
    isWhatTheBankSaw: alone(line),
  }));

  const whole = [...new Set(open.map(({ entry }) => entry))].flatMap(
    (entry) => {
      const parts = open.filter((line) => line.entry === entry);
      const cents = total(parts);

      return parts[0] && parts.length > 1 && cents !== 0
        ? [{ ...parts[0], cents, line: null, isWhatTheBankSaw: true }]
        : [];
    },
  );

  return [...single, ...whole];
}

export function certainPairs(
  bank: BankFact[],
  lines: BookFact[],
  { opening, first, last }: StatementDays,
) {
  const undone = new Set(
    bank.flatMap(({ match, stands }) => (match && !stands ? [match] : [])),
  );

  const isOpen = ({ match }: { match: string | null }) =>
    match === null || undone.has(match);

  const anyRow = bank.filter((row) => row.stands && isOpen(row));

  const rows = anyRow.filter(
    (row) => row.day <= last + WEEK && (row.isPending || row.day >= opening),
  );

  const open = lines.filter(isOpen);
  const inReach = open.filter((line) => line.day <= last + WEEK);

  const claims = [
    ...claimsOf(lines, inReach),
    ...chainClaims(lines, open, inReach),
  ];

  const isNamed = (row: BankFact, claim: Claim) => {
    const says = (one: Side, other: Side) =>
      couldBelong(one, other) && haveSameReference(one, other);

    return (
      says(row, claim) &&
      claims.every((other) => other === claim || !says(row, other)) &&
      rows.every((other) => other === row || !says(other, claim))
    );
  };

  const settled = rows.flatMap((row) =>
    claims.flatMap((claim) =>
      !row.isPending && claim.isWhatTheBankSaw && isNamed(row, claim)
        ? [{ row, claim }]
        : [],
    ),
  );

  const rowsLeft = rows.filter((row) =>
    settled.every((one) => one.row !== row),
  );

  const claimsLeft = claims.filter((claim) =>
    settled.every((one) => one.claim !== claim),
  );

  const isOnlyWay = (row: BankFact, claim: Claim) =>
    rowsLeft.filter((one) => couldBelong(one, claim)).length === 1 &&
    claimsLeft.filter((one) => couldBelong(row, one)).length === 1 &&
    rowsLeft.includes(row) &&
    claimsLeft.includes(claim) &&
    couldBelong(row, claim);

  const isContradicted = (row: BankFact, claim: Claim) =>
    areTwoNumbers(row, claim) ||
    claims.some((one) => isTheSamePayment(row, one)) ||
    anyRow.some((one) => isTheSamePayment(one, claim));

  return rows.flatMap((row) =>
    claims.flatMap((claim) => {
      const { line } = claim;

      const mayBeOffered =
        line !== null &&
        claim.isWhatTheBankSaw &&
        line.match === null &&
        line.day <= last &&
        row.match === null &&
        !row.isPending &&
        row.day >= first &&
        row.day <= last;

      return mayBeOffered &&
        (isNamed(row, claim) ||
          (isOnlyWay(row, claim) &&
            standsForItsChain(line, lines, open) &&
            !isContradicted(row, claim)))
        ? [`${row.name} = ${line.name}`]
        : [];
    }),
  );
}
