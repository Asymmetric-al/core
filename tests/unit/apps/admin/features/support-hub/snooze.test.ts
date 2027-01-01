import { describe, expect, it } from "vitest";

import {
  formatSnoozeTime,
  resolveSnoozeUntil,
  snoozeReminder,
} from "../../../../../../apps/admin/features/support-hub/lib/snooze";

describe("support snooze wake times", () => {
  it.each([1, 9, 23])("wakes tomorrow at 8:00 when set at %s", (hour) => {
    const now = new Date(2026, 10, 10, hour, 30);

    const wake = new Date(
      resolveSnoozeUntil("tomorrow-morning", now.toISOString()),
    );

    expect([wake.getDate(), wake.getHours(), wake.getMinutes()]).toEqual([
      11, 8, 0,
    ]);
    expect(formatSnoozeTime(wake.toISOString(), now.toISOString())).toMatch(
      /^Tomorrow,/,
    );
  });

  const durations: ["in-1-hour" | "in-4-hours", number][] = [
    ["in-1-hour", 1],
    ["in-4-hours", 4],
  ];

  it.each(durations)("adds the exact duration for %s", (key, hours) => {
    const now = new Date(2026, 10, 10, 9);

    const wake = resolveSnoozeUntil(key, now.toISOString());

    expect(new Date(wake).getTime() - now.getTime()).toBe(hours * 3_600_000);
    expect(formatSnoozeTime(wake, now.toISOString())).toMatch(/^Today,/);
  });
});

describe("the reminder of a snoozed conversation", () => {
  const now = new Date(2026, 10, 10, 9).toISOString();
  const tomorrow = new Date(2026, 10, 11, 8).toISOString();
  const lastWeek = new Date(2026, 10, 3, 8).toISOString();

  it("says when it is, and says so when that time has passed", () => {
    expect(
      snoozeReminder({ status: "snoozed", snoozedUntil: tomorrow }, now),
    ).toMatch(/^Reminder: Tomorrow, 8:00/);
    expect(
      snoozeReminder({ status: "snoozed", snoozedUntil: lastWeek }, now),
    ).toMatch(/^Reminder passed: Tue, Nov 3, 8:00/);
  });

  it("is not made up when no time is set or the conversation is not snoozed", () => {
    expect([
      snoozeReminder({ status: "snoozed", snoozedUntil: null }, now),
      snoozeReminder({ status: "open", snoozedUntil: tomorrow }, now),
      snoozeReminder({ status: "pending", snoozedUntil: tomorrow }, now),
      snoozeReminder({ status: "resolved", snoozedUntil: lastWeek }, now),
    ]).toEqual([null, null, null, null]);
  });
});
