import type { Json } from "@asym/database/types";
import { loadWithLimits } from "../fixtures/cms-capacity";
import { expect, test } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { readMenuPreview } from "../../src/cms/publish/reads";

const tenantId = "00000000-0000-4000-8000-0000000000a1";
const siteId = "00000000-0000-4000-8000-0000000000b1";
const pageId = "00000000-0000-4000-8000-0000000000c1";

const saved = {
  schemaVersion: 2,
  purpose: "primary",
  label: "Main menu",
  items: [
    {
      label: "About",
      items: [{ label: "Meet the team", href: "/about/team", pageId }],
    },
  ],
};

const answer = {
  name: "  Harbor Light Mission  ",
  host: "www.harbor.example",
  menu: {
    ...saved,
    items: [
      {
        label: "About",
        items: [{ label: "Meet the team", href: "/who-we-are/team" }],
      },
      {
        label: "Our news",
        href: "https://www.harbor.example/news",
        openInNewTab: true,
      },
      {
        label: "Partner",
        href: "https://partner.example/team",
        openInNewTab: true,
      },
      { label: "Two slashes", href: "//elsewhere.example/x" },
      { label: "Partner again", href: "https://partner.example/team" },
    ],
  },
};

function answering(data: Json, status = 200) {
  const calls: { path: string; args: Json }[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    calls.push({
      path: postgrestRequestUrl(input).pathname,
      args: await parsePostgrestJsonBody(init, z.json()),
    });

    return Response.json(data, { status });
  });

  return { calls, client };
}

const primary = { tenantId, siteId, body: saved, purpose: "primary" } as const;

test("reads one saved menu as visitors would get it, with the links and name the public site would show", async () => {
  const { calls, client } = answering(answer);

  await expect(readMenuPreview(client, primary)).resolves.toEqual({
    siteName: "Harbor Light Mission",
    items: [
      {
        label: "About",
        items: [{ label: "Meet the team", href: "/who-we-are/team" }],
      },
      { label: "Our news", href: "https://www.harbor.example/news" },
      {
        label: "Partner",
        href: "https://partner.example/team",
        opensInNewTab: true,
      },
    ],
  });
  expect(calls).toEqual([
    {
      path: "/rest/v1/rpc/web_studio_menu_preview",
      args: { p_tenant_id: tenantId, p_site_id: siteId, p_body: saved },
    },
  ]);
});

test("reads a footer, and opens other websites in a new tab when this one has no live address yet", async () => {
  const footer = {
    schemaVersion: 2,
    purpose: "footer",
    label: "Footer menu",
    items: [
      {
        label: "Partner",
        href: "https://partner.example/",
        openInNewTab: true,
      },
    ],
  };

  const { client } = answering({ name: null, host: null, menu: footer });

  await expect(
    readMenuPreview(client, { ...primary, body: footer, purpose: "footer" }),
  ).resolves.toEqual({
    siteName: null,
    items: [
      {
        label: "Partner",
        href: "https://partner.example/",
        opensInNewTab: true,
      },
    ],
  });
});

test("says a menu is empty only when the answer holds that menu without links", async () => {
  const { client } = answering({
    ...answer,
    menu: { ...saved, items: [] },
  });

  await expect(readMenuPreview(client, primary)).resolves.toEqual({
    siteName: "Harbor Light Mission",
    items: [],
  });
});

test.each<[string, Json, number?]>([
  ["the read fails", { message: "permission denied" }, 403],
  ["the person may not see this website", null],
  ["the answer has another shape", []],
  ["the answer holds no menu", { ...answer, menu: null }],
  ["the menu has no list of links", { ...answer, menu: { items: "x" } }],
  [
    "the answer is about the other menu",
    { ...answer, menu: { ...answer.menu, purpose: "footer" } },
  ],
])("confirms nothing when %s", async (_reason, data, status) => {
  const { client } = answering(data, status);

  await expect(readMenuPreview(client, primary)).resolves.toBeNull();
});

test("asks nothing about a menu that cannot be sent", async () => {
  const { calls, client } = answering(answer);

  await expect(
    readMenuPreview(client, { ...primary, body: undefined }),
  ).resolves.toBeNull();
  expect(calls).toEqual([]);
});

test("stops an oversized preview before sending it and counts UTF-8 bytes", async () => {
  const { readMenuPreview: preview } = await loadWithLimits(
    [["menu.previewBytes", 25]],
    () => import("../../src/cms/publish/menu-preview"),
  );

  const { calls, client } = answering(answer);

  const read = (label: string) =>
    preview(client, { ...primary, body: { items: [], label } });

  await expect(read("é")).resolves.toMatchObject({
    siteName: "Harbor Light Mission",
  });
  await expect(read("éa")).resolves.toBeNull();
  expect(calls).toHaveLength(1);
});
