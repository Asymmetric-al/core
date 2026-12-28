import { afterEach, describe, expect, it, vi } from "vitest";

import {
  listMissionaryTaskPartners,
  saveMissionaryTask,
} from "../../../../packages/missionary/components/task-api";

const BASE_TASK = {
  id: "task-1",
  donor_id: "donor-1",
  title: "Follow up",
  description: null,
  notes: null,
  task_type: "call",
  status: "not_started",
  priority: "medium",
  due_date: null,
  reminder_date: null,
  completed_at: null,
  sort_key: 1,
  is_auto_generated: false,
  auto_generation_source: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const WRITE_PAYLOAD = {
  title: "Follow up",
  description: null,
  task_type: "call" as const,
  status: "not_started" as const,
  priority: "medium" as const,
  due_date: null,
  donor_id: "donor-1",
};

describe("missionary task API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts a saved task whose partner is anonymous or has a null email", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            task: {
              ...BASE_TASK,
              donor: {
                id: "donor-1",
                name: "Anonymous",
                email: null,
                avatar_url: null,
              },
            },
          }),
        ),
      ),
    );

    const saved = await saveMissionaryTask(null, WRITE_PAYLOAD, {
      key: "5f0c2f0a-7f56-4d0c-9d7a-0c8a3b0f1a11",
      unsure: false,
    });

    expect(saved?.id).toBe("task-1");
    expect(saved?.donor).toEqual({
      id: "donor-1",
      name: "Anonymous",
      email: undefined,
      avatar_url: null,
    });
  });

  it("loads anonymous partners with null emails across partner pages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            donors: [
              {
                id: "donor-1",
                name: "Anonymous",
                email: null,
                avatar_url: null,
              },
            ],
            hasMore: false,
            nextOffset: null,
          }),
        ),
      ),
    );

    const partners = await listMissionaryTaskPartners();

    expect(partners).toEqual([
      {
        id: "donor-1",
        name: "Anonymous",
        email: undefined,
        avatar_url: null,
      },
    ]);
  });

  it("throws when a partners page fails schema validation instead of truncating", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          donors: [{ id: "d1", name: "First Partner", email: "a@example.org" }],
          hasMore: true,
          nextOffset: 100,
        }),
      )
      .mockResolvedValueOnce(Response.json(null));

    vi.stubGlobal("fetch", fetchMock);

    await expect(listMissionaryTaskPartners()).rejects.toThrow(
      /invalid partners page/i,
    );
  });

  it("requests the picker on every page and starts over after a dropped connection", async () => {
    const firstPage = {
      donors: [{ id: "z", name: "Zoe", email: "zoe@example.test" }],
      hasMore: true,
      nextOffset: 87,
    };

    const fetchPage = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockRejectedValueOnce(new TypeError("Connection dropped"))
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(
        Response.json({
          donors: [{ id: "a", name: "Anonymous partner", email: "" }],
          hasMore: false,
          nextOffset: null,
        }),
      );

    vi.stubGlobal("fetch", fetchPage);
    await expect(listMissionaryTaskPartners()).rejects.toThrow(
      "Connection dropped",
    );
    await expect(listMissionaryTaskPartners()).resolves.toEqual([
      { id: "z", name: "Zoe", email: "zoe@example.test", avatar_url: null },
      { id: "a", name: "Anonymous partner", email: "", avatar_url: null },
    ]);
    expect(fetchPage.mock.calls.map(([path]) => path)).toEqual([
      "/api/missionary/donors?limit=100&offset=0&view=task-picker",
      "/api/missionary/donors?limit=100&offset=87&view=task-picker",
      "/api/missionary/donors?limit=100&offset=0&view=task-picker",
      "/api/missionary/donors?limit=100&offset=87&view=task-picker",
    ]);
  });
});
