import { confirmPicture } from "./picture-fixture";
import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  lit,
  pgError,
  who,
} from "./harness";
import type { Ids, Who } from "./harness";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { fixtureSessionId } from "../shared/provider-session";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const VERSION_SAVED_AT = "2026-12-01T10:00:00.123Z";
const VERSION_RESAVED_AT = "2026-12-01T10:00:00.124Z";
const MENU_SAVED_AT = "2026-12-01T09:00:00.456Z";
const MENU_RESAVED_AT = "2026-12-01T09:00:00.457Z";

type Pair = {
  page_doc_id: string;
  page_version_id: string;
  page_version_updated_at?: string | null;
  navigation_doc_id: string;
  navigation_updated_at: string;
};

const PAIR_TYPES = {
  page_doc_id: "uuid",
  page_version_id: "uuid",
  page_version_updated_at: "timestamptz",
  navigation_doc_id: "uuid",
  navigation_updated_at: "timestamptz",
} as const;

const PAIR_FIELDS = [
  "page_doc_id",
  "page_version_id",
  "page_version_updated_at",
  "navigation_doc_id",
  "navigation_updated_at",
] as const;

const pairArguments = (pair: Pair) =>
  PAIR_FIELDS.flatMap((field) => {
    const value = pair[field];

    return value === undefined
      ? []
      : [`p_${field} => ${lit(value)}::${PAIR_TYPES[field]}`];
  });

const call = (name: string, args: string[]) =>
  `select ${name}(${args.join(", ")}) as res`;

