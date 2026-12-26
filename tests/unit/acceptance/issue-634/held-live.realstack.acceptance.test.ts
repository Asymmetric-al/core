import * as pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createMatchSight } from "../../../../packages/api/src/admin/crm/match-sight";
import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { asService } from "../issue-2547/database-world";
import { clientOf } from "../issue-2547/harness";
import type { World } from "../issue-2557/harness";
import { addMember, realWorld, removeWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { describeHeldRows } from "../issue-2570/held-scenarios";
import { addPeople, linkLogin } from "./people-in-core";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

type Doubles = Parameters<NonNullable<World["liveOwners"]>>[0];

describe.skipIf(!ADMIN_URL)("#634 the live answers in the hold rule", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const owner = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const asked = new Set<string>();
  let last: Promise<unknown> = Promise.resolve();

  const inTurn = async <Answer>(act: () => Promise<Answer>) => {
    const turn = last.then(act);
    last = turn.catch(() => undefined);

    return await turn;
  };

  beforeAll(async () => {
    await db.connect();
    await owner.connect();
  });

  afterEach(async () => {
    await last;

    for (const world of worlds.splice(0)) {
      const tenants = [[world.A, world.B]];

      for (const table of ["account_links", "donors", "parties"]) {
        await db.query(
          `delete from public.${table} where tenant_id = any ($1::uuid[])`,
          tenants,
        );
      }

      await removeWorld(db, world);
    }
  });

  afterAll(async () => {
    await db.end();
    await owner.end();
  });

  const liveOwners =
    (world: RealWorld) =>
    ({ answers, owners }: Doubles): Partial<ImportOwners> => {
      const live = createMatchSight(
        clientOf({
          ...world.work,
          rpc: async (name, args) => {
            asked.add(name);

            return await asService(owner, name, args);
          },
        }),
      );

      const know = async (tenant: string, id: string) => {
        const { rowCount } = await owner.query(
          "select from public.parties where id = $1",
          [id],
        );

        if (rowCount === 0) {
          await addPeople(owner, tenant, [
            { id, name: "Known Person", email: `${id}@asym.example.org` },
          ]);
        }
      };

      const arrangeProtection = async (
        { tenantId, personId }: Parameters<ImportOwners["sightOf"]>[0],
        ids: readonly string[],
      ) => {
        for (const id of ids) {
          await know(tenantId, id);

          await owner.query(
            "update public.parties set security_level = $2, public_alias = $3 where id = $1",
            answers.sight?.(id, personId).sight === "seen"
              ? [id, "standard", null]
              : [id, "restricted", "Quiet Helper"],
          );
        }
      };

      const arrangeStaff = async (tenant: string, ids: readonly string[]) => {
        for (const id of ids) {
          await know(tenant, id);
          await owner.query(
            "delete from public.account_links where party_id = $1",
            [id],
          );

          if (answers.staff?.(id) === true) {
            const { user } = await addMember(owner, tenant);
            await linkLogin(owner, tenant, id, user);
          }
        }
      };

      return {
        sightOf: async (viewer, ids) =>
          await inTurn(async () => {
            await arrangeProtection(viewer, ids);

            return await live.sightOf(viewer, ids);
          }),
        staffAmong: async (question) =>
          await inTurn(async () => {
            await arrangeStaff(question.tenantId, question.recordIds);

            return await live.staffAmong(question);
          }),
        auditRestrictedMatches: async (matches) => {
          const expected = await owners.auditRestrictedMatches(matches);

          const answered = await inTurn(
            async () => await live.auditRestrictedMatches(matches),
          );

          expect(answered).toEqual(expected);

          return answered;
        },
      };
    };

  describeHeldRows("the shared scenarios of #2570", async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return { ...world, liveOwners: liveOwners(world) };
  });

  it("asked the database each live question in those scenarios", () => {
    expect([...asked].toSorted()).toEqual([
      "crm_match_sight",
      "crm_staff_parties",
      "record_restricted_matches",
    ]);
  });
});
