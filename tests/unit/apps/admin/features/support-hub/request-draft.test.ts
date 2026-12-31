import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  checkRequest,
  emptyRequest,
  hasTypedRequest,
} from "../../../../../../apps/admin/features/support-hub/lib/request-draft";
import type { RequestDraft } from "../../../../../../apps/admin/features/support-hub/lib/request-draft";

const NOW = new Date(2026, 3, 15, 14, 30);

const complete: RequestDraft = {
  channel: "phone",
  title: " A receipt ",
  account: " Asked for a receipt. ",
  personName: " ",
  callback: "",
  day: "",
  time: "",
  inboxId: "help",
};

const covered = new Set(["help"]);

const problemsOf = (change: Partial<RequestDraft>) =>
  checkRequest({ ...complete, ...change }, covered, NOW).problems;

describe("checkRequest", () => {
  it("says what is missing, field by field", () => {
    expect(checkRequest(emptyRequest(null), covered, NOW)).toStrictEqual({
      problems: {
        channel: "Choose how they asked.",
        title: "Say what it is about.",
        account: "Write down what they asked for.",
        inboxId: "Choose an inbox.",
      },
      request: null,
    });
  });

  it("leaves out what staff left empty instead of guessing it", () => {
    expect(checkRequest(complete, covered, NOW)).toStrictEqual({
      problems: null,
      request: {
        channel: "phone",
        inboxId: "help",
        title: "A receipt",
        account: "Asked for a receipt.",
        personName: null,
        callback: null,
        receivedAt: null,
        receivedOn: null,
      },
    });
  });

  it("keeps a day as a day, and a day with a time as one moment", () => {
    expect(
      checkRequest({ ...complete, day: "2026-04-15" }, covered, NOW).request,
    ).toMatchObject({ receivedAt: null, receivedOn: "2026-04-15" });
    expect(
      checkRequest(
        { ...complete, day: "2026-04-15", time: "14:30" },
        covered,
        NOW,
      ).request,
    ).toMatchObject({ receivedAt: NOW.toISOString(), receivedOn: null });
  });

  it("refuses a time without a day, and a moment in the future", () => {
    expect(problemsOf({ time: "10:00" })).toStrictEqual({
      day: "Choose the day too.",
    });
    expect(problemsOf({ day: "2026-04-16" })).toStrictEqual({
      day: "This is in the future.",
    });
    expect(problemsOf({ day: "2026-04-15", time: "14:31" })).toStrictEqual({
      time: "This is in the future.",
    });
  });

  it("refuses an inbox nobody covers", () => {
    expect(problemsOf({ inboxId: "alone" })).toStrictEqual({
      inboxId: "Nobody covers this inbox.",
    });
  });

  it("says how much is too much", () => {
    expect(
      problemsOf({
        title: "a".repeat(201),
        account: "a".repeat(5002),
        personName: "a".repeat(200),
        callback: "a".repeat(203),
      }),
    ).toStrictEqual({
      title: "This can have 200 characters. Remove 1.",
      account: "This can have 5,000 characters. Remove 2.",
      callback: "This can have 200 characters. Remove 3.",
    });
  });
});

describe("checkRequest where the clocks change", () => {
  const before = process.env.TZ;

  const later = new Date("2026-12-01T00:00:00Z");

  const at = (day: string, time: string) => {
    const { problems, request } = checkRequest(
      { ...complete, day, time },
      covered,
      later,
    );

    return problems ?? request.receivedAt;
  };

  beforeAll(() => {
    process.env.TZ = "America/New_York";
  });

  afterAll(() => {
    if (before === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = before;
    }
  });

  it("asks again for a time that was skipped or came twice", () => {
    const unclear = {
      time: "The clocks changed at this time. Leave the time empty, or choose another one.",
    };

    expect(at("2026-03-08", "02:30")).toStrictEqual(unclear);
    expect(at("2026-11-01", "01:30")).toStrictEqual(unclear);
  });

  it("keeps the times around it", () => {
    expect(at("2026-03-08", "01:59")).toBe("2026-03-08T06:59:00.000Z");
    expect(at("2026-03-08", "03:00")).toBe("2026-03-08T07:00:00.000Z");
    expect(at("2026-11-01", "00:59")).toBe("2026-11-01T04:59:00.000Z");
    expect(at("2026-11-01", "02:00")).toBe("2026-11-01T07:00:00.000Z");
    expect(at("2026-07-01", "12:00")).toBe("2026-07-01T16:00:00.000Z");
  });
});

describe("hasTypedRequest", () => {
  it("doesn't count the inbox, which may be chosen already", () => {
    expect(hasTypedRequest(emptyRequest("help"))).toBe(false);
    expect(hasTypedRequest({ ...emptyRequest("help"), account: " " })).toBe(
      false,
    );
    expect(
      hasTypedRequest({ ...emptyRequest(null), channel: "in_person" }),
    ).toBe(true);
    expect(hasTypedRequest({ ...emptyRequest(null), callback: "+1" })).toBe(
      true,
    );
  });
});
