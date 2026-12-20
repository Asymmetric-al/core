import { describe, expect, it } from "vitest";

import {
  getAttentionGaps,
  getCriticalCarePriorities,
  getDashboardNotifications,
  getOpenInterventionsCount,
  getRecentCheckInCount,
  getDueCareTasks,
  getIntervalDaysForActivity,
  getUpcomingBirthdays,
  getLastContactDate,
  getPeopleNeedingAttention,
} from "../../../../../../../apps/admin/features/mission-control/care/member-care.derived";
import type {
  ActivityLogEntry,
  CarePersonnel,
} from "../../../../../../../apps/admin/features/mission-control/care/types";
import type {
  CarePlanTask,
  CareRequirement,
} from "../../../../../../../apps/admin/features/mission-control/care/member-care.types";

const now = new Date("2026-04-11T00:00:00Z");

const routineFollowup: CarePersonnel = {
  id: "p-2",
  name: "Routine Followup",
  location: "Accra",
  timezone: "Africa/Accra",
  status: "Healthy",
  lastCheckIn: "2026-02-20T00:00:00Z",
  initials: "RF",
  role: "Role",
  region: "Africa",
  healthSignals: {
    emotional: 60,
    spiritual: 60,
    physical: 60,
    financial: 60,
  },
  careGaps: [],
};

const manualPriority: CarePersonnel = {
  id: "p-1",
  name: "Manual Priority",
  location: "Lima",
  timezone: "America/Lima",
  status: "At Risk",
  lastCheckIn: "2026-02-01T00:00:00Z",
  initials: "MP",
  role: "Role",
  region: "Latin America",
  healthSignals: {
    emotional: 50,
    spiritual: 50,
    physical: 50,
    financial: 50,
  },
  careGaps: [],
  manualAttention: true,
};

const neverMet: CarePersonnel = {
  id: "p-3",
  name: "Never Met",
  location: "Chiang Mai",
  timezone: "Asia/Bangkok",
  status: "Healthy",
  lastCheckIn: "2026-04-05T00:00:00Z",
  initials: "NM",
  role: "Role",
  region: "SE Asia",
  healthSignals: {
    emotional: 70,
    spiritual: 70,
    physical: 70,
    financial: 70,
  },
  careGaps: [],
};

const personnel = [manualPriority, routineFollowup, neverMet];

const checkIn: ActivityLogEntry = {
  id: "a-1",
  personnelId: "p-2",
  type: "Check-in",
  content: "Check in",
  date: "2026-03-01T00:00:00Z",
  authorId: "s-1",
  authorName: "Staff",
  isPrivate: false,
};

const activities = [checkIn];

const requirements: CareRequirement[] = [
  {
    id: "r-1",
    personnelId: "p-3",
    activityType: "Video Call",
    neverMet: true,
    label: "Monthly video care",
  },
];

