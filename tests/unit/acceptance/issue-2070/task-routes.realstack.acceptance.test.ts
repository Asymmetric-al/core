import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  missionaryIn,
  partnerOf,
  receipts,
  storedTasks,
} from "./task-commands-harness";
import type { Worker } from "./task-commands-harness";
import {
  missionaryOverPg,
  postgrestOverPg,
} from "../issue-2671/postgrest-over-pg";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";
import {
  DELETE,
  PATCH,
} from "../../../../packages/api/src/missionary-portal/task";
import { GET as GET_RECEIPT } from "../../../../packages/api/src/missionary-portal/task-receipt";
import { POST } from "../../../../packages/api/src/missionary-portal/tasks";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const answeredSchema = z.object({
  task: z.looseObject({ id: z.string(), row_version: z.number() }),
});

describe.skipIf(!ADMIN_URL)(
  "the task routes over the database (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    function send(
      who: Worker,
      method: "POST" | "PATCH" | "DELETE" | "GET",
      { key, task = "", body }: { key: string; task?: string; body?: unknown },
    ) {
      missionaryOverPg(
        who,
        postgrestOverPg({ db, caller: who, maxRows: 1000 }),
        "caller-token",
      );

      const request = new NextRequest(
        "http://localhost:4000/api/missionary/tasks",
        {
          method,
          headers: {
            authorization: "Bearer caller-token",
            "content-type": "application/json",
            "idempotency-key": key,
            "x-asym-role-class": "missionary",
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
      );

      if (method === "POST") {
        return POST(request);
      }

      if (method === "GET") {
        return GET_RECEIPT(request, { params: Promise.resolve({ key }) });
      }

      const params = { params: Promise.resolve({ taskId: task }) };

      return method === "PATCH"
        ? PATCH(request, params)
        : DELETE(request, params);
    }

    it("answers a repeated create alike, names the newest version after a change, and finds the receipt", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const colleague = await missionaryIn(db, A);
        const donor = await partnerOf(db, one, "Ana Partner");
        const key = randomUUID();
        const body = { title: "Call Ana", donor_id: donor };

        const first = await send(one, "POST", { key, body });
        const again = await send(one, "POST", { key, body });
        const made: unknown = await first.json();
        expect([first.status, again.status]).toEqual([201, 201]);
        await expect(again.json()).resolves.toEqual(made);
        expect(made).toMatchObject({
          task: { donor: { id: donor, name: "Ana Partner" } },
        });
        const { task } = answeredSchema.parse(made);

        const other = await send(one, "POST", {
          key,
          body: { ...body, title: "Call Ben" },
        });

        expect(other.status).toBe(409);
        await expect(other.json()).resolves.toMatchObject({
          code: "idempotency_conflict",
        });

        const saved = await send(one, "PATCH", {
          key: randomUUID(),
          task: task.id,
          body: { title: "Newer", expectedVersion: task.row_version },
        });

        expect(saved.status).toBe(200);

        const late = await send(one, "PATCH", {
          key: randomUUID(),
          task: task.id,
          body: { title: "Older", expectedVersion: task.row_version },
        });

        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "task_changed",
          task: { title: "Newer", row_version: 2 },
        });

        const receipt = await send(one, "GET", { key });
        await expect(receipt.json()).resolves.toMatchObject({
          status: "succeeded",
          taskId: task.id,
          rowVersion: 1,
          task: { title: "Newer" },
        });

        for (const [who, lookup] of [
          [colleague, key],
          [one, randomUUID()],
        ] as const) {
          expect((await send(who, "GET", { key: lookup })).status).toBe(404);
        }

        const goneKey = randomUUID();

        for (const _ of [1, 2]) {
          const gone = await send(one, "DELETE", {
            key: goneKey,
            task: task.id,
            body: { expectedVersion: 2 },
          });

          expect(gone.status).toBe(200);
          await expect(gone.json()).resolves.toEqual({ success: true });
        }

        const missing = await send(one, "DELETE", {
          key: randomUUID(),
          task: task.id,
          body: { expectedVersion: 3 },
        });

        expect(missing.status).toBe(404);
        await expect(missing.json()).resolves.toMatchObject({
          code: "task_not_found",
        });
        await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
          { title: "Newer", hidden: true, row_version: 3 },
        ]);
        await expect(receipts(db, A.tenant)).resolves.toHaveLength(3);
      }));
  },
);