describe.skipIf(!ADMIN_URL)(
  "AL-2671: the publish intent's exact pair and each care image guard, taken alone (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let id: Ids;
    let site: string;
    let publisher: Who;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      id = fixtureIds();
      site = randomUUID();
      publisher = who(id, "UST", "mST", "TA");
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'Guard Site', false, 'active')`,
        [site, id.TA],
      );
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    const attempt = async (role: string, sql: string, person?: Who) => {
      await db.query("savepoint attempt");

      try {
        const sessionId = person
          ? await fixtureSessionId(db, role, id[person.sub])
          : undefined;

        await db.query(
          `select set_config('role', $1, true),
                  set_config('app.current_tenant_id', '', true),
                  set_config('request.jwt.claims', $2, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $3, true)`,
          [
            role,
            person
              ? JSON.stringify({
                  session_id: sessionId,
                  sub: id[person.sub],
                  role,
                })
              : "",
            person ? JSON.stringify(person.headers) : "",
          ],
        );
        const result = await db.query(sql);
        await db.query("reset role");
        await db.query("release savepoint attempt");

        return {
          ok: true,
          code: null,
          hint: null,
          message: "",
          res: readColumn(result.rows[0], "res"),
        };
      } catch (error) {
        await db.query("rollback to savepoint attempt");
        const refusal = pgError(error);

        return {
          ok: false,
          code: refusal.code ?? null,
          hint: refusal.hint ?? null,
          message: refusal.message ?? String(error),
          res: null,
        };
      }
    };

    const newPair = (): Pair => ({
      page_doc_id: randomUUID(),
      page_version_id: randomUUID(),
      navigation_doc_id: randomUUID(),
      navigation_updated_at: MENU_SAVED_AT,
    });

    const requestIntent = async (pair: Pair) => {
      const opened = await attempt(
        "authenticated",
        call("public.request_site_publish", [
          `p_tenant_id => ${lit(id.TA)}::uuid`,
          `p_site_id => ${lit(site)}::uuid`,
          ...pairArguments(pair),
          "p_page_slug => 'guarded'",
          "p_subject_kind => 'standard'",
          "p_ministry_assignment_id => null::uuid",
          "p_fund_id => null::uuid",
          "p_referenced_worker_ids => '{}'::uuid[]",
          "p_referenced_fund_ids => '{}'::uuid[]",
          "p_reach => 'listed'",
          "p_locale => 'en'",
        ]),
        publisher,
      );

      expect(opened.ok, opened.message).toBe(true);

      return readText(readColumn(opened.res, "intent_id"));
    };

    const fulfil = (
      intentId: string,
      pair: Pair,
      options: { title?: string; media?: string[] } = {},
    ) => {
      const title = options.title ?? "Guarded";

      return attempt(
        "service_role",
        call("tenant_guard.fulfil_site_publish", [
          `p_tenant_id => ${lit(id.TA)}::uuid`,
          `p_intent_id => ${lit(intentId)}::uuid`,
          ...pairArguments(pair),
          "p_page_slug => 'guarded'",
          `p_page_body => ${lit(JSON.stringify({ title, blocks: [] }))}::jsonb`,
          `p_page_media_asset_ids => ${lit(`{${(options.media ?? []).join(",")}}`)}::uuid[]`,
          "p_page_referenced_worker_ids => '{}'::uuid[]",
          "p_page_referenced_fund_ids => '{}'::uuid[]",
          `p_navigation_body => ${lit(JSON.stringify({ label: title, items: [] }))}::jsonb`,
          `p_content_digest => ${lit(sha256(title))}`,
        ]),
      );
    };

    const publicState = async () => ({
      heads: (
        await db.query(
          `select doc_kind, doc_id, release_id, status, path, head_revision
             from public.site_release_heads
            where tenant_id = $1
            order by doc_kind`,
          [id.TA],
        )
      ).rows,
      releases: (
        await db.query(
          `select id, intent_id, doc_kind, doc_version_id
             from public.site_releases
            where tenant_id = $1
            order by id`,
          [id.TA],
        )
      ).rows,
    });

    const intentStatus = async (intentId: string) =>
      readText(
        readColumn(
          (
            await db.query(
              "select status from public.publish_intents where id = $1",
              [intentId],
            )
          ).rows[0],
          "status",
        ),
      );

    const publishFirst = async (pair: Pair) => {
      const published = await fulfil(await requestIntent(pair), pair, {
        title: "First",
      });

      expect(published.ok, published.message).toBe(true);
      const state = await publicState();
      expect(state.heads).toHaveLength(2);
      expect(state.releases).toHaveLength(2);

      return state;
    };

    const expectPairRefusal = async (
      intentId: string,
      wrong: Pair,
      before: Awaited<ReturnType<typeof publicState>>,
    ) => {
      const refused = await fulfil(intentId, wrong);

      expect({
        ok: refused.ok,
        code: refused.code,
        hint: refused.hint,
      }).toEqual({ ok: false, code: "22023", hint: "intent_pair_mismatch" });
      await expect(publicState()).resolves.toEqual(before);
      await expect(intentStatus(intentId)).resolves.toBe("pending");
    };

    it.each([
      ["page_doc_id", (): string => randomUUID()],
      ["page_version_id", (): string => randomUUID()],
      ["navigation_doc_id", (): string => randomUUID()],
      ["navigation_updated_at", (): string => MENU_RESAVED_AT],
    ] as const)(
      "refuses to fulfil when %s is not the one the intent named, and leaves the public page and menu alone",
      async (field, other) => {
        const pair = newPair();
        const before = await publishFirst(pair);
        const next = { ...pair, page_version_id: randomUUID() };
        const intentId = await requestIntent(next);

        await expectPairRefusal(
          intentId,
          { ...next, [field]: other() },
          before,
        );

        const exact = await fulfil(intentId, next);
        expect(exact.ok, exact.message).toBe(true);
      },
    );

    it.each([
      [
        "another save of the same version",
        VERSION_SAVED_AT,
        VERSION_RESAVED_AT,
      ],
      ["no save time", VERSION_SAVED_AT, undefined],
      ["a save time the intent never named", undefined, VERSION_SAVED_AT],
    ])(
      "refuses to fulfil when page_version_updated_at is %s",
      async (_case, requested, fulfilled) => {
        const pair = newPair();
        const before = await publishFirst(pair);
        const next = { ...pair, page_version_updated_at: requested };
        const intentId = await requestIntent(next);

        await expectPairRefusal(
          intentId,
          { ...next, page_version_updated_at: fulfilled },
          before,
        );

        const exact = await fulfil(intentId, next);
        expect(exact.ok, exact.message).toBe(true);
      },
    );

    it("records the exact save of the published version on the release, and compares it as an instant", async () => {
      const pair = { ...newPair(), page_version_updated_at: VERSION_SAVED_AT };
      const intentId = await requestIntent(pair);

      const published = await fulfil(intentId, {
        ...pair,
        page_version_updated_at: "2026-12-01T17:00:00.123+07:00",
      });

      expect(published.ok, published.message).toBe(true);

      const stored = await db.query(
        `select r.doc_kind, r.doc_version_id, r.doc_updated_at,
                i.page_version_updated_at
           from public.site_releases as r
           join public.publish_intents as i on i.id = r.intent_id
          where r.intent_id = $1
          order by r.doc_kind`,
        [intentId],
      );

      expect(stored.rows).toEqual([
        {
          doc_kind: "navigation",
          doc_version_id: null,
          doc_updated_at: new Date(MENU_SAVED_AT),
          page_version_updated_at: new Date(VERSION_SAVED_AT),
        },
        {
          doc_kind: "page",
          doc_version_id: pair.page_version_id,
          doc_updated_at: new Date(VERSION_SAVED_AT),
          page_version_updated_at: new Date(VERSION_SAVED_AT),
        },
      ]);
    });

    it("lets the release that is still running open and fulfil an intent without a save time", async () => {
      const pair = newPair();
      const intentId = await requestIntent(pair);
      const published = await fulfil(intentId, pair);

      expect(published.ok, published.message).toBe(true);

      const stored = await db.query(
        `select r.doc_version_id, r.doc_updated_at, i.page_version_updated_at
           from public.site_releases as r
           join public.publish_intents as i on i.id = r.intent_id
          where r.intent_id = $1 and r.doc_kind = 'page'`,
        [intentId],
      );

      expect(stored.rows).toEqual([
        {
          doc_version_id: pair.page_version_id,
          doc_updated_at: null,
          page_version_updated_at: null,
        },
      ]);
    });

    it("refuses an intent that names a save time without a page version", async () => {
      const refused = await attempt(
        "authenticated",
        call("public.request_site_publish", [
          `p_tenant_id => ${lit(id.TA)}::uuid`,
          `p_site_id => ${lit(site)}::uuid`,
          "p_page_doc_id => null::uuid",
          "p_page_version_id => null::uuid",
          `p_page_version_updated_at => ${lit(VERSION_SAVED_AT)}::timestamptz`,
          "p_page_slug => null",
          "p_subject_kind => null",
          "p_ministry_assignment_id => null::uuid",
          "p_fund_id => null::uuid",
          "p_referenced_worker_ids => '{}'::uuid[]",
          "p_referenced_fund_ids => '{}'::uuid[]",
          `p_navigation_doc_id => ${lit(randomUUID())}::uuid`,
          `p_navigation_updated_at => ${lit(MENU_SAVED_AT)}::timestamptz`,
          "p_reach => null",
          "p_locale => 'en'",
        ]),
        publisher,
      );

      expect({ ok: refused.ok, code: refused.code }).toEqual({
        ok: false,
        code: "22023",
      });
    });

    const newAsset = async (
      carePurpose: "care-thread" | null,
      owner: { ministry: string; user: string } | null = null,
    ) => {
      const asset = randomUUID();
      await db.query(
        `insert into public.media_assets (
           id, tenant_id, created_by, care_purpose, status, declared_byte_size,
           declared_mime_type, mime_type, content_hash, master_key, byte_size,
           width, height
         ) values (
           $1, $2, $3, $4, 'ready', 128, 'image/png', 'image/png', $5, $6, 128, 1, 1
         )`,
        [
          asset,
          id.TA,
          owner?.user ?? id.UST,
          carePurpose,
          sha256(asset),
          `guard/${asset}`,
        ],
      );

      if (owner) {
        await db.query(
          `insert into public.ministry_media_uploads
             (tenant_id, asset_id, ministry_assignment_id, created_by)
           values ($1, $2, $3, $4)`,
          [id.TA, asset, owner.ministry, owner.user],
        );
      }

      if (!owner && !carePurpose) {
        const confirmed = await attempt(
          "authenticated",
          confirmPicture(id.TA, site, asset),
          publisher,
        );

        expect(confirmed.ok, confirmed.message).toBe(true);
      }

      return asset;
    };

    const publishImage = async (asset: string) => {
      const pair = newPair();

      return await fulfil(await requestIntent(pair), pair, { media: [asset] });
    };

    const removeImage = (asset: string) =>
      attempt(
        "authenticated",
        call("public.delete_media_asset", [
          `p_tenant_id => ${lit(id.TA)}::uuid`,
          `p_asset_id => ${lit(asset)}::uuid`,
        ]),
        publisher,
      );

    const containImage = (asset: string) =>
      attempt(
        "authenticated",
        call("public.contain_media_asset", [
          `p_tenant_id => ${lit(id.TA)}::uuid`,
          `p_asset_id => ${lit(asset)}::uuid`,
          "p_reason => 'Guard check'",
        ]),
        publisher,
      );

    const finalizeOwnImage = (asset: string) =>
      attempt(
        "authenticated",
        call("public.admit_own_media_finalize", [
          `p_tenant_id => ${lit(id.TA)}::uuid`,
          `p_asset_id => ${lit(asset)}::uuid`,
        ]),
        who(id, "UM", "mM", "TA"),
      );

    const submitOwnPhoto = (asset: string) =>
      attempt(
        "authenticated",
        call("public.submit_profile_revision", [
          `p_tenant_id => ${lit(id.TA)}::uuid`,
          "p_story => 'Story'",
          "p_tagline => null",
          "p_display_name => null",
          `p_photo_asset_id => ${lit(asset)}::uuid`,
        ]),
        who(id, "UM", "mM", "TA"),
      );

    const policyOnCommands = `select polpermissive as permissive,
              polcmd::text as command,
              polroles::regrole[]::text[] as roles,
              pg_get_expr(polqual, polrelid) as readable_when
         from pg_policy
        where polrelid = 'public.media_assets'::regclass
          and polname = 'care_excluded_from_cms_commands'`;

    it("keeps the care image policy on every command that runs as tenant_guard", async () => {
      expect((await db.query(policyOnCommands)).rows).toEqual([
        {
          permissive: false,
          command: "r",
          roles: ["tenant_guard"],
          readable_when: "(care_purpose IS NULL)",
        },
      ]);
      expect(
        (
          await db.query(
            `select c.relrowsecurity as enabled,
                    c.relforcerowsecurity as forced,
                    r.rolbypassrls or r.rolsuper as bypasses
               from pg_class as c
               cross join pg_roles as r
              where c.oid = 'public.media_assets'::regclass
                and r.rolname = 'tenant_guard'`,
          )
        ).rows,
      ).toEqual([{ enabled: true, forced: true, bypasses: false }]);
    });

    it.each([
      ["publish", "library", publishImage, "42501"],
      ["delete", "library", removeImage, "P0002"],
      ["contain", "library", containImage, "P0002"],
      ["finalize", "ministry", finalizeOwnImage, "42501"],
      ["choose as a profile photo", "ministry", submitOwnPhoto, "22023"],
    ] as const)(
      "refuses to %s a care image from the %s while accepting an ordinary one",
      async (_command, shelf, run, code) => {
        const owner =
          shelf === "ministry" ? { ministry: id.mA, user: id.UM } : null;

        const refused = await run(await newAsset("care-thread", owner));

        expect({ ok: refused.ok, code: refused.code }).toEqual({
          ok: false,
          code,
        });

        const accepted = await run(await newAsset(null, owner));
        expect(accepted.ok, accepted.message).toBe(true);
      },
    );

    it.each([
      ["publish", publishImage, "42501"],
      ["delete", removeImage, "P0002"],
      ["contain", containImage, "P0002"],
    ] as const)(
      "still refuses to %s a care image when the care image policy is gone",
      async (_command, run, code) => {
        await db.query("set local lock_timeout = '10s'");
        await db.query(
          "drop policy care_excluded_from_cms_commands on public.media_assets",
        );
        const care = await newAsset("care-thread");

        const seen = await attempt(
          "tenant_guard",
          `with entered as materialized (
             select set_config('app.current_tenant_id', ${lit(id.TA)}, true)
           )
           select (
             select count(*)::int from public.media_assets where id = ${lit(care)}::uuid
           ) as res from entered`,
        );

        expect(seen.res, seen.message).toBe(1);

        const refused = await run(care);

        expect({ ok: refused.ok, code: refused.code }).toEqual({
          ok: false,
          code,
        });
        expect(
          (
            await db.query(
              "select 1 from public.media_uses where asset_id = $1",
              [care],
            )
          ).rowCount,
        ).toBe(0);

        const accepted = await run(await newAsset(null));
        expect(accepted.ok, accepted.message).toBe(true);
      },
    );
  },
);
