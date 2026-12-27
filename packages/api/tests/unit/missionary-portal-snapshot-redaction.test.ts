import { describe, expect, it } from "vitest";

import { defined, entryAt } from "../fixtures/defined";
import {
  buildMissionaryPortalSnapshot,
  mapMissionaryTask,
} from "../../src/missionary-portal/model";
import { NO_MONTHLY_SUPPORT } from "../fixtures/monthly-support";

/**
 * TDD — end-to-end proof that the missionary-portal snapshot REDACTS anonymous
 * donors (no raw identity leaks), while a consenting (named) donor is shown.
 * buildMissionaryPortalSnapshot is pure → fully testable with no DB.
 */

const profile = {
  id: "prof-1",
  email: "missionary@example.com",
  first_name: "Grace",
  last_name: "Hopper",
  full_name: "Grace Hopper",
  display_name: "Grace Hopper",
  phone: "+1-555-0000",
  avatar_url: null,
};

const missionary = {
  id: "miss-1",
  tenant_id: "tenant-1",
  profile_id: "prof-1",
  bio: null,
  mission_field: null,
  funding_goal: 100_000,
  current_funding: 60_000,
  tagline: null,
  location: null,
  phone: null,
  timezone: null,
  region: null,
  cover_url: null,
  social_links: null,
};

const namedDonor = {
  id: "donor-B",
  name: "Blaise Pascal",
  email: "blaise@example.com",
  avatar_url: "https://cdn/b.png",
};

const donations = [
  {
    id: "gift-A",
    donor_id: "donor-A",
    amount: 10_000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    is_recurring: false,
    gift_date: "2026-07-01",
    created_at: "2026-07-01",
  },
  {
    id: "gift-B",
    donor_id: "donor-B",
    amount: 20_000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    is_recurring: false,
    gift_date: "2026-07-02",
    created_at: "2026-07-02",
  },
  {
    id: "gift-D",
    donor_id: "donor-D",
    amount: 30_000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    is_recurring: false,
    gift_date: "2026-07-03",
    created_at: "2026-07-03",
  },
  {
    id: "gift-E",
    donor_id: "donor-E",
    amount: 40_000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    is_recurring: false,
    gift_date: "2026-07-04",
    created_at: "2026-07-04",
  },
  {
    id: "gift-F",
    donor_id: "donor-F",
    amount: 50_000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    is_recurring: false,
    gift_date: "2026-07-05",
    created_at: "2026-07-05",
  },
];

const tasks = [
  {
    id: "task-A",
    missionary_id: "prof-1",
    donor_id: "donor-A",
    title: "Send thank-you note",
    description: null,
    task_type: "to_do",
    status: "not_started",
    priority: "none",
    sort_key: 0,
    due_date: null,
    completed_at: null,
    is_auto_generated: false,
    created_at: "2026-07-01",
    updated_at: "2026-07-01",
    donor: {
      id: "donor-A",
      name: "Ada Lovelace",
      email: "ada@example.com",
      avatar_url: "https://cdn/a.png",
      giving_preferences: { defaultAnonymousToRecipient: true },
    },
  },
  {
    id: "task-B",
    missionary_id: "prof-1",
    donor_id: "donor-B",
    title: "Call named donor",
    description: null,
    task_type: "to_do",
    status: "not_started",
    priority: "none",
    sort_key: 1,
    due_date: null,
    completed_at: null,
    is_auto_generated: false,
    created_at: "2026-07-01",
    updated_at: "2026-07-01",
    donor: {
      id: "donor-B",
      name: "Blaise Pascal",
      email: "blaise@example.com",
      avatar_url: "https://cdn/b.png",
      named_to_worker: true,
    },
  },
  {
    id: "task-D",
    missionary_id: "prof-1",
    donor_id: "donor-D",
    title: "Send partner update",
    description: null,
    task_type: "to_do",
    status: "not_started",
    priority: "none",
    sort_key: 0,
    due_date: null,
    completed_at: null,
    is_auto_generated: false,
    created_at: "2026-07-01",
    updated_at: "2026-07-01",
    donor: {
      id: "donor-D",
      name: "Clara Empty",
      email: "clara.empty@example.com",
      avatar_url: "https://cdn/d.png",
      giving_preferences: {},
    },
  },
  {
    id: "task-E",
    missionary_id: "prof-1",
    donor_id: "donor-E",
    title: "Send partner update",
    description: null,
    task_type: "to_do",
    status: "not_started",
    priority: "none",
    sort_key: 0,
    due_date: null,
    completed_at: null,
    is_auto_generated: false,
    created_at: "2026-07-01",
    updated_at: "2026-07-01",
    donor: {
      id: "donor-E",
      name: "Null Prefs",
      email: "null.prefs@example.com",
      avatar_url: "https://cdn/e.png",
      giving_preferences: null,
    },
  },
  {
    id: "task-F",
    missionary_id: "prof-1",
    donor_id: "donor-F",
    title: "Send partner update",
    description: null,
    task_type: "to_do",
    status: "not_started",
    priority: "none",
    sort_key: 0,
    due_date: null,
    completed_at: null,
    is_auto_generated: false,
    created_at: "2026-07-01",
    updated_at: "2026-07-01",
    donor: {
      id: "donor-F",
      name: "Missing Prefs",
      email: "missing.prefs@example.com",
      avatar_url: "https://cdn/f.png",
    },
  },
];

