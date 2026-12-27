import { expect, test } from "vitest";

import { resolveMissionaryPortalContext } from "../../../../../packages/api/src/missionary-portal/service";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

import type { Json, JsonObject } from "@asym/database/types";

function context(profile: Json, links: Json) {
  const tables = strictTableClient<JsonObject>({
    profiles: [
      { id: "other", tenant_id: "other-tenant", phone: "private" },
      {
        id: "caller",
        tenant_id: "tenant",
        phone: null,
        email: "before@example.test",
      },
    ],
    "rpc/missionary_own_workspace_record": [
      {
        id: "worker",
        tenant_id: "tenant",
        worker_public_profile: profile,
        social_links: links,
      },
    ],
  });

  const sessionClient = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    const query = tables
      .from(pathname.slice("/rest/v1/".length))
      .select(defined(searchParams.get("select")));

    if (pathname === "/rest/v1/profiles") {
      query.eq("id", defined(searchParams.get("id")?.match(/^eq\.(.+)$/)?.[1]));
    }

    const { data, error } = await query.single();

    return error ? Response.json(error, { status: 406 }) : Response.json(data);
  });

  return resolveMissionaryPortalContext({
    sessionClient,
    profileId: "caller",
    tenantId: "tenant",
    assignmentId: "assignment",
    loginEmail: "current@example.test",
  });
}

test("keeps approved profile text, extra fields and arbitrary social link JSON", async () => {
  const profile = {
    story: "  Story  ",
    tagline: "",
    photo_url: "/api/media/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    extra: 1,
  };

  const links = { website: null, more: [{ enabled: false, rank: 0 }] };
  const result = await context(profile, links);

  expect(result.profile).toMatchObject({
    id: "caller",
    phone: null,
    email: "current@example.test",
  });
  expect(result.missionary.worker_public_profile).toStrictEqual(profile);
  expect(result.missionary.social_links).toStrictEqual(links);
});

test("keeps absent approved content and legacy null links null", async () => {
  const { missionary } = await context(null, null);

  expect(missionary.worker_public_profile).toBeNull();
  expect(missionary.social_links).toBeNull();
});

test.each([
  {
    raw: { story: "Approved", tagline: 7, photo_url: false },
    expected: { story: "Approved", tagline: null, photo_url: null },
  },
  {
    raw: { story: ["wrong"], tagline: "Approved", photo_url: null },
    expected: { story: null, tagline: "Approved", photo_url: null },
  },
])("discards only malformed fields of $raw", async ({ raw, expected }) => {
  const { missionary } = await context(raw, null);

  expect(missionary.worker_public_profile).toStrictEqual(expected);
});

test("does not pass through non-object profiles or links", async () => {
  const { missionary } = await context(false, ["invalid"]);

  expect(missionary.social_links).toBeNull();
  expect(missionary.worker_public_profile).toBeNull();
});
