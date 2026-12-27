import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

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
  missionaries: `(filter: { id: { eq: "${fixtureIds.workerRecord}" } })`,
  posts: `(filter: { id: { eq: "${fixtureIds.update}" } })`,
  profiles: `(filter: { user_id: { eq: "${fixtureIds.donor}" } })`,
};

const CARE_IMAGE = {
  media_assets: `(filter: { id: { eq: "${fixtureIds.careImage}" } })`,
  media_uses: `(filter: { asset_id: { eq: "${fixtureIds.careImage}" } })`,
};

const ANSWER = z.object({
  data: z
    .record(
      z.string(),
      z.object({
        edges: z.array(z.object({ node: z.object({ nodeId: z.string() }) })),
      }),
    )
    .nullish(),
  errors: z.array(z.object({ message: z.string() })).default([]),
});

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
      return `select graphql_public.graphql(null, '{ ${table}Collection${filter} { edges { node { nodeId } } } }') as answer`;
    }

    function rowsIn(
      table: string,
      row: unknown,
      expectedErrors: string[] = [],
    ) {
      const { answer } = z.object({ answer: ANSWER }).parse(row);

      expect(answer.errors.map(({ message }) => message)).toEqual(
        expectedErrors,
      );

      return answer.data?.[`${table}Collection`]?.edges.length ?? 0;
    }

    async function readersOf(table: string, filter?: string) {
      const readers: CallerName[] = [];

      for (const name of callerNames) {
        const caller = callers[name];
        const visitor = caller.sub === null;

        const answer = await as(
          visitor ? "anon" : "authenticated",
          caller,
          rowsQuery(table, filter),
        );

        expect(answer.code, `${name}: ${answer.message}`).toBeNull();

        const found = rowsIn(
          table,
          answer.rows[0],
          visitor ? [`Unknown field "${table}Collection" on type Query`] : [],
        );

        if (found > 0) {
          readers.push(name);
        }
      }

      return readers;
    }

    async function storedRows(table: string, filter?: string) {
      const stored = await db.query(rowsQuery(table, filter));

      return rowsIn(table, stored.rows[0]);
    }

    it.each(Object.entries(TABLE_READERS))(
      "%s gives its row to %j and to nobody else",
      async (table, readers) => {
        const filter = Object.entries(ONE_ROW).find(([name]) => name === table);
        await expect(storedRows(table, filter?.[1])).resolves.toBeGreaterThan(
          0,
        );
        await expect(readersOf(table, filter?.[1])).resolves.toEqual(readers);
      },
    );

    it.each(Object.entries(CARE_IMAGE))(
      "%s gives a Member Care image's row to nobody",
      async (table, filter) => {
        await expect(storedRows(table, filter)).resolves.toBeGreaterThan(0);
        await expect(readersOf(table, filter)).resolves.toEqual([]);
      },
    );
  },
);
