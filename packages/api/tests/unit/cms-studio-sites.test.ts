import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { readActiveStudioWebsites } from "../../src/cms/studio-sites";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";

const tenantId = randomUUID();
const id = randomUUID();

describe("readActiveStudioWebsites", () => {
  it("reads active websites and their optional live addresses in one request for the current organization", async () => {
    const sites = [
      { id, host: null },
      { id: randomUUID(), host: "help.example.org" },
    ];

    const requests: string[] = [];

    const client = createFakeSupabaseClient(async (input, init) => {
      requests.push(postgrestRequestUrl(input).pathname);

      const body = await parsePostgrestJsonBody(
        init,
        z.strictObject({ p_tenant_id: z.guid() }),
      );

      expect(body).toEqual({ p_tenant_id: tenantId });

      return Response.json(sites);
    });

    await expect(readActiveStudioWebsites(client, tenantId)).resolves.toEqual(
      sites,
    );
    expect(requests).toEqual(["/rest/v1/rpc/web_studio_active_sites"]);
  });

  it("distinguishes a known empty list from a failed or refused read", async () => {
    const empty = createFakeSupabaseClient(async () => Response.json([]));

    await expect(readActiveStudioWebsites(empty, tenantId)).resolves.toEqual(
      [],
    );

    const denied = createFakeSupabaseClient(async () =>
      Response.json({ message: "Denied" }, { status: 403 }),
    );

    await expect(
      readActiveStudioWebsites(denied, tenantId),
    ).resolves.toBeNull();
  });

  it.each([
    { data: null },
    {
      data: [
        { id, host: null },
        { id: "bad", host: "other.example.org" },
      ],
    },
    { data: [{ id, host: "" }] },
    { data: [{ id }] },
  ])("treats an incomplete answer as unavailable ($data)", async ({ data }) => {
    const client = createFakeSupabaseClient(async () => Response.json(data));

    await expect(
      readActiveStudioWebsites(client, tenantId),
    ).resolves.toBeNull();
  });
});
