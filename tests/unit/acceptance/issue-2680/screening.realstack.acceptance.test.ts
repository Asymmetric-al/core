import { createHash, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CORE_LINK_CASES } from "./core-link-cases";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  fixtureIds,
  fixtureSql,
  who,
  type Ids,
  type Who,
} from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const FIELD_ALIAS = "Field Partner";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Outcome = {
  ok: boolean;
  code: string | null;
  hint: string | null;
  message: string;
  row: Record<string, unknown> | undefined;
};

type PageInput = {
  doc?: string;
  slug: string;
  kind?: "standard" | "missionary" | "project";
  missionary?: string | null;
  fund?: string | null;
  body?: Record<string, unknown>;
  paths?: string[];
  workers?: string[];
  funds?: string[];
};

type NavInput = {
  doc?: string;
  body: Record<string, unknown>;
  paths?: string[];
  workers?: string[];
  funds?: string[];
};

type PublishInput = {
  site: string;
  person?: Who;
  reach?: "listed" | "link_only" | null;
  page?: PageInput;
  nav?: NavInput;
};

type Requested = {
  outcome: Outcome;
  intentId: string | null;
  pageDoc: string | null;
  pageVersion: string | null;
  navDoc: string | null;
  navUpdatedAt: string | null;
  input: PublishInput;
};

const REQUEST_SQL = `select public.request_site_publish(
  p_tenant_id => $1::uuid,
  p_site_id => $2::uuid,
  p_page_doc_id => $3::uuid,
  p_page_version_id => $4::uuid,
  p_page_slug => $5::text,
  p_subject_kind => $6::text,
  p_ministry_assignment_id => $7::uuid,
  p_fund_id => $8::uuid,
  p_referenced_worker_ids => $9::uuid[],
  p_referenced_fund_ids => $10::uuid[],
  p_navigation_doc_id => $11::uuid,
  p_navigation_updated_at => $12::timestamptz,
  p_reach => $13::text,
  p_locale => 'en',
  p_navigation_referenced_worker_ids => $14::uuid[],
  p_navigation_referenced_fund_ids => $15::uuid[],
  p_page_referenced_page_paths => $16::text[],
  p_navigation_referenced_page_paths => $17::text[],
  p_page_body => $18::jsonb,
  p_navigation_body => $19::jsonb
) as res`;

const FULFIL_SQL = `select public.fulfil_site_publish(
  p_intent_id => $1::uuid,
  p_page_doc_id => $2::uuid,
  p_page_version_id => $3::uuid,
  p_page_slug => $4::text,
  p_page_body => $5::jsonb,
  p_page_media_asset_ids => '{}'::uuid[],
  p_page_referenced_worker_ids => $6::uuid[],
  p_page_referenced_fund_ids => $7::uuid[],
  p_navigation_doc_id => $8::uuid,
  p_navigation_updated_at => $9::timestamptz,
  p_navigation_body => $10::jsonb,
  p_content_digest => $11::text,
  p_navigation_referenced_worker_ids => $12::uuid[],
  p_navigation_referenced_fund_ids => $13::uuid[],
  p_page_referenced_page_paths => $14::text[],
  p_navigation_referenced_page_paths => $15::text[]
) as res`;

function pageBody(
  slug: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    family: "standard",
    title: "Field notes",
    slug,
    path: slug === "home" ? "/" : `/${slug}`,
    summary: null,
    seoDescription: null,
    missionaryId: null,
    fundId: null,
    blocks: [],
    content: null,
    legacyContentFallback: false,
    ...extra,
  };
}

function navBody(items: Array<{ label: string; href: string }>) {
  return {
    label: "Main menu",
    items: items.map((item) => ({ ...item, openInNewTab: false })),
  };
}

function richText(children: Array<Record<string, unknown>>) {
  return {
    blockType: "rich-text",
    heading: "Stories",
    body: { root: { type: "root", version: 1, children } },
  };
}

