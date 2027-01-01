import { pageVideo, prose } from "../../../fixtures/existing-page-text";
import {
  serializeNavigationForPublish,
  serializePageForPublish,
} from "../../../../apps/admin/src/cms/publish-serializer";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { CORE_LINK_CASES } from "./core-link-cases";
import {
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  fixtureIds,
  fixtureSql,
  who,
} from "./harness";
import type { Ids, Who } from "./harness";
import { insertRelease } from "./public-admission-fixture";
import { claimSql } from "../issue-2676/site-fixture";
import { blockedOrSettled } from "../shared/postgres";
import {
  createProviderSession,
  fixtureSessionId,
} from "../shared/provider-session";
import {
  readColumn,
  readRequiredRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const FIELD_ALIAS = "Field Partner";

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

type Outcome = {
  ok: boolean;
  code: string | null;
  hint: string | null;
  message: string;
  row: { res?: JsonBodyObject | null; hold?: string | null } | undefined;
};

type PageInput = {
  doc?: string;
  slug: string;
  kind?: "article" | "standard" | "missionary" | "project";
  missionary?: string | null;
  fund?: string | null;
  body?: JsonBodyObject;
  paths?: string[];
  workers?: string[];
  funds?: string[];
};

type NavInput = {
  doc?: string;
  body: JsonBodyObject;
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

function pageBody(slug: string, extra: JsonBodyObject = {}) {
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

function navBody(items: { label: string; href: string }[]) {
  return {
    label: "Main menu",
    items: items.map((item) => ({ ...item, openInNewTab: false })),
  };
}

function richText(children: JsonBodyObject[]) {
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
    const db = new Client({ connectionString: ADMIN_URL });
    const sessA = new Client({ connectionString: ADMIN_URL });
    const sessB = new Client({ connectionString: ADMIN_URL });
    const sessC = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const extraUsers: string[] = [];
    const dev = who(id, "UST", "mST", "TA");
    const admin = who(id, "US", "mS", "TA");

    const fail = (error: unknown): Outcome => {
      const err = pgError(error);

      return {
        ok: false,
        code: err.code ?? null,
        hint: err.hint ?? null,
        message: err.message ?? String(error),
        row: undefined,
      };
    };

    const begin = async (client: Client, person: Who | "service") => {
      if (person === "service") {
        await client.query("begin; set local role service_role;");

        return;
      }

      await client.query("begin");
      const user = id[person.sub];

      const sessionId = await fixtureSessionId(
        client,
        "authenticated",
        user,
        person.headers["x-asym-tenant"],
      );

      await client.query("set local role authenticated");
      await client.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [
          JSON.stringify({
            sub: user,
            session_id: sessionId,
            role: "authenticated",
          }),
          JSON.stringify(person.headers),
        ],
      );
    };

    const attempt = async (
      client: Client,
      sql: string,
      params: unknown[],
    ): Promise<Outcome> => {
      try {
        const res = await client.query<{
          res?: JsonBodyObject | null;
          hold?: string | null;
        }>(sql, params);

        return {
          ok: true,
          code: null,
          hint: null,
          message: "",
          row: res.rows[0],
        };
      } catch (error) {
        return fail(error);
      }
    };

    const finish = async (client: Client, outcome: Outcome) => {
      await client.query(outcome.ok ? "commit" : "rollback");

      return outcome;
    };

    const runAs = async (
      person: Who | "service",
      sql: string,
      params: unknown[] = [],
      client: Client = db,
    ) => {
      await begin(client, person);

      return await finish(client, await attempt(client, sql, params));
    };

    const resOf = (outcome: Outcome) => outcome.row?.res ?? {};

    const request = async (input: PublishInput): Promise<Requested> => {
      const { reach = "listed" } = input;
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
        page ? reach : null,
        nav?.workers ?? [],
        nav?.funds ?? [],
        page?.paths ?? [],
        nav?.paths ?? [],
        body ? JSON.stringify(body) : null,
        nav ? JSON.stringify(nav.body) : null,
      ]);

      return {
        outcome,
        intentId: outcome.ok ? readText(resOf(outcome).intent_id) : null,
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

    const readReleaseId = (value: unknown) =>
      value === undefined || value === null ? null : readText(value);

    const published = async (input: PublishInput) => {
      const res = await publish(input);
      expect(res.result.ok, `${res.stage}: ${res.result.message}`).toBe(true);

      return {
        pageDoc: res.pageDoc,
        navDoc: res.navDoc,
        pageReleaseId: readReleaseId(resOf(res.result).page_release_id),
        navReleaseId: readReleaseId(resOf(res.result).navigation_release_id),
      };
    };

    const headOf = async (docId: string | null) =>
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

    const statusOf = async (docId: string | null) =>
      (await headOf(docId))?.status;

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
        `insert into public.missionaries (id, tenant_id, party_id, legal_entity_id)
         values ($1, $2, $3, $2)`,
        [worker, id.TA, party],
      );

      if (profileId) {
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, profileId, party],
        );
      }

      return { party, worker, profileId };
    };

    const restrict = (party: string) =>
      db.query(
        "update public.parties set security_level = 'restricted', public_alias = coalesce(public_alias, $3) where tenant_id = $1 and id = $2",
        [id.TA, party, FIELD_ALIAS],
      );

    const pidOf = async (client: Client) =>
      Number(
        readColumn(
          (await client.query("select pg_catalog.pg_backend_pid() as pid"))
            .rows[0],
          "pid",
        ),
      );

    const blockedOrDone = async (
      pid: number,
      isDone: () => boolean,
      ms = 5000,
    ) => {
      const start = Date.now();

      while (Date.now() - start < ms) {
        if (isDone()) {
          return "done";
        }

        const r = await db.query<{ n: number }>(
          "select cardinality(pg_catalog.pg_blocking_pids($1)) as n",
          [pid],
        );

        if ((r.rows[0]?.n ?? 0) > 0) {
          return "blocked";
        }

        await sleep(25);
      }

      return isDone() ? "done" : "timeout";
    };

    const tracked = <T>(promise: Promise<T>) => {
      const state = { done: false };

      const wrapped = promise.finally(() => {
        state.done = true;
      });

      wrapped.catch(() => undefined);

      return { promise: wrapped, isDone: () => state.done };
    };

    const race = async (sessions: Client[], run: () => Promise<void>) => {
      try {
        await run();
      } finally {
        for (const client of sessions) {
          await client.query("rollback").catch(() => undefined);
        }
      }
    };

    const word = () =>
      Array.from({ length: 7 }, (_, index) => {
        const letter = String.fromCodePoint(
          97 + Math.floor(Math.random() * 26),
        );

        return index === 0 ? letter.toUpperCase() : letter;
      }).join("");

    const cta = (href: string) => ({
      blockType: "call-to-action",
      headline: "Visit",
      buttonLabel: "Visit",
      buttonHref: href,
    });

    const cardTo = (href: string) => ({
      blockType: "cards",
      schemaVersion: 1,
      items: [
        {
          title: "Library",
          text: "Our reading list",
          buttonLabel: "Read",
          buttonHref: href,
        },
      ],
    });

    const linkTo = (url: string) => ({
      type: "paragraph",
      version: 1,
      children: [
        {
          type: "link",
          version: 1,
          fields: { linkType: "custom", url, newTab: false },
          children: [text("the file")],
        },
      ],
    });

    const CREATE_WORKER_SQL =
      "select public.create_worker($1, $2, $3, null, null, $4, $5, $6, $7) as res";

    const INVITE_SQL =
      "select public.invite_worker(p_tenant_id => $1, p_email => $2, p_party_id => $3, p_display_name => null, p_legal_name => null, p_real_country => null, p_precise_location => null, p_legal_entity_id => null, p_reason => 'Sign in to your record') as res";

    const ACCEPT_SQL =
      "select public.accept_membership_invitation($1, $2) as res";

    const REDEEM_SQL = "select public.redeem_account_claim($1, $2) as res";

    const RENAME_SQL =
      "update public.profiles set first_name = $2, last_name = $3, full_name = $4, display_name = $4 where id = $1";

    const GIFT_SQL =
      "select public.begin_line_gift($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::uuid) as res";

    const WITHDRAW_SQL =
      "select public.withdraw_site_release(p_tenant_id => $1, p_site_id => $2, p_doc_kind => 'page', p_doc_id => $3, p_locale => 'en', p_reason => $4, p_expected_release_id => $5) as res";

    const newLogin = async () => {
      const user = randomUUID();
      const email = `acc2680-3b-login-${user.slice(0, 8)}@example.test`;
      const first = word();
      const last = word();
      extraUsers.push(user);
      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [user, email],
      );
      await db.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);
      await db.query(
        `insert into public.profiles (id, user_id, email, first_name, last_name, full_name, display_name)
         values ($1, $1, $2, $3, $4, $5, $5)
         on conflict (id) do update
           set first_name = excluded.first_name,
               last_name = excluded.last_name,
               full_name = excluded.full_name,
               display_name = excluded.display_name`,
        [user, email, first, last, `${first} ${last}`],
      );

      return { user, email };
    };

    const beginAsLogin = async (client: Client, user: string) => {
      await client.query("begin");
      const sessionId = await createProviderSession(client, user);
      await client.query("set local role authenticated");
      await client.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [
          JSON.stringify({
            sub: user,
            role: "authenticated",
            session_id: sessionId,
          }),
          JSON.stringify({ "x-asym-tenant": id.TA }),
        ],
      );
    };

    const invite = async (party: string, email: string) => {
      const out = await runAs(admin, INVITE_SQL, [id.TA, email, party]);
      expect(out.ok, out.message).toBe(true);

      const result = resOf(out);

      return {
        selector: readText(result.selector),
        verifier: readText(result.verifier),
      };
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
          "delete from private.staff_session_proofs where tenant_id = any($1::uuid[])",
          "delete from public.audit_logs where tenant_id = any($1::uuid[])",
          "delete from public.membership_invitations where tenant_id = any($1::uuid[])",
          "delete from public.account_claim_requests where tenant_id = any($1::uuid[])",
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

    it("screens the visible title of a video before the page goes live", async () => {
      const site = await newSite("video");
      const slug = "video";
      await newWorker({ name: "Maple Ridge", level: "restricted" });

      const submit = async (title: string) => {
        const { body } = serializePageForPublish(
          {
            title: "A visit",
            slug,
            layout: [
              {
                blockType: "rich-text",
                body: prose(pageVideo(title)),
              },
            ],
          },
          { mediaAltById: new Map(), sitePagePaths: new Map() },
        );

        return await publish({ site, page: { slug, body } });
      };

      const blocked = await submit("Interview with Maple Ridge");
      expect(blocked.result.ok).toBe(false);
      expect(blocked.result.code).toBe("42501");
      expect(blocked.result.message).not.toMatch(/Maple|Ridge/i);
      const accepted = await submit("A visit to the library");
      expect(accepted.result.ok, accepted.result.message).toBe(true);
    });

    const articleRollback = readFileSync(
      "supabase/migrations/rollback_20270357366739_al1353_articles.sql",
      "utf-8",
    );

    it("lets visitors read a release while the article rollback checks history and keeps writers out", async () => {
      const site = await newSite("rollback");

      const { pageReleaseId } = await published({
        site,
        page: { slug: "news" },
      });

      const end = articleRollback.search(/\bEND\s+\$check\$;/i);
      expect(end).toBeGreaterThan(0);

      await race([db, sessA, sessB, sessC], async () => {
        const gate = `pg_catalog.pg_advisory_xact_lock(1353, ${await pidOf(db)})`;
        await db.query(`begin; select ${gate}`);
        const checker = await pidOf(sessA);

        const check = tracked(
          sessA.query(
            `${articleRollback.slice(0, end)} PERFORM ${gate}; END $check$;`,
          ),
        );

        await expect(blockedOrDone(checker, check.isDone)).resolves.toBe(
          "blocked",
        );

        const reader = await pidOf(sessB);

        const read = tracked(
          sessB.query("select path from public.site_releases where id = $1", [
            pageReleaseId,
          ]),
        );

        await expect(blockedOrDone(reader, read.isDone)).resolves.toBe("done");
        await expect(read.promise).resolves.toMatchObject({
          rows: [{ path: "/news" }],
        });

        const writes = [];

        for (const [client, table] of [
          [sessB, "publish_intents"],
          [sessC, "site_releases"],
        ] as const) {
          await client.query("begin");
          const writer = await pidOf(client);

          const write = tracked(
            client.query(
              `update public.${table} set subject_kind = subject_kind where site_id = $1`,
              [site],
            ),
          );

          writes.push(write.promise);
          await expect(blockedOrDone(writer, write.isDone)).resolves.toBe(
            "blocked",
          );
        }

        await db.query("rollback");
        await check.promise;
        await sessA.query("rollback");

        await expect(writes[0]).resolves.toMatchObject({ rowCount: 1 });
        await expect(writes[1]).rejects.toThrow("site_release_immutable");
      });
    });

    const articleSchema = `
      (select jsonb_agg(to_jsonb(c) order by c.oid) from pg_constraint c
        where c.conrelid in ('public.publish_intents'::regclass, 'public.site_releases'::regclass)
          and c.contype = 'c') as checks,
      (select pg_get_functiondef(oid) from pg_proc
        where pronamespace = 'tenant_guard'::regnamespace and proname = 'request_site_publish') as publish`;

    it("yields the article rollback to a page publisher and succeeds on a quiet retry", async () => {
      const site = await newSite("rollback contention");
      const before = await db.query(`select ${articleSchema}`);
      const checker = await pidOf(sessA);
      const publisher = await pidOf(db);
      const holder = await pidOf(sessB);
      const gate = `pg_catalog.pg_advisory_xact_lock(1353, ${holder})`;
      const commit = articleRollback.indexOf("COMMIT;");
      expect(commit).toBeGreaterThan(0);

      const exchange = articleRollback
        .slice(0, commit)
        .replace(/\bEND\s+\$check\$;/i, `PERFORM ${gate}; $&`);

      await race([sessB, sessA], async () => {
        await sessB.query(`begin; select ${gate}`);

        const rollback = sessA
          .query(exchange)
          .then(() => null)
          .catch(pgError);

        await expect(
          blockedOrSettled(sessB, rollback, checker, holder),
        ).resolves.toBe(true);

        const publication = publish({ site, page: { slug: "news" } });

        await expect(
          blockedOrSettled(sessB, publication, publisher, checker),
        ).resolves.toBe(true);

        const locks = await sessB.query(
          `select mode, granted from pg_locks where pid = $1 and
             ((relation = 'public.site_releases'::regclass and mode = 'AccessShareLock')
             or (relation = 'public.publish_intents'::regclass and mode = 'RowExclusiveLock'))
           order by granted desc`,
          [publisher],
        );

        expect(locks.rows).toEqual([
          { mode: "AccessShareLock", granted: true },
          { mode: "RowExclusiveLock", granted: false },
        ]);
        await sessB.query("rollback");
        const refusal = await rollback;
        await sessA.query("rollback");
        const { result } = await publication;
        expect(result.ok, result.message).toBe(true);
        expect(refusal?.code).toBe("55P03");
        expect(refusal?.message).toContain("could not obtain lock");
      });

      await expect(db.query(`select ${articleSchema}`)).resolves.toMatchObject({
        rows: before.rows,
      });

      await db.query(articleRollback);

      try {
        const restored = await db.query(
          `select conname from pg_constraint where convalidated and
             conrelid in ('public.publish_intents'::regclass, 'public.site_releases'::regclass)
             and conname like '%_subject_%_check' order by conname`,
        );

        expect(restored.rows).toEqual([
          { conname: "publish_intents_subject_kind_check" },
          { conname: "publish_intents_subject_ref_check" },
          { conname: "site_releases_subject_kind_check" },
          { conname: "site_releases_subject_ref_check" },
        ]);
      } finally {
        for (const file of [
          "20270357366739_al1353_articles.sql",
          "20270357366740_al1353_validate_article_checks.sql",
        ]) {
          await db.query(readFileSync(`supabase/migrations/${file}`, "utf-8"));
        }
      }
    });

    it("refuses the article rollback without changing history, checks or the publish function", async () => {
      const site = await newSite("article rollback");
      await published({
        site,
        page: {
          slug: "news",
          kind: "article",
          body: pageBody("news", {
            family: "article",
            articleDate: "2024-02-29",
          }),
        },
      });

      const state = async () =>
        readRows(
          (
            await db.query(
              `select to_jsonb(i) as intent, to_jsonb(r) as release, ${articleSchema}
           from public.site_releases r join public.publish_intents i on i.id = r.intent_id
           where r.site_id = $1`,
              [site],
            )
          ).rows,
        );

      const before = await state();
      expect(before).toHaveLength(1);
      await race([sessA], async () => {
        await expect(sessA.query(articleRollback)).rejects.toThrow(
          "Article history exists",
        );
      });
      await expect(state()).resolves.toEqual(before);
    });

    it("shows ordinary article labels and withholds both title and address for a legal name before and after restriction", async () => {
      const site = await newSite("labels");
      const legal = "Linden Rowan";
      const { party } = await newWorker({ name: "Cedar Birch" });

      await db.query(
        "insert into private.party_restricted (tenant_id, party_id, legal_name) values ($1, $2, $3)",
        [id.TA, party, legal],
      );

      const article = (slug: string, title: string) => {
        const { body } = serializePageForPublish(
          {
            family: "article",
            articleDate: "2024-02-29",
            slug,
            title,
            summary: "A visit from Cedar Birch",
          },
          { mediaAltById: new Map(), sitePagePaths: new Map() },
        );

        return published({ site, page: { kind: "article", slug, body } });
      };

      const ordinary = await article("news", "Team news");
      const sensitive = await article("friends", `Friends of ${legal}`);

      const preview = await runAs(
        admin,
        "select jsonb_object_agg(doc_id, jsonb_build_array(title, path)) as res from public.preview_worker_restriction($1, 'restricted', $2, false)",
        [party, FIELD_ALIAS],
      );

      await restrict(party);

      const withdrawn = await runAs(
        admin,
        "select jsonb_object_agg(doc_id, jsonb_build_array(title, path)) as res from public.worker_withdrawn_pages($1)",
        [party],
      );

      for (const result of [preview, withdrawn]) {
        expect(result.ok, result.message).toBe(true);
        expect(resOf(result)).toEqual({
          [readText(ordinary.pageDoc)]: ["Team news", "/news"],
          [readText(sensitive.pageDoc)]: [null, null],
        });
      }
    });

    it.each([
      ["standard", "article"],
      ["article", "standard"],
    ] as const)(
      "refuses a %s request with an %s body before issuing an intent",
      async (kind, family) => {
        const site = await newSite("mismatch");
        const slug = "news";
        const body = pageBody(slug, { family, articleDate: "2024-02-29" });
        const result = await request({ site, page: { kind, slug, body } });

        expect(result.outcome.code).toBe("22023");
        expect(result.intentId).toBeNull();
      },
    );

    it("repairs a first page release but refuses an older Studio publishing over an article", async () => {
      const site = await newSite("repair");
      const doc = randomUUID();
      const slug = "news";
      const page = { doc, slug };
      await published({ site, page });

      const body = pageBody(slug, {
        family: "article",
        articleDate: "2024-02-29",
      });

      await published({ site, page: { ...page, kind: "article", body } });
      const result = await request({ site, page });

      expect(result.outcome.message).toBe(
        "This is an article. Reload the page, then publish again.",
      );
      expect(result.intentId).toBeNull();
    });

    it("publishes dated articles away from home and screens their summary without disclosing the name", async () => {
      const site = await newSite("article");
      await newWorker({ name: "Alder Clover", level: "restricted" });

      const submit = (
        slug: string,
        summary: string,
        articleDate = "2024-02-29",
        title = "Field notes",
      ) =>
        publish({
          site,
          page: {
            slug,
            kind: "article",
            body: pageBody(slug, {
              family: "article",
              summary,
              articleDate,
              title,
            }),
          },
        });

      const home = await submit("home", "News");
      expect(home.result.code).toBe("22023");
      const missing = await submit("news", "News", "");
      expect(missing.result.code).toBe("22023");
      const invalid = await submit("news", "News", "2026-02-31");
      expect(invalid.result.code).toBe("22023");

      const protectedTitle = await submit(
        "news",
        "News",
        "2024-02-29",
        "Alder Clover",
      );

      expect(protectedTitle.result.code).toBe("42501");
      expect(protectedTitle.result.message).toMatch(/page title/);
      expect(protectedTitle.result.message).not.toMatch(/Alder|Clover/i);
      const blocked = await submit("news", "A visit from Alder Clover");
      expect(blocked.result.code).toBe("42501");
      expect(blocked.result.message).toMatch(/page summary/);
      expect(blocked.result.message).not.toMatch(/Alder|Clover/i);
      const safe = await submit("news", "A visit from the team");
      expect(safe.result.ok, safe.result.message).toBe(true);

      const saved = await db.query(
        "select subject_kind, body->>'articleDate' as day from public.site_releases where site_id=$1 and path='/news'",
        [site],
      );

      expect(saved.rows).toEqual([
        { subject_kind: "article", day: "2024-02-29" },
      ]);
    });

    it("refuses a protected name anywhere in a card and a closed fund even without client reference hints", async () => {
      const site = await newSite("cards");
      const slug = "cards";
      const fund = randomUUID();
      await newWorker({ name: "Briar Raven", level: "restricted" });
      await db.query(
        "insert into public.funds (id, tenant_id, legal_entity_id, name, is_active) values ($1, $2, $2, 'Reading', false)",
        [fund, id.TA],
      );

      const submit = async (item: JsonBodyObject) => {
        const { body } = serializePageForPublish(
          {
            title: "Library",
            slug,
            layout: [
              {
                blockType: "cards",
                items: [{ title: "Books", text: "Our library", ...item }],
              },
            ],
          },
          { mediaAltById: new Map(), sitePagePaths: new Map() },
        );

        return await publish({ site, page: { slug, body } });
      };

      for (const item of [
        { title: "Briar Raven" },
        { text: "By Briar Raven" },
        { buttonLabel: "Visit Briar Raven", buttonHref: "https://example.org" },
      ]) {
        const { result } = await submit(item);
        expect(result.ok).toBe(false);
        expect(result.code).toBe("42501");
        expect(result.message).not.toMatch(/Briar|Raven/i);
      }

      const closed = await submit({
        buttonLabel: "Support",
        buttonHref: `/checkout?fund_id=${fund}`,
      });

      expect(closed.result.ok).toBe(false);
      expect(closed.result.message).toMatch(/fund/i);
      const safe = await submit({});
      expect(safe.result.ok, safe.result.message).toBe(true);
    });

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

          expect(res.pageDoc).toBeTruthy();
          await expect(statusOf(res.pageDoc)).resolves.toBeUndefined();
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

      const page = (prefix: string, children: JsonBodyObject[]) => {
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
      await expect(statusOf(before.pageDoc)).resolves.toBe("live");
      await expect(statusOf(beforeNaming.pageDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(beforeBreak.pageDoc)).resolves.toBe("withdrawn");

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
      it("the rename commits first: the publish waits for it and is refused, naming the field only (D-18, AL-2678 WP5-Expand: the worker's profile is its login's, reached through the account link, never missionaries.profile_id)", async () => {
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

        await race([sessB, sessA], async () => {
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
        });
        await expect(statusOf(req.pageDoc)).resolves.toBeUndefined();
      });

      it("the publish commits first: the rename waits for it and withdraws the head before it commits (D-18, AL-2678 WP5-Expand: the worker's profile is its login's, reached through the account link, never missionaries.profile_id)", async () => {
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

        await race([sessA, sessB], async () => {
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
        });

        const head = await headOf(req.pageDoc);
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
      await expect(statusOf(joryPage.pageDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(pair.pageDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(pair.navDoc)).resolves.toBe("live");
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

      const linkPage = (prefix: string, target: string) => {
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
        page: linkPage("i5b-stale", oldPath),
      });

      await published({ site, page: kellPage(newPath) });
      await published({
        site,
        page: { slug: oldPath, body: pageBody(oldPath) },
      });

      const fresh = await published({
        site,
        page: linkPage("i5b-fresh", oldPath),
      });

      const before = await published({
        site,
        page: linkPage("i5b-before", newPath),
      });

      const later = await published({
        site,
        page: linkPage("i5b-later", laterPath),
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
      await expect(statusOf(kellDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(otherDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(stale.pageDoc)).resolves.toBe("live");
      await expect(statusOf(fresh.pageDoc)).resolves.toBe("live");
      await expect(statusOf(before.pageDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(later.pageDoc)).resolves.toBe("withdrawn");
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

    function grouped(href: string, label = "Letters", heading = "Updates") {
      return {
        schemaVersion: 2,
        purpose: "footer",
        label: "Footer",
        items: [{ label: heading, items: [{ label, href }] }],
      };
    }

    it("keeps both menu releases independent and names a second live main menu", async () => {
      const site = await newSite("two menus");
      const host = `menus-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site }));

      const main = {
        doc: randomUUID(),
        body: {
          ...navBody([{ label: "Home", href: "/" }]),
          label: "School links",
        },
      };

      const footer = { doc: randomUUID(), body: grouped("/privacy") };

      const snapshot = async (doc: string) =>
        readText(
          readColumn(
            (
              await db.query(
                "select (to_jsonb(h)||jsonb_build_object('release',to_jsonb(r)))::text as snapshot from public.site_release_heads h join public.site_releases r on r.id=h.release_id where h.doc_id=$1",
                [doc],
              )
            ).rows[0],
            "snapshot",
          ),
        );

      await published({ site, page: { slug: "home" }, nav: main });
      const first = await snapshot(main.doc);
      await published({ site, nav: footer });
      await expect(snapshot(main.doc)).resolves.toBe(first);
      const other = await snapshot(footer.doc);
      await published({ site, nav: main });
      await expect(snapshot(footer.doc)).resolves.toBe(other);

      const read = await db.query(
        "select navigation from public.read_public_site($1)",
        [host],
      );

      expect(read.rows).toEqual([
        { navigation: { ...main.body, footer: footer.body } },
      ]);

      const duplicate = await publish({
        site,
        nav: { body: { ...main.body, label: "New links" } },
      });

      expect(duplicate.result).toMatchObject({
        ok: false,
        hint: "navigation_purpose_taken",
      });
      expect(duplicate.result.message).toContain("main menu");
      expect(duplicate.result.message).toContain("School links");
      expect(duplicate.result.message).not.toContain("New links");

      const changed = await publish({
        site,
        nav: { doc: main.doc, body: grouped("/privacy") },
      });

      expect(changed.result).toMatchObject({
        ok: false,
        code: "22023",
        hint: "navigation_purpose_taken",
        message: "A menu keeps its purpose. Create a new menu instead.",
      });
      await expect(snapshot(footer.doc)).resolves.toBe(other);
    });

    it("puts a withdrawn footer back in its place after its head lost the purpose", async () => {
      const site = await newSite("returning footer");
      const host = `returning-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site }));
      const main = { body: navBody([{ label: "Home", href: "/" }]) };
      const footer = { doc: randomUUID(), body: grouped("/privacy") };
      await published({ site, page: { slug: "home" }, nav: main });
      const { navReleaseId } = await published({ site, nav: footer });

      const down = await runAs(
        dev,
        WITHDRAW_SQL.replace("'page'", "'navigation'"),
        [id.TA, site, footer.doc, "Taking it down", navReleaseId],
      );

      expect(down.ok, down.message).toBe(true);
      await db.query(
        "update public.site_release_heads set menu_purpose = default where doc_id = $1",
        [footer.doc],
      );
      await published({ site, nav: footer });

      const read = await db.query(
        "select navigation from public.read_public_site($1)",
        [host],
      );

      expect(read.rows).toEqual([
        { navigation: { ...main.body, footer: footer.body } },
      ]);
    });

    const homeLink = { label: "Home", href: "/" };

    const startMenuRollback = async (site: string) => {
      const undo = readFileSync(
        "supabase/migrations/rollback_20270357366810_al1356_two_menus.sql",
        "utf-8",
      );

      await sessA.query("begin");
      await sessA.query(
        `update public.site_release_heads
            set head_revision = head_revision + 1, status = 'withdrawn',
                release_id = null, withdrawal_cause = 'manual'
          where doc_kind = 'navigation' and status = 'live' and site_id <> $1`,
        [site],
      );
      await sessA.query(
        undo.slice(0, undo.indexOf("DROP FUNCTION")).replace(/^BEGIN;$/m, ""),
      );
    };

    const checkMenusForRollback = async (body: JsonBodyObject) => {
      const site = await newSite("menu rollback");
      await published({ site, page: { slug: "home" }, nav: { body } });
      await startMenuRollback(site);
    };

    it.each([
      [
        "a main menu has a group",
        { ...grouped("/privacy"), purpose: "primary" },
        "Publish every live menu without groups before rolling back.",
      ],
      [
        "a footer menu is live",
        { ...navBody([homeLink]), purpose: "footer" },
        "Withdraw all footer menus before rolling back.",
      ],
    ])(
      "AL-1356: the rollback of the two menus refuses while %s",
      async (_case, body, refusal) => {
        await race([sessA], async () => {
          await expect(checkMenusForRollback(body)).rejects.toThrow(refusal);
        });
      },
    );

    it("AL-1356: the rollback of the two menus goes on with plain main menus and has the live releases to itself by then", async () => {
      await race([sessA], async () => {
        await checkMenusForRollback(navBody([homeLink]));

        const locks = await db.query(
          `select granted from pg_locks
            where pid = $1 and relation = 'public.site_release_heads'::regclass
              and mode = 'AccessExclusiveLock'`,
          [await pidOf(sessA)],
        );

        expect(locks.rows).toEqual([{ granted: true }]);
      });
    });

    it("AL-1356: the rollback of the two menus waits for a footer that is going live, and then refuses", async () => {
      const site = await newSite("menu rollback race");

      const asked = await request({
        site,
        nav: { body: { ...navBody([homeLink]), purpose: "footer" } },
      });

      expect(asked.outcome.ok, asked.outcome.message).toBe(true);
      const publisher = await pidOf(db);
      const waiter = await pidOf(sessA);

      await race([db, sessA], async () => {
        await begin(db, "service");
        const footer = await attempt(db, FULFIL_SQL, fulfilParams(asked));
        const rollback = startMenuRollback(site);

        await expect(
          blockedOrSettled(sessB, rollback, waiter, publisher),
        ).resolves.toBe(true);
        await finish(db, footer);
        await expect(rollback).rejects.toThrow(
          "Withdraw all footer menus before rolling back.",
        );
      });
    });

    it.each([
      ["an item outside a list", { items: homeLink }],
      [
        "a group without a list of links",
        { items: [{ label: "Group", items: homeLink }] },
      ],
      [
        "an embedded footer",
        { items: [homeLink], footer: grouped("/privacy") },
      ],
      [
        "a child group",
        {
          items: [
            { label: "Group", items: [{ label: "Nested", items: [homeLink] }] },
          ],
        },
      ],
    ] as const)("refuses to release a menu with %s", async (_name, fields) => {
      const site = await newSite("menu structure");
      await published({ site, page: { slug: "home" } });

      const result = await publish({
        site,
        nav: { body: { label: "Menu", ...fields } },
      });

      expect(result.stage).toBe("fulfil");
      expect(result.result).toMatchObject({ ok: false, code: "22023" });
      await expect(statusOf(result.navDoc)).resolves.toBeUndefined();
    });

    it("hides an older menu link when the latest page adds a worker who is later protected", async () => {
      const site = await newSite("current worker on an older link");
      const host = `current-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site }));
      const page = { doc: randomUUID(), slug: "letters" };
      await published({ site, page: { slug: "home" } });
      await published({ site, page });
      const body = grouped("/letters");
      const menu = await published({ site, nav: { body } });
      const worker = await newWorker({ name: "Green Meadow" });

      const current = await published({
        site,
        page: {
          ...page,
          body: pageBody(page.slug, {
            blocks: [cta(`/workers/${worker.worker}`)],
          }),
        },
      });

      const read = async () =>
        (
          await db.query<{ footer: JsonBodyObject }>(
            "select navigation->'footer' as footer from public.read_public_site($1)",
            [host],
          )
        ).rows;

      await expect(read()).resolves.toEqual([{ footer: body }]);
      await db.query(
        "update public.parties set security_level_source='unreviewed_default' where tenant_id=$1 and id=$2",
        [id.TA, worker.party],
      );
      await expect(statusOf(current.pageDoc)).resolves.toBe("live");
      await expect(statusOf(menu.navDoc)).resolves.toBe("live");
      await expect(read()).resolves.toEqual([
        { footer: { ...body, items: [] } },
      ]);
      await db.query(
        "update public.parties set do_not_publish=true where tenant_id=$1 and id=$2",
        [id.TA, worker.party],
      );
      await expect(statusOf(menu.navDoc)).resolves.toBe("live");
      await expect(read()).resolves.toEqual([
        { footer: { ...body, items: [] } },
      ]);
    });

    it("serializes two publishers racing to replace the same footer", async () => {
      const site = await newSite("same footer");
      const nav = { doc: randomUUID(), body: grouped("/privacy") };
      await published({ site, nav });
      const a = await request({ site, nav });
      const b = await request({ site, nav });

      const results = await Promise.all([
        runAs("service", FULFIL_SQL, fulfilParams(a), sessA),
        runAs("service", FULFIL_SQL, fulfilParams(b), sessB),
      ]);

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.find((result) => !result.ok)?.hint).toBe(
        "head_cas_conflict",
      );
    });

    it("screens both a group's heading and its child and rejects unlisted destinations inside a group", async () => {
      const site = await newSite("group screening");
      await newWorker({ name: "Elm Juniper", level: "restricted" });

      for (const body of [
        grouped("/privacy", "Elm Juniper"),
        grouped("/privacy", "Links", "Elm Juniper"),
      ]) {
        const denied = await publish({ site, nav: { body } });
        expect(denied.result.code).toBe("42501");
      }

      await published({ site, page: { slug: "letters" }, reach: "link_only" });

      const result = await publish({
        site,
        nav: { body: grouped("/letters") },
      });

      expect(result.result.hint).toBe("navigation_page_link_only");
    });

    it("shows editors only the current website's live menu placements and distinguishes Home from a link to the page at /", async () => {
      const site = await newSite("page menus");
      const host = `menus-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site }));
      const page = { doc: randomUUID(), slug: "home" };

      const main = {
        doc: randomUUID(),
        body: navBody([{ label: "Home", href: "/" }]),
      };

      const footer = {
        doc: randomUUID(),
        body: {
          ...grouped("/"),
          items: [
            {
              label: "About",
              items: [{ label: "Welcome", href: "/", pageId: page.doc }],
            },
          ],
        },
      };

      await published({ site, page, nav: main });
      await published({ site, nav: footer });

      const read = async (
        tenant = id.TA,
        website = site,
        doc = page.doc,
        person = dev,
      ) => {
        const result = await runAs(
          person,
          "select public.web_studio_menu_placements($1,$2,$3) as res",
          [tenant, website, doc],
        );

        expect(result.ok, result.message).toBe(true);

        return result.row?.res;
      };

      const footerMenu = [{ menuId: footer.doc, purpose: "footer" }];
      await expect(read()).resolves.toMatchObject(footerMenu);
      await expect(
        read(id.TA, site, page.doc, who(id, "U_finance", "m_finance", "TA")),
      ).resolves.toMatchObject(footerMenu);
      await expect(
        read(id.TA, site, page.doc, who(id, "UMR", "mMRD", "TA")),
      ).resolves.toBeNull();
      await expect(read(id.TB)).resolves.toBeNull();
      await expect(
        read(id.TA, await newSite("same organization")),
      ).resolves.toEqual([]);
      await expect(read(id.TA, site, randomUUID())).resolves.toEqual([]);
      await published({ site, page, reach: "link_only" });
      await expect(read()).resolves.toEqual([]);
    });

    it.each([
      ["a path", (_host: string, path: string) => path],
      [
        "a full address",
        (host: string, path: string) =>
          `https://${host}${path}?from=menu#latest`,
      ],
    ] as const)(
      "still counts an older menu's link by %s once its page has moved, and leads visitors to the new address, also to Home",
      async (_form, at) => {
        const site = await newSite("older menu");
        const host = `older-${randomUUID()}.example.test`;
        await db.query(claimSql({ host, tenant: id.TA, site }));
        const home = { doc: randomUUID(), slug: "home" };
        const page = { doc: randomUUID(), slug: "letters" };

        const menuTo = (path: string) =>
          navBody([
            { label: "Letters", href: at(host, path) },
            { label: "No access", href: at(host, "/no-access") },
          ]);

        const nav = { doc: randomUUID(), body: menuTo("/letters") };
        await published({ site, page: home });
        await published({ site, page });
        await published({ site, nav });

        const seen = async () => {
          const places = await runAs(
            dev,
            "select public.web_studio_menu_placements($1,$2,$3) as res",
            [id.TA, site, page.doc],
          );

          expect(places.ok, places.message).toBe(true);

          const { rows } = await db.query<{ navigation: unknown }>(
            "select navigation from public.read_public_site($1)",
            [host],
          );

          return {
            menus: places.row?.res,
            shown: rows.map(({ navigation }) => navigation),
          };
        };

        await expect(seen()).resolves.toEqual({
          menus: [expect.objectContaining({ menuId: nav.doc })],
          shown: [menuTo("/letters")],
        });

        await published({ site, page: { ...page, slug: "news" } });
        await expect(seen()).resolves.toEqual({
          menus: [expect.objectContaining({ menuId: nav.doc })],
          shown: [menuTo("/news")],
        });

        await published({ site, page: { ...home, slug: "welcome" } });
        await published({ site, page: { ...page, slug: "home" } });
        await expect(seen()).resolves.toEqual({
          menus: [expect.objectContaining({ menuId: nav.doc })],
          shown: [menuTo("/")],
        });
      },
    );

    it("matches live menu placements to the public menu after a linked organization fund closes", async () => {
      const site = await newSite("live fund links");
      const host = `fund-links-${randomUUID()}.example.test`;
      const fund = randomUUID();
      const doc = randomUUID();
      await db.query(claimSql({ host, tenant: id.TA, site }));
      await db.query(
        "insert into public.funds (id, tenant_id, legal_entity_id, name, is_active) values ($1, $2, $2, 'School supplies', true)",
        [fund, id.TA],
      );
      await published({ site, page: { slug: "home" } });
      await published({
        site,
        page: {
          doc,
          slug: "school",
          funds: [fund],
          body: pageBody("school", {
            blocks: [cta(`/checkout?fund_id=${fund}`)],
          }),
        },
      });

      const menu = serializeNavigationForPublish(
        {
          label: "Main menu",
          purpose: "primary",
          items: [{ label: "School", page: doc }],
        },
        new Map([[doc, "/school"]]),
      );

      const { navDoc } = await published({
        site,
        nav: { body: menu.body, paths: menu.referencedPagePaths },
      });

      const placements = async (person: Who) => {
        const result = await runAs(
          person,
          "select public.web_studio_menu_placements($1,$2,$3) as res",
          [id.TA, site, doc],
        );

        expect(result.ok, result.message).toBe(true);

        return result.row?.res;
      };

      const mainMenu = [{ menuId: navDoc, purpose: "primary" }];
      await expect(placements(dev)).resolves.toMatchObject(mainMenu);
      await db.query(
        "update public.funds set is_active = false where id = $1",
        [fund],
      );

      const visible = await db.query(
        "select navigation #>> '{items,0,href}' as href from public.read_public_site($1)",
        [host],
      );

      expect(visible.rows).toEqual([{ href: "/school" }]);
      await expect(placements(dev)).resolves.toEqual([]);
      await expect(
        placements({
          ...dev,
          headers: { ...dev.headers, "x-asym-live-fund-links": "1" },
        }),
      ).resolves.toMatchObject(mainMenu);
    });

    it("leaves out a menu while its only link to the page names a closed fund", async () => {
      const site = await newSite("menu link with a fund");
      const host = `menu-fund-${randomUUID()}.example.test`;
      const fund = randomUUID();
      const page = { doc: randomUUID(), slug: "camp" };
      const href = `https://${host}/camp?fund_id=${fund}`;
      await db.query(claimSql({ host, tenant: id.TA, site }));
      await db.query(
        "insert into public.funds (id, tenant_id, legal_entity_id, name, is_active) values ($1, $2, $2, 'Summer camp', true)",
        [fund, id.TA],
      );
      await published({ site, page: { slug: "home" } });
      await published({ site, page });

      const menu = serializeNavigationForPublish(
        {
          label: "Main menu",
          purpose: "primary",
          items: [
            { label: "Home", sitePath: "/" },
            { label: "Camp", href },
          ],
        },
        new Map([[page.doc, "/camp"]]),
        undefined,
        new Set([host]),
      );

      expect(menu.referencedFundIds).toEqual([fund]);

      const { navDoc } = await published({
        site,
        nav: {
          body: menu.body,
          paths: menu.referencedPagePaths,
          funds: menu.referencedFundIds,
        },
      });

      const state = async () => {
        const placements = await runAs(
          dev,
          "select public.web_studio_menu_placements($1,$2,$3) as res",
          [id.TA, site, page.doc],
        );

        const shown = await db.query<{ links: string[] }>(
          "select jsonb_path_query_array(navigation, '$.items[*].href') as links from public.read_public_site($1)",
          [host],
        );

        expect(placements.ok, placements.message).toBe(true);

        return {
          menus: placements.row?.res,
          shown: shown.rows[0]?.links.includes(href),
        };
      };

      const setActive = (active: boolean) =>
        db.query("update public.funds set is_active = $2 where id = $1", [
          fund,
          active,
        ]);

      const open = {
        menus: [{ menuId: navDoc, purpose: "primary" }],
        shown: true,
      };

      await expect(state()).resolves.toMatchObject(open);
      await setActive(false);
      await expect(state()).resolves.toEqual({ menus: [], shown: false });
      await expect(statusOf(navDoc)).resolves.toBe("live");

      const draft = await runAs(
        dev,
        "select public.web_studio_links_to_page($1,$2,$3,array[$4]) as res",
        [id.TA, site, page.doc, href],
      );

      expect(draft.ok, draft.message).toBe(true);
      expect(draft.row?.res).toEqual([href]);
      await setActive(true);
      await expect(state()).resolves.toMatchObject(open);
    });

    it("keeps Home at / while a link to the original page follows its move", async () => {
      const site = await newSite("replacement home");
      const host = `replacement-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site }));
      const doc = randomUUID();
      await published({ site, page: { doc, slug: "home" } });

      const menu = serializeNavigationForPublish(
        {
          label: "Main menu",
          purpose: "primary",
          items: [
            { label: "Home", sitePath: "/" },
            { label: "Welcome", page: doc, prominent: true },
          ],
        },
        new Map([[doc, "/"]]),
      );

      await published({
        site,
        nav: { body: menu.body, paths: menu.referencedPagePaths },
      });
      await published({ site, page: { doc, slug: "welcome" } });
      await published({ site, page: { slug: "home" } });

      const read = await db.query(
        "select navigation->'items' as items from public.read_public_site($1)",
        [host],
      );

      expect(read.rows).toEqual([
        {
          items: [
            { label: "Home", href: "/", openInNewTab: false },
            {
              label: "Welcome",
              href: "/welcome",
              openInNewTab: false,
              prominent: true,
            },
          ],
        },
      ]);
    });

    it("strips page IDs, follows moves, hides empty groups and restores the original menu when the page comes back", async () => {
      const site = await newSite("menu identity");
      const host = `identity-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site }));
      await published({ site, page: { slug: "home" } });
      const page = { doc: randomUUID(), slug: "letters" };
      await published({ site, page });
      const body = grouped("/letters");

      const source = {
        ...body,
        items: [
          {
            label: "Updates",
            items: [{ label: "Letters", href: "/letters", pageId: page.doc }],
          },
        ],
      };

      const other = await newSite("other website");
      await published({ site: other, page: { slug: "letters" } });
      const wrong = await publish({ site: other, nav: { body: source } });
      expect(wrong.result.hint).toBe("navigation_page_moved");

      const menu = await published({ site, nav: { body: source } });

      const read = async () =>
        (
          await db.query<{ footer: JsonBodyObject }>(
            "select navigation->'footer' as footer from public.read_public_site($1)",
            [host],
          )
        ).rows;

      await expect(read()).resolves.toEqual([{ footer: body }]);
      await published({ site, page, reach: "link_only" });
      const missing = [{ footer: { ...body, items: [] } }];
      await expect(read()).resolves.toEqual(missing);
      const moved = { ...page, slug: "news" };
      const current = await published({ site, page: moved });
      await expect(read()).resolves.toEqual([{ footer: grouped("/news") }]);

      const down = await runAs(dev, WITHDRAW_SQL, [
        id.TA,
        site,
        page.doc,
        "Taking it down",
        current.pageReleaseId,
      ]);

      expect(down.ok, down.message).toBe(true);
      await expect(read()).resolves.toEqual(missing);
      await published({ site, page: moved });
      await expect(read()).resolves.toEqual([{ footer: grouped("/news") }]);
      expect(
        (
          await db.query("select body from public.site_releases where id=$1", [
            menu.navReleaseId,
          ])
        ).rows,
      ).toEqual([{ body: source }]);
    });

    it("leads to the page on the visitor's own domain once the typed domain has left the website", async () => {
      const site = await newSite("menu domain");
      const host = `stays-${randomUUID()}.example.test`;
      const former = `leaves-${randomUUID()}.example.test`;

      for (const name of [host, former]) {
        await db.query(claimSql({ host: name, tenant: id.TA, site }));
      }

      const page = { doc: randomUUID(), slug: "letters" };
      await published({ site, page: { slug: "home" } });
      await published({ site, page });
      const href = `https://${former}/letters?from=menu#latest`;

      await published({
        site,
        nav: {
          body: {
            ...grouped(href),
            items: [
              {
                label: "Updates",
                items: [{ label: "Letters", href, pageId: page.doc }],
              },
            ],
          },
        },
      });

      const footer = async () =>
        (
          await db.query<{ footer: JsonBodyObject }>(
            "select navigation->'footer' as footer from public.read_public_site($1)",
            [host],
          )
        ).rows;

      await expect(footer()).resolves.toEqual([{ footer: grouped(href) }]);
      await db.query("delete from public.site_domains where host = $1", [
        former,
      ]);
      await expect(footer()).resolves.toEqual([
        { footer: grouped("/letters?from=menu#latest") },
      ]);
    });

    it("refuses a paired menu under the intent's Shared by link default and leaves both Listed heads intact", async () => {
      const site = await newSite("paired reach");
      const page = { doc: randomUUID(), slug: "letters" };

      const nav = {
        doc: randomUUID(),
        body: navBody([{ label: "Letters", href: "/letters" }]),
      };

      const live = await published({ site, page, nav });

      const setDefault = async (reach: "listed" | "link_only") => {
        const change = await runAs(
          admin,
          "select public.set_publication_reach_default($1, $2, 'Menu reach test')",
          [id.TA, reach],
        );

        expect(change.ok, change.message).toBe(true);
      };

      await setDefault("link_only");
      const pending = await request({ site, page, nav, reach: null });
      expect(resOf(pending.outcome).resolved_reach).toBe("link_only");
      await setDefault("listed");
      const outcome = await runAs("service", FULFIL_SQL, fulfilParams(pending));

      expect(outcome).toMatchObject({
        ok: false,
        code: "22023",
        hint: "navigation_page_link_only",
      });
      await expect(headOf(page.doc)).resolves.toMatchObject({
        release_id: live.pageReleaseId,
      });
      await expect(headOf(nav.doc)).resolves.toMatchObject({
        release_id: live.navReleaseId,
      });
    });

    it("allows a Listed menu destination whose language-shaped prefix also gives a shorter safety reference", async () => {
      const site = await newSite("menu paths");
      await published({ site, page: { slug: "in-asia" } });
      await published({ site, page: { slug: "letters" }, reach: "link_only" });
      const listed = { label: "Letters from Asia", href: "/in-asia/letters" };
      const paths = ["/in-asia/letters", "/letters"];
      const doc = randomUUID();

      await published({
        site,
        page: { slug: "in-asia/letters" },
        nav: { doc, paths, body: navBody([listed]) },
      });

      const both = await publish({
        site,
        nav: {
          doc,
          paths,
          body: navBody([listed, { label: "Letters", href: "/letters" }]),
        },
      });

      expect(both.result.hint).toBe("navigation_page_link_only");
    });

    it("allows another Site's Listed address when this Site shares the same path by link", async () => {
      const site = await newSite("menu source");
      const other = await newSite("menu destination");
      const host = `other-${randomUUID().slice(0, 8)}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site: other }));
      await published({ site, page: { slug: "letters" }, reach: "link_only" });
      await published({ site: other, page: { slug: "letters" } });

      const body = navBody([
        { label: "Letters", href: `https://${host}/letters` },
      ]);

      const live = await published({
        site,
        nav: { paths: ["/letters"], body },
      });

      const menu = await db.query(
        "select body from public.site_releases where tenant_id = $1 and id = $2",
        [id.TA, live.navReleaseId],
      );

      expect(menu.rows).toEqual([{ body }]);
    });

    it.each(["another website", "a longer path"])(
      "a restriction leaves links to %s live when the worker moves",
      async (target) => {
        const site = await newSite("worker");
        const host = `source-${randomUUID()}.example.test`;
        await db.query(claimSql({ host, tenant: id.TA, site }));
        await published({ site, page: { slug: "home" } });
        const { party, worker } = await newWorker({ name: "River Meadow" });
        const doc = randomUUID();

        const publishWorker = (slug: string) =>
          published({
            site,
            page: {
              doc,
              slug,
              kind: "missionary",
              missionary: worker,
              body: pageBody(slug, {
                family: "missionary",
                missionaryId: worker,
              }),
            },
          });

        await publishWorker("letters");
        const other = target === "another website";
        const destination = other ? await newSite("letters") : site;
        const domain = other ? `other-${randomUUID()}.test` : host;
        const slug = other ? "letters" : "in-asia/letters";
        const href = other ? `https://${domain}/letters` : "/in-asia/letters";

        if (other) {
          await db.query(
            claimSql({ host: domain, tenant: id.TA, site: destination }),
          );
          await published({ site: destination, page: { slug: "home" } });
        } else {
          await published({ site, page: { slug: "in-asia" } });
        }

        const letters = await published({ site: destination, page: { slug } });

        const visit = await published({
          site,
          reach: "link_only",
          page: {
            slug: "visit",
            body: pageBody("visit", { blocks: [cta(href)] }),
          },
        });

        const body = navBody([{ label: "Letters", href }]);
        const menu = await published({ site, nav: { body } });

        const footer = await published({
          site,
          nav: { body: grouped("/letters") },
        });

        await publishWorker("letters-moved");

        const navigation = async () =>
          (
            await db.query<{ navigation: unknown }>(
              "select navigation from public.read_public_site($1)",
              [host],
            )
          ).rows;

        await expect(navigation()).resolves.toEqual([
          { navigation: { ...body, footer: grouped("/letters-moved") } },
        ]);

        const preview = await runAs(
          admin,
          "select jsonb_object_agg(doc_id, basis) as res from public.preview_worker_restriction($1, 'restricted', $2, false)",
          [party, FIELD_ALIAS],
        );

        await restrict(party);

        const withdrawn = await runAs(
          admin,
          "select jsonb_object_agg(doc_id, basis) as res from public.worker_withdrawn_pages($1)",
          [party],
        );

        for (const result of [preview, withdrawn]) {
          expect(result.ok, result.message).toBe(true);
          expect(resOf(result)).toEqual({
            [doc]: "worker",
            [readText(footer.navDoc)]: "worker",
          });
        }

        const checkLive = async () => {
          await expect(statusOf(doc)).resolves.toBe("withdrawn");
          await expect(statusOf(footer.navDoc)).resolves.toBe("withdrawn");
          await expect(statusOf(menu.navDoc)).resolves.toBe("live");
          await expect(statusOf(visit.pageDoc)).resolves.toBe("live");
          await expect(statusOf(letters.pageDoc)).resolves.toBe("live");

          const pages = await db.query(
            `select v.release_id as visit, d.release_id as letters
               from public.admit_public_request_v2($1, '/visit') v
              cross join public.admit_public_request_v2($2, $3) d`,
            [host, domain, `/${slug}`],
          );

          expect(pages.rows).toEqual([
            { visit: visit.pageReleaseId, letters: letters.pageReleaseId },
          ]);
        };

        await checkLive();

        const lifted = await runAs(
          admin,
          "select public.lift_worker_restriction($1, $2, 'standard', true, 'Returned home')",
          [id.TA, party],
        );

        expect(lifted.ok, lifted.message).toBe(true);
        await checkLive();
        await expect(navigation()).resolves.toEqual([{ navigation: body }]);
      },
    );

    it("rechecks menu destinations after the Site lock, leaving a separately published menu in place", async () => {
      const site = await newSite("menu reach race");
      const host = `reach-${randomUUID().slice(0, 8)}.example.test`;
      await db.query(claimSql({ host, tenant: id.TA, site }));
      await published({ site, page: { slug: "home" } });
      const page = { doc: randomUUID(), slug: "letters" };

      const nav = {
        doc: randomUUID(),
        body: navBody([{ label: "Letters", href: "/letters" }]),
      };

      await published({ site, page, nav });
      const narrow = await request({ site, page, reach: "link_only" });

      const menu = await request({
        site,
        nav: {
          doc: nav.doc,
          body: navBody([
            { label: "New", href: `https://${host}/letters?new#top` },
          ]),
        },
      });

      expect(narrow.outcome.ok, narrow.outcome.message).toBe(true);
      expect(menu.outcome.ok, menu.outcome.message).toBe(true);

      await race([sessA, sessB], async () => {
        await begin(sessA, "service");
        const held = await attempt(sessA, FULFIL_SQL, fulfilParams(narrow));
        expect(held.ok, held.message).toBe(true);
        await begin(sessB, "service");
        const pid = await pidOf(sessB);
        const waiting = tracked(attempt(sessB, FULFIL_SQL, fulfilParams(menu)));
        await expect(blockedOrDone(pid, waiting.isDone)).resolves.toBe(
          "blocked",
        );
        await sessA.query("commit");
        const result = await finish(sessB, await waiting.promise);
        await sessB.query("begin; set local role anon");

        const read = await sessB.query(
          "select s.navigation, p.listed from public.read_public_site($1) s cross join public.admit_public_request($1, '/letters') p",
          [host],
        );

        expect(read.rows).toEqual([
          { navigation: { ...nav.body, items: [] }, listed: false },
        ]);
        expect(result.hint).toBe("navigation_page_link_only");
      });

      await published({
        site,
        page: {
          slug: "news",
          body: pageBody("news", { blocks: [cta("/letters")] }),
        },
        nav: {
          doc: nav.doc,
          body: navBody([
            { label: "Partner", href: "https://partner.example/letters" },
          ]),
        },
      });
    });

    it.each(["lock timeout", "intent expiry"])(
      "item 7: a first publish that waits on a Party leaves no live head after %s",
      async (reason) => {
        const site = await newSite("item 7");
        const slug = `i7-${randomUUID().slice(0, 8)}`;
        const req = await request({ site, page: { slug } });
        expect(req.outcome.ok, req.outcome.message).toBe(true);

        const holdOf = async () => {
          const out = await runAs(
            dev,
            "select public.web_studio_publish_hold($1, 'page', $2) as hold",
            [id.TA, req.pageDoc],
          );

          expect(out.ok, out.message).toBe(true);

          return out.row?.hold;
        };

        await race([sessC, sessA], async () => {
          await sessC.query("begin");
          await sessC.query(
            `select p.id from public.parties as p
            where p.tenant_id = $1
              and p.id in (select m.party_id from public.missionaries as m where m.tenant_id = $1 and m.party_id is not null)
            order by p.id limit 1 for update`,
            [id.TA],
          );

          await (reason === "intent expiry"
            ? sessA.query(`begin;
            alter function tenant_guard.fulfil_site_publish(uuid,uuid,uuid,uuid,text,jsonb,uuid[],uuid[],uuid[],uuid,timestamptz,jsonb,text,uuid[],uuid[],text[],text[],timestamptz)
              set lock_timeout = '60s';
            set local role service_role`)
            : begin(sessA, "service"));

          const pidA = await pidOf(sessA);
          await db.query(
            "update public.publish_intents set expires_at = pg_catalog.clock_timestamp() + interval '3 seconds' where id = $1",
            [req.intentId],
          );
          const fulfil = tracked(attempt(sessA, FULFIL_SQL, fulfilParams(req)));
          await expect(blockedOrDone(pidA, fulfil.isDone)).resolves.toBe(
            "blocked",
          );

          if (reason === "lock timeout") {
            await fulfil.promise;
          } else {
            const deadline = Date.now() + 60_000;

            while ((await holdOf()) !== "clear" && Date.now() < deadline) {
              await sleep(250);
            }
          }

          const hold = await holdOf();
          expect(reason === "lock timeout" || hold === "clear").toBe(true);
          await sessC.query("commit");
          const outcome = await finish(sessA, await fulfil.promise);
          expect(outcome.ok, "the waiting publish must be refused").toBe(false);
          expect(outcome).toMatchObject(
            reason === "lock timeout"
              ? { code: "55P03" }
              : { hint: "intent_expired" },
          );
        });
        await expect(statusOf(req.pageDoc)).resolves.toBeUndefined();
      },
      90_000,
    );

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
            readColumn(
              (
                await db.query(
                  "select count(*)::int as n from public.audit_logs where tenant_id = $1 and action = 'site_release.withdrawn' and details->>'doc_id' = $2",
                  [id.TA, doc],
                )
              ).rows[0],
              "n",
            ),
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
        await expect(auditCount()).resolves.toBe(0);

        const current = await runAs(dev, withdrawSql, [
          id.TA,
          site,
          doc,
          "Taking down the current version",
          second.pageReleaseId,
        ]);

        expect(current.ok, current.message).toBe(true);
        await expect(statusOf(doc)).resolves.toBe("withdrawn");
        await expect(auditCount()).resolves.toBe(1);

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
        await expect(statusOf(doc)).resolves.toBe("live");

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

          if (path.startsWith("/in-asia/")) {
            await published({ site, page: { slug: "in-asia" } });
          }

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

          if (path === "/in-asia/jl" && order === "page first") {
            await insertRelease(
              db,
              { user: id.UST, assignment: id.mST },
              {
                site,
                tenant: id.TA,
                path,
                kind: "page",
                reach: "link_only",
                subject: { kind: "missionary", worker: juno.worker },
                body: pageBody(slug, {
                  family: "missionary",
                  missionaryId: juno.worker,
                  title: "Harbor Light",
                }),
              },
            );
          } else {
            const firstRes =
              order === "menu first" ? await menu() : await page();

            if (!firstRes.result.ok) {
              throw new Error(firstRes.result.message);
            }
          }

          const secondRes =
            order === "menu first" ? await page() : await menu();

          expect(
            secondRes.result.ok,
            "the second publish must be refused",
          ).toBe(false);
          expect(secondRes.result.hint).toBe("worker_listed_restricted");
        },
      );

      it("reads every case of the shared link table as TypeScript does (D-18, AL-2680 4e part 2: /give as one segment and /donate became Page paths once the redirects that owned them went, so their cases name those paths; /give/monthly reads none)", async () => {
        for (const c of CORE_LINK_CASES) {
          const res = await db.query<{
            worker_ids: string[];
            fund_ids: string[];
            page_paths: string[];
            unreadable_links: string[];
          }>(
            "select worker_ids::text[] as worker_ids, fund_ids::text[] as fund_ids, page_paths, unreadable_links from private.extract_core_links_from_body($1, jsonb_build_object('href', $2::text))",
            [id.TA, c.href],
          );

          const row = readRequiredRow(res.rows[0]);
          expect(
            {
              href: c.href,
              pagePaths: row.page_paths,
              workerIds: row.worker_ids,
              fundIds: row.fund_ids,
              unreadableLinks: row.unreadable_links,
            },
            c.href,
          ).toEqual({
            href: c.href,
            pagePaths: c.pagePaths,
            workerIds: c.workerIds,
            fundIds: c.fundIds,
            unreadableLinks: c.unreadable ? [c.href] : [],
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

          await race([sessA, sessB], async () => {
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
          });
          const firstDoc = first.pageDoc ?? first.navDoc;
          const secondDoc = second.pageDoc ?? second.navDoc;
          await expect(statusOf(firstDoc)).resolves.toBe("live");
          await expect(statusOf(secondDoc)).resolves.toBeUndefined();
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

      const oldMenu = await published({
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
      await expect(statusOf(pair.pageDoc)).resolves.toBe("live");
      const newMenuRelease = resOf(pair.result).navigation_release_id;
      expect(newMenuRelease).toBeTruthy();
      expect(newMenuRelease).not.toBe(oldMenu.navReleaseId);
      const menuHead = await headOf(menuDoc);
      expect(menuHead?.status).toBe("live");
      expect(menuHead?.release_id).toBe(newMenuRelease);

      const liveMenu = (
        await db.query<{ body: { items: { href: string }[] } }>(
          "select body from public.site_releases where tenant_id = $1 and id = $2",
          [id.TA, menuHead?.release_id],
        )
      ).rows[0];

      expect(liveMenu?.body.items.map((item) => item.href)).toEqual(["/about"]);

      const keepsLink = await publish({
        site,
        reach: "link_only",
        page: {
          doc: readText(pair.pageDoc),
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

    describe("fix round items 1 and 8: a link to the organization's own site reads alike in both readers, or is refused", () => {
      const unreadableLinks = (worker: string) => [
        `https://asymmetric.al:/workers/${worker}`,
        `https://asymmetric%2eal/workers/${worker}`,
        `https://asymmetric。al/workers/${worker}`,
        `https://user@asymmetric.al/workers/${worker}`,
        `https://asymmetric.al:65536/workers/${worker}`,
      ];

      const readableLinks = (worker: string) => [
        `https://ASYMMETRIC.AL/workers/${worker}`,
        `https:\\\\asymmetric.al\\workers\\${worker}`,
        `ht\ttps://asymmetric.al/workers/${worker}`,
        `https://asym\nmetric.al/workers/${worker}`,
        `https://asymmetric.al:443/workers/${worker}`,
        `/workers//../${worker}`,
        `https://asymmetric.al/workers//../${worker}`,
        `/workers/%20/../${worker}`,
        `/workers/${worker}%09`,
      ];

      it("refuses a page or a menu that carries a link the database cannot read, at the request and at the fulfil, naming the link", async () => {
        const site = await newSite("fix 1 unreadable");
        const worker = await newWorker({ name: `${word()} ${word()}` });

        for (const href of unreadableLinks(worker.worker)) {
          const slug = `f1u-${randomUUID().slice(0, 8)}`;
          const carrying = pageBody(slug, { blocks: [cta(href)] });

          const pageReq = await request({
            site,
            page: { slug, body: carrying },
          });

          expect(pageReq.outcome.ok, href).toBe(false);
          expect(pageReq.outcome.code, href).toBe("22023");
          expect(pageReq.outcome.hint, href).toBe("link_unreadable");
          expect(pageReq.outcome.message, href).toContain(href);

          const menuReq = await request({
            site,
            nav: { body: navBody([{ label: "Visit", href }]) },
          });

          expect(menuReq.outcome.ok, href).toBe(false);
          expect(menuReq.outcome.hint, href).toBe("link_unreadable");
          expect(menuReq.outcome.message, href).toContain(href);

          const clean = await request({ site, page: { slug } });
          expect(clean.outcome.ok, clean.outcome.message).toBe(true);

          const fulfilled = await runAs(
            "service",
            FULFIL_SQL,
            fulfilParams({
              ...clean,
              input: { ...clean.input, page: { slug, body: carrying } },
            }),
          );

          expect(fulfilled.ok, href).toBe(false);
          expect(fulfilled.hint, href).toBe("link_unreadable");
          expect(fulfilled.message, href).toContain(href);
          await expect(statusOf(clean.pageDoc)).resolves.toBeUndefined();

          const cleanMenu = await request({
            site,
            nav: { body: navBody([{ label: "Visit", href: "/about" }]) },
          });

          expect(cleanMenu.outcome.ok, cleanMenu.outcome.message).toBe(true);

          const menuFulfilled = await runAs(
            "service",
            FULFIL_SQL,
            fulfilParams({
              ...cleanMenu,
              input: {
                ...cleanMenu.input,
                nav: { body: navBody([{ label: "Visit", href }]) },
              },
            }),
          );

          expect(menuFulfilled.ok, href).toBe(false);
          expect(menuFulfilled.hint, href).toBe("link_unreadable");
          expect(menuFulfilled.message, href).toContain(href);
          await expect(statusOf(cleanMenu.navDoc)).resolves.toBeUndefined();
        }
      });

      it("withdraws a listed page and a menu that link to a worker in any form a browser reads, empty segments before .. included, once the worker is restricted", async () => {
        const site = await newSite("fix 1 readable");
        const worker = await newWorker({ name: `${word()} ${word()}` });
        const docs: [string, string][] = [];

        for (const href of readableLinks(worker.worker)) {
          const slug = `f1r-${randomUUID().slice(0, 8)}`;

          const page = await published({
            site,
            reach: "listed",
            page: { slug, body: pageBody(slug, { blocks: [cta(href)] }) },
          });

          const menu = await published({
            site: await newSite("fix 1 readable menu"),
            nav: { body: navBody([{ label: "Visit", href }]) },
          });

          docs.push(
            [`page ${href}`, readText(page.pageDoc)],
            [`menu ${href}`, readText(menu.navDoc)],
          );
        }

        await restrict(worker.party);

        for (const [label, doc] of docs) {
          await expect(statusOf(doc), JSON.stringify(label)).resolves.toBe(
            "withdrawn",
          );
        }
      });

      it("withdraws, as a head that cannot be judged, a live head whose released body carries a link the database cannot read, at the next list change", async () => {
        const site = await newSite("fix 1 legacy");
        const worker = await newWorker({ name: `${word()} ${word()}` });
        const slug = `f1l-${randomUUID().slice(0, 8)}`;

        const page = await published({
          site,
          page: { slug, body: pageBody(slug, { blocks: [cta("/about")] }) },
        });

        await db.query("begin");

        try {
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.site_releases set body = jsonb_set(body, '{blocks,0,buttonHref}', to_jsonb($3::text)) where tenant_id = $1 and id = $2",
            [
              id.TA,
              page.pageReleaseId,
              `https://asymmetric.al:/workers/${worker.worker}`,
            ],
          );
          await db.query("commit");
        } catch (error) {
          await db.query("rollback");
          throw error;
        }

        await expect(statusOf(page.pageDoc)).resolves.toBe("live");
        await restrict(worker.party);
        const head = await headOf(page.pageDoc);
        expect(head?.status).toBe("withdrawn");
        expect(head?.withdrawal_cause).toBe("manual");
      });
    });

    describe("fix round item 2: a worker created restricted while a publish is in flight", () => {
      const creating = (name: string, level: "restricted" | "high_risk") => [
        id.TA,
        name,
        name,
        level,
        FIELD_ALIAS,
        id.TA,
        "New field worker",
      ];

      it.each([
        ["restricted", "link_only"],
        ["high_risk", "listed"],
      ] as const)(
        "the publish commits first: the creation of a %s worker waits for it and withdraws the %s page that names the worker",
        async (level, reach) => {
          const site = await newSite(`fix 2 publish first ${level}`);
          const name = `${word()} ${word()}`;
          const slug = `f2a-${randomUUID().slice(0, 8)}`;

          const req = await request({
            site,
            reach,
            page: {
              slug,
              body: pageBody(slug, { summary: `Letters from ${name}` }),
            },
          });

          expect(req.outcome.ok, req.outcome.message).toBe(true);

          await race([sessA, sessB], async () => {
            await begin(sessA, "service");

            const fulfilled = await attempt(
              sessA,
              FULFIL_SQL,
              fulfilParams(req),
            );

            expect(fulfilled.ok, fulfilled.message).toBe(true);
            await begin(sessB, admin);
            const pidB = await pidOf(sessB);

            const created = tracked(
              attempt(sessB, CREATE_WORKER_SQL, creating(name, level)),
            );

            expect(["blocked", "done"]).toContain(
              await blockedOrDone(pidB, created.isDone),
            );
            await sessA.query("commit");
            const outcome = await finish(sessB, await created.promise);
            expect(outcome.ok, outcome.message).toBe(true);
          });

          const head = await headOf(req.pageDoc);
          expect(head?.status).toBe("withdrawn");
          expect(head?.withdrawal_cause).toBe("worker_restriction");
        },
      );

      it("the creation commits first: the publish waits for it and is refused, naming the field only", async () => {
        const site = await newSite("fix 2 create first");
        const first = word();
        const name = `${first} ${word()}`;
        const slug = `f2b-${randomUUID().slice(0, 8)}`;

        const req = await request({
          site,
          page: {
            slug,
            body: pageBody(slug, { summary: `Letters from ${name}` }),
          },
        });

        expect(req.outcome.ok, req.outcome.message).toBe(true);

        await race([sessB, sessA], async () => {
          await begin(sessB, admin);

          const created = await attempt(
            sessB,
            CREATE_WORKER_SQL,
            creating(name, "restricted"),
          );

          expect(created.ok, created.message).toBe(true);
          await begin(sessA, "service");
          const pidA = await pidOf(sessA);
          const fulfil = tracked(attempt(sessA, FULFIL_SQL, fulfilParams(req)));
          expect(["blocked", "done"]).toContain(
            await blockedOrDone(pidA, fulfil.isDone),
          );
          await sessB.query("commit");
          const outcome = await finish(sessA, await fulfil.promise);
          expect(outcome.ok, "the publish must be refused").toBe(false);
          expect(outcome.code).toBe("42501");
          expect(outcome.message).toMatch(/page summary/);
          expect(outcome.message.toLowerCase()).not.toContain(
            first.toLowerCase(),
          );
        });
        await expect(statusOf(req.pageDoc)).resolves.toBeUndefined();
      });
    });

    describe("fix round item 3: a login linked to a restricted worker while its profile name changes", () => {
      const setUp = async (label: string) => {
        const site = await newSite(label);

        const worker = await newWorker({
          name: `${word()} ${word()}`,
          level: "restricted",
        });

        const login = await newLogin();
        const first = word();
        const last = word();
        const slug = `f3-${randomUUID().slice(0, 8)}`;

        const page = await published({
          site,
          page: {
            slug,
            body: pageBody(slug, { summary: `Letters from ${first} ${last}` }),
          },
        });

        const rename = [login.user, first, last, `${first} ${last}`];

        return { worker, login, page, rename };
      };

      const expectWithdrawn = async (doc: string) => {
        const head = await headOf(doc);
        expect(head?.status).toBe("withdrawn");
        expect(head?.withdrawal_cause).toBe("worker_restriction");
      };

      it("the rename commits first: the invitation's acceptance waits for it, reads the new name and withdraws the page", async () => {
        const { worker, login, page, rename } = await setUp("fix 3 rename");
        const link = await invite(worker.party, login.email);
        await race([sessB, sessA], async () => {
          await sessB.query("begin");
          await sessB.query(RENAME_SQL, rename);
          await beginAsLogin(sessA, login.user);
          const pidA = await pidOf(sessA);

          const accept = tracked(
            attempt(sessA, ACCEPT_SQL, [link.selector, link.verifier]),
          );

          expect(["blocked", "done"]).toContain(
            await blockedOrDone(pidA, accept.isDone),
          );
          await sessB.query("commit");
          const accepted = await finish(sessA, await accept.promise);
          expect(accepted.ok, accepted.message).toBe(true);
        });
        await expectWithdrawn(readText(page.pageDoc));
      });

      it("the acceptance commits first: the rename waits for it, finds the new link and withdraws the page", async () => {
        const { worker, login, page, rename } = await setUp("fix 3 link");
        const link = await invite(worker.party, login.email);
        await race([sessA, sessB], async () => {
          await beginAsLogin(sessA, login.user);

          const accepted = await attempt(sessA, ACCEPT_SQL, [
            link.selector,
            link.verifier,
          ]);

          expect(accepted.ok, accepted.message).toBe(true);
          await sessB.query("begin");
          const pidB = await pidOf(sessB);
          const renaming = tracked(sessB.query(RENAME_SQL, rename));
          expect(["blocked", "done"]).toContain(
            await blockedOrDone(pidB, renaming.isDone),
          );
          await sessA.query("commit");
          await renaming.promise;
          await sessB.query("commit");
        });
        await expectWithdrawn(readText(page.pageDoc));
      });

      it("the rename commits first: a claim of the worker's Party waits for it, reads the new name and withdraws the page", async () => {
        const { worker, login, page, rename } = await setUp("fix 3 claim");
        const donor = randomUUID();
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $2, $3, 'Claimable', $4)",
          [donor, id.TA, worker.party, login.email],
        );
        await db.query(
          "update private.donor_email_provenance set email_source = 'staff' where tenant_id = $1 and donor_id = $2",
          [id.TA, donor],
        );
        const token = randomBytes(32).toString("base64url");
        await db.query(
          `insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at, donor_email_at_issue, donor_email_revision_at_issue)
           values ($1, $2, $3, $4, $5, now() + interval '1 hour', $3, (select p.email_revision from private.donor_email_provenance p where p.tenant_id = $1 and p.donor_id = $2))`,
          [
            id.TA,
            donor,
            login.email,
            login.user,
            createHash("sha256").update(token, "utf-8").digest(),
          ],
        );
        await race([sessB, sessA], async () => {
          await sessB.query("begin");
          await sessB.query(RENAME_SQL, rename);
          await beginAsLogin(sessA, login.user);
          const pidA = await pidOf(sessA);
          const redeem = tracked(attempt(sessA, REDEEM_SQL, [id.TA, token]));
          expect(["blocked", "done"]).toContain(
            await blockedOrDone(pidA, redeem.isDone),
          );
          await sessB.query("commit");
          const redeemed = await finish(sessA, await redeem.promise);
          expect(redeemed.ok, redeemed.message).toBe(true);
          expect(resOf(redeemed).status).not.toBe("refused");
        });
        await expectWithdrawn(readText(page.pageDoc));
      });
    });

    describe("fix round item 4: a name written with percent escapes in a link address", () => {
      const escaped = (a: string, b: string, c: string, d: string) => {
        const lower = (value: string) => value.toLowerCase();

        return [
          {
            label: "a button to a search",
            field: /link address/,
            page: [cta(`/search?q=${a}%20${b}`)],
          },
          {
            label: "a rich-text link to a file",
            field: /link address/,
            page: [richText([linkTo(`https://files.example/${a}%20${b}.pdf`)])],
          },
          {
            label: "a menu item with a lower-case escape",
            field: /navigation links/,
            menu: `/${lower(a)}%2d${lower(b)}`,
          },
          {
            label: "a menu item with an upper-case escape",
            field: /navigation links/,
            menu: `/${lower(a)}%2D${lower(b)}`,
          },
          {
            label: "a button to a name written in UTF-8 escapes",
            field: /link address/,
            page: [cta(`/people/${encodeURIComponent(`${c} ${d}`)}`)],
          },
          {
            label: "a card that links to a file",
            field: /link address/,
            page: [cardTo(`https://files.example/${a}%20${b}.pdf`)],
          },
          {
            label: "a card that links to a name written in UTF-8 escapes",
            field: /link address/,
            page: [cardTo(`/people/${encodeURIComponent(`${c} ${d}`)}`)],
          },
        ];
      };

      const publishCase = async (
        site: string,
        item: ReturnType<typeof escaped>[number],
      ) => {
        if (item.menu !== undefined) {
          return await publish({
            site: await newSite("fix 4 menu"),
            nav: { body: navBody([{ label: "Visit", href: item.menu }]) },
          });
        }

        const slug = `f4-${randomUUID().slice(0, 8)}`;

        return await publish({
          site,
          page: { slug, body: pageBody(slug, { blocks: item.page }) },
        });
      };

      it("refuses each at publish naming the field only, decodes once, and raises nothing for an invalid escape", async () => {
        const site = await newSite("fix 4 refused");
        const [a, b] = [word(), word()];
        const [c, d] = [`${word()}é`, `${word()}ía`];
        await newWorker({ name: `${a} ${b}`, level: "restricted" });
        await newWorker({ name: `${c} ${d}`, level: "restricted" });

        for (const item of escaped(a, b, c, d)) {
          const res = await publishCase(site, item);
          expect(res.result.ok, item.label).toBe(false);
          expect(res.result.code, item.label).toBe("42501");
          expect(res.result.message, item.label).toMatch(item.field);
          expect(res.result.message.toLowerCase(), item.label).not.toContain(
            a.toLowerCase(),
          );
        }

        for (const item of [
          {
            label: "an escape written twice",
            page: [cta(`/search?q=${a}%2520${b}`)],
          },
          { label: "a lone lead byte", page: [cta(`/search?q=${a}%C3`)] },
          {
            label: "a card with one of the two words",
            page: [cardTo(`/search?q=${a}%20books`)],
          },
          { label: "an escape of no hex", menu: `/${a.toLowerCase()}%zz` },
          {
            label: "a lead byte with no continuation",
            page: [cta(`/people/${a}%C3%28${b}`)],
          },
        ]) {
          const res = await publishCase(site, { field: /./, ...item });
          expect(res.result.ok, `${item.label}: ${res.result.message}`).toBe(
            true,
          );
        }
      });

      it("withdraws each, published while the workers are standard, once they are restricted", async () => {
        const site = await newSite("fix 4 withdrawn");
        const [a, b] = [word(), word()];
        const [c, d] = [`${word()}é`, `${word()}ía`];
        const first = await newWorker({ name: `${a} ${b}` });
        const second = await newWorker({ name: `${c} ${d}` });
        const docs: [string, string][] = [];

        for (const item of escaped(a, b, c, d)) {
          const res = await publishCase(site, item);
          expect(res.result.ok, `${item.label}: ${res.result.message}`).toBe(
            true,
          );
          docs.push([item.label, readText(res.pageDoc ?? res.navDoc)]);
        }

        await restrict(first.party);
        await restrict(second.party);

        for (const [label, doc] of docs) {
          await expect(statusOf(doc), label).resolves.toBe("withdrawn");
        }
      });
    });

    it("fix round item 7: a gift on a Site does not wait for a publish held open on it, while a second publish on that Site still waits for the first", async () => {
      const site = await newSite("fix 7");
      const host = `gift-${randomUUID().slice(0, 8)}.give.example.test`;
      await db.query(
        `insert into public.site_domains (host, tenant_id, site_id, surfaces, expected_project, control_proved_at, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
         values ($1, $2, $3, array['website'], 'donor', now(), now(), now(), now(), now(), now())`,
        [host, id.TA, site],
      );
      const firstSlug = `f7a-${randomUUID().slice(0, 8)}`;
      const secondSlug = `f7b-${randomUUID().slice(0, 8)}`;
      const firstReq = await request({ site, page: { slug: firstSlug } });
      const secondReq = await request({ site, page: { slug: secondSlug } });
      expect(firstReq.outcome.ok, firstReq.outcome.message).toBe(true);
      expect(secondReq.outcome.ok, secondReq.outcome.message).toBe(true);

      await race([sessA, sessC, sessB], async () => {
        await begin(sessA, "service");
        const held = await attempt(sessA, FULFIL_SQL, fulfilParams(firstReq));
        expect(held.ok, held.message).toBe(true);

        await sessC.query("begin; set local role service_role;");
        await sessC.query(
          "select pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        const pidC = await pidOf(sessC);

        const gift = tracked(
          attempt(sessC, GIFT_SQL, [
            host,
            "website",
            null,
            "[]",
            0,
            "card",
            false,
            null,
            null,
            null,
            null,
          ]),
        );

        await expect(blockedOrDone(pidC, gift.isDone)).resolves.toBe("done");
        const gifted = await gift.promise;
        await sessC.query("rollback");
        expect(gifted.message).toMatch(/client_key_invalid/);

        await begin(sessB, "service");
        const pidB = await pidOf(sessB);

        const second = tracked(
          attempt(sessB, FULFIL_SQL, fulfilParams(secondReq)),
        );

        await expect(blockedOrDone(pidB, second.isDone)).resolves.toBe(
          "blocked",
        );
        await sessA.query("commit");
        const secondOutcome = await finish(sessB, await second.promise);
        expect(secondOutcome.ok, secondOutcome.message).toBe(true);
      });
      await expect(statusOf(firstReq.pageDoc)).resolves.toBe("live");
      await expect(statusOf(secondReq.pageDoc)).resolves.toBe("live");
    });

    it("fix round item 10: a list change that judged a head before a manual withdrawal of it committed leaves that withdrawal as it is", async () => {
      const site = await newSite("fix 10");
      const name = `${word()} ${word()}`;
      const worker = await newWorker({ name });
      const doc = randomUUID();
      const slug = `f10-${randomUUID().slice(0, 8)}`;

      const page = await published({
        site,
        page: {
          doc,
          slug,
          body: pageBody(slug, { summary: `Letters from ${name}` }),
        },
      });

      let manualRevision = 0;

      await race([sessA, sessB], async () => {
        await begin(sessA, dev);

        const withdrawn = await attempt(sessA, WITHDRAW_SQL, [
          id.TA,
          site,
          doc,
          "Taking it down",
          page.pageReleaseId,
        ]);

        expect(withdrawn.ok, withdrawn.message).toBe(true);
        manualRevision = Number(
          readColumn(
            (
              await sessA.query(
                "select head_revision from public.site_release_heads where tenant_id = $1 and doc_id = $2",
                [id.TA, doc],
              )
            ).rows[0],
            "head_revision",
          ),
        );

        await sessB.query("begin");
        const pidB = await pidOf(sessB);

        const restriction = tracked(
          sessB.query(
            "update public.parties set security_level = 'restricted', public_alias = coalesce(public_alias, $3) where tenant_id = $1 and id = $2",
            [id.TA, worker.party, FIELD_ALIAS],
          ),
        );

        await expect(blockedOrDone(pidB, restriction.isDone)).resolves.toBe(
          "blocked",
        );
        await sessA.query("commit");
        await restriction.promise;
        await sessB.query("commit");
      });

      const head = await headOf(doc);
      expect(head?.status).toBe("withdrawn");
      expect(head?.withdrawal_cause).toBe("manual");
      expect(Number(head?.head_revision)).toBe(manualRevision);
    });
  },
);
