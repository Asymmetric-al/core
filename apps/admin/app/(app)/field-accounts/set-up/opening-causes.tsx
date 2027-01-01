"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";
import type { ReactNode } from "react";

import { useDayName } from "../../_lib/moment";
import {
  EARLIER_AMOUNTS,
  FIRST_POSSIBLE_DAY,
  counted,
  dayBefore,
} from "./opening-words";

import type { OpeningCauseCode } from "@asym/api/field-accounts/opening/answer";

type Cause = {
  code: OpeningCauseCode;
  facts: number | null;
  earliestOn: string | null;
};

type CauseWords = {
  title: string;
  why: string;
  who: string;
  next: ReactNode;
  until: string;
};

type Found = { facts: number; day: string };

const LINK = "underline underline-offset-4";

const contributions = (
  <Link href="/contributions" className={LINK}>
    Contributions
  </Link>
);

const WORDS: Record<OpeningCauseCode, (found: Found) => CauseWords> = {
  accounts_missing: () => ({
    title: "There is no field account yet",
    why: "An opening needs at least one field account in this currency.",
    who: "Finance staff who manage support assignments.",
    next: (
      <>
        Create the first support assignment under{" "}
        <Link href="/field-accounts" className={LINK}>
          Field Accounts
        </Link>
        .
      </>
    ),
    until: "The legal entity has a field account in this currency.",
  }),
  already_started: () => ({
    title: "These Field Accounts have started",
    why: "An opening says how they begin, so it can’t change after that.",
    who: "Nobody. There is nothing left to clear.",
    next: "Nothing is left to prepare here.",
    until: "This one stays: an opening is only prepared before the start.",
  }),
  accounts_in_use: () => ({
    title: "A field account already has an entry",
    why: "An account with an entry can’t begin at zero. This shouldn’t happen before the start.",
    who: "Asym’s support team.",
    next: "Contact support, and name the legal entity and the currency.",
    until: "Support has found where the entry came from.",
  }),
  time_zone_missing: () => ({
    title: "This legal entity has no time zone",
    why: "Without one, nobody can say when its first day begins.",
    who: "An administrator of your organization.",
    next: "Choose the time zone under Administration, Payment accounts.",
    until: "The time zone is saved.",
  }),
  day_not_begun: () => ({
    title: "This day hasn’t begun yet",
    why: "What came before a day is only known once the day has begun.",
    who: "You, by choosing another day.",
    next: "Choose today or an earlier day.",
    until: "The day has begun where the legal entity is.",
  }),
  earlier_support: ({ facts, day }) => ({
    title: counted(
      facts,
      "earlier gift was support",
      "earlier gifts were support",
    ),
    why: "They came before the first day and count for a worker or a field account. Accounts that begin at zero would lose them.",
    who: "You, by choosing an earlier first day.",
    next: `Choose ${day} or an earlier day.`,
    until: "No gift from before the first day was support.",
  }),
  gift_not_posted: ({ facts, day }) => ({
    title: counted(
      facts,
      "earlier gift isn’t posted yet",
      "earlier gifts aren’t posted yet",
    ),
    why: "Until a gift is posted, nobody can say whether it was support.",
    who: "Staff who post gifts, or you with an earlier first day.",
    next: (
      <>
        Post or return each one in {contributions}, or choose {day} or an
        earlier day.
      </>
    ),
    until:
      "Each one is posted or returned. One that was support needs an earlier first day.",
  }),
  payment_open: ({ facts, day }) => ({
    title: counted(
      facts,
      "earlier payment is still open",
      "earlier payments are still open",
    ),
    why: "Nobody can say yet whether it became a gift, and whether that gift was support.",
    who: "Staff who look after payments, or you with an earlier first day.",
    next: (
      <>
        Look under Needs attention in {contributions}. If you can’t find it
        there, contact support, or choose {day} or an earlier day.
      </>
    ),
    until: "Each payment has its gift, or its case is closed.",
  }),
  reimbursement_paid: ({ facts, day }) => ({
    title: counted(
      facts,
      "earlier reimbursement payment",
      "earlier reimbursement payments",
    ),
    why: "Support that was spent before the first day belongs to an earlier amount, and these accounts begin at zero.",
    who: "You, by choosing an earlier first day.",
    next: (
      <>
        Choose {day} or an earlier day. If the record is wrong, correct it under{" "}
        <Link href="/field-accounts/reimbursements" className={LINK}>
          Reimbursements
        </Link>{" "}
        first.
      </>
    ),
    until: "No reimbursement was paid before the first day.",
  }),
};

function CauseItem({ words }: { words: CauseWords }) {
  const id = useId();

  const facts = [
    ["Why it matters", words.why],
    ["Who can clear it", words.who],
    ["What to do", words.next],
    ["Cleared when", words.until],
  ] as const;

  return (
    <li
      aria-labelledby={id}
      className="flex flex-col gap-2 rounded-lg border px-4 py-3"
    >
      <h4 id={id} className="font-medium">
        {words.title}
      </h4>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mb-2 sm:col-span-3 sm:mb-0">{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

export function OpeningCauses({
  causes,
  reviewedDay,
  onUseDay,
}: {
  causes: readonly Cause[];
  reviewedDay: string;
  onUseDay: (day: string) => void;
}) {
  const id = useId();
  const dayName = useDayName();
  const dayBeforeReviewed = dayBefore(reviewedDay);

  const clearingDay = ({ earliestOn }: Cause) =>
    earliestOn !== null && earliestOn < reviewedDay
      ? earliestOn
      : dayBeforeReviewed;

  const [first] = causes.map(clearingDay).sort();

  const canMoveBack =
    first !== undefined &&
    first >= FIRST_POSSIBLE_DAY &&
    causes.every(({ earliestOn }) => earliestOn !== null);

  return (
    <section aria-labelledby={id} className="flex flex-col items-start gap-4">
      <h3 id={id} className="text-base font-medium">
        What stands in the way
      </h3>
      <ul className="flex w-full max-w-prose flex-col gap-3">
        {causes.map((cause) => (
          <CauseItem
            key={cause.code}
            words={WORDS[cause.code]({
              facts: cause.facts ?? 0,
              day: dayName(clearingDay(cause)),
            })}
          />
        ))}
      </ul>
      {causes.some(({ earliestOn }) => earliestOn !== null) ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          {EARLIER_AMOUNTS}
        </p>
      ) : null}
      {canMoveBack ? (
        <div className="*:h-auto *:min-h-9 *:max-w-full *:whitespace-normal">
          <Button variant="outline" onClick={() => onUseDay(first)}>
            Use {dayName(first)} and review again
          </Button>
        </div>
      ) : null}
    </section>
  );
}
