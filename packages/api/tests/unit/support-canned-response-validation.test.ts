import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { saveSupportCannedResponse } from "../../src/admin/support-hub/mutations/registry";
import { runWithSupportHubRequestContext } from "../../src/admin/support-hub/request-context";

type ExistingRow = {
  id: string;
  shortCode: string;
  ownerAgentId: string | null;
};

const upsertRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  owner_agent_id: z.string().nullable(),
  short_code: z.string(),
  title: z.string(),
  body_text: z.string(),
  body_html: z.string().nullable(),
  updated_at: z.string(),
});

const input = {
  shortCode: "receipt",
  title: "Receipt",
  ownerAgentId: null,
  bodyText: "Thank you",
};

type ValidationState = {
  existing: ExistingRow[];
  savedCount: number;
};

const state: ValidationState = {
  existing: [],
  savedCount: 0,
};

function createSessionClient() {
  return createFakeSupabaseClient(async (requestInput, init) => {
    const url = postgrestRequestUrl(requestInput);
    const method = init?.method ?? "GET";

    if (
      url.pathname === "/rest/v1/support_canned_responses" &&
      method === "GET"
    ) {
      return Response.json(
        state.existing.map((row) => ({
          id: row.id,
          tenant_id: "tenant-a",
          owner_agent_id: row.ownerAgentId,
          short_code: row.shortCode,
          title: row.shortCode,
          body_text: "Body",
          body_html: null,
          created_at: "2026-11-23T00:00:00.000Z",
          updated_at: "2026-11-23T00:00:00.000Z",
        })),
      );
    }

    if (
      url.pathname === "/rest/v1/support_canned_responses" &&
      method === "POST"
    ) {
      state.savedCount += 1;

      const saved = await parsePostgrestJsonBody(init, upsertRowSchema);

      return Response.json({
        ...saved,
        created_at: saved.updated_at,
      });
    }

    return Response.json({ message: "unexpected request" }, { status: 500 });
  });
}

function saveWithContext(
  payload: Parameters<typeof saveSupportCannedResponse>[0],
) {
  return runWithSupportHubRequestContext(
    { tenantId: "tenant-a", sessionClient: createSessionClient() },
    () => saveSupportCannedResponse(payload),
  );
}

beforeEach(() => {
  state.existing = [];
  state.savedCount = 0;
});

describe("canned response shortcode saves", () => {
  it("normalizes a slash prefix and rejects malformed new codes", async () => {
    await expect(
      saveWithContext({ ...input, shortCode: " /receipt " }),
    ).resolves.toMatchObject({ shortCode: "receipt" });
    await expect(
      saveWithContext({ ...input, shortCode: "Follow_Up" }),
    ).rejects.toThrow("Use lowercase letters, numbers and hyphens.");
    expect(state.savedCount).toBe(1);
  });

  it("rejects a case-insensitive collision for the same owner", async () => {
    state.existing = [
      { id: "other", shortCode: "Receipt", ownerAgentId: null },
    ];
    await expect(saveWithContext(input)).rejects.toThrow(
      "This shortcode is already in use.",
    );
    expect(state.savedCount).toBe(0);
  });

  it("keeps unchanged legacy codes and respects owner scope", async () => {
    state.existing = [
      { id: "legacy", shortCode: "Follow_Up", ownerAgentId: null },
      { id: "other", shortCode: "receipt", ownerAgentId: "agent-other" },
    ];
    await expect(
      saveWithContext({
        ...input,
        id: "legacy",
        shortCode: "Follow_Up",
      }),
    ).resolves.toMatchObject({ shortCode: "Follow_Up" });
    await expect(saveWithContext(input)).resolves.toMatchObject({
      shortCode: "receipt",
    });
  });
});
