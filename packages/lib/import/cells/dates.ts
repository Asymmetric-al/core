export const DATE_FORMATS = [
  "year_first",
  "day_first",
  "month_first",
  "month_word",
] as const;

export type DateFormat = (typeof DATE_FORMATS)[number];

export interface DateChoice {
  readonly format: DateFormat;
  readonly cell: string | null;
  readonly reads: string | null;
  readonly unread: number;
}

export interface DateProposal {
  readonly proposed: DateFormat | undefined;
  readonly readable: number;
  readonly differs: boolean;
  readonly choices: readonly DateChoice[];
}

interface DateExample {
  readonly cell: string;
  readonly reads: string;
}

export interface DateFindings {
  readonly readable: number;
  readonly iso: number;
  readonly fits: Readonly<
    Partial<
      Record<
        DateFormat,
        { readonly count: number; readonly example: DateExample | null }
      >
    >
  >;
  readonly differs: boolean;
  readonly differing: string | null;
}

export type UnreadDate = "date_not_read" | "date_with_zone" | "partial_date";

const LONGEST_DATE = 60;

const YEARS = { first: 1800, last: 2199 };

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

const OTHER_NAMES = new Map([
  ["sept", "september"],
  ["tues", "tuesday"],
  ["thur", "thursday"],
  ["thurs", "thursday"],
]);

const TIME =
  /(?:T|\s*,?\s+)(?<hour>\d{1,2}):(?<minute>\d{2})(?::(?<second>\d{2}(?:\.\d{1,9})?))?(?:\s*(?<half>[ap])\.?m\.?)?(?<zone>\s*(?:Z|UTC|GMT|[+-]\d{1,2}(?::?\d{2})?))?$/iu;

const HOURS = { inHalf: 12, inDay: 23 };

const YEAR_FIRST = /^(\d{4})\s*([/.\- ])\s*(\d{1,2})\s*\2\s*(\d{1,2})(\.?)$/u;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

const YEAR_FIRST_CLOSED = /^(\d{4})(\d{2})(\d{2})$/u;

const YEAR_LAST = /^(\d{1,2})\s*([/.\- ])\s*(\d{1,2})\s*\2\s*(\d{4})(\.?)$/u;

const WEEKDAY = /^([a-z]{3,9})\.?(?:\s*,)?\s+(?=\S)/iu;

const BREAK = String.raw`(?:\s*[\-/.]\s*|\s+)`;
const COMMA = String.raw`\s*,\s*`;
const DAY = String.raw`(?<day>\d{1,2})(?<ordinal>st|nd|rd|th)?`;
const YEAR = String.raw`(?<year>\d{4})`;

const WORD = String.raw`(?<word>[a-z]{3,9})(?:(?<=(?:^|[^a-z])[a-z]{3,4})\.(?!\s*\.))?`;

const WITH_A_WORD = [
  String.raw`${DAY}(?:\s+of\s+|${BREAK})${WORD}(?:${COMMA}|${BREAK})${YEAR}`,
  String.raw`(?<day>\d{1,2})(?<word>[a-z]{3,9})${YEAR}`,
  String.raw`${WORD}${BREAK}${DAY}(?:${COMMA}|${BREAK})${YEAR}`,
  String.raw`${YEAR}${BREAK}${WORD}${BREAK}(?<day>\d{1,2})`,
].map((written) => new RegExp(`^${written}$`, "iu"));

const PARTIAL_DATES = [
  YEAR,
  String.raw`(?<month>\d{1,2})${BREAK}${YEAR}`,
  String.raw`${YEAR}${BREAK}(?<month>\d{1,2})`,
  String.raw`${WORD}(?:${COMMA}|${BREAK})?${YEAR}`,
  String.raw`${YEAR}${BREAK}${WORD}`,
].map((written) => new RegExp(`^${written}$`, "iu"));

function placeOf(names: readonly string[], word: string): number {
  const typed = word.toLowerCase();
  const known = OTHER_NAMES.get(typed) ?? typed;

  return names.findIndex(
    (name) => name === known || name.slice(0, 3) === known,
  );
}

