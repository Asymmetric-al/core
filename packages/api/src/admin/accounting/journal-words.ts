import { monthWords } from "./journal-reference";

import type { MovedDays } from "./journal-draft";

const dayWords = (date: string) =>
  `${Number(date.slice(8, 10))} ${monthWords(date.slice(0, 7))}`;

const listed = (words: readonly string[]) =>
  words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
    : words.join("");

export const movedWords = (
  { days, isEveryRecord }: MovedDays,
  room: number,
): string | null => {
  const [first] = days;
  const last = days.at(-1);

  if (first === undefined || last === undefined) {
    return null;
  }

  const start = isEveryRecord ? "Happened on" : "Includes records of";
  const all = `${start} ${listed(days.map((day) => dayWords(day)))}`;

  return all.length <= room
    ? all
    : `${start} ${days.length} days from ${dayWords(first)} to ${dayWords(last)}`;
};
