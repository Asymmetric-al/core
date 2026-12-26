import type { Client } from "pg";
import { expect } from "vitest";

import { runReceiptFileJob } from "../../../../packages/api/src/receipt-files/render-job";
import type { ReceiptRenderer } from "../../../../packages/api/src/receipt-files/render-job";
import { postgrestRequestUrl } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import type { SampleOrganization } from "./sample-organization";
import { asService, supabaseOver } from "./supabase-client";

const OBJECT_PATH = /^\/storage\/v1\/object\/(info\/)?gift-files\//u;

const NOTHING_KEPT = "e30=";

function receiptStorage(db: Client, stored: Map<string, string>): typeof fetch {
  const notes = new Map<string, string>();

  return async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const key = decodeURIComponent(pathname.replace(OBJECT_PATH, ""));

    if (init?.method === "POST") {
      const bytes = await new Response(init.body).text();
      const kept = new Headers(init.headers).get("x-metadata") ?? NOTHING_KEPT;
      await role(db, null);
      await db.query(
        `insert into storage.objects (bucket_id, name, metadata)
         values ('gift-files', $1, jsonb_build_object('size', $2::integer) || convert_from(decode($3, 'base64'), 'UTF8')::jsonb)`,
        [key, new TextEncoder().encode(bytes).byteLength, kept],
      );
      stored.set(key, bytes);
      notes.set(key, atob(kept));

      return Response.json({ Key: `gift-files/${key}` });
    }

    const bytes = stored.get(key);

    if (bytes === undefined) {
      return Response.json(
        { statusCode: "404", message: "Object not found" },
        { status: 404 },
      );
    }

    return OBJECT_PATH.exec(pathname)?.[1]
      ? new Response(`{"metadata":${notes.get(key)}}`)
      : new Response(bytes);
  };
}

export function receiptWorker(
  db: Client,
  { ours, neighbour }: SampleOrganization,
) {
  const stored = new Map<string, string>();
  const printed: { tenantId: string; html: string }[] = [];

  const client = supabaseOver(
    async (sql, values) => await asService(db, sql, values),
    receiptStorage(db, stored),
  );

  const renderer: ReceiptRenderer = {
    render: async ({ html, tenantId }) => {
      printed.push({ html, tenantId });

      return await Promise.resolve(
        new TextEncoder().encode(`%PDF-1.7\n${html}\n%%EOF`),
      );
    },
  };

  async function work() {
    const already = printed.length;

    const result = await runReceiptFileJob({
      client,
      resolveRenderer: async () => await Promise.resolve(renderer),
    });

    const pages = printed.slice(already);
    expect(result, "every printed receipt is stored and ready").toMatchObject({
      outcome: "ran",
      ready: pages.length,
      failed: 0,
      skipped: 0,
    });

    return pages.flatMap(({ html, tenantId }) =>
      [ours.tenant, neighbour.tenant].includes(tenantId) ? [html] : [],
    );
  }

  return { work, stored, client, printed };
}

const plain = (html: string) =>
  html
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

export function readPrinted(html: string) {
  const page = html.replace(/<style>[\s\S]*?<\/style>/u, "");

  return Object.fromEntries(
    [...page.matchAll(/<dt>(.*?)<\/dt>((?:\s*<dd>.*?<\/dd>)+)/gsu)].map(
      ([, heading = "", text = ""]) => [plain(heading), plain(text)],
    ),
  );
}

export function readPrintedLines(html: string) {
  const [, table = ""] = /<tbody>(.*?)<\/tbody>/su.exec(html) ?? [];

  return [...table.matchAll(/<tr>(.*?)<\/tr>/gsu)].map(([, row = ""]) =>
    [...row.matchAll(/<td[^>]*>(.*?)<\/td>/gsu)]
      .map(([, cell = ""]) => plain(cell))
      .join(" "),
  );
}
