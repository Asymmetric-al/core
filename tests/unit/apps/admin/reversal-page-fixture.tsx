import { act, render, screen } from "@testing-library/react";
import { vi } from "vitest";

import { ImportPage } from "../../../../apps/admin/features/data-tools/import-page/import-page";
import { QueryClientProvider } from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import type {
  ReversalAnswer,
  ReversalCounts,
  ReversalItem,
  ReversalItemsAnswer,
} from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { ID, importWith, NO_OUTCOMES, pass } from "./review-page-fixture";

export const REVERSAL = "3f0c6f5e-1111-4a0a-8d0e-0c8b6c1f2a22";
export const UNTIL = "31 March 2027, 5:00 AM Indochina Time";
export const EXPIRES = "5 March 2027, 4:00 PM Indochina Time";

export const finished = (changes: Partial<ImportAnswer> = {}): ImportAnswer =>
  importWith(
    { new: 4 },
    {
      confirmed: true,
      status: { code: "done", label: "Done" },
      outcomes: { ...NO_OUTCOMES, written: 4 },
      reversal: true,
      ...changes,
    },
  );

const NO_OFFERS: ReversalAnswer["offers"] = {
  prepare: false,
  items: false,
  confirm: false,
  stop: false,
  resume: false,
};

export const offering = (
  ...offered: (keyof ReversalAnswer["offers"])[]
): ReversalAnswer["offers"] => ({
  ...NO_OFFERS,
  ...Object.fromEntries(offered.map((name) => [name, true])),
});

export const summary = (
  changes: Partial<ReversalAnswer> = {},
): ReversalAnswer => ({
  state: "none",
  label: null,
  problem: null,
  waiting: null,
  progress: null,
  results: [],
  confirm: null,
  reversalId: null,
  version: null,
  stopVersion: null,
  revision: 7,
  expires: null,
  deadline: UNTIL,
  hint: "in 27 days",
  changesAt: null,
  counts: null,
  steps: [],
  offers: offering("prepare"),
  ...changes,
});

type Families = NonNullable<
  ReversalAnswer["counts"]
>["groups"][number]["families"];

const people = (count: number | null): Families[number] => ({
  family: "people",
  label: "People",
  count,
  reasons: [
    { reason: "edited", label: "Someone changed this after the import." },
    { reason: "erased", label: "Erased since." },
  ],
});

const batches = (count: number): Families[number] => ({
  family: "gift_batches",
  label: "Gifts",
  count,
  reasons: [
    { reason: "batch", label: "These gifts are corrected in Contributions." },
  ],
});

const protections: Families[number] = {
  family: "protections",
  label: "Restrictions and opt-outs",
  count: null,
  reasons: [
    {
      reason: "never_removed",
      label: "We never remove restrictions or opt-outs.",
    },
  ],
};

export const countsOf = (
  now: number,
  owner: number,
  stays: number,
  empties = 0,
  label = "Can be reversed now",
) => ({
  total: now + owner + stays,
  empties,
  groups: [
    {
      bucket: "now" as const,
      label,
      count: now,
      families: [people(now)],
    },
    {
      bucket: "owner" as const,
      label: "Needs its owner's correction",
      count: owner,
      families: [batches(owner)],
    },
    {
      bucket: "stays" as const,
      label: "Stays as it is",
      count: stays,
      families: stays === 0 ? [people(0)] : [people(null), protections],
    },
  ],
});

export const COUNTS: ReversalCounts = {
  total: 1232,
  effects: 1240,
  ready: 1200,
  owner: 2,
  stays: 30,
  restores: 1163,
  empties: 12,
  removals: 0,
  people: 37,
  households: 0,
  trashes: 0,
  revisions: 0,
};

export const CONFIRM = "Restore 1,163 values and archive 37 people";

