import { isSameEntry } from "./journal-comparison";
import { holdsCoreNumber } from "./journal-reference";

import type { CompiledJournal } from "./journal-entry";
import type { EntryReadings, JournalCopy } from "./journal-versions";

export type JournalClaim =
  | "is_the_sent_entry"
  | "carries_our_number"
  | "carries_our_link"
  | "names_our_number"
  | "perhaps_our_link"
  | "perhaps_equal"
  | "perhaps_unreadable"
  | "perhaps_deleted";

const textsOf = (copy: JournalCopy) => {
  const { link, reference } = copy.state === "read" ? copy.journal : copy;

  return { link, reference };
};

const isOwnNumber = (
  { provider, reference }: CompiledJournal,
  text: string,
) => {
  const given = text.trim().toUpperCase();

  return provider === "quickbooks"
    ? given === reference
    : given.startsWith(reference) &&
        !/^[\p{L}\p{N}]/u.test(given.slice(reference.length));
};

const namesNumber = ({ reference }: CompiledJournal, text: string) =>
  new RegExp(String.raw`(?<![\p{L}\p{N}])${reference}(?!\p{N})`, "iu").test(
    text,
  );

const holdsLink = ({ link }: CompiledJournal, text: string) =>
  text
    .toLowerCase()
    .split(link.toLowerCase())
    .slice(1)
    .some((rest) => !/^[\p{L}\p{N}]/u.test(rest));

export const claimOf = (
  expected: CompiledJournal,
  { copies, isDeleted }: EntryReadings,
): JournalClaim | null => {
  const texts = copies.map((copy) => textsOf(copy));
  const numbers = texts.flatMap(({ reference }) => reference ?? []);
  const links = texts.flatMap(({ link }) => link ?? []);

  if (numbers.some((text) => isOwnNumber(expected, text))) {
    return "carries_our_number";
  }

  if ([...numbers, ...links].some((text) => namesNumber(expected, text))) {
    return "names_our_number";
  }

  if (numbers.some((text) => holdsCoreNumber(text))) {
    return null;
  }

  const isEqual = copies.some(
    (copy) => copy.state === "read" && isSameEntry(expected, copy.journal),
  );

  if (links.some((text) => holdsLink(expected, text))) {
    return isEqual ? "carries_our_link" : "perhaps_our_link";
  }

  if (isEqual) {
    return "perhaps_equal";
  }

  if (links.some((text) => text.includes(new URL(expected.link).origin))) {
    return null;
  }

  if (
    copies.some(
      (copy) => copy.state === "unreadable" && copy.reference === null,
    )
  ) {
    return "perhaps_unreadable";
  }

  return isDeleted && copies.length === 0 ? "perhaps_deleted" : null;
};
