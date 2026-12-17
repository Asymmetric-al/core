import { describe, expect, it } from "vitest";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import {
  loadCrmMemberLabels,
  loadCrmMissionaryLabels,
} from "../../../../../packages/api/src/admin/crm/member-labels";

describe("admin/crm/member-labels", () => {
  it("maps valid tenant_member_directory rows and falls back to Former member for missing ids", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json([
        { profile_id: "p-1", display_name: "Ada", email: "ada@example.test" },
        { profile_id: "p-2", display_name: null, email: "bob@example.test" },
        { profile_id: "p-3", display_name: null, email: null },
      ]),
    );

    const labels = await loadCrmMemberLabels(client, "tenant-1", [
      "p-1",
      "p-2",
      "p-3",
      "p-missing",
    ]);

    expect(labels.get("p-1")).toBe("Ada");
    expect(labels.get("p-2")).toBe("bob@example.test");
    expect(labels.get("p-3")).toBe("Member");
    expect(labels.get("p-missing")).toBe("Former member");
  });

  it("throws 500 when tenant_member_directory returns a malformed row", async () => {
    for (const badData of [
      "not-an-array",
      [{ profile_id: 123, display_name: "Bad", email: null }],
      [{ profile_id: "", display_name: "Empty", email: null }],
      [{ profile_id: "p-1", display_name: 42, email: null }],
    ]) {
      await expect(
        loadCrmMemberLabels(
          createFakeSupabaseClient(async () => Response.json(badData)),
          "tenant-1",
          ["p-1"],
        ),
      ).rejects.toMatchObject({
        status: 500,
        message: "Invalid tenant member directory row.",
      });
    }
  });

  it("maps valid crm_missionary_labels rows and throws 500 on malformed rows", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json([
        {
          id: "a-1",
          profile_id: "p-1",
          member_profile_id: "p-1",
          display_name: "Pat Worker",
          email: "pat@example.test",
        },
        {
          id: "a-2",
          profile_id: "p-2",
          member_profile_id: null,
          display_name: null,
          email: null,
        },
        {
          id: "a-3",
          profile_id: null,
          member_profile_id: null,
          display_name: null,
          email: null,
        },
      ]),
    );

    const labels = await loadCrmMissionaryLabels(client, "tenant-1", [
      "a-1",
      "a-2",
      "a-3",
    ]);

    expect(labels.get("a-1")).toBe("Pat Worker");
    expect(labels.get("a-2")).toBe("Former member");
    expect(labels.get("a-3")).toBeNull();

    for (const badData of [
      "not-an-array",
      [
        {
          id: 99,
          profile_id: "p-1",
          member_profile_id: "p-1",
          display_name: "Pat",
          email: null,
        },
      ],
      [
        {
          id: "a-1",
          profile_id: 123,
          member_profile_id: null,
          display_name: null,
          email: null,
        },
      ],
    ]) {
      await expect(
        loadCrmMissionaryLabels(
          createFakeSupabaseClient(async () => Response.json(badData)),
          "tenant-1",
          ["a-1"],
        ),
      ).rejects.toMatchObject({
        status: 500,
        message: "Invalid CRM missionary label row.",
      });
    }
  });
});
