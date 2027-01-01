import { randomUUID } from "node:crypto";

import { expect, test } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { readSavedMenu } from "../../../apps/admin/src/cms/preview/saved-menu";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";

import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const tenantId = randomUUID();
const siteId = randomUUID();
const pageId = randomUUID();
const host = "hope.example";

const answers: JsonBodyObject = {
  admit_public_request_v2: [
    {
      tenant_id: tenantId,
      release_id: null,
      listed: null,
      site_id: siteId,
      generation: 1,
    },
  ],
  web_studio_live_site_pages: [{ doc_id: pageId, path: "/about/team" }],
  web_studio_publish_hosts: [{ host }],
};

function core(changed: JsonBodyObject) {
  const client = createFakeSupabaseClient(async (input) => {
    const command = postgrestRequestUrl(input).pathname.split("/").at(-1);
    const answer = { ...answers, ...changed }[command ?? ""] ?? null;

    return answer === null
      ? Response.json({ message: "offline" }, { status: 503 })
      : Response.json(answer);
  });

  return { client, tenantId };
}

async function request() {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  return await createPayloadRequest({ payload });
}

const menu = {
  id: randomUUID(),
  tenant: tenantId,
  site: siteId,
  label: "Top",
  purpose: "primary",
  updatedAt: "2026-12-29T12:30:00Z",
  items: [{ id: "a", label: "Our team", href: `https://${host}/about/team` }],
};

test("doesn’t prepare a menu while the website behind a typed address can’t be confirmed", async () => {
  const read = async (changed: JsonBodyObject = {}) =>
    await readSavedMenu(await request(), core(changed), menu);

  await expect(read()).resolves.toMatchObject({ status: "ready" });
  await expect(read({ admit_public_request_v2: null })).resolves.toEqual({
    status: "unavailable",
  });
});
