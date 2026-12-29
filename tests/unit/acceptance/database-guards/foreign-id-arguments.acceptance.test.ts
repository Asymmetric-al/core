import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { buildCall } from "./foreign-id-arguments";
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

test("sends the day of the call, also when a run passes midnight or the end of a year", () => {
  const sent = () => ({
    "pause from": sentTo("pause_recurring_gift", "p_starts_on", "date"),
    "resume on": sentTo("resume_recurring_gift", "p_ends_on", "date"),
    skip: sentTo("skip_recurring_gift", "p_date", "date"),
    month: sentTo("missionary_giving_summary", "p_month", "date"),
    year: sentTo("donor_annual_activity", "p_year", "integer"),
  });

  vi.setSystemTime(new Date("2026-12-31T23:59:59.000Z"));

  expect(sent()).toEqual({
    "pause from": ["2026-12-31"],
    "resume on": ["2026-12-31"],
    skip: ["2027-01-01"],
    month: ["2026-12-31"],
    year: [2026],
  });

  vi.setSystemTime(new Date("2027-01-01T00:00:01.000Z"));

  expect(sent()).toEqual({
    "pause from": ["2027-01-01"],
    "resume on": ["2027-01-01"],
    skip: ["2027-02-01"],
    month: ["2027-01-01"],
    year: [2027],
  });
});
