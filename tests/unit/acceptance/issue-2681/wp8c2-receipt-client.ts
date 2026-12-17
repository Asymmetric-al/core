import { afterEach } from "vitest";

import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow, readText } from "./postgres-result";
import type { receiptFiles } from "./wp8b-3-mail-file-fixture";
import type { serviceClient } from "./wp8b-3-p3-harness";

type ReceiptStore = ReturnType<typeof serviceClient> & {
  storage: ReturnType<typeof receiptFiles>["storage"];
};

const failures: unknown[] = [];

afterEach(() => {
  if (failures.length > 0) {
    throw new AggregateError(failures.splice(0), "Unexpected receipt traffic");
  }
});

function rejectedReceiptQuery(error: unknown) {
  const failure = readRow(error);
  failures.push(new Error(readText(failure.message)));

  return Response.json(failure, { status: 400 });
}

const reads = new Set([
  "staged_gifts",
  "contribution_adjustments",
  "donors",
  "account_links",
  "profiles",
  "posted_gifts",
  "gift_receipt_facts",
  "gift_receipt_files",
  "funds",
  "missionaries",
  "parties",
  "email_send_logs",
]);

const commands = new Set([
  "mail_receipt_clock",
  "mail_delivery_open_anchored",
  "mail_delivery_claim_anchored",
  "mail_delivery_settle_anchored",
  "mail_delivery_repair_anchored",
  "record_mail_suppression_audit",
]);

function receiptRow(value: unknown) {
  const row = readRow(value);
  const day = row.gift_date;

  if (!(day instanceof Date)) {
    return row;
  }

  const month = String(day.getMonth() + 1).padStart(2, "0");
  const date = String(day.getDate()).padStart(2, "0");

  return { ...row, gift_date: `${day.getFullYear()}-${month}-${date}` };
}

async function readReceiptRows(
  store: ReceiptStore,
  table: string,
  params: URLSearchParams,
  headers: Headers,
) {
  const columns = readText(params.get("select"));

  if (
    !reads.has(table) ||
    !/^(?:\*|[a-z_][a-z0-9_]*(?:,[a-z_][a-z0-9_]*)*)$/.test(columns)
  ) {
    throw new Error("Unexpected receipt query");
  }

  const query = store.from(table).select(columns);

  for (const [field, value] of params) {
    if (field === "select") {
      continue;
    }

    if (field === "order") {
      for (const term of value.split(",")) {
        const order = /^([a-z_]+)\.(asc|desc)$/.exec(term);

        if (!order) {
          throw new Error("Unexpected receipt order");
        }

        query.order(readText(order[1]), { ascending: order[2] === "asc" });
      }
    } else if (field === "limit" && value === "1") {
      query.limit(1);
    } else if (value.startsWith("eq.")) {
      query.eq(field, value.slice(3));
    } else if (/^in\.\([a-zA-Z0-9_,-]+\)$/.test(value)) {
      query.in(field, value.slice(4, -1).split(","));
    } else {
      throw new Error("Unexpected receipt filter");
    }
  }

  const single = headers.get("accept") === "application/vnd.pgrst.object+json";
  const { data, error } = single ? await query.single() : await query;

  if (error !== null) {
    return rejectedReceiptQuery(error);
  }

  return Response.json(
    table === "gift_receipt_facts" && Array.isArray(data)
      ? data.map(receiptRow)
      : data,
  );
}

export function receiptClient(store: ReceiptStore) {
  return createFakeSupabaseClient(async (input, init) => {
    try {
      const { origin, pathname, searchParams } = postgrestRequestUrl(input);

      if (origin !== FAKE_SUPABASE_URL) {
        throw new Error("Unexpected receipt client origin");
      }

      const object = /^\/storage\/v1\/object\/(info\/)?gift-files\/(.+)$/.exec(
        pathname,
      );

      if (object && init?.method === "GET" && !searchParams.size) {
        const bucket = store.storage.from("gift-files");
        const key = decodeURIComponent(readText(object[2]));

        if (object[1]) {
          const { data, error } = await bucket.info(key);

          if (error) {
            failures.push(new Error("Missing receipt metadata"));

            return Response.json(error, { status: 404 });
          }

          return Response.json(data);
        }

        const { data } = await bucket.download(key);

        if (!data) {
          failures.push(new Error("Missing receipt file"));

          return Response.json(
            { statusCode: "404", message: "File not found" },
            { status: 404 },
          );
        }

        return new Response(data);
      }

      const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

      if (
        name &&
        commands.has(name) &&
        init?.method === "POST" &&
        !searchParams.size
      ) {
        const params = readRow(await new Response(init.body).json());
        const { data, error } = await store.rpc(name, params);

        if (error !== null) {
          return rejectedReceiptQuery(error);
        }

        return Response.json(data);
      }

      const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

      if (table && init?.method === "GET") {
        return await readReceiptRows(
          store,
          table,
          searchParams,
          new Headers(init.headers),
        );
      }

      throw new Error("Unexpected receipt request");
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });
}