const text = (value: string) => ({
  type: "text",
  text: value,
  format: 0,
  version: 1,
});

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 3b: complete name screening of Web Studio publishes (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const sessA = new pg.Client({ connectionString: ADMIN_URL });
    const sessB = new pg.Client({ connectionString: ADMIN_URL });
    const sessC = new pg.Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const extraUsers: string[] = [];
    const dev = who(id, "UST", "mST", "TA");
    const admin = who(id, "US", "mS", "TA");

    const fail = (error: unknown): Outcome => {
      const err = error as { code?: string; hint?: string; message?: string };
      return {
        ok: false,
        code: err.code ?? null,
        hint: err.hint ?? null,
        message: err.message ?? String(error),
        row: undefined,
      };
    };

    const begin = async (client: pg.Client, person: Who | "service") => {
      if (person === "service") {
        await client.query("begin; set local role service_role;");
        return;
      }
      await client.query("begin; set local role authenticated;");
      await client.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [
          JSON.stringify({
            sub: id[person.sub as keyof Ids],
            role: "authenticated",
          }),
          JSON.stringify(person.headers),
        ],
      );
    };

    const attempt = async (
      client: pg.Client,
      sql: string,
      params: unknown[],
    ): Promise<Outcome> => {
      try {
        const res = await client.query(sql, params);
        return {
          ok: true,
          code: null,
          hint: null,
          message: "",
          row: res.rows[0] as Record<string, unknown> | undefined,
        };
      } catch (error) {
        return fail(error);
      }
    };

    const finish = async (client: pg.Client, outcome: Outcome) => {
      await client.query(outcome.ok ? "commit" : "rollback");
      return outcome;
    };

    const runAs = async (
      person: Who | "service",
      sql: string,
      params: unknown[] = [],
      client: pg.Client = db,
    ) => {
      await begin(client, person);
      return finish(client, await attempt(client, sql, params));
    };

    const resOf = (outcome: Outcome) =>
      (outcome.row?.res ?? {}) as Record<string, unknown>;

    const request = async (input: PublishInput): Promise<Requested> => {
      const page = input.page;
      const nav = input.nav;
      const pageDoc = page ? (page.doc ?? randomUUID()) : null;
      const pageVersion = page ? randomUUID() : null;
      const navDoc = nav ? (nav.doc ?? randomUUID()) : null;
      const navUpdatedAt = nav ? new Date().toISOString() : null;
      const body = page ? (page.body ?? pageBody(page.slug)) : null;
      const outcome = await runAs(input.person ?? dev, REQUEST_SQL, [
        id.TA,
        input.site,
        pageDoc,
        pageVersion,
        page?.slug ?? null,
        page ? (page.kind ?? "standard") : null,
        page?.missionary ?? null,
        page?.fund ?? null,
        page?.workers ?? [],
        page?.funds ?? [],
        navDoc,
        navUpdatedAt,
        page ? (input.reach ?? "listed") : null,
        nav?.workers ?? [],
        nav?.funds ?? [],
        page?.paths ?? [],
        nav?.paths ?? [],
        body ? JSON.stringify(body) : null,
        nav ? JSON.stringify(nav.body) : null,
      ]);
      return {
        outcome,
        intentId: outcome.ok ? String(resOf(outcome).intent_id) : null,
        pageDoc,
        pageVersion,
        navDoc,
        navUpdatedAt,
        input,
      };
    };

    const fulfilParams = (req: Requested): unknown[] => {
      const page = req.input.page;
      const nav = req.input.nav;
      const body = page ? (page.body ?? pageBody(page.slug)) : null;
      return [
        req.intentId,
        req.pageDoc,
        req.pageVersion,
        page?.slug ?? null,
        body ? JSON.stringify(body) : null,
        page?.workers ?? [],
        page?.funds ?? [],
        req.navDoc,
        req.navUpdatedAt,
        nav ? JSON.stringify(nav.body) : null,
        sha256(`3b-${req.intentId}`),
        nav?.workers ?? [],
        nav?.funds ?? [],
        page?.paths ?? [],
        nav?.paths ?? [],
      ];
    };

    const publish = async (input: PublishInput) => {
      const req = await request(input);
      if (!req.outcome.ok) {
        return { ...req, stage: "request" as const, result: req.outcome };
      }
      const result = await runAs("service", FULFIL_SQL, fulfilParams(req));
      return { ...req, stage: "fulfil" as const, result };
    };

    const published = async (input: PublishInput) => {
      const res = await publish(input);
      expect(res.result.ok, `${res.stage}: ${res.result.message}`).toBe(true);
      return {
        pageDoc: res.pageDoc!,
        navDoc: res.navDoc!,
        pageReleaseId: (resOf(res.result).page_release_id ?? null) as
          string | null,
        navReleaseId: (resOf(res.result).navigation_release_id ?? null) as
          string | null,
      };
    };

    const headOf = async (docId: string) =>
      (
        await db.query<{
          status: string;
          release_id: string | null;
          path: string | null;
          withdrawal_cause: string | null;
          head_revision: string;
        }>(
          "select status, release_id, path, withdrawal_cause, head_revision from public.site_release_heads where tenant_id = $1 and doc_id = $2",
          [id.TA, docId],
        )
      ).rows[0];

    const statusOf = async (docId: string) => (await headOf(docId))?.status;

    const newSite = async (label: string) => {
      const site = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, $3, false, 'active')",
        [site, id.TA, `3b ${label}`],
      );
      return site;
    };

    const newWorker = async (opts: {
      name: string;
      alias?: string | null;
      level?: "standard" | "restricted" | "high_risk";
      dnp?: boolean;
      profile?: { first?: string; last?: string; full?: string };
    }) => {
      const party = randomUUID();
      const worker = randomUUID();
      let profileId: string | null = null;
      if (opts.profile) {
        profileId = randomUUID();
        extraUsers.push(profileId);
        await db.query("insert into auth.users (id, email) values ($1, $2)", [
          profileId,
          `acc2680-3b-${profileId.slice(0, 8)}@example.test`,
        ]);
        await db.query(
          `insert into public.profiles (id, user_id, email, first_name, last_name, full_name, display_name, role, tenant_id)
           values ($1, $1, $2, $3, $4, $5, $5, 'missionary', $6)
           on conflict (id) do update
             set first_name = excluded.first_name,
                 last_name = excluded.last_name,
                 full_name = excluded.full_name,
                 display_name = excluded.display_name,
                 tenant_id = excluded.tenant_id`,
          [
            profileId,
            `acc2680-3b-${profileId.slice(0, 8)}@example.test`,
            opts.profile.first ?? null,
            opts.profile.last ?? null,
            opts.profile.full ?? null,
            id.TA,
          ],
        );
      }
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, $3, $4, $5, 'manual', $6)`,
        [
          party,
          id.TA,
          opts.name,
          opts.alias ??
            ((opts.level ?? "standard") === "standard" ? null : FIELD_ALIAS),
          opts.level ?? "standard",
          opts.dnp ?? false,
        ],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, $4, $2)`,
        [worker, id.TA, party, profileId],
      );
      return { party, worker, profileId };
    };

    const restrict = (party: string) =>
      db.query(
        "update public.parties set security_level = 'restricted', public_alias = coalesce(public_alias, $3) where tenant_id = $1 and id = $2",
        [id.TA, party, FIELD_ALIAS],
      );

    const pidOf = async (client: pg.Client) =>
      Number(
        (await client.query("select pg_catalog.pg_backend_pid() as pid"))
          .rows[0].pid,
      );

    const blockedOrDone = async (
      pid: number,
      isDone: () => boolean,
      ms = 5000,
    ) => {
      const start = Date.now();
      while (Date.now() - start < ms) {
        if (isDone()) return "done";
        const r = await db.query<{ n: number }>(
          "select cardinality(pg_catalog.pg_blocking_pids($1)) as n",
          [pid],
        );
        if (Number(r.rows[0]?.n ?? 0) > 0) return "blocked";
        await sleep(25);
      }
      return isDone() ? "done" : "timeout";
    };

    const tracked = <T>(promise: Promise<T>) => {
      const state = { done: false };
      const wrapped = promise.finally(() => {
        state.done = true;
      });
      return { promise: wrapped, isDone: () => state.done };
    };

    beforeAll(async () => {
      await db.connect();
      for (const client of [sessA, sessB, sessC]) {
        await client.connect();
        await client.query("set statement_timeout = '120s'");
      }
      await db.query("begin");
      try {
        await db.query(fixtureSql(id));
        await db.query("commit");
      } catch (error) {
        await db.query("rollback").catch(() => undefined);
        throw error;
      }
    }, 60_000);

    afterAll(async () => {
      try {
        for (const client of [sessA, sessB, sessC]) {
          await client.query("rollback").catch(() => undefined);
        }
        const tenants = [id.TA, id.TB];
        const users = [
          id.UDA,
          id.UDC,
          id.UD2,
          id.UM,
          id.UM2,
          id.US,
          id.UBS,
          id.UST,
          id.UMR,
          id.UMBO,
          id.UMN,
          id.UML,
          ...STAFF_ROLES.map((r) => id[`U_${r}`]),
          ...extraUsers,
        ];
        for (const sql of [
          "delete from public.audit_logs where tenant_id = any($1::uuid[])",
          "delete from public.media_uses where tenant_id = any($1::uuid[])",
          "delete from public.site_release_heads where tenant_id = any($1::uuid[])",
          "delete from public.site_releases where tenant_id = any($1::uuid[])",
          "delete from public.publish_intents where tenant_id = any($1::uuid[])",
          "delete from public.publication_reach_defaults where tenant_id = any($1::uuid[])",
          "delete from public.ministry_media_uploads where tenant_id = any($1::uuid[])",
          "delete from public.ministry_profile_revisions where tenant_id = any($1::uuid[])",
          "delete from public.media_assets where tenant_id = any($1::uuid[])",
          "delete from public.funds where tenant_id = any($1::uuid[])",
          "delete from public.site_domains where tenant_id = any($1::uuid[])",
          "delete from public.sites where tenant_id = any($1::uuid[])",
          "delete from public.donor_feed_preferences where tenant_id = any($1::uuid[])",
          "delete from public.donor_activities where tenant_id = any($1::uuid[])",
          "delete from public.donor_pledges where tenant_id = any($1::uuid[])",
          "delete from public.donations where tenant_id = any($1::uuid[])",
          "delete from public.follows where tenant_id = any($1::uuid[])",
          "delete from public.account_links where tenant_id = any($1::uuid[])",
          "delete from public.donors where tenant_id = any($1::uuid[])",
          "delete from public.giving_target_entity_locks where tenant_id = any($1::uuid[])",
          "delete from public.missionaries where tenant_id = any($1::uuid[])",
          "delete from private.party_restricted where tenant_id = any($1::uuid[])",
          "delete from public.parties where tenant_id = any($1::uuid[])",
          "delete from authz.memberships where tenant_id = any($1::uuid[])",
          "delete from public.profiles where tenant_id = any($1::uuid[])",
          "delete from public.legal_entities where tenant_id = any($1::uuid[])",
          "delete from public.tenants where id = any($1::uuid[])",
        ]) {
          await db.query(sql, [tenants]);
        }
        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [users],
        );
        await db.query(
          "delete from public.profiles where id = any($1::uuid[]) or user_id = any($1::uuid[])",
          [users],
        );
        await db.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
      } finally {
        for (const client of [sessA, sessB, sessC]) {
          await client.end().catch(() => undefined);
        }
        await db.end().catch(() => undefined);
      }
    }, 60_000);

    describe("the fold: vertical tab, form feed and next line delimit words (Unicode White_Space)", () => {
      it.each([
        ["vertical tab", "\u000B"],
        ["form feed", "\u000C"],
        ["next line", "\u0085"],
      ])(
        "refuses a summary that names a withheld worker across a %s",
        async (_label, separator) => {
          const site = await newSite("fold");
          await newWorker({ name: "Wren Calder", level: "restricted" });
          const slug = `fold-${randomUUID().slice(0, 8)}`;
          const res = await publish({
            site,
            page: {
              slug,
              body: pageBody(slug, {
                summary: `Prayer for Wren${separator}Calder this week`,
              }),
            },
          });
          expect(res.result.ok, "the publish must be refused").toBe(false);
          expect(res.result.code).toBe("42501");
          expect(res.result.message).toMatch(/page summary/);
          expect(res.result.message).not.toMatch(/wren|calder/i);
          if (res.pageDoc) expect(await statusOf(res.pageDoc)).toBeUndefined();
        },
      );
    });

    it("item 1: a nested list ends the runs of the list item that holds it, so neutral runs on either side never make a name, while a name inside the nested list, across formatted runs or across a soft break still counts", async () => {
      const site = await newSite("item 1");
      const ilse = await newWorker({ name: "Ilse Varga" });
      const neutral = [
        {
          type: "list",
          listType: "bullet",
          version: 1,
          children: [
            {
              type: "listitem",
              version: 1,
              children: [
                text("Coordinator Ilse "),
                {
                  type: "list",
                  listType: "bullet",
                  version: 1,
                  children: [
                    {
                      type: "listitem",
                      version: 1,
                      children: [text("region updates")],
                    },
                  ],
                },
                text("Varga"),
              ],
            },
          ],
        },
      ];
      const softBreak = [
        {
          type: "paragraph",
          version: 1,
          children: [
            text("Ilse"),
            { type: "linebreak", version: 1 },
            text("Varga"),
          ],
        },
      ];
      const naming = [
        {
          type: "list",
          listType: "bullet",
          version: 1,
          children: [
            {
              type: "listitem",
              version: 1,
              children: [
                text("Coordinators"),
                {
                  type: "list",
                  listType: "bullet",
                  version: 1,
                  children: [
                    {
                      type: "listitem",
                      version: 1,
                      children: [text("Ilse "), text("Varga")],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ];
      const page = (
        prefix: string,
        children: Array<Record<string, unknown>>,
      ) => {
        const slug = `${prefix}-${randomUUID().slice(0, 8)}`;
        return { slug, body: pageBody(slug, { blocks: [richText(children)] }) };
      };

      const before = await published({
        site,
        page: page("i1-neutral", neutral),
      });
      const beforeNaming = await published({
        site,
        page: page("i1-naming", naming),
      });
      const beforeBreak = await published({
        site,
        page: page("i1-break", softBreak),
      });
      await restrict(ilse.party);
      expect(await statusOf(before.pageDoc)).toBe("live");
      expect(await statusOf(beforeNaming.pageDoc)).toBe("withdrawn");
      expect(await statusOf(beforeBreak.pageDoc)).toBe("withdrawn");

      const after = await publish({ site, page: page("i1-after", neutral) });
      expect(after.result.ok, after.result.message).toBe(true);
      for (const [prefix, children] of [
        ["i1-after-naming", naming],
        ["i1-after-break", softBreak],
      ] as const) {
        const refused = await publish({ site, page: page(prefix, children) });
        expect(refused.result.ok, prefix).toBe(false);
        expect(refused.result.message).toMatch(/page content/);
      }
    });

    describe("item 2: a profile rename and a first publish, each in its own open transaction, never leave the new name live", () => {
      it("the rename commits first: the publish waits for it and is refused, naming the field only", async () => {
        const site = await newSite("item 2 rename first");
        const corin = await newWorker({
          name: "Corin Hale",
          level: "restricted",
          profile: { first: "Corin", last: "Hale", full: "Corin Hale" },
        });
        const slug = `i2a-${randomUUID().slice(0, 8)}`;
        const req = await request({
          site,
          page: {
            slug,
            body: pageBody(slug, { summary: "Letters from Tamsin Rook" }),
          },
        });
        expect(req.outcome.ok, req.outcome.message).toBe(true);

        await sessB.query("begin");
        await sessB.query(
          "update public.profiles set first_name = 'Tamsin', last_name = 'Rook' where id = $1",
          [corin.profileId],
        );
        await begin(sessA, "service");
        const pidA = await pidOf(sessA);
        const fulfil = tracked(attempt(sessA, FULFIL_SQL, fulfilParams(req)));
        const seen = await blockedOrDone(pidA, fulfil.isDone);
        expect(["blocked", "done"]).toContain(seen);
        await sessB.query("commit");
        const outcome = await finish(sessA, await fulfil.promise);

        expect(outcome.ok, "the publish must be refused").toBe(false);
        expect(outcome.code).toBe("42501");
        expect(outcome.message).toMatch(/page summary/);
        expect(outcome.message).not.toMatch(/tamsin|rook|corin|hale/i);
        expect(await statusOf(req.pageDoc!)).toBeUndefined();
      });

      it("the publish commits first: the rename waits for it and withdraws the head before it commits", async () => {
        const site = await newSite("item 2 publish first");
        const corin = await newWorker({
          name: "Odile Marsh",
          level: "restricted",
          profile: { first: "Odile", last: "Marsh", full: "Odile Marsh" },
        });
        const slug = `i2b-${randomUUID().slice(0, 8)}`;
        const req = await request({
          site,
          page: {
            slug,
            body: pageBody(slug, { summary: "Letters from Bram Tollis" }),
          },
        });
        expect(req.outcome.ok, req.outcome.message).toBe(true);

        await begin(sessA, "service");
        const fulfilled = await attempt(sessA, FULFIL_SQL, fulfilParams(req));
        expect(fulfilled.ok, fulfilled.message).toBe(true);

        await sessB.query("begin");
        const pidB = await pidOf(sessB);
        const rename = tracked(
          sessB.query(
            "update public.profiles set display_name = 'Bram Tollis' where id = $1",
            [corin.profileId],
          ),
        );
        const seen = await blockedOrDone(pidB, rename.isDone);
        expect(["blocked", "done"]).toContain(seen);
        await sessA.query("commit");
        await rename.promise;
        await sessB.query("commit");

        const head = await headOf(req.pageDoc!);
        expect(head?.status).toBe("withdrawn");
        expect(head?.withdrawal_cause).toBe("worker_restriction");
      });
    });

    it("item 5(a): restricting a worker withdraws their page and its one-hop linker, but not a menu two links away", async () => {
      const site = await newSite("item 5a");
      const jory = await newWorker({ name: "Jory Pell" });
      const joryPath = `field-5a-${randomUUID().slice(0, 8)}`;
      const joryPage = await published({
        site,
        page: {
          slug: joryPath,
          kind: "missionary",
          missionary: jory.worker,
          body: pageBody(joryPath, {
            family: "missionary",
            missionaryId: jory.worker,
            title: "Support the team in the north",
          }),
        },
      });
      const teamSlug = `team-5a-${randomUUID().slice(0, 8)}`;
      const pair = await published({
        site,
        page: {
          slug: teamSlug,
          body: pageBody(teamSlug, {
            blocks: [
              {
                blockType: "call-to-action",
                headline: "Meet the team",
                buttonLabel: "Read more",
                buttonHref: `/${joryPath}`,
              },
            ],
          }),
        },
        nav: { body: navBody([{ label: "Team", href: `/${teamSlug}` }]) },
      });

      await restrict(jory.party);
      expect(await statusOf(joryPage.pageDoc)).toBe("withdrawn");
      expect(await statusOf(pair.pageDoc)).toBe("withdrawn");
      expect(await statusOf(pair.navDoc)).toBe("live");
    });

    it("item 5(b): a linker whose target no longer carries the worker stays live on restriction; a genuine one-hop linker withdraws in either publish order", async () => {
      const site = await newSite("item 5b");
      const kell = await newWorker({ name: "Kell Ostrander" });
      const oldPath = `field-5b-${randomUUID().slice(0, 8)}`;
      const newPath = `field-5b-new-${randomUUID().slice(0, 8)}`;
      const laterPath = `field-5b-later-${randomUUID().slice(0, 8)}`;
      const kellDoc = randomUUID();
      const kellPage = (slug: string) => ({
        doc: kellDoc,
        slug,
        kind: "missionary" as const,
        missionary: kell.worker,
        body: pageBody(slug, {
          family: "missionary",
          missionaryId: kell.worker,
          title: "Support the north team",
        }),
      });
      const linkTo = (prefix: string, target: string) => {
        const slug = `${prefix}-${randomUUID().slice(0, 8)}`;
        return {
          slug,
          body: pageBody(slug, {
            blocks: [
              {
                blockType: "call-to-action",
                headline: "Our people",
                buttonLabel: "Read more",
                buttonHref: `/${target}`,
              },
            ],
          }),
        };
      };

      await published({ site, page: kellPage(oldPath) });
      const stale = await published({
        site,
        page: linkTo("i5b-stale", oldPath),
      });
      await published({ site, page: kellPage(newPath) });
      const before = await published({
        site,
        page: linkTo("i5b-before", newPath),
      });
      const later = await published({
        site,
        page: linkTo("i5b-later", laterPath),
      });
      const otherDoc = randomUUID();
      await published({
        site,
        page: {
          doc: otherDoc,
          slug: laterPath,
          kind: "missionary",
          missionary: kell.worker,
          body: pageBody(laterPath, {
            family: "missionary",
            missionaryId: kell.worker,
            title: "Another way to give",
          }),
        },
      });

      await restrict(kell.party);
      expect(await statusOf(kellDoc)).toBe("withdrawn");
      expect(await statusOf(otherDoc)).toBe("withdrawn");
      expect(await statusOf(stale.pageDoc)).toBe("live");
      expect(await statusOf(before.pageDoc)).toBe("withdrawn");
      expect(await statusOf(later.pageDoc)).toBe("withdrawn");
    });

    it("item 6: a link-only page that links to a restricted worker's permitted alias page publishes although a listed menu links to it, while a direct listed link to that alias page is still refused", async () => {
      const site = await newSite("item 6");
      const ash = await newWorker({
        name: "Rowan Ashby",
        alias: "Cedar Lane",
        level: "restricted",
      });
      const aliasSlug = `cedar-lane-${randomUUID().slice(0, 8)}`;
      await published({
        site,
        reach: "link_only",
        page: {
          slug: aliasSlug,
          kind: "missionary",
          missionary: ash.worker,
          body: pageBody(aliasSlug, {
            family: "missionary",
            missionaryId: ash.worker,
            title: "Cedar Lane",
          }),
        },
      });
      const teamSlug = `team-6-${randomUUID().slice(0, 8)}`;
      await published({
        site,
        nav: { body: navBody([{ label: "Team", href: `/${teamSlug}` }]) },
      });
      const linking = (slug: string) =>
        pageBody(slug, {
          blocks: [
            {
              blockType: "call-to-action",
              headline: "Partners",
              buttonLabel: "Give",
              buttonHref: `/${aliasSlug}`,
            },
          ],
        });

      const team = await publish({
        site,
        reach: "link_only",
        page: { slug: teamSlug, body: linking(teamSlug) },
      });
      expect(team.result.ok, `${team.stage}: ${team.result.message}`).toBe(
        true,
      );

      const directSlug = `direct-6-${randomUUID().slice(0, 8)}`;
      const direct = await publish({
        site,
        reach: "listed",
        page: { slug: directSlug, body: linking(directSlug) },
      });
      expect(direct.result.ok).toBe(false);
      expect(direct.result.hint).toBe("worker_listed_restricted");
    });

    it("item 7: a first publish that waits on a Party past its intent's expiry and grace is refused when it resumes, so a deletion the hold allowed leaves no live head", async () => {
      const site = await newSite("item 7");
      const slug = `i7-${randomUUID().slice(0, 8)}`;
      const req = await request({ site, page: { slug } });
      expect(req.outcome.ok, req.outcome.message).toBe(true);
      await db.query(
        "update public.publish_intents set expires_at = pg_catalog.clock_timestamp() + interval '1 second' where id = $1",
        [req.intentId],
      );

      await sessC.query("begin");
      await sessC.query(
        `select p.id from public.parties as p
          where p.tenant_id = $1
            and p.id in (select m.party_id from public.missionaries as m where m.tenant_id = $1 and m.party_id is not null)
          order by p.id limit 1 for update`,
        [id.TA],
      );
      await begin(sessA, "service");
      const pidA = await pidOf(sessA);
      const fulfil = tracked(attempt(sessA, FULFIL_SQL, fulfilParams(req)));
      expect(await blockedOrDone(pidA, fulfil.isDone)).toBe("blocked");

      await sleep(32_000);
      const hold = await runAs(
        dev,
        "select public.web_studio_publish_hold($1, 'page', $2) as hold",
        [id.TA, req.pageDoc],
      );
      expect(hold.ok, hold.message).toBe(true);
      expect(hold.row?.hold).toBe("clear");

      await sessC.query("commit");
      const outcome = await finish(sessA, await fulfil.promise);
      expect(outcome.ok, "the resumed publish must be refused").toBe(false);
      expect(outcome.hint).toBe("intent_expired");
      expect(await statusOf(req.pageDoc!)).toBeUndefined();
    }, 90_000);

    it("item 9: the release text extractor is SECURITY INVOKER and extracts through the publishing role", async () => {
      const def = (
        await db.query<{ prosecdef: boolean }>(
          "select prosecdef from pg_catalog.pg_proc where oid = 'private.extract_release_screened_text(text,jsonb)'::regprocedure",
        )
      ).rows[0];
      expect(def?.prosecdef).toBe(false);
      await db.query("begin");
      try {
        await db.query("set local role tenant_guard");
        const res = await db.query<{ t: string }>(
          `select private.extract_release_screened_text('/field', '{"title": "Hello Field"}'::jsonb) as t`,
        );
        expect(res.rows[0]?.t).toContain(" hello field ");
      } finally {
        await db.query("rollback");
      }
    });

    describe("item 11: withdraw names the live release the person confirmed", () => {
      const withdrawSql =
        "select public.withdraw_site_release(p_tenant_id => $1, p_site_id => $2, p_doc_kind => 'page', p_doc_id => $3, p_locale => 'en', p_reason => $4, p_expected_release_id => $5) as res";

      it("refuses an old confirmation once another publisher made a newer release live, and withdraws the newer release when it is named", async () => {
        const site = await newSite("item 11");
        const doc = randomUUID();
        const slug = `i11-${randomUUID().slice(0, 8)}`;
        const first = await published({ site, page: { doc, slug } });
        const second = await published({
          site,
          person: admin,
          page: {
            doc,
            slug,
            body: pageBody(slug, { title: "Field notes, revised" }),
          },
        });
        expect(first.pageReleaseId).toBeTruthy();
        expect(second.pageReleaseId).not.toBe(first.pageReleaseId);

        const auditCount = async () =>
          Number(
            (
              await db.query(
                "select count(*)::int as n from public.audit_logs where tenant_id = $1 and action = 'site_release.withdrawn' and details->>'doc_id' = $2",
                [id.TA, doc],
              )
            ).rows[0].n,
          );

        const stale = await runAs(dev, withdrawSql, [
          id.TA,
          site,
          doc,
          "Taking down the old version",
          first.pageReleaseId,
        ]);
        expect(stale.ok, "an old confirmation must be refused").toBe(false);
        expect(stale.code).toBe("40001");
        expect(stale.hint).toBe("release_changed");
        expect(stale.message).toMatch(/published again/i);
        const live = await headOf(doc);
        expect(live?.status).toBe("live");
        expect(live?.release_id).toBe(second.pageReleaseId);
        expect(await auditCount()).toBe(0);

        const current = await runAs(dev, withdrawSql, [
          id.TA,
          site,
          doc,
          "Taking down the current version",
          second.pageReleaseId,
        ]);
        expect(current.ok, current.message).toBe(true);
        expect(await statusOf(doc)).toBe("withdrawn");
        expect(await auditCount()).toBe(1);

        const again = await runAs(dev, withdrawSql, [
          id.TA,
          site,
          doc,
          "Taking down again",
          second.pageReleaseId,
        ]);
        expect(again.ok).toBe(false);
        expect(again.code).toBe("P0002");
      });

      it("refuses a null confirmation and leaves no signature without it", async () => {
        const site = await newSite("item 11 null");
        const doc = randomUUID();
        const slug = `i11n-${randomUUID().slice(0, 8)}`;
        await published({ site, page: { doc, slug } });
        const res = await runAs(dev, withdrawSql, [
          id.TA,
          site,
          doc,
          "No confirmation",
          null,
        ]);
        expect(res.ok).toBe(false);
        expect(res.code).toBe("22023");
        expect(await statusOf(doc)).toBe("live");
        const signatures = (
          await db.query<{ sig: string }>(
            `select p.oid::regprocedure::text as sig
               from pg_catalog.pg_proc as p
               join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
              where p.proname = 'withdraw_site_release'
              order by 1`,
          )
        ).rows.map((r) => r.sig);
        expect(signatures).toEqual([
          "tenant_guard.withdraw_site_release(uuid,uuid,text,uuid,text,text,uuid)",
          "withdraw_site_release(uuid,uuid,text,uuid,text,text,uuid)",
        ]);
      });
    });

    describe("item 12: a link whose first segment looks like a language code is read as written too", () => {
      it.each([
        ["/jl", "menu first"],
        ["/jl", "page first"],
        ["/in-asia/jl", "menu first"],
        ["/in-asia/jl", "page first"],
      ])(
        "a listed menu and a restricted worker's link-only page at %s never both go live (%s)",
        async (path, order) => {
          const site = await newSite(`item 12 ${path} ${order}`);
          const juno = await newWorker({
            name: "Juno Laird",
            alias: "Harbor Light",
            level: "restricted",
          });
          const slug = path.slice(1);
          const page = () =>
            publish({
              site,
              reach: "link_only",
              page: {
                slug,
                kind: "missionary",
                missionary: juno.worker,
                body: pageBody(slug, {
                  family: "missionary",
                  missionaryId: juno.worker,
                  title: "Harbor Light",
                }),
              },
            });
          const menu = () =>
            publish({
              site,
              nav: { body: navBody([{ label: "Visit", href: path }]) },
            });
          const firstRes = order === "menu first" ? await menu() : await page();
          expect(firstRes.result.ok, firstRes.result.message).toBe(true);
          const secondRes =
            order === "menu first" ? await page() : await menu();
          expect(
            secondRes.result.ok,
            "the second publish must be refused",
          ).toBe(false);
          expect(secondRes.result.hint).toBe("worker_listed_restricted");
        },
      );

      it("reads every case of the shared link table as TypeScript does", async () => {
        for (const c of CORE_LINK_CASES) {
          const res = await db.query<{
            worker_ids: string[];
            fund_ids: string[];
            page_paths: string[];
          }>(
            "select worker_ids::text[] as worker_ids, fund_ids::text[] as fund_ids, page_paths from private.extract_core_links_from_body($1, jsonb_build_object('href', $2::text))",
            [id.TA, c.href],
          );
          const row = res.rows[0]!;
          expect(
            {
              href: c.href,
              pagePaths: row.page_paths,
              workerIds: row.worker_ids,
              fundIds: row.fund_ids,
            },
            c.href,
          ).toEqual({
            href: c.href,
            pagePaths: c.pagePaths,
            workerIds: c.workerIds,
            fundIds: c.fundIds,
          });
        }
      });
    });

    describe("item 14: two overlapping publishes on one Site are judged one after the other", () => {
      it.each(["menu first", "page first"])(
        "a listed menu and a restricted worker's link-only page at the address it links never both go live (%s)",
        async (order) => {
          const site = await newSite(`item 14 ${order}`);
          const vale = await newWorker({
            name: "Sorrel Vane",
            alias: "Quiet Harbor",
            level: "restricted",
          });
          const slug = `quiet-${randomUUID().slice(0, 8)}`;
          const pageReq = await request({
            site,
            reach: "link_only",
            page: {
              slug,
              kind: "missionary",
              missionary: vale.worker,
              body: pageBody(slug, {
                family: "missionary",
                missionaryId: vale.worker,
                title: "Quiet Harbor",
              }),
            },
          });
          const menuReq = await request({
            site,
            nav: { body: navBody([{ label: "Visit", href: `/${slug}` }]) },
          });
          expect(pageReq.outcome.ok, pageReq.outcome.message).toBe(true);
          expect(menuReq.outcome.ok, menuReq.outcome.message).toBe(true);
          const [first, second] =
            order === "menu first" ? [menuReq, pageReq] : [pageReq, menuReq];

          await begin(sessA, "service");
          const firstOutcome = await attempt(
            sessA,
            FULFIL_SQL,
            fulfilParams(first),
          );
          expect(firstOutcome.ok, firstOutcome.message).toBe(true);
          await begin(sessB, "service");
          const pidB = await pidOf(sessB);
          const secondRun = tracked(
            attempt(sessB, FULFIL_SQL, fulfilParams(second)),
          );
          expect(["blocked", "done"]).toContain(
            await blockedOrDone(pidB, secondRun.isDone),
          );
          await sessA.query("commit");
          const secondOutcome = await finish(sessB, await secondRun.promise);

          expect(secondOutcome.ok, "the later publish must be refused").toBe(
            false,
          );
          expect(secondOutcome.hint).toBe("worker_listed_restricted");
          const firstDoc = first.pageDoc ?? first.navDoc!;
          const secondDoc = second.pageDoc ?? second.navDoc!;
          expect(await statusOf(firstDoc)).toBe("live");
          expect(await statusOf(secondDoc)).toBeUndefined();
        },
      );
    });

    it("item 16: a page and its menu published together are judged against the menu being published, not the menu it replaces", async () => {
      const site = await newSite("item 16");
      const moss = await newWorker({
        name: "Ansel Moss",
        alias: "Stone Bridge",
        level: "restricted",
      });
      const slug = `stone-${randomUUID().slice(0, 8)}`;
      const menuDoc = randomUUID();
      await published({
        site,
        nav: {
          doc: menuDoc,
          body: navBody([
            { label: "Visit", href: `/${slug}` },
            { label: "About", href: "/about" },
          ]),
        },
      });
      const pair = await publish({
        site,
        reach: "link_only",
        page: {
          slug,
          kind: "missionary",
          missionary: moss.worker,
          body: pageBody(slug, {
            family: "missionary",
            missionaryId: moss.worker,
            title: "Stone Bridge",
          }),
        },
        nav: {
          doc: menuDoc,
          body: navBody([{ label: "About", href: "/about" }]),
        },
      });
      expect(pair.result.ok, `${pair.stage}: ${pair.result.message}`).toBe(
        true,
      );
      expect(await statusOf(pair.pageDoc!)).toBe("live");
      expect(await statusOf(menuDoc)).toBe("live");

      const keepsLink = await publish({
        site,
        reach: "link_only",
        page: {
          doc: pair.pageDoc!,
          slug,
          kind: "missionary",
          missionary: moss.worker,
          body: pageBody(slug, {
            family: "missionary",
            missionaryId: moss.worker,
            title: "Stone Bridge, again",
          }),
        },
        nav: {
          doc: menuDoc,
          body: navBody([{ label: "Visit", href: `/${slug}` }]),
        },
      });
      expect(keepsLink.result.ok).toBe(false);
      expect(keepsLink.result.hint).toBe("worker_listed_restricted");
    });
  },
);
