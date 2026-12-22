import { createAuditLogger } from "@asym/lib/audit/logger";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  createAnonymousGiverFixture,
  giverStrings,
} from "./anonymous-giver-fixture";
import type {
  AnonymousGiverFixture,
  FixtureGift,
  StaffKind,
  StaffReader,
} from "./anonymous-giver-fixture";
import { collectStrings } from "./fixtures";
import { adminDatabase, describeLive } from "./live-stack";
import { GET as detailGET } from "../../../packages/api/src/admin/contribution-operations/route";
import { GET as listGET } from "../../../packages/api/src/admin/contributions";
import { GET as summaryGET } from "../../../packages/api/src/admin/contributions/summary";
import { runWithOperationResources } from "../../../packages/api/src/shared/with-operation";

import type pg from "pg";

const BASE = "http://contributions-session.invalid";
const ANON_KEY = "fr101-anon-key";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

const listRow = z.looseObject({
  id: z.string(),
  amount: z.number(),
  donorId: z.string().nullable(),
  donorName: z.string(),
  isAnonymous: z.boolean(),
  shared: z.looseObject({ donorId: z.string().nullable() }),
});

type ListRow = z.infer<typeof listRow>;

const listBody = z.looseObject({
  rows: z.array(listRow),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});

const detailBody = z.looseObject({
  contribution: z.looseObject({
    donor: z.looseObject({ id: z.string() }).nullable(),
  }),
});

function subjectOf(token: string) {
  const [, payload = ""] = token.split(".");

  return z
    .object({ sub: z.string(), email: z.string() })
    .parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")));
}

