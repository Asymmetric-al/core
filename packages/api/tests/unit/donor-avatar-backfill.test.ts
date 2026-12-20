import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { offlineFetch } from "./offline-supabase";
import { runLegacyDonorAvatarBackfill } from "../../src/storage/donor-avatar-backfill";
import { defined } from "../fixtures/defined";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../fixtures/fake-supabase-client";
import { strictTableClient } from "../fixtures/strict-table-client";

import type { JsonObject } from "@asym/database/types";

const tenant = "11111111-1111-4111-8111-111111111111";
const otherTenant = "22222222-2222-4222-8222-222222222222";
const user = "33333333-3333-4333-8333-333333333333";
const otherUser = "44444444-4444-4444-8444-444444444444";
const publicAvatars = `${FAKE_SUPABASE_URL}/storage/v1/object/public/profiles/avatars`;
const download = `${FAKE_SUPABASE_URL}/storage/v1/object/profiles/avatars/${tenant}/${user}/own.png`;

function read(table: string, params: Record<string, string>) {
  const query = new URLSearchParams(params);
  query.sort();

  return `${FAKE_SUPABASE_URL}/rest/v1/${table}?${query}`;
}

const lookups = [
  read("donors", {
    select: "id,tenant_id,party_id,avatar_url",
    party_id: "not.is.null",
    order: "id.asc",
    limit: "1",
    tenant_id: `eq.${tenant}`,
  }),
  read("account_links", {
    select: "user_id",
    tenant_id: `eq.${tenant}`,
    party_id: "eq.party",
    limit: "2",
  }),
  read("profiles", { select: "id,avatar_url", user_id: `eq.${user}` }),
];

async function backfill(avatar: string | null | undefined, dryRun: boolean) {
  offlineFetch(() => {
    throw new Error("Unexpected global fetch outside the injected client");
  });

  const profile = {
    id: "own",
    user_id: user,
    tenant_id: null,
    avatar_url: avatar,
  };

  const db = strictTableClient<JsonObject>({
    donors: [
      { id: "donor-a", tenant_id: otherTenant, party_id: "party" },
      { id: "donor-c", tenant_id: tenant, party_id: "peer" },
      { id: "donor-b", tenant_id: tenant, party_id: "party", avatar_url: null },
    ],
    account_links: [
      { tenant_id: otherTenant, party_id: "party", user_id: otherUser },
      { tenant_id: tenant, party_id: "peer", user_id: "peer-user" },
      { tenant_id: tenant, party_id: "party", user_id: user },
    ],
    profiles: [
      {
        id: "foreign",
        tenant_id: otherTenant,
        user_id: otherUser,
        avatar_url: `${publicAvatars}/${otherTenant}/${otherUser}/foreign.png`,
      },
      ...(avatar === undefined ? [] : [profile]),
    ],
  });

  const allowed = dryRun ? [...lookups, download] : lookups;
  const requests: string[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const params = url.searchParams;
    params.sort();
    requests.push(`${request.method} ${url.href}`);

    if (request.method !== "GET" || !allowed.includes(url.href)) {
      return Response.json({ message: "Unexpected request" }, { status: 403 });
    }

    if (url.href === download) {
      const png = await sharp({
        create: { width: 8, height: 8, channels: 3, background: "blue" },
      })
        .png()
        .toBuffer();

      return new Response(new Uint8Array(png));
    }

    const table = url.pathname.slice("/rest/v1/".length);
    const query = db.from(table).select(defined(params.get("select")));

    for (const [key, value] of params) {
      if (value.startsWith("eq.")) {
        query.eq(key, value.slice(3));
      } else if (value === "not.is.null") {
        query.not(key, "is", null);
      } else if (key === "limit") {
        query.limit(Number(value));
      } else if (key === "order") {
        query.order("id");
      }
    }

    return Response.json((await query).data);
  });

  const summary = await runLegacyDonorAvatarBackfill(client, {
    tenantId: tenant,
    origin: FAKE_SUPABASE_URL,
    limit: 1,
    dryRun,
  });

  expect(requests).toEqual(allowed.map((url) => `GET ${url}`));

  return summary;
}

describe("runLegacyDonorAvatarBackfill", () => {
  const scan = {
    scanned: 1,
    skippedAlreadyCustody: 0,
    skippedChanged: 0,
    failed: 0,
    nextAfterId: "donor-b",
  };

  it("dry-runs only the linked user's profile fallback without writing", async () => {
    const summary = await backfill(
      `${publicAvatars}/${tenant}/${user}/own.png`,
      true,
    );

    expect(summary).toEqual({
      ...scan,
      migrated: 1,
      skippedUnownedOrInvalid: 0,
    });
  });

  it.each([
    ["another tenant", `${publicAvatars}/${otherTenant}/${user}/own.png`],
    ["another user", `${publicAvatars}/${tenant}/${otherUser}/own.png`],
    ["a missing avatar", null],
    ["a missing profile", undefined],
  ])(
    "refuses %s without storage or writes even outside dry run",
    async (_, avatar) => {
      const summary = await backfill(avatar, false);

      expect(summary).toEqual({
        ...scan,
        migrated: 0,
        skippedUnownedOrInvalid: 1,
      });
    },
  );
});
