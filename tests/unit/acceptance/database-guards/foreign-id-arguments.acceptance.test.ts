import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { buildCall, waitForOneDay } from "./foreign-id-arguments";
import type { Organization } from "./foreign-id-organizations";

const person = {
  user: "20000000-0000-4000-8000-000000000001",
  assignment: "20000000-0000-4000-8000-000000000002",
};

const organization: Organization = {
  side: {
    tenant: "10000000-0000-4000-8000-000000000001",
    entity: "10000000-0000-4000-8000-000000000002",
    otherEntity: "10000000-0000-4000-8000-000000000003",
    account: "10000000-0000-4000-8000-000000000004",
    binding: "10000000-0000-4000-8000-000000000005",
    fund: "10000000-0000-4000-8000-000000000006",
  },
  marker: "North",
  cents: 5000,
  year: 2026,
  staff: person,
  operator: person,
  finance: person,
  donor: person,
  missionary: person,
  rows: new Map(),
  unfilled: [],
};

const sentTo = (name: string, parameter: string, type: string) =>
  buildCall(
    {
      schema: "public",
      name,
      signature: `public.${name}(${type})`,
      parameters: [{ name: parameter, type, optional: false }],
    },
    organization,
    () => organization,
  ).values;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

test("sends the day of the call, not the day on which the file was loaded", () => {
  const sent = () => ({
    "pause from": sentTo("pause_recurring_gift", "p_starts_on", "date"),
    "resume on": sentTo("resume_recurring_gift", "p_ends_on", "date"),
    skip: sentTo("skip_recurring_gift", "p_date", "date"),
    month: sentTo("missionary_giving_summary", "p_month", "date"),
    supporters: sentTo("missionary_supporter_summary", "p_month", "date"),
    year: sentTo("donor_annual_activity", "p_year", "integer"),
  });

  vi.setSystemTime(new Date("2026-12-31T23:59:59.000Z"));

  expect(sent()).toEqual({
    "pause from": ["2026-12-31"],
    "resume on": ["2026-12-31"],
    skip: ["2027-01-01"],
    month: ["2026-12-31"],
    supporters: ["2026-12-31"],
    year: [2026],
  });

  vi.setSystemTime(new Date("2027-01-01T00:00:01.000Z"));

  expect(sent()).toEqual({
    "pause from": ["2027-01-01"],
    "resume on": ["2027-01-01"],
    skip: ["2027-02-01"],
    month: ["2027-01-01"],
    supporters: ["2027-01-01"],
    year: [2027],
  });
});

test.each([
  ["at noon", "2026-12-31T12:00:00.000Z", 0],
  ["with just enough time left", "2026-12-31T23:55:59.999Z", 0],
  ["with too little time left", "2026-12-31T23:56:00.000Z", 241_000],
  ["right before midnight", "2026-12-31T23:59:59.999Z", 1001],
  ["at midnight", "2027-01-01T00:00:00.000Z", 0],
])(
  "a sweep of four minutes stays within one UTC day: %s",
  (_, now, expected) => {
    expect(waitForOneDay(Date.parse(now), 240_000)).toBe(expected);
  },
);