const isYear = (year: number) => year >= YEARS.first && year <= YEARS.last;

function ordinalOf(day: number): string {
  const last = day % 10;

  return day - last === 10 || last > 3
    ? "th"
    : (["th", "st", "nd", "rd"][last] ?? "th");
}

function realDate(
  yearDigits: string,
  month: number,
  dayDigits: string,
): string | undefined {
  const year = Number(yearDigits);
  const day = Number(dayDigits);

  if (!isYear(year)) {
    return undefined;
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : undefined;
}

function readWithWord(written: string): string | undefined {
  for (const pattern of WITH_A_WORD) {
    const { day, ordinal, word, year } = pattern.exec(written)?.groups ?? {};

    if (day !== undefined && word !== undefined && year !== undefined) {
      return ordinal === undefined ||
        ordinal.toLowerCase() === ordinalOf(Number(day))
        ? realDate(year, placeOf(MONTHS, word) + 1, day)
        : undefined;
    }
  }

  return undefined;
}

function readMonthWord(written: string): string | undefined {
  const [prefix, word = ""] = WEEKDAY.exec(written) ?? [];
  const weekday = placeOf(WEEKDAYS, word);

  if (prefix === undefined || weekday === -1) {
    return readWithWord(written);
  }

  const read = readWithWord(written.slice(prefix.length));

  return read !== undefined && new Date(read).getUTCDay() === weekday
    ? read
    : undefined;
}

function numbersIn(
  pattern: RegExp,
  written: string,
): readonly [string, string, string] | undefined {
  const [, first, separator, second, third, end = ""] =
    pattern.exec(written) ?? [];

  return first === undefined ||
    second === undefined ||
    third === undefined ||
    (end !== "" && separator !== end)
    ? undefined
    : [first, second, third];
}

const READERS: Readonly<
  Record<DateFormat, (written: string) => string | undefined>
> = {
  year_first(written) {
    const [year, month, day] =
      numbersIn(YEAR_FIRST, written) ??
      YEAR_FIRST_CLOSED.exec(written)?.slice(1) ??
      [];

    return year === undefined || day === undefined
      ? undefined
      : realDate(year, Number(month), day);
  },
  day_first(written) {
    const [day, month, year] = numbersIn(YEAR_LAST, written) ?? [];

    return year === undefined || day === undefined
      ? undefined
      : realDate(year, Number(month), day);
  },
  month_first(written) {
    const [month, day, year] = numbersIn(YEAR_LAST, written) ?? [];

    return year === undefined || day === undefined
      ? undefined
      : realDate(year, Number(month), day);
  },
  month_word: readMonthWord,
};

interface WrittenDate {
  readonly written: string;
  readonly dependsOnPlace: boolean;
}

function withoutTime(cell: string): WrittenDate | undefined {
  const typed = cell.length > LONGEST_DATE * 2 ? "" : cell.trim();

  if (typed.length < 6 || typed.length > LONGEST_DATE || !/\d/u.test(typed)) {
    return undefined;
  }

  const { index, groups: time } = TIME.exec(typed) ?? {};

  if (time === undefined) {
    return { written: typed, dependsOnPlace: false };
  }

  const hour = Number(time.hour);
  const minute = Number(time.minute);
  const second = Number(time.second ?? 0);
  const half = time.half?.toLowerCase();

  if (
    hour > (half === undefined ? HOURS.inDay : HOURS.inHalf) ||
    minute > 59 ||
    second >= 60
  ) {
    return undefined;
  }

  const isMidnight =
    minute === 0 &&
    second === 0 &&
    (hour === 0 ? half !== "p" : hour === HOURS.inHalf && half === "a");

  return {
    written: typed.slice(0, index).trimEnd(),
    dependsOnPlace: time.zone !== undefined && !isMidnight,
  };
}

function dateIn(cell: string): string | undefined {
  const found = withoutTime(cell);

  return found?.dependsOnPlace === false ? found.written : undefined;
}

function isoDate(written: string): string | undefined {
  const [, year, month, day] = ISO_DATE.exec(written) ?? [];

  return year === undefined || day === undefined
    ? undefined
    : realDate(year, Number(month), day);
}

export function readDate(cell: string, format: DateFormat): string | undefined {
  const written = dateIn(cell);

  return written === undefined
    ? undefined
    : (isoDate(written) ?? READERS[format](written));
}

const isPartial = (typed: string) =>
  PARTIAL_DATES.some((partial) => {
    const { year, month = "1", word } = partial.exec(typed)?.groups ?? {};
    const number = Number(month);

    return (
      isYear(Number(year)) &&
      number >= 1 &&
      number <= MONTHS.length &&
      (word === undefined || placeOf(MONTHS, word) !== -1)
    );
  });

export function unreadDate(cell: string): UnreadDate {
  const typed = cell.length > LONGEST_DATE ? "" : cell.trim();
  const { written, dependsOnPlace = false } = withoutTime(cell) ?? {};

  if (
    dependsOnPlace &&
    written !== undefined &&
    DATE_FORMATS.some((format) => READERS[format](written) !== undefined)
  ) {
    return "date_with_zone";
  }

  return isPartial(typed) ? "partial_date" : "date_not_read";
}

export const isWrittenDate = (cell: string): boolean =>
  /\D/u.test(cell.trim()) &&
  (DATE_FORMATS.some((format) => readDate(cell, format) !== undefined) ||
    unreadDate(cell) !== "date_not_read");

export function dateInWords(date: string): string {
  return new Date(date).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function createDateFindings() {
  const fits = new Map<DateFormat, { count: number; example: DateExample }>();
  let readable = 0;
  let iso = 0;
  let differing: string | null = null;

  return {
    add(cell: string): void {
      const written = dateIn(cell);

      if (written === undefined) {
        return;
      }

      const readings = DATE_FORMATS.flatMap((format) => {
        const reads = READERS[format](written);

        return reads === undefined ? [] : [{ format, reads }];
      });

      for (const { format, reads } of readings) {
        const known = fits.get(format);

        if (known === undefined) {
          fits.set(format, { count: 1, example: { cell: cell.trim(), reads } });
        } else {
          known.count += 1;
        }
      }

      readable += readings.length === 0 ? 0 : 1;
      iso += isoDate(written) === undefined ? 0 : 1;

      if (new Set(readings.map(({ reads }) => reads)).size > 1) {
        differing ??= cell.trim();
      }
    },
    found: (): DateFindings => ({
      readable,
      iso,
      fits: Object.fromEntries(fits),
      differs: differing !== null,
      differing,
    }),
  };
}

export const withoutCells = ({
  readable,
  iso,
  fits,
  differs,
}: DateFindings): DateFindings => {
  const counted: Partial<DateFindings["fits"]> = {};

  for (const format of DATE_FORMATS) {
    const fit = fits[format];

    if (fit !== undefined) {
      Object.assign(counted, { [format]: { count: fit.count, example: null } });
    }
  }

  return { readable, iso, fits: counted, differs, differing: null };
};

export function dateProposal({
  readable,
  iso,
  fits,
  differs,
  differing,
}: DateFindings): DateProposal {
  const fitting = DATE_FORMATS.flatMap((format) => {
    const fit = fits[format];

    return fit === undefined
      ? []
      : [
          {
            format,
            example: fit.example,
            count: fit.count + (format === "year_first" ? 0 : iso),
          },
        ];
  });

  const whole = fitting.filter(({ count }) => count === readable);

  return {
    proposed: whole.length === 1 && !differs ? whole[0]?.format : undefined,
    readable,
    differs,
    choices: fitting.map(({ format, count, example }) => {
      const reads =
        differing === null ? undefined : readDate(differing, format);

      const shown =
        differing === null || reads === undefined
          ? example
          : { cell: differing, reads };

      return {
        format,
        cell: shown?.cell ?? null,
        reads: shown?.reads ?? null,
        unread: readable - count,
      };
    }),
  };
}
