import type { DateFormat } from "@asym/lib/import/cells";

export const CARD_NUMBERS = [
  "4111111111111111",
  "4012888888881881",
  "4222222222222",
  "5555555555554444",
  "2223003122003222",
  "378282246310005",
  "6011111111111117",
  "3530111333300000",
  "30569309025904",
];

export const NEVER_ISSUED_SSN = "900-00-0000";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface Day {
  readonly iso: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function daysOf(first: number, last: number): readonly Day[] {
  const days: Day[] = [];

  for (
    const date = new Date(Date.UTC(first, 0, 1));
    date.getUTCFullYear() <= last;
    date.setUTCDate(date.getUTCDate() + 1)
  ) {
    days.push({
      iso: date.toISOString().slice(0, 10),
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
    });
  }

  return days;
}

const two = (value: number) => `${value}`.padStart(2, "0");

export function writtenAs(
  { year, month, day }: Day,
  format: DateFormat,
): readonly string[] {
  const name = MONTHS[month - 1] ?? "";

  return {
    year_first: [
      `${year}-${two(month)}-${two(day)}`,
      `${year}/${month}/${day}`,
    ],
    day_first: [`${two(day)}/${two(month)}/${year}`, `${day}.${month}.${year}`],
    month_first: [
      `${two(month)}/${two(day)}/${year}`,
      `${month}-${day}-${year}`,
    ],
    month_word: [
      `${day} ${name} ${year}`,
      `${name} ${day}, ${year}`,
      `${two(day)}-${name.slice(0, 3)}-${year}`,
    ],
  }[format];
}

export function withCheckDigit(start: string): string {
  let sum = 0;

  for (const [index, digit] of start.split("").reverse().entries()) {
    const twice = Number(digit) * (index % 2 === 0 ? 2 : 1);
    sum += Math.floor(twice / 10) + (twice % 10);
  }

  return `${start}${(10 - (sum % 10)) % 10}`;
}
