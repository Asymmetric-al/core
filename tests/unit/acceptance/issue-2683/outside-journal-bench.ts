import { randomBytes } from "node:crypto";

import { Client } from "pg";
import { z } from "zod";

import { startS3StoreServer } from "../../../fixtures/s3-store-server";
import { runCli } from "../../../../scripts/ops/outside-journal.mts";
import { ADMIN_URL, seedTwoTenants } from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { rowsOf, skippableGift } from "../issue-2685/al813-skip-harness";
import type { Gift, GiftOptions } from "../issue-2685/al813-skip-harness";
import { donorStops } from "../issue-2685/monthly-requests-harness";

const BUCKET = "outside-journal";

const headSchema = z.object({
  writer: z.string(),
  first: z.number(),
  last: z.number(),
  completeTo: z.string(),
  startedAt: z.string(),
});

const generationSchema = z.object({ journal: z.string() });

const RECEIPT = /^Receipt: (\S+)$/m;

export type Command = [url: string, command: string, ...options: string[]];

const databaseOn = (name: string) => {
  const address = new URL(ADMIN_URL);
  address.pathname = `/${name}`;

  return address.toString();
};

const nameOf = (url: string) => new URL(url).pathname.slice(1);

export async function connected(url: string) {
  const db = new Client({ connectionString: url });
  await db.connect();

  return db;
}

export async function committed<T>(db: Client, work: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    const result = await work();
    await db.query("COMMIT");

    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export const newSides = (db: Client) => committed(db, () => seedTwoTenants(db));

export const newGift = async (
  db: Client,
  { sides, ...options }: GiftOptions & { sides?: { A: Side; B: Side } } = {},
) => {
  const held = sides ?? (await newSides(db));

  return await committed(db, () =>
    skippableGift(db, { sides: held, ...options }),
  );
};

export const stop = (db: Client, gift: Gift) =>
  committed(db, () => donorStops(db, gift));

export const setStatus = (db: Client, gift: Gift, status: string) =>
  rowsOf(
    db,
    "UPDATE public.recurring_groups SET commitment_status = $2 WHERE id = $1",
    [gift.group, status],
  );

export async function stateOf(db: Client, gift: Gift) {
  const [row] = await rowsOf(
    db,
    `SELECT g.commitment_status AS gift, t.status AS organization,
            (SELECT o.status FROM public.recurring_provider_ops AS o
              WHERE o.group_id = g.id AND o.request_kind = 'cancel_subscription') AS cancel
       FROM public.recurring_groups AS g
       JOIN public.tenants AS t ON t.id = g.tenant_id
      WHERE g.id = $1`,
    [gift.group],
  );

  return row;
}

export async function openJournalBench() {
  const names: string[] = [];
  const receipts = new Map<string, string>();
  let newest: string | undefined;
  const store = await startS3StoreServer(BUCKET);

  async function onServer(sql: string) {
    const server = await connected(databaseOn("template1"));

    try {
      await server.query(sql);
    } finally {
      await server.end();
    }
  }

  const journalId = () =>
    generationSchema.safeParse(
      JSON.parse(store.held.get("generation.json") ?? "null"),
    ).data?.journal ?? "";

  const withReceipt = (command: string, options: string[]) => {
    const receipt = receipts.get(journalId()) ?? newest;

    return command === "replay" &&
      options.includes("--apply") &&
      !options.includes("--receipt") &&
      receipt !== undefined
      ? [...options, "--receipt", receipt]
      : options;
  };

  async function copyOf(url: string) {
    const name = `al2683_journal_${randomBytes(6).toString("hex")}`;
    await onServer(`CREATE DATABASE ${name} TEMPLATE "${nameOf(url)}"`);
    names.push(name);

    return databaseOn(name);
  }

  const url = await copyOf(ADMIN_URL);

  const bench = {
    url,
    store,
    db: await connected(url),
    async copy(source = url) {
      await bench.db.end();

      try {
        return await copyOf(source);
      } finally {
        bench.db = await connected(url);
      }
    },
    head: () =>
      headSchema.parse(JSON.parse(store.held.get("head.json") ?? "null")),
    async run([database, command, ...options]: Command) {
      const lines: string[] = [];

      const env = {
        ...process.env,
        JOURNAL_IT_DATABASE: database,
        JOURNAL_IT_KEY_ID: "journal",
        JOURNAL_IT_KEY: "journal-secret",
      };

      const status = await runCli(
        [
          command,
          ...(command === "expect-restore"
            ? []
            : ["--database-url-env", "JOURNAL_IT_DATABASE"]),
          "--store-endpoint",
          store.endpoint,
          "--store-bucket",
          BUCKET,
          "--store-key-id-env",
          "JOURNAL_IT_KEY_ID",
          "--store-key-env",
          "JOURNAL_IT_KEY",
          ...withReceipt(command, options),
        ],
        {
          env,
          log: (text) => {
            lines.push(text);
          },
        },
      ).catch((error: unknown) => {
        lines.push(error instanceof Error ? error.message : String(error));

        return "refused" as const;
      });

      const output = lines.join("\n");
      const [, receipt] = RECEIPT.exec(output) ?? [];

      if (receipt !== undefined) {
        receipts.set(journalId(), receipt);
        newest = receipt;
      }

      return { status, output, receipt: receipt ?? "" };
    },
    async close() {
      store.close();
      await bench.db.end();

      for (const name of names) {
        await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      }
    },
  };

  return bench;
}

export type JournalBench = Awaited<ReturnType<typeof openJournalBench>>;
