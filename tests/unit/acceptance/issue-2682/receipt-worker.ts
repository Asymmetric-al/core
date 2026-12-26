import type { Client } from "pg";
import { expect } from "vitest";

import { runReceiptFileJob } from "../../../../packages/api/src/receipt-files/render-job";
import type {
  ReceiptFileJobClient,
  ReceiptRenderer,
} from "../../../../packages/api/src/receipt-files/render-job";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow } from "../issue-2681/postgres-result";
import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import type { SampleOrganization } from "./sample-organization";

const OBJECT_PATH = /^\/storage\/v1\/object\/gift-files\//u;

function receiptStorage(db: Client, stored: Map<string, string>) {
  return createFakeSupabaseClient(async (input, init) => {
    const key = decodeURIComponent(
      postgrestRequestUrl(input).pathname.replace(OBJECT_PATH, ""),
    );

    if (init?.method === "POST") {
      const bytes = await new Response(init.body).text();
      const kept = new Headers(init.headers).get("x-metadata") ?? "e30=";
      await role(db, null);
      await db.query(
        `insert into storage.objects (bucket_id, name, metadata)
         values ('gift-files', $1, jsonb_build_object('size', $2::integer) || convert_from(decode($3, 'base64'), 'UTF8')::jsonb)`,
        [key, new TextEncoder().encode(bytes).byteLength, kept],
      );
      stored.set(key, bytes);

      return Response.json({ Key: `gift-files/${key}` });
    }

    const bytes = stored.get(key);

    return bytes === undefined
      ? Response.json(
          { statusCode: "404", message: "Object not found" },
          { status: 404 },
        )
      : new Response(bytes);
  }).storage;
}

export function receiptWorker(
  db: Client,
  { ours, neighbour }: SampleOrganization,
) {
  const stored = new Map<string, string>();
  const printed: { tenantId: string; html: string }[] = [];

  const client: ReceiptFileJobClient = {
    storage: receiptStorage(db, stored),
    rpc: async (fn, args = {}) => {
      const names = Object.keys(args).map((name, i) => `${name} => $${i + 1}`);
      await role(db, null);
      await db.query("select set_config('app.current_tenant_id', '', true)");
      await role(db, "service_role");

      const answer = await attempt(
        db,
        `select public.${fn}(${names.join(", ")}) as r`,
        Object.values(args),
      );

      await role(db, null);

      return answer.ok
        ? { data: readRow(answer.rows[0]).r, error: null }
        : { data: null, error: { code: answer.code, message: answer.message } };
    },
  };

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

  return { work, stored };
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
