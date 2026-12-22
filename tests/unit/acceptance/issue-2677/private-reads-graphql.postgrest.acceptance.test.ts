import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, asRole } from "../issue-2674/harness";
import {
  callerNames,
  callers,
  fixtureIds,
  seedPrivateRecords,
} from "./private-reads-fixture";
import { TABLE_READERS } from "./private-reads-readers";

import type { CallerName } from "./private-reads-fixture";

const required = process.env.GITHUB_JOB === "local-supabase";

const ONE_ROW = {
  donors: `(filter: { id: { eq: "${fixtureIds.donorRecord}" } })`,
  media_assets: `(filter: { id: { eq: "${fixtureIds.image}" } })`,
  media_uses: `(filter: { asset_id: { eq: "${fixtureIds.avatar}" } })`,
};

const CARE_IMAGE = {
  media_assets: `(filter: { id: { eq: "${fixtureIds.careImage}" } })`,
  media_uses: `(filter: { asset_id: { eq: "${fixtureIds.careImage}" } })`,
};

test.runIf(required && !ADMIN_URL)(
  "local-supabase supplies the stack's database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3552: the database's own GraphQL endpoint gives a gift and a private image to the people the tables give them to (Supabase's image with pg_graphql, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const as = asRole(db, fixtureIds);

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query("create extension if not exists pg_graphql");
      await seedPrivateRecords(db);
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    function rowsQuery(table: string, filter = "") {
      return `select graphql_public.graphql(null, '{ ${table}Collection${filter} { edges { node { nodeId } } } }')::text as answer`;
    }

    async function readersOf(table: string, filter?: string) {
      const readers: CallerName[] = [];

      for (const name of callerNames) {
        const caller = callers[name];

        const answer = await as(
          caller.sub === null ? "anon" : "authenticated",
          caller,
          rowsQuery(table, filter),
        );

        expect(answer.code, `${name}: ${answer.message}`).toBeNull();

        if (JSON.stringify(answer.rows).includes("nodeId")) {
          readers.push(name);
        }
      }

      return readers;
    }

    it.each(Object.entries(TABLE_READERS))(
      "%s gives its row to %j and to nobody else",
      async (table, readers) => {
        const filter = Object.entries(ONE_ROW).find(([name]) => name === table);
        await expect(readersOf(table, filter?.[1])).resolves.toEqual(readers);
      },
    );

    it.each(Object.entries(CARE_IMAGE))(
      "%s gives a Member Care image's row to nobody",
      async (table, filter) => {
        const everyRow = await db.query(rowsQuery(table, filter));
        expect(JSON.stringify(everyRow.rows)).toContain("nodeId");
        await expect(readersOf(table, filter)).resolves.toEqual([]);
      },
    );
  },
);
