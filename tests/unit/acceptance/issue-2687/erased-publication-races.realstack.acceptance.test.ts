import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import { readColumn, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOrSettles,
} from "../issue-2678/harness";
import { role } from "../issue-2681/wp8a-rest1-harness";
import { copyOfDatabase } from "../shared/database-copy";
import {
  addWorker,
  draft,
  eraseWorker,
  fulfilPublish,
  headOf,
  publicationWorld,
  requestPublish,
} from "./erased-publication-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const TEXT = { text: "With Ana Kestrel" };

async function inCopy(
  body: (eraser: Client, publisher: Client, observer: Client) => Promise<void>,
) {
  const copy = await copyOfDatabase();
  const eraser = new Client({ connectionString: copy.url });
  const publisher = new Client({ connectionString: copy.url });
  const observer = new Client({ connectionString: copy.url });
  const dbs = [eraser, publisher, observer];

  try {
    await Promise.all(dbs.map((db) => db.connect()));
    await body(eraser, publisher, observer);
  } finally {
    await Promise.allSettled(dbs.map((db) => db.end()));
    await copy.drop();
  }
}

async function asked(db: Client) {
  await db.query("BEGIN");
  const { A, admin, siteA } = await publicationWorld(db);

  const { party } = await addWorker(db, A, {
    display: "Ana Kestrel",
    level: "standard",
  });

  const doc = draft();
  const { result, version } = await requestPublish(db, admin, siteA, doc);
  await role(db, null);
  await db.query("COMMIT");

  const intent = readText(readColumn(result.rows[0], "r", "intent_id"));

  return { admin, party, doc, request: { intent, version } };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2687 and AL-2683: a publish and an erasure at the same time",
  { timeout: 90_000 },
  () => {
    it("the publish waits for the erasure and is then refused", () =>
      inCopy(async (eraser, publisher, observer) => {
        const { admin, party, doc, request } = await asked(eraser);
        const holder = await backendPid(eraser);
        const waiter = await backendPid(publisher);

        await eraser.query("BEGIN");
        await eraseWorker(eraser, admin, party);
        await publisher.query("BEGIN");
        const call = fulfilPublish(publisher, admin, doc, request, TEXT);
        const state = await waitsOrSettles(observer, call, waiter, holder);
        await eraser.query("COMMIT");

        await expect(call).resolves.toMatchObject({
          ok: false,
          code: "42501",
          hint: "withheld_name_in_content",
        });
        await publisher.query("ROLLBACK");
        expect(state).toBe("waiting");
      }));

    it("the erasure waits for the publish and takes its page down", () =>
      inCopy(async (eraser, publisher, observer) => {
        const { admin, party, doc, request } = await asked(eraser);
        const holder = await backendPid(publisher);
        const waiter = await backendPid(eraser);

        await publisher.query("BEGIN");
        await expect(
          fulfilPublish(publisher, admin, doc, request, TEXT),
        ).resolves.toMatchObject({ ok: true });
        await eraser.query("BEGIN");
        const call = eraseWorker(eraser, admin, party);
        const state = await waitsOrSettles(observer, call, waiter, holder);
        await publisher.query("COMMIT");
        await call;
        await eraser.query("COMMIT");

        await observer.query("BEGIN");
        await expect(headOf(observer, doc)).resolves.toEqual({
          status: "withdrawn",
          release: null,
        });
        await observer.query("ROLLBACK");
        expect(state).toBe("waiting");
      }));
  },
);
