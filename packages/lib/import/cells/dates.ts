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
}

export interface DateProposal {
  readonly proposed: DateFormat | undefined;
  readonly choices: readonly DateChoice[];
}

interface DateExample {
  readonly cell: string;
  readonly reads: string;
}

export interface DateFindings {
  readonly readable: number;
  readonly fits: Readonly<
    Partial<
      Record<
        DateFormat,
        { readonly count: number; readonly example: DateExample | null }
      >
    >
  >;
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

const TIME =
  /(?:T|,?\s+)(?<hour>\d{1,2}):(?<minute>\d{2})(?::(?<second>\d{2}(?:\.\d{1,9})?))?(?:\s?(?<half>[ap])\.?m\.?)?(?<zone>\s?(?:Z|UTC|GMT|[+-]\d{1,2}(?::?\d{2})?))?$/iu;

const HOURS = { inHalf: 12, inDay: 23 };

const YEAR_FIRST = /^(\d{4})([/.\- ])(\d{1,2})\2(\d{1,2})$/u;
const YEAR_FIRST_CLOSED = /^(\d{4})(\d{2})(\d{2})$/u;
const YEAR_LAST = /^(\d{1,2})([/.\- ])(\d{1,2})\2(\d{4})$/u;

const WEEKDAY = /^([a-z]{3,9})\.?,?\s+(?=\S)/iu;

const DAY_THEN_WORD =
  /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]{0,3}([a-z]{3,9})\.?,?[\s\-/.]{0,3}(\d{4})$/iu;

const WORD_THEN_DAY =
  /^([a-z]{3,9})\.?[\s\-/.]{0,3}(\d{1,2})(?:st|nd|rd|th)?(?:,\s*|[\s\-/.]{1,3})(\d{4})$/iu;

const PARTIAL_DATES = [
  /^\d{4}$/u,
  /^\d{1,2}[/.\- ]\d{4}$/u,
  /^\d{4}[/.\- ]\d{1,2}$/u,
  /^[a-z]{3,9}\.?,?[\s\-/.]{0,3}\d{4}$/iu,
];

function placeOf(names: readonly string[], word: string): number {
  const typed = word.toLowerCase();

  return names.findIndex(
    (name) =>
      name === typed ||
      name.slice(0, 3) === typed ||
      (name === "september" && typed === "sept"),
  );
}

function realDate(
  yearDigits: string,
  month: number,
  dayDigits: string,
): string | undefined {
  const year = Number(yearDigits);
  const day = Number(dayDigits);

  if (year < YEARS.first || year > YEARS.last) {
    return undefined;
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : undefined;
}

function readWithWord(written: string): string | undefined {
  const dayFirst = DAY_THEN_WORD.exec(written);

  const [day, word, year] =
    dayFirst === null
      ? (([, name, number, end]) => [number, name, end])(
          WORD_THEN_DAY.exec(written) ?? [],
        )
      : dayFirst.slice(1);

  return day === undefined || word === undefined || year === undefined
    ? undefined
    : realDate(year, placeOf(MONTHS, word) + 1, day);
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

const READERS: Readonly<
  Record<DateFormat, (written: string) => string | undefined>
> = {
  year_first(written) {
    const [, year, , month, day] = YEAR_FIRST.exec(written) ?? [];

    if (year !== undefined && month !== undefined && day !== undefined) {
      return realDate(year, Number(month), day);
    }

    const [, closedYear, closedMonth, closedDay] =
      YEAR_FIRST_CLOSED.exec(written) ?? [];

    return closedYear !== undefined && closedDay !== undefined
      ? realDate(closedYear, Number(closedMonth), closedDay)
      : undefined;
  },
  day_first(written) {
    const [, day, , month, year] = YEAR_LAST.exec(written) ?? [];

    return year !== undefined && day !== undefined
      ? realDate(year, Number(month), day)
      : undefined;
  },
  month_first(written) {
    const [, month, , day, year] = YEAR_LAST.exec(written) ?? [];

    return year !== undefined && day !== undefined
      ? realDate(year, Number(month), day)
      : undefined;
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

export function readDate(cell: string, format: DateFormat): string | undefined {
  const written = dateIn(cell);

  return written === undefined ? undefined : READERS[format](written);
}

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

  return PARTIAL_DATES.some((partial) => partial.test(typed))
    ? "partial_date"
    : "date_not_read";
}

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

      if (new Set(readings.map(({ reads }) => reads)).size > 1) {
        differing ??= cell.trim();
      }
    },
    found: (): DateFindings => ({
      readable,
      fits: Object.fromEntries(fits),
      differing,
    }),
  };
}

export const withoutCells = ({
  readable,
  fits,
}: DateFindings): DateFindings => {
  const counted: Partial<DateFindings["fits"]> = {};

  for (const format of DATE_FORMATS) {
    const fit = fits[format];

    if (fit !== undefined) {
      Object.assign(counted, { [format]: { count: fit.count, example: null } });
    }
  }

  return { readable, fits: counted, differing: null };
};

export function dateProposal({
  readable,
  fits,
  differing,
}: DateFindings): DateProposal {
  const fitting = DATE_FORMATS.flatMap((format) => {
    const fit = fits[format];

    return fit === undefined ? [] : [{ format, ...fit }];
  });

  const whole = fitting.filter(({ count }) => count === readable);

  return {
    proposed: whole.length === 1 ? whole[0]?.format : undefined,
    choices: fitting.map(({ format, example }) => {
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
      };
    }),
  };
}