describe("buildMissionaryPortalSnapshot redaction", () => {
  const snap = buildMissionaryPortalSnapshot({
    profile,
    missionary,
    donations,
    donors: [namedDonor],
    giftHistoryComplete: true,
    monthlySupport: NO_MONTHLY_SUPPORT,
    tasks,
    posts: [],
  });

  const recentGifts = defined(snap.recentGifts);

  it("lists the partners it was given by name, and no other giver", () => {
    expect(
      snap.donorRelationships?.map((donor) => [
        donor.id,
        donor.displayName,
        donor.email,
      ]),
    ).toEqual([["donor-B", "Blaise Pascal", "blaise@example.com"]]);
  });

  it("nulls donorId on anonymous donor gifts, keeps the named donor's", () => {
    expect(recentGifts.find((g) => g.id === "gift-A")?.donorId).toBeNull();
    expect(recentGifts.find((g) => g.id === "gift-D")?.donorId).toBeNull();
    expect(recentGifts.find((g) => g.id === "gift-E")?.donorId).toBeNull();
    expect(recentGifts.find((g) => g.id === "gift-F")?.donorId).toBeNull();
    expect(recentGifts.find((g) => g.id === "gift-B")?.donorId).toBe("donor-B");
  });

  it("leaks NO raw identity of the anonymous donor anywhere in the snapshot", () => {
    const s = JSON.stringify(snap);
    expect(s).not.toContain("Ada");
    expect(s).not.toContain("ada@example.com");
    expect(s).not.toContain("Clara Empty");
    expect(s).not.toContain("clara.empty@example.com");
    expect(s).not.toContain("Null Prefs");
    expect(s).not.toContain("null.prefs@example.com");
    expect(s).not.toContain("Missing Prefs");
    expect(s).not.toContain("missing.prefs@example.com");
    // named donor is fine to appear
    expect(s).toContain("Blaise Pascal");
  });
});

describe("mapMissionaryTask redaction (also covers standalone task endpoints)", () => {
  it("redacts the joined donor when that donor is anonymous", () => {
    const t = mapMissionaryTask(entryAt(tasks, 0));

    expect(t.donor?.name).toBe("Anonymous partner");
    expect(t.donor?.email).toBeNull();
    expect(JSON.stringify(t)).not.toContain("ada@example.com");
  });

  it("keeps the joined donor when the task reader names that donor to the worker (AL-2671 lane A4b: the reader's flag, not the preferences)", () => {
    const task = defined(tasks.find((candidate) => candidate.id === "task-B"));

    const mapped = mapMissionaryTask(task);

    expect(mapped.donor).toMatchObject({
      id: "donor-B",
      name: "Blaise Pascal",
      email: "blaise@example.com",
      avatar_url: "https://cdn/b.png",
    });
  });

  it("redacts joined donors when giving_preferences are empty, null, or missing", () => {
    for (const id of ["task-D", "task-E", "task-F"]) {
      const task = defined(tasks.find((candidate) => candidate.id === id));

      const mapped = mapMissionaryTask(task);

      expect(mapped.donor?.name).toBe("Anonymous partner");
      expect(mapped.donor?.email).toBeNull();
      expect(mapped.donor?.avatar_url).toBeNull();
    }
  });
});
