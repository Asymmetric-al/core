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

const read = async (
  changed: JsonBodyObject = {},
  items: JsonBodyObject[] = menu.items,
) => await readSavedMenu(await request(), core(changed), { ...menu, items });

test("doesn’t prepare a menu while the website behind a typed address can’t be confirmed", async () => {
  await expect(read()).resolves.toMatchObject({ status: "ready" });
  await expect(read({ admit_public_request_v2: null })).resolves.toEqual({
    status: "unavailable",
  });
});

test("leaves out a link whose page isn’t live or was deleted, and still refuses a menu with a mistake", async () => {
  const gone = { id: "b", label: "Summer camp", page: randomUUID() };
  const deleted = { id: "g", label: "Winter camp", page: null };

  const camps = {
    id: "c",
    kind: "group",
    label: "Camps",
    links: [
      { ...gone, id: "d", page: randomUUID() },
      { ...deleted, id: "h" },
    ],
  };

  const team = { id: "e", label: "Our team", page: pageId };

  const shown = {
    label: "Our team",
    href: "/about/team",
    pageId,
    openInNewTab: false,
  };

  await expect(read({}, [gone, deleted, camps, team])).resolves.toMatchObject({
    status: "ready",
    body: { items: [{ label: "Camps", items: [] }, shown] },
  });

  for (const only of [gone, deleted]) {
    await expect(read({}, [only])).resolves.toMatchObject({
      status: "ready",
      body: { items: [] },
    });
  }

  await expect(
    read({}, [gone, { id: "f", label: "Unfinished" }]),
  ).resolves.toEqual({ status: "invalid" });
});

test("keeps every link after a page in the menu became the home page", async () => {
  await expect(
    read({ web_studio_live_site_pages: [{ doc_id: pageId, path: "/" }] }, [
      { id: "b", label: "Home", sitePath: "/" },
      { id: "c", label: "Welcome", page: pageId },
      { id: "d", label: "Privacy", sitePath: "/privacy" },
    ]),
  ).resolves.toMatchObject({
    status: "ready",
    body: { items: [{ href: "/" }, { href: "/" }, { href: "/privacy" }] },
  });
});