export const prepared = (
  changes: Partial<ReversalAnswer> = {},
): ReversalAnswer =>
  summary({
    state: "prepared",
    label: { code: "prepared", label: "Reversal prepared" },
    reversalId: REVERSAL,
    version: 2,
    expires: EXPIRES,
    counts: countsOf(1200, 2, 30, 12),
    steps: [
      {
        label: "Started to prepare",
        when: "4 March 2027",
        at: "2027-03-04T08:00:00Z",
        by: "A colleague",
      },
      {
        label: "Reversal prepared",
        when: "5 March 2027",
        at: "2027-03-05T08:00:00Z",
        by: null,
      },
    ],
    offers: offering("items"),
    ...changes,
  });

export const confirmable = (
  changes: Partial<ReversalAnswer> = {},
): ReversalAnswer =>
  prepared({
    confirm: { label: CONFIRM, counts: COUNTS },
    offers: offering("items", "confirm"),
    ...changes,
  });

export const preparing = () =>
  summary({
    state: "preparing",
    reversalId: REVERSAL,
    version: 1,
    offers: offering(),
  });

const checkedOf = (checked: number, skipped = 0) => ({
  text: [
    `${checked.toLocaleString("en-US")} of 1,200 items checked.`,
    ...(checked - skipped === 0
      ? []
      : [`${(checked - skipped).toLocaleString("en-US")} changed.`]),
    ...(skipped === 0 ? [] : [`${skipped} left as they are.`]),
  ].join(" "),
  checked,
  total: 1200,
});

export const running = (
  checked = 0,
  changes: Partial<ReversalAnswer> = {},
): ReversalAnswer =>
  summary({
    state: "running",
    label: { code: "reversing", label: "Reversing" },
    progress: checkedOf(checked),
    reversalId: REVERSAL,
    version: 5,
    stopVersion: 3,
    hint: null,
    counts: countsOf(1200, 2, 30, 12, "Reversed or still to do"),
    offers: offering("items", "stop"),
    ...changes,
  });

export const ended = (
  state: "failed" | "finished" | "finished_left" | "stopped",
  changes: Partial<ReversalAnswer> = {},
): ReversalAnswer =>
  running(1200, {
    state,
    label:
      state === "finished"
        ? { code: "reversed", label: "Reversed" }
        : { code: "partly_reversed", label: "Partly reversed" },
    progress: checkedOf(1200, state === "finished" ? 0 : 4),
    results: [
      { code: "restored", label: "Values restored", count: 1159 },
      { code: "person_archived", label: "People archived", count: 37 },
      ...(state === "finished"
        ? []
        : [
            {
              code: "skipped" as const,
              label: "Left as they are because something changed",
              count: 4,
            },
          ]),
      { code: "stays", label: "Stays as it is", count: 30 },
    ],
    version: 7,
    counts: countsOf(1196, 2, 34, 12, "Reversed"),
    offers: offering("items"),
    ...changes,
  });

export const itemOf = (
  record: string | null,
  changes: Partial<ReversalItem> = {},
): ReversalItem => ({
  bucket: "now",
  group: "Can be reversed now",
  record,
  change: "First name",
  happens: "Goes back to what it was before the import",
  reason: "Nobody changed this after the import.",
  link: null,
  tryAgain: false,
  ...changes,
});

export const itemsPage = (
  rows: readonly ReversalItem[],
  changes: Partial<ReversalItemsAnswer> = {},
): ReversalItemsAnswer => ({ rows: [...rows], nextAfterRow: null, ...changes });

export const shownText = () => document.body.textContent ?? "";

export const comeBack = async () => {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });
  await pass();
};

export const onPhone = (isPhone: boolean) => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: isPhone && query.includes("max-width"),
      media: query,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  );
};

export const region = (name: string) => screen.getByRole("region", { name });

export const part = (name: string): HTMLElement => {
  const found = screen.getByRole("heading", { name }).parentElement;

  if (!found?.parentElement) {
    throw new Error(`${name} has no part of its own.`);
  }

  return found.parentElement;
};

export const mountPage = async (hidden = false) => {
  const client = getQueryClient();
  client.clear();
  render(
    <NuqsTestingAdapter hasMemory>
      <QueryClientProvider client={client}>
        <ImportPage importId={ID} hidden={hidden} name="Spring letters" />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  await pass();
};
