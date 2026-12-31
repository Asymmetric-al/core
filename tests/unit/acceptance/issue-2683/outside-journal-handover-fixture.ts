import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import { restoreIntoNewServer } from "../../../../scripts/verify/backup-restore-proof.mjs";
import type { dumpDatabase } from "../../../../scripts/verify/backup-restore-proof.mjs";
import { readText } from "../../../fixtures/pg-results";
import {
  fixture,
  insertFixture,
  run,
  seedConversation,
} from "../issue-2677/support-handover-fixture";
import type {
  FixtureIds,
  Person,
} from "../issue-2677/support-handover-fixture";
import { committed, connected } from "./outside-journal-bench";
import type { JournalBench } from "./outside-journal-bench";

export const LONG = 240_000;
export const KIND = "support_transferred";
export const FIRST = "records/000000000001.json";

export async function command(
  db: Client,
  ids: FixtureIds,
  who: Person,
  fn: string,
  args: unknown[],
) {
  const answer = await run(db, ids, who, fn, args);
  expect(answer.code, answer.message).toBeNull();

  return answer.r;
}

export async function ordinary(db: Client, ids: FixtureIds) {
  return await committed(db, async () => {
    await insertFixture(db, ids);

    for (const who of ["CARER", "SECOND"] as const) {
      await command(db, ids, who, "set_sealed_care_receiver", [ids[who], true]);
    }

    const thread = await seedConversation(db, readText(ids.TA));
    await db.query(
      `insert into public.support_conversations (tenant_id,id,inbox_id,subject,external_contact_email)
      values ($1,$2,'inbox','Neighbour','neighbour@example.test')`,
      [ids.TB, thread.conversation],
    );

    return thread;
  });
}

export async function transfer(
  db: Client,
  ids: FixtureIds,
  conversation: string,
) {
  await expect(
    command(db, ids, "AGENT", "transfer_support_conversation", [conversation]),
  ).resolves.toEqual({ transferred: true });

  const intakes = await command(db, ids, "CARER", "sealed_care_intakes", [
    false,
    null,
    null,
  ]);

  return z
    .object({ items: z.tuple([z.object({ id: z.uuid() })]) })
    .parse(intakes).items[0].id;
}

export async function withCopy(
  dump: ReturnType<typeof dumpDatabase>,
  check: (db: Client, url: string) => Promise<void>,
) {
  const restored = await restoreIntoNewServer(dump);

  try {
    const db = await connected(restored.url);

    try {
      await check(db, restored.url);
    } finally {
      await db.end();
    }
  } finally {
    restored.stop();
  }
}

export async function startThread(bench: JournalBench) {
  const ids = fixture();
  const thread = await ordinary(bench.db, ids);
  await expect(bench.run([bench.url, "start"])).resolves.toMatchObject({
    status: 0,
  });

  return { ids, ...thread };
}

export async function linkCase(db: Client, ids: FixtureIds, intake: string) {
  const result = await command(
    db,
    ids,
    "CARER",
    "start_sealed_care_case_from_intake",
    [intake, ids.WORKER, randomUUID(), "Private reason"],
  );

  return z.object({ id: z.uuid() }).parse(result).id;
}
