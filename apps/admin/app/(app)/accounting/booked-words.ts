import type {
  BookedAlready,
  BookedEntry,
} from "@asym/api/admin/accounting/settle-money-facts";

import type { LeftOutWords } from "./release-words";

type DayName = (day: string) => string;

const STILL_WAITS = "Contact support if it still waits tomorrow.";

export const BOOKED_TITLES: Record<BookedAlready, string> = {
  booked_by_hand: "Booked by hand",
  booked_by_core: "Asym already booked this money",
  more_than_moved: "Your books would have more of this money than moved",
};

export function bookedTitle(
  reason: BookedAlready,
  entry: BookedEntry | null,
  dayName: DayName,
) {
  const title = BOOKED_TITLES[reason];

  return entry === null || reason === "more_than_moved"
    ? title
    : `${title} on ${dayName(entry.entryDate)}`;
}

export const isBookedAlready = (
  reason: string | null,
): reason is BookedAlready =>
  reason !== null && Object.hasOwn(BOOKED_TITLES, reason);

export const bookedAlready = (
  reason: BookedAlready,
  entry: BookedEntry | null,
  { dayName, takeBack }: { dayName: DayName; takeBack: string },
): LeftOutWords => ({
  title: bookedTitle(reason, entry, dayName),
  who: reason === "booked_by_hand" ? takeBack : STILL_WAITS,
});

export const TAKE_IT_BACK =
  "Take that entry back under “Refunds and disputes”, in “Decided so far”";

export const takeBackFirst = (what: string) =>
  `${TAKE_IT_BACK}. Then Asym books ${what}.`;
