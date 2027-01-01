import { monthWords } from "./journal-reference";

const dayWords = (date: string) =>
  `${Number(date.slice(8, 10))} ${monthWords(date.slice(0, 7))}`;

const listed = (words: readonly string[]) =>
  words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
    : words.join("");

export const happenedWords = (
  days: readonly string[],
  room: number,
): string | null => {
  const [first] = days;
  const last = days.at(-1);

  if (first === undefined || last === undefined) {
    return null;
  }

  const all = `Happened on ${listed(days.map((day) => dayWords(day)))}`;

  return all.length <= room
    ? all
    : `Happened on ${days.length} days from ${dayWords(first)} to ${dayWords(last)}`;
};
