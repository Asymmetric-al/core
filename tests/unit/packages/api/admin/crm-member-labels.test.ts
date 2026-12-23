import { describe, expect, it } from "vitest";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  WORKER_NAMES_SELECT,
  standardWorker,
  workerNamesResponse,
} from "../../../../../packages/api/tests/fixtures/worker-names";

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

  function workerReads(answer: (url: URL) => Response) {
    const reads: { path: string; params: Record<string, string> }[] = [];

    const client = createFakeSupabaseClient(async (input) => {
      const url = postgrestRequestUrl(input);
      reads.push({
        path: url.pathname,
        params: Object.fromEntries(url.searchParams),
      });

      return answer(url);
    });

    return { client, reads };
  }

  it("reads each worker once with their Party, inside the organization, at most 150 workers a request", async () => {
    const ids = Array.from({ length: 151 }, (_, n) => `a-${n}`);

    const { client, reads } = workerReads((url) =>
      workerNamesResponse(
        url,
        ids.map((id) => standardWorker(id, "tenant-1", `Worker ${id}`)),
      ),
    );

    const labels = await loadCrmMissionaryLabels(client, "tenant-1", [
      ...ids,
      "a-0",
      "a-150",
    ]);

    expect(labels.size).toBe(151);
    expect(labels.get("a-0")).toBe("Worker a-0");
    expect(labels.get("a-150")).toBe("Worker a-150");
    expect(reads).toEqual(
      [ids.slice(0, 150), ids.slice(150)].map((chunk) => ({
        path: "/rest/v1/missionaries",
        params: {
          select: WORKER_NAMES_SELECT,
          tenant_id: "eq.tenant-1",
          id: `in.(${chunk.join(",")})`,
        },
      })),
    );
  });

  it("gives no label to a worker the organization does not have, and reads nothing for no workers", async () => {
    const { client, reads } = workerReads((url) =>
      workerNamesResponse(url, [
        standardWorker("a-1", "tenant-1", "Pat Worker"),
        standardWorker("a-2", "tenant-2", "Foreign Worker"),
      ]),
    );

    await expect(
      loadCrmMissionaryLabels(client, "tenant-1", ["a-1", "a-2", "a-3"]),
    ).resolves.toEqual(new Map([["a-1", "Pat Worker"]]));

    await expect(
      loadCrmMissionaryLabels(client, "tenant-1", []),
    ).resolves.toEqual(new Map());
    expect(reads).toHaveLength(1);
  });

  it("throws 500 when the worker read fails or returns a malformed row", async () => {
    const party = {
      display_name: "Pat",
      public_alias: null,
      security_level: "standard",
    };

    for (const badData of [
      "not-an-array",
      [{ id: 99, party }],
      [{ id: "", party }],
      [{ id: "a-1" }],
      [{ id: "a-1", party: [party] }],
      [{ id: "a-1", party: { ...party, display_name: 42 } }],
      [{ id: "a-1", party: { ...party, security_level: undefined } }],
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

    await expect(
      loadCrmMissionaryLabels(
        createFakeSupabaseClient(async () =>
          Response.json({ message: "workers offline" }, { status: 400 }),
        ),
        "tenant-1",
        ["a-1"],
      ),
    ).rejects.toMatchObject({ status: 500, message: "workers offline" });
  });
});
