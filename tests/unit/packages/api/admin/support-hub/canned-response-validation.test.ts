import { z } from "zod";
import { runWithSupportHubRequestContext } from "../../../../../../packages/api/src/admin/support-hub/request-context";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveSupportCannedResponse } from "../../../../../../packages/api/src/admin/support-hub/mutations/registry";

const writes = vi.fn();

type Existing = {
  id: string;
  short_code: string;
  owner_agent_id: string | null;
};

let existing: Existing[] = [];

function save(input: Parameters<typeof saveSupportCannedResponse>[0]) {
  const tenantId = "tenant-a";

  const sessionClient = createFakeSupabaseClient(async (request, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(request);

    if (pathname !== "/rest/v1/support_canned_responses") {
      throw new Error("Unexpected canned response request");
    }

    if (init?.method === "POST") {
      const row = await parsePostgrestJsonBody(
        init,
        z.looseObject({ id: z.string(), updated_at: z.string() }),
      );

      writes(row);

      return Response.json(row);
    }

    if (searchParams.get("tenant_id") !== `eq.${tenantId}`) {
      throw new Error("Wrong tenant");
    }

    return Response.json(existing.slice(Number(searchParams.get("offset"))));
  });

  return runWithSupportHubRequestContext({ tenantId, sessionClient }, () =>
    saveSupportCannedResponse(input),
  );
}

const input = {
  shortCode: "receipt",
  title: "Receipt",
  ownerAgentId: null,
  bodyText: "Thank you",
};

beforeEach(() => {
  vi.clearAllMocks();
  existing = [];
});

describe("canned response shortcode saves", () => {
  it("normalizes a slash prefix and rejects malformed new codes", async () => {
    await expect(
      save({ ...input, shortCode: " /receipt " }),
    ).resolves.toMatchObject({ shortCode: "receipt" });
    await expect(save({ ...input, shortCode: "Follow_Up" })).rejects.toThrow(
      "Use lowercase letters, numbers and hyphens.",
    );
    expect(writes).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        tenant_id: "tenant-a",
        owner_agent_id: null,
        short_code: "receipt",
        title: "Receipt",
        body_text: "Thank you",
        body_html: null,
      }),
    );
  });

  it("rejects a case-insensitive collision for the same owner", async () => {
    existing = [{ id: "other", short_code: "Receipt", owner_agent_id: null }];
    await expect(save(input)).rejects.toThrow(
      "This shortcode is already in use.",
    );
    expect(writes).not.toHaveBeenCalled();
  });

  it("keeps unchanged legacy codes and respects owner scope", async () => {
    existing = [
      { id: "legacy", short_code: "Follow_Up", owner_agent_id: null },
      { id: "other", short_code: "receipt", owner_agent_id: "agent-other" },
    ];
    await expect(
      save({
        ...input,
        id: "legacy",
        shortCode: "Follow_Up",
      }),
    ).resolves.toMatchObject({ shortCode: "Follow_Up" });
    await expect(save(input)).resolves.toMatchObject({
      shortCode: "receipt",
    });
  });
});