describeLive(
  "FR-101: Contributions withholds the giver of an anonymous gift from staff without finance and tells finance and the administrator the giver asked for anonymity",
  (stack) => {
    let db: pg.Client;
    let f: AnonymousGiverFixture;
    const realFetch = globalThis.fetch;

    beforeAll(async () => {
      db = await adminDatabase(stack);
      f = await createAnonymousGiverFixture(stack, db);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", BASE);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db?.end();
    });

    async function asReader<T>(reader: StaffReader, run: () => Promise<T>) {
      const unexpected: string[] = [];

      const transport: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (url.origin !== BASE) {
          unexpected.push(request.url);
          throw new Error(`unexpected request ${request.url}`);
        }

        if (url.pathname === "/auth/v1/user" && request.method === "GET") {
          const bearer = request.headers.get("authorization") ?? "";
          const subject = subjectOf(bearer.replace(/^Bearer /, ""));

          return Response.json({
            id: subject.sub,
            email: subject.email,
            aud: "authenticated",
            role: "authenticated",
            app_metadata: {},
            user_metadata: {},
          });
        }

        if (!url.pathname.startsWith("/rest/v1/")) {
          unexpected.push(request.url);
          throw new Error(`unexpected request ${request.url}`);
        }

        if (request.headers.get("authorization") !== `Bearer ${reader.token}`) {
          unexpected.push(`${request.url} without ${reader.kind}'s session`);
          throw new Error(`read without ${reader.kind}'s session`);
        }

        const target = `${stack.postgrestUrl}${url.pathname.slice("/rest/v1".length)}${url.search}`;

        return await realFetch(new Request(target, request));
      };

      const counts = { adminClients: 0 };

      vi.stubGlobal("fetch", transport);

      try {
        return await runWithOperationResources(
          {
            createAuditLogger,
            getAdminClient: () => {
              counts.adminClients += 1;

              return { client: null, error: "reads use the session only" };
            },
          },
          run,
        );
      } finally {
        vi.unstubAllGlobals();
        expect(unexpected).toEqual([]);
        expect(counts.adminClients).toBe(0);
      }
    }

    const headersOf = (reader: StaffReader) => ({
      authorization: `Bearer ${reader.token}`,
      "x-asym-tenant": reader.tenant,
      "x-asym-role-class": "staff",
    });

    async function list(reader: StaffReader, query = "") {
      const rows: ListRow[] = [];
      let after: string | null = null;

      for (let page = 0; page < 50; page += 1) {
        const params = new URLSearchParams(query);
        params.set("limit", "100");

        if (after) {
          params.set("after", after);
        }

        const response = await asReader(reader, () =>
          listGET(
            new NextRequest(
              `http://localhost/api/admin/contributions?${params.toString()}`,
              { headers: headersOf(reader) },
            ),
          ),
        );

        expect(response.status, `${reader.kind} list ${query}`).toBe(200);

        const body = listBody.parse(await response.json());
        rows.push(...body.rows);

        if (!body.hasMore || !body.nextCursor) {
          return rows;
        }

        after = body.nextCursor;
      }

      throw new Error("the list did not end");
    }

    async function summary(reader: StaffReader) {
      const response = await asReader(reader, () =>
        summaryGET(
          new NextRequest("http://localhost/api/admin/contributions/summary", {
            headers: headersOf(reader),
          }),
        ),
      );

      expect(response.status, `${reader.kind} summary`).toBe(200);

      return z.record(z.string(), z.number()).parse(await response.json());
    }

    async function detail(reader: StaffReader, id: string) {
      const response = await asReader(reader, () =>
        detailGET(
          new NextRequest(
            `http://localhost/api/admin/contribution-operations/${id}`,
            { headers: headersOf(reader) },
          ),
          { params: Promise.resolve({ contributionId: id }) },
        ),
      );

      expect(response.status, `${reader.kind} detail`).toBe(200);

      const body: unknown = await response.json();

      return body;
    }

    const readers = (): Record<StaffKind, StaffReader> => f.readers;

    const anonymous = () => [
      f.gifts.anonPosted,
      f.gifts.anonStaged,
      f.gifts.correctedToAnon,
      f.gifts.declinedAnon,
    ];

    const ownGifts = () => [
      ...anonymous(),
      f.gifts.named,
      f.gifts.declined,
      f.gifts.correctedToNamed,
    ];

    const rowOf = (rows: ListRow[], gift: FixtureGift) => {
      const row = rows.find((candidate) => candidate.id === gift.donationId);

      expect(row, `row for ${gift.giver.first}`).toBeDefined();

      return listRow.parse(row);
    };

    const leaks = (value: unknown, gift: FixtureGift) => {
      const strings = [...collectStrings(value)];

      const needles = [
        ...giverStrings(gift.giver),
        ...(gift.pledgeId ? [gift.pledgeId] : []),
      ];

      return needles.filter((needle) =>
        strings.some((text) => text.includes(needle)),
      );
    };

    test("2a: staff without finance get every anonymous gift, with its money, and nothing that names its giver", async () => {
      const rows = await list(readers().mobilizer);

      for (const gift of anonymous()) {
        const row = rowOf(rows, gift);

        expect(leaks(row, gift), `list row of ${gift.giver.first}`).toEqual([]);
        expect(row.donorName).toBe("Anonymous");
        expect(row.donorId).toBeNull();
        expect(row.shared.donorId).toBeNull();
        expect(row.isAnonymous).toBe(true);
        expect(row.amount).toBe(gift.amount);
      }
    });

    test("2a: the one-gift answer for staff without finance carries no giver", async () => {
      for (const gift of anonymous()) {
        const body = await detail(readers().mobilizer, gift.donationId);

        expect(leaks(body, gift), `detail of ${gift.giver.first}`).toEqual([]);
        expect(detailBody.parse(body).contribution.donor).toBeNull();
      }
    });

    test("2a: a search by the giver's name or email does not find an anonymous gift for staff without finance, and still finds a named one", async () => {
      for (const gift of anonymous().filter((g) => g.giver.donorId)) {
        for (const term of [gift.giver.last, gift.giver.email]) {
          const ids = (
            await list(readers().mobilizer, `q=${encodeURIComponent(term)}`)
          ).map((row) => row.id);

          expect(ids, `search ${term}`).not.toContain(gift.donationId);
        }
      }

      const named = await list(
        readers().mobilizer,
        `q=${encodeURIComponent(f.gifts.named.giver.last)}`,
      );

      expect(named.map((row) => row.id)).toContain(f.gifts.named.donationId);
    });

    test("2a: counts and totals include every gift and do not change with the reader", async () => {
      const figures: Awaited<ReturnType<typeof summary>>[] = [];

      for (const kind of ["mobilizer", "finance", "admin"] as const) {
        figures.push(await summary(readers()[kind]));
      }

      expect(figures[1]).toEqual(figures[0]);
      expect(figures[2]).toEqual(figures[0]);

      const money = async (kind: StaffKind) =>
        (await list(readers()[kind]))
          .map((row) => `${row.id}:${row.amount}`)
          .toSorted();

      const mobilizer = await money("mobilizer");

      await expect(money("finance")).resolves.toEqual(mobilizer);
      await expect(money("admin")).resolves.toEqual(mobilizer);

      for (const gift of ownGifts()) {
        expect(mobilizer).toContain(`${gift.donationId}:${gift.amount}`);
      }
    });

    test.each(["finance", "admin"] as const)(
      "2b: %s sees the giver of an anonymous gift and that the giver asked for anonymity",
      async (kind) => {
        const rows = await list(readers()[kind]);

        for (const gift of anonymous().filter((g) => g.giver.donorId)) {
          const row = rowOf(rows, gift);

          expect(row.donorId).toBe(gift.giver.donorId);
          expect(row.donorName).toContain(gift.giver.last);
          expect(row.isAnonymous).toBe(true);
          expect(row).toMatchObject({ giverWithheld: false });
        }

        const found = await list(
          readers()[kind],
          `q=${encodeURIComponent(f.gifts.anonPosted.giver.email)}`,
        );

        expect(found.map((row) => row.id)).toContain(
          f.gifts.anonPosted.donationId,
        );

        const body = await detail(
          readers()[kind],
          f.gifts.anonPosted.donationId,
        );

        expect(detailBody.parse(body).contribution.donor?.id).toBe(
          f.gifts.anonPosted.giver.donorId,
        );
      },
    );

    test("2b: a gift corrected to named after posting names its giver to every staff role", async () => {
      for (const kind of ["mobilizer", "finance", "admin"] as const) {
        const row = rowOf(
          await list(readers()[kind]),
          f.gifts.correctedToNamed,
        );

        expect(row.isAnonymous, kind).toBe(false);
        expect(row.donorId, kind).toBe(f.gifts.correctedToNamed.giver.donorId);
      }
    });

    test("2c: a gift with no donor record that is not anonymous says what its intake holds, not Anonymous", async () => {
      for (const kind of ["mobilizer", "finance", "admin"] as const) {
        const row = rowOf(await list(readers()[kind]), f.gifts.declined);

        expect(row.isAnonymous, kind).toBe(false);
        expect(row.donorName, kind).not.toBe("Anonymous");
        expect(row.donorName, kind).toContain(f.gifts.declined.giver.last);
      }

      const hushed = rowOf(await list(readers().finance), f.gifts.declinedAnon);

      expect(hushed.isAnonymous).toBe(true);
      expect(hushed.donorName).toContain(f.gifts.declinedAnon.giver.last);
    });

    test("2d: Anonymous only selects by the gift's anonymity, not by a missing donor, for every reader", async () => {
      const own = new Set(ownGifts().map((gift) => gift.donationId));

      const expected = anonymous()
        .map((gift) => gift.donationId)
        .toSorted();

      for (const kind of ["mobilizer", "finance", "admin"] as const) {
        const ids = (await list(readers()[kind], "anonymousOnly=true"))
          .map((row) => row.id)
          .filter((id) => own.has(id))
          .toSorted();

        expect(ids, kind).toEqual(expected);
      }
    });

    test("another organization's finance sees none of these gifts", async () => {
      const ids = new Set((await list(f.financeB)).map((row) => row.id));

      for (const gift of ownGifts()) {
        expect(ids.has(gift.donationId)).toBe(false);
      }

      expect(ids.has(f.gifts.otherOrg.donationId)).toBe(true);
    });
  },
);
