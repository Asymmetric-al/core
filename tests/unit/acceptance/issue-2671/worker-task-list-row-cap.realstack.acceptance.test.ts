import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { missionaryOverPg, postgrestOverPg } from "./postgrest-over-pg";
import type { PostgrestCaller } from "./postgrest-over-pg";
import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  person,
  role,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import {
  getMissionaryPortalSnapshot,
  listMissionaryTasks,
} from "../../../../packages/api/src/missionary-portal/service";
import { createRequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MAX_ROWS = 5;

type Worker = PostgrestCaller & { worker: string };

describe.skipIf(!ADMIN_URL)(
  "the worker task list and home snapshot keep every row past the Data API row cap (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function missionaryIn(side: Side): Promise<Worker> {
      const someone = await person(db, side, { link: true, worker: true });
      await role(db, null);

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
             VALUES ($1, $2, 'missionary', true) RETURNING id`,
            [someone.user, side.tenant],
          )
        ).rows[0],
      );

      if (!someone.worker) {
        throw new TypeError("The fixture made no worker record");
      }

      return {
        user: someone.user,
        tenant: side.tenant,
        assignment,
        worker: someone.worker,
      };
    }

    async function partnerOf(side: Side, owner: Worker) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.donors (tenant_id, party_id, name, email, ministry_assignment_id)
             VALUES ($1, public.donor_party_for_insert($1, NULL, 'Row Cap Partner', NULL),
                     'Row Cap Partner', $2, $3)
             RETURNING id`,
            [side.tenant, `${randomUUID()}@row-cap.test`, owner.worker],
          )
        ).rows[0],
      );
    }

    type Seeded = { id: string; title: string };

    async function tasksFor(
      owner: Worker,
      count: number,
      options: { label: string; donor?: string; completedBefore?: number },
    ): Promise<Seeded[]> {
      await role(db, null);
      const seeded: Seeded[] = [];

      for (let n = 1; n <= count; n += 1) {
        const id = randomUUID();
        const title = `${options.label} ${String(n).padStart(2, "0")}`;
        const completed = n < (options.completedBefore ?? 0);

        await db.query(
          `INSERT INTO public.missionary_tasks
             (id, tenant_id, ministry_assignment_id, donor_id, title, task_type, status,
              priority, sort_key, completed_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 'to_do', $6::text, 'none', $7,
                   CASE WHEN $6::text = 'completed' THEN now() END,
                   now() - make_interval(days => $8), now() - make_interval(days => $8))`,
          [
            id,
            owner.tenant,
            owner.worker,
            options.donor ?? null,
            title,
            completed ? "completed" : "not_started",
            n * 100,
            count - n,
          ],
        );
        seeded.push({ id, title });
      }

      return seeded;
    }

    async function sessionAs(owner: Worker, seen: URL[]) {
      missionaryOverPg(
        owner,
        postgrestOverPg({ db, caller: owner, maxRows: MAX_ROWS, seen }),
        "caller-token",
      );

      return await createRequestSessionClient(
        new NextRequest("https://app.test/api/missionary/tasks", {
          headers: {
            authorization: "Bearer caller-token",
            "x-asym-role-class": "missionary",
          },
        }),
        { tenantId: owner.tenant, assignmentId: owner.assignment },
      );
    }

    async function listAs(owner: Worker, donorId: string | null = null) {
      const seen: URL[] = [];
      const sessionClient = await sessionAs(owner, seen);

      const tasks = await listMissionaryTasks({
        sessionClient,
        profileId: owner.user,
        tenantId: owner.tenant,
        assignmentId: owner.assignment,
        donorId,
      });

      return { tasks, seen };
    }

    it("returns every task of the caller in order, the newest included, though no response holds more than the cap", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const two = await missionaryIn(A);
        const other = await missionaryIn(B);

        const mine = await tasksFor(one, 12, {
          label: "Mine",
          completedBefore: 9,
        });

        await tasksFor(two, 4, { label: "Same organization" });
        await tasksFor(other, 4, { label: "Other organization" });

        const { tasks, seen } = await listAs(one);

        expect(tasks.map((task) => task.title)).toEqual(
          mine.map((task) => task.title),
        );
        expect(tasks.at(-1)).toMatchObject({
          id: mine.at(-1)?.id,
          title: "Mine 12",
          status: "not_started",
        });
        expect(
          tasks.filter((task) => task.status === "completed"),
        ).toHaveLength(8);
        expect(
          seen.every((address) =>
            address.pathname.endsWith("/rpc/missionary_own_tasks"),
          ),
        ).toBe(true);
        expect(
          seen.some((address) => address.searchParams.has("offset")),
          "no read pages by offset",
        ).toBe(false);
      }));

    it("returns every task of one partner past the cap, and no other partner's", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const partner = await partnerOf(A, one);
        const otherPartner = await partnerOf(A, one);

        const forPartner = await tasksFor(one, 7, {
          label: "Partner",
          donor: partner,
          completedBefore: 3,
        });

        await tasksFor(one, 6, { label: "Other partner", donor: otherPartner });

        const { tasks } = await listAs(one, partner);

        expect(tasks.map((task) => task.id)).toEqual(
          forPartner.map((task) => task.id),
        );
        expect(tasks.every((task) => task.donor_id === partner)).toBe(true);
      }));

    it("names every partner of the caller on the home snapshot, past the cap, and no one else's", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const two = await missionaryIn(A);
        const other = await missionaryIn(B);

        const mine: string[] = [];

        for (let n = 0; n < 7; n += 1) {
          mine.push(await partnerOf(A, one));
        }

        await partnerOf(A, two);
        await partnerOf(B, other);

        const seen: URL[] = [];

        const snapshot = await getMissionaryPortalSnapshot({
          sessionClient: await sessionAs(one, seen),
          profileId: one.user,
          tenantId: one.tenant,
          assignmentId: one.assignment,
          loginEmail: null,
        });

        expect(
          snapshot.donorRelationships?.map((partner) => partner.id).toSorted(),
        ).toEqual(mine.toSorted());
        expect(snapshot.support.activeDonorCount).toBe(7);
        expect(
          seen.some(
            (address) =>
              address.pathname.endsWith("/rpc/missionary_own_partners") &&
              address.searchParams.has("offset"),
          ),
          "no partner read pages by offset",
        ).toBe(false);
      }));
  },
);
