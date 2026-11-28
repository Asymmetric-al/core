import { describe, expect, it, vi } from "vitest";

import {
  recordMissionaryDonorActivity,
  updateMissionaryDonor,
  updateMissionaryDonorTags,
} from "../../../../../packages/api/src/missionary-portal/donor";

const profilePatch = {
  name: "Anonymous donor",
  phone: "",
  mobile: "",
  work_phone: "",
  preferred_contact: "email" as const,
  type: "Individual" as const,
  status: "Active" as const,
  frequency: "Monthly",
  location: "",
  website: "",
  organization: "",
  title: "",
  spouse: "",
  birthday: "",
  anniversary: "",
  notes: "",
  street: "",
  street2: "",
  city: "",
  state: "",
  zip: "",
};

function entry(answer: unknown) {
  const activity = {
    select: () => activity,
    single: async () =>
      answer === null
        ? {
            data: null,
            error: { code: "PGRST116", message: "No rows" },
          }
        : { data: answer, error: null },
  };
  return {
    rpc: vi.fn((name: string) =>
      name === "missionary_workspace_activity_create"
        ? activity
        : Promise.resolve({ data: answer, error: null }),
    ),
    from: vi.fn(() => {
      throw new Error("the route reads no donor itself");
    }),
  };
}

function save(kind: "tags" | "profile" | "activity", answer: unknown) {
  const input = {
    supabaseAdmin: entry(answer) as never,
    tenantId: "tenant-1",
    assignmentId: "assignment-1",
    donorId: "donor-1",
  };
  if (kind === "activity")
    return recordMissionaryDonorActivity({
      ...input,
      activityType: "note",
      note: "A note",
    });
  return kind === "tags"
    ? updateMissionaryDonorTags({ ...input, tags: [] })
    : updateMissionaryDonor({ ...input, patch: profilePatch });
}

describe.each(["tags", "profile", "activity"] as const)(
  "AL-2678 WP5 rest part C, fix round C2 (D-18): a %s write on a partner the workspace entry does not answer is 404, as for an anonymous partner; whether a partner is shown (the worker's key, an explicit choice to be named, no restricted person) is the entry's decision where it writes, proved on the migrated database in workspace-assignment.realstack",
  (kind) => {
    it("answers 404 Donor relationship not found when the entry writes nothing", async () => {
      await expect(save(kind, null)).rejects.toMatchObject({
        status: 404,
        message: "Donor relationship not found",
      });
    });

    it("succeeds when the entry answers the written row", async () => {
      await expect(
        save(kind, kind === "activity" ? { id: "activity-1" } : "donor-1"),
      ).resolves.toBeUndefined();
    });
  },
);