describe("member care derivations", () => {
  it("uses complete server contacts for saved cadences and keeps urgent people independent of cadence", () => {
    const people = [
      { ...manualPriority, id: "flag", lastCheckIn: now.toISOString() },
      {
        ...routineFollowup,
        id: "crisis",
        status: "Crisis" as const,
        lastCheckIn: now.toISOString(),
      },
      {
        ...routineFollowup,
        id: "risk",
        status: "At Risk" as const,
        lastCheckIn: now.toISOString(),
      },
      { ...routineFollowup, id: "weekly", lastCheckIn: "2026-04-10T00:00:00Z" },
      {
        ...routineFollowup,
        id: "quarterly",
        lastCheckIn: "2026-02-01T00:00:00Z",
      },
      { ...routineFollowup, id: "never", lastCheckIn: null },
    ];

    const saved = [
      {
        id: "weekly-1",
        personnelId: "weekly",
        activityType: "Video Call" as const,
        intervalDays: 7,
      },
      {
        id: "weekly-2",
        personnelId: "weekly",
        activityType: "Video Call" as const,
        intervalDays: 30,
      },
      {
        id: "quarterly-1",
        personnelId: "quarterly",
        activityType: "Video Call" as const,
        intervalDays: 90,
      },
    ];

    const lastContacts = {
      weekly: { "Video Call": "2026-04-01T00:00:00Z" },
      quarterly: { "Video Call": "2026-02-01T00:00:00Z" },
    };

    const input = {
      personnel: people,
      activities: [],
      requirements: saved,
      lastContacts,
      now,
    };

    const gaps = getAttentionGaps(input);
    expect(gaps.filter((gap) => gap.personnelId === "weekly")).toHaveLength(1);
    expect(gaps.find((gap) => gap.personnelId === "weekly")).toMatchObject({
      reason: "requirement_gap",
      daysOverdue: 3,
    });
    expect(gaps.find((gap) => gap.personnelId === "quarterly")).toBeUndefined();
    expect(gaps.find((gap) => gap.personnelId === "never")).toMatchObject({
      reason: "never_contacted",
      reasonLabel: "No care contact recorded",
      severity: "high",
      daysOverdue: 30,
    });
    expect(
      getPeopleNeedingAttention(input).map((gap) => gap.personnelId),
    ).toEqual(["flag", "crisis", "risk", "never", "weekly"]);
    expect(
      getLastContactDate(
        { id: "quarterly", lastCheckIn: null },
        [],
        lastContacts,
      ),
    ).toBe("2026-02-01T00:00:00Z");
  });

  it("includes today's birthday after midnight and sorts the next occurrence", () => {
    const people = [
      { ...manualPriority, birthDate: "1990-04-12" },
      { ...routineFollowup, birthDate: "1990-04-11" },
    ];

    expect(
      getUpcomingBirthdays(people, new Date("2026-04-11T12:00:00")),
    ).toEqual([people[1], people[0]]);
  });

  it("orders birthdays that wrap into the new year after the ones still to come", () => {
    const people = [
      { ...routineFollowup, id: "january", birthDate: "1990-01-03" },
      { ...routineFollowup, id: "december", birthDate: "1990-12-30" },
      { ...routineFollowup, id: "unreadable", birthDate: "not a date" },
      { ...routineFollowup, id: "missing" },
    ];

    expect(
      getUpcomingBirthdays(people, new Date("2026-12-28T12:00:00"), 14).map(
        (person) => person.id,
      ),
    ).toEqual(["december", "january"]);
  });

  it("orders flagged people, then crisis, then at risk, then lapsed contact", () => {
    const people: CarePersonnel[] = [
      { ...routineFollowup, id: "lapsed" },
      { ...routineFollowup, id: "at-risk", status: "At Risk" },
      { ...routineFollowup, id: "crisis", status: "Crisis" },
      { ...routineFollowup, id: "flagged", manualAttention: true },
    ];

    expect(
      getAttentionGaps({ personnel: people, activities: [], now }).map(
        (gap) => gap.personnelId,
      ),
    ).toEqual(["flagged", "crisis", "at-risk", "lapsed"]);
  });

  it("uses the later valid logged contact or check-in, ignoring thread posts", () => {
    const person = { ...routineFollowup, lastCheckIn: "2026-04-10T12:00:00Z" };
    expect(getLastContactDate(person, activities)).toBe(person.lastCheckIn);

    const logged = {
      ...checkIn,
      date: "2026-04-11T10:00:00Z",
      kind: "activity" as const,
    };

    const thread = {
      ...checkIn,
      date: "2026-04-12T10:00:00Z",
      kind: "thread" as const,
    };

    expect(getLastContactDate(person, [logged, thread])).toBe(logged.date);
    expect(getLastContactDate({ ...person, lastCheckIn: null }, [])).toBeNull();
    expect(getRecentCheckInCount([thread], new Date("2026-04-13"))).toBe(0);
    expect(
      getAttentionGaps({ personnel: [person], activities: [], now }),
    ).toEqual([]);
  });

  it("maps interval defaults by activity type", () => {
    expect(getIntervalDaysForActivity("Video Call")).toBe(14);
    expect(getIntervalDaysForActivity("Crisis Intervention")).toBe(7);
  });

  it("returns birthdays within the next 14 days", () => {
    const withBirthdays = [
      { ...manualPriority, birthDate: "1991-04-20" },
      { ...routineFollowup, birthDate: "1992-05-10" },
    ];

    const birthdays = getUpcomingBirthdays(withBirthdays, now, 14);

    expect(birthdays).toHaveLength(1);
    expect(birthdays[0]?.id).toBe("p-1");
  });

  it("prioritizes manual attention and includes routine + never-met requirement gaps", () => {
    const gaps = getAttentionGaps({
      personnel,
      activities,
      requirements,
      now,
    });

    expect(gaps[0]?.reason).toBe("manual_attention");
    expect(gaps.some((gap) => gap.reason === "routine_checkin")).toBe(true);
    expect(gaps.some((gap) => gap.reason === "never_met_requirement")).toBe(
      true,
    );
  });

  it("computes due and overdue care tasks from pending tasks", () => {
    const tasks: CarePlanTask[] = [
      {
        id: "t-1",
        personnelId: "p-1",
        title: "Follow up",
        dueDate: "2026-04-10T00:00:00Z",
        status: "pending",
      },
      {
        id: "t-2",
        personnelId: "p-1",
        title: "Future",
        dueDate: "2026-04-20T00:00:00Z",
        status: "pending",
      },
    ];

    const dueTasks = getDueCareTasks(tasks, now);

    expect(dueTasks[0]?.status).toBe("overdue");
    expect(dueTasks).toHaveLength(2);
  });

  it("derives notifications from the shared selectors", () => {
    const notifications = getDashboardNotifications({
      personnel,
      activities,
      requirements,
      tasks: [
        {
          id: "t-1",
          personnelId: "p-1",
          title: "Follow up",
          dueDate: "2026-04-10T00:00:00Z",
          status: "pending",
        },
      ],
      now,
    });

    expect(notifications.some((note) => note.type === "critical")).toBe(true);
    expect(notifications.some((note) => note.type === "task")).toBe(true);
  });

  it("filters critical priority list from full attention gaps", () => {
    const critical = getCriticalCarePriorities(
      getAttentionGaps({ personnel, activities, requirements, now }),
    );

    expect(critical.every((gap) => gap.severity === "critical")).toBe(true);
  });

  it("counts open interventions from active care gaps", () => {
    const count = getOpenInterventionsCount([
      { ...manualPriority, careGaps: ["stress"] },
      { ...routineFollowup, careGaps: [] },
      { ...neverMet, careGaps: ["rhythm", "support"] },
    ]);

    expect(count).toBe(2);
  });

  it("counts recent check-ins in the 30-day window", () => {
    const count = getRecentCheckInCount(
      [
        ...activities,
        {
          ...checkIn,
          id: "a-2",
          date: "2026-04-05T00:00:00Z",
        },
      ],
      now,
    );

    expect(count).toBe(1);
  });

  it("counts thirty calendar dates including today, not thirty-one", () => {
    const today = new Date(2026, 3, 11, 12);

    const daily = Array.from({ length: 32 }, (_, daysAgo) => ({
      ...checkIn,
      id: `daily-${daysAgo}`,
      date: new Date(2026, 3, 11 - daysAgo, 9).toISOString(),
    }));

    expect(getRecentCheckInCount(daily, today)).toBe(30);
  });
});
