import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  who,
} from "./harness";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { claimSql } from "../issue-2676/site-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("pictures on one website", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = fixtureIds();
  const run = keepAs(db, id);
  const publisher = who(id, "UST", "mST", "TA");
  const editor = who(id, "U_finance", "m_finance", "TA");
  const site = randomUUID();
  const other = randomUUID();
  const host = (website: string) => `pictures.${website}.example.org`;

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await db.query(fixtureSql(id));

    for (const website of [site, other]) {
      await db.query(
        "insert into public.sites(id,tenant_id,name,status) values($1,$2,$3,'active')",
        [website, id.TA, website],
      );
      await db.query(
        claimSql({ host: host(website), tenant: id.TA, site: website }),
      );
    }
  }, 60_000);

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  async function picture(purpose: "care-thread" | null = null) {
    const asset = randomUUID();
    await db.query(
      `insert into public.media_assets
      (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,created_by,care_purpose)
      values ($1::uuid,$2,'ready',10,'image/webp','image/webp',repeat('a',64),'cms/'||$1::text,10,10,10,$3,$4)`,
      [asset, id.TA, id.UST, purpose],
    );

    return asset;
  }

  const read = (asset: string, website: string = site) =>
    run(
      "authenticated",
      editor,
      `select public.read_cms_picture_uses('${id.TA}','${website}',array['${asset}']::uuid[])->0 as result`,
    );

  const record = (
    asset: string,
    revision: number,
    {
      website = site,
      source = "own",
      safety = "no",
      day = null,
      action = "confirm",
      actor = publisher,
      reason = null,
    }: {
      website?: string;
      source?: string | null;
      safety?: string | null;
      day?: string | null;
      action?: string;
      actor?: typeof editor;
      reason?: string | null;
    } = {},
  ) =>
    run(
      "authenticated",
      actor,
      `select public.record_cms_picture_use('${id.TA}','${website}','${asset}',${revision},${lit(source)},${lit(day)},${lit(safety)},${lit(action)},${lit(reason)}) as result`,
    );

  it("keeps a contributor’s answers private to one website until a publisher confirms, and fences concurrent replies", async () => {
    const asset = await picture();
    await expect(read(asset)).resolves.toMatchObject({
      rows: [
        {
          result: { revision: 0, state: "needs_review", reason: "unanswered" },
        },
      ],
    });
    await expect(record(asset, 0, { actor: editor })).resolves.toMatchObject({
      code: "42501",
    });
    await expect(
      record(asset, 0, { actor: editor, action: "save" }),
    ).resolves.toMatchObject({
      rows: [{ result: { revision: 1, reason: "confirmation" } }],
    });
    await expect(record(asset, 0)).resolves.toMatchObject({ code: "40001" });
    await expect(record(asset, 1)).resolves.toMatchObject({
      rows: [
        { result: { revision: 2, state: "allowed", reason: "confirmed" } },
      ],
    });
    await expect(record(asset, 1)).resolves.toMatchObject({
      rows: [{ result: { revision: 2, state: "allowed" } }],
    });
    await expect(read(asset, other)).resolves.toMatchObject({
      rows: [{ result: { revision: 0, reason: "unanswered" } }],
    });
    await expect(read(asset, randomUUID())).resolves.toMatchObject({
      rows: [{ result: null }],
    });
    await expect(read(randomUUID())).resolves.toMatchObject({
      rows: [{ result: null }],
    });
  });

  it("never opens the evidence table to application roles", async () => {
    const grants = await db.query(`select rolname, evidence from pg_roles
        cross join unnest(array['private.cms_media_site_uses','private.cms_media_release_answers']) as evidence
        where rolname in ('anon','authenticated','service_role','cms_runtime','tenant_guard')
         and (has_any_column_privilege(rolname,evidence,'SELECT,INSERT,UPDATE,REFERENCES')
           or has_table_privilege(rolname,evidence,'DELETE,TRUNCATE,TRIGGER'))`);

    expect(grants.rows).toEqual([]);
  });

  async function request(
    asset: string,
    website: string = site,
    doc: string = randomUUID(),
    menu: string | null = null,
  ) {
    const version = randomUUID();
    const slug = `story-${doc}`;
    const updated = menu ? "2026-01-01T00:00:00Z" : null;

    const body = JSON.stringify({
      title: "Story",
      blocks: [
        { blockType: "media-feature", mediaId: asset, mediaAlt: "A tree" },
      ],
    });

    const answer = await run(
      "authenticated",
      publisher,
      `select public.request_site_publish(
        '${id.TA}','${website}','${doc}','${version}','${slug}','standard',null,null,'{}','{}',
        ${lit(menu)},${lit(updated)},'listed','en',p_page_body=>${lit(body)}) as r`,
    );

    expect(answer.code, answer.message).toBeNull();
    const intent = readText(readColumn(answer.rows[0], "r", "intent_id"));

    return {
      doc,
      intent,
      fulfil: (media = [asset]) =>
        run(
          "service_role",
          {},
          `select public.fulfil_site_publish(
      '${intent}','${doc}','${version}','${slug}',${lit(body)},'{${media.join(",")}}','{}','{}',
      ${lit(menu)},${lit(updated)},${menu ? `'{"items":[]}'` : "null"},repeat('a',64)) as r`,
        ),
    };
  }

  const admitted = async (asset: string, website: string = site) => {
    const result = await run(
      "anon",
      {},
      `select tenant_id from public.admit_public_media('${host(website)}','${asset}')`,
    );

    expect(result.code, result.message).toBeNull();

    return result.rows.length;
  };

  const withdraw = (asset: string, revision: number, actor = publisher) =>
    record(asset, revision, {
      actor,
      action: "withdraw",
      source: null,
      safety: null,
      reason: "rights",
    });

  it("keeps both heads unchanged on refusal, denies the next request and needs a new publication after withdrawal", async () => {
    const asset = await picture();
    const menu = randomUUID();
    const first = await request(asset, site, randomUUID(), menu);
    await expect(first.fulfil()).resolves.toMatchObject({
      code: "42501",
      message: "unanswered",
    });
    await expect(record(asset, 0)).resolves.toMatchObject({ code: null });
    await expect(first.fulfil()).resolves.toMatchObject({ code: null });
    await expect(admitted(asset)).resolves.toBe(1);
    const second = await request(asset, other);
    await expect(second.fulfil()).resolves.toMatchObject({
      code: "42501",
      message: "unanswered",
    });
    await record(asset, 0, { website: other });
    await expect(second.fulfil()).resolves.toMatchObject({ code: null });
    const retry = await request(asset, site, first.doc, menu);
    await expect(withdraw(asset, 1)).resolves.toMatchObject({
      rows: [{ result: { reason: "withdrawn", state: "blocked" } }],
    });
    await expect(retry.fulfil()).resolves.toMatchObject({
      code: "42501",
      message: "withdrawn",
    });

    const heads = await db.query(
      "select r.intent_id from public.site_release_heads h join public.site_releases r on r.id=h.release_id where h.doc_id=any($1::uuid[])",
      [[menu, first.doc]],
    );

    expect(heads.rows).toEqual([
      { intent_id: first.intent },
      { intent_id: first.intent },
    ]);
    await expect(admitted(asset)).resolves.toBe(0);
    await expect(admitted(asset, other)).resolves.toBe(1);
    await record(asset, 2);
    await expect(admitted(asset)).resolves.toBe(0);
    await expect(retry.fulfil()).resolves.toMatchObject({ code: null });
    await expect(admitted(asset)).resolves.toBe(1);
    await record(asset, 3, { safety: "yes" });
    await expect(admitted(asset)).resolves.toBe(0);
    await expect((await request(asset)).fulfil()).resolves.toMatchObject({
      code: "42501",
      message: "consent",
    });
  });

  it("only tells authorized staff when a withdrawal concerns safety", async () => {
    const asset = await picture();
    await expect(record(asset, 0)).resolves.toMatchObject({
      rows: [{ result: { safetyWithdrawal: false } }],
    });
    await expect((await request(asset)).fulfil()).resolves.toMatchObject({
      code: null,
    });
    await expect(
      record(asset, 1, {
        action: "withdraw",
        safety: null,
        source: null,
        reason: "safety",
      }),
    ).resolves.toMatchObject({
      rows: [{ result: { reason: "withdrawn", safetyWithdrawal: true } }],
    });
    await expect(read(asset)).resolves.toMatchObject({
      rows: [{ result: { reason: "withdrawn", safetyWithdrawal: true } }],
    });
    await expect(admitted(asset)).resolves.toBe(0);
    await expect(
      run(
        "anon",
        {},
        `select public.read_cms_picture_uses('${id.TA}','${site}',array['${asset}']::uuid[])`,
      ),
    ).resolves.toMatchObject({ code: "42501" });
  });

  it("keeps the safety warning on one website until a publisher confirms that nobody needs protection", async () => {
    const asset = await picture();
    await record(asset, 0, {
      action: "withdraw",
      safety: null,
      source: null,
      reason: "safety",
    });

    const later = [
      { answer: { actor: editor, action: "save" }, reason: "confirmation" },
      { answer: { safety: "unsure" }, reason: "safety" },
      {
        answer: {
          action: "withdraw",
          safety: null,
          source: null,
          reason: "rights",
        },
        reason: "withdrawn",
      },
    ];

    for (const [index, { answer, reason }] of later.entries()) {
      await expect(record(asset, index + 1, answer)).resolves.toMatchObject({
        rows: [{ result: { reason, safetyWithdrawal: true } }],
      });
    }

    await expect(read(asset, other)).resolves.toMatchObject({
      rows: [{ result: { safetyWithdrawal: false } }],
    });
    await expect(record(asset, 4)).resolves.toMatchObject({
      rows: [{ result: { reason: "confirmed", safetyWithdrawal: false } }],
    });
    await expect(
      record(asset, 5, { actor: editor, action: "save", source: "given" }),
    ).resolves.toMatchObject({
      rows: [{ result: { reason: "confirmation", safetyWithdrawal: false } }],
    });
  });

  it("keeps a confirmation when an editor saves the same answers and refuses an editor's withdrawal", async () => {
    const asset = await picture();
    await expect(record(asset, 0)).resolves.toMatchObject({ code: null });
    await expect((await request(asset)).fulfil()).resolves.toMatchObject({
      code: null,
    });
    await expect(withdraw(asset, 1, editor)).resolves.toMatchObject({
      code: "42501",
    });
    await expect(
      record(asset, 1, { action: "save", actor: editor }),
    ).resolves.toMatchObject({
      rows: [{ result: { revision: 1, state: "allowed" } }],
    });
    await expect(admitted(asset)).resolves.toBe(1);
    await expect(
      record(asset, 0, { actor: editor, action: "save" }),
    ).resolves.toMatchObject({ code: "40001" });
  });

  it("keeps a picture reserved for care out of website permissions", async () => {
    const asset = await picture("care-thread");
    await expect(read(asset)).resolves.toMatchObject({
      rows: [{ result: null }],
    });
    await expect(record(asset, 0)).resolves.toMatchObject({ code: "42501" });
  });

  it("keeps the original release evidence through another confirmation and a new future end date", async () => {
    const asset = await picture();
    await expect(record(asset, 0)).resolves.toMatchObject({ code: null });
    await expect((await request(asset)).fulfil()).resolves.toMatchObject({
      code: null,
    });
    await expect(record(asset, 1)).resolves.toMatchObject({
      rows: [{ result: { revision: 2, state: "allowed" } }],
    });
    await expect(admitted(asset)).resolves.toBe(1);
    await expect(
      record(asset, 2, { day: "9999-12-31" }),
    ).resolves.toMatchObject({
      rows: [{ result: { revision: 3, state: "allowed" } }],
    });
    await expect(admitted(asset)).resolves.toBe(1);

    const evidence = await db.query(
      "select revision from private.cms_media_release_answers where tenant_id=$1 and site_id=$2 and asset_id=$3",
      [id.TA, site, asset],
    );

    expect(evidence.rows).toEqual([{ revision: 1 }]);
  });

  it.each([
    { source: "unsure", safety: "no", action: "confirm" },
    { source: "own", safety: "unsure", action: "save" },
    { source: "own", safety: "yes", action: "confirm" },
    { source: "given", safety: "no", action: "save" },
  ])(
    "needs republication after changing permission to $source / $safety / $action",
    async (answer) => {
      const asset = await picture();
      await expect(record(asset, 0)).resolves.toMatchObject({ code: null });
      const page = await request(asset);
      await expect(page.fulfil()).resolves.toMatchObject({ code: null });
      await expect(record(asset, 1, answer)).resolves.toMatchObject({
        code: null,
      });
      await expect(admitted(asset)).resolves.toBe(0);
      await expect(record(asset, 2)).resolves.toMatchObject({
        rows: [{ result: { state: "allowed" } }],
      });
      await expect(admitted(asset)).resolves.toBe(0);
      await expect(
        (await request(asset, site, page.doc)).fulfil(),
      ).resolves.toMatchObject({ code: null });
      await expect(admitted(asset)).resolves.toBe(1);
    },
  );

  async function legacyPicture() {
    const asset = await picture();
    const legacy = await request(asset);
    const result = await legacy.fulfil([]);

    const release = readText(
      readColumn(result.rows[0], "r", "page_release_id"),
    );

    await db.query(
      "insert into public.media_uses(tenant_id,asset_id,release_id,created_by) values($1,$2,$3,$4)",
      [id.TA, asset, release, id.UST],
    );

    return { asset, legacy };
  }

  it.each([true, false])(
    "continues a pre-existing use on its first confirmation, with earlier contributor answers %s",
    async (answered) => {
      const { asset } = await legacyPicture();
      await expect(admitted(asset)).resolves.toBe(1);

      const earlier = answered
        ? await record(asset, 0, { actor: editor, action: "save" })
        : await read(asset);

      expect(earlier.rows).toMatchObject([
        { result: { reason: answered ? "confirmation" : "unanswered" } },
      ]);
      await expect(admitted(asset)).resolves.toBe(answered ? 0 : 1);
      await expect(record(asset, answered ? 1 : 0)).resolves.toMatchObject({
        code: null,
      });
      await expect(admitted(asset)).resolves.toBe(1);
      await expect(withdraw(asset, answered ? 2 : 1)).resolves.toMatchObject({
        code: null,
      });
      await expect(record(asset, answered ? 3 : 2)).resolves.toMatchObject({
        code: null,
      });
      await expect(admitted(asset)).resolves.toBe(0);
    },
  );

  it.each([
    { order: "uncertain, then corrected", answers: [{ source: "unsure" }, {}] },
    {
      order: "in order, then uncertain, then corrected",
      answers: [{}, { source: "unsure" }, {}],
    },
  ])(
    "needs republication of a pre-existing use when the answers before its first confirmation were $order",
    async ({ answers }) => {
      const { asset, legacy } = await legacyPicture();

      for (const [revision, answer] of answers.entries()) {
        await expect(
          record(asset, revision, {
            ...answer,
            actor: editor,
            action: "save",
          }),
        ).resolves.toMatchObject({ code: null });
      }

      await expect(record(asset, answers.length)).resolves.toMatchObject({
        rows: [{ result: { state: "allowed" } }],
      });
      await expect(admitted(asset)).resolves.toBe(0);
      await expect(
        (await request(asset, site, legacy.doc)).fulfil(),
      ).resolves.toMatchObject({ code: null });
      await expect(admitted(asset)).resolves.toBe(1);
    },
  );

  it("keeps an old public picture with no evidence, never uses that exception for another release", async () => {
    const { asset, legacy } = await legacyPicture();
    await expect(admitted(asset)).resolves.toBe(1);
    await expect(
      (await request(asset, site, legacy.doc)).fulfil(),
    ).resolves.toMatchObject({ code: "42501", message: "unanswered" });
    await expect(admitted(asset)).resolves.toBe(1);
    await record(asset, 0, { safety: "unsure" });
    await expect(admitted(asset)).resolves.toBe(0);
    await expect(record(asset, 1)).resolves.toMatchObject({ code: null });
    await expect(admitted(asset)).resolves.toBe(0);
  });

  it.each([
    ["own", "no", "confirmed"],
    ["licensed", "no", "confirmed"],
    ["given", "no", "confirmed"],
    ["unsure", "no", "source"],
    ["own", "yes", "consent"],
    ["licensed", "yes", "consent"],
    ["given", "yes", "consent"],
    ["unsure", "yes", "consent"],
    ["own", "unsure", "safety"],
    ["licensed", "unsure", "safety"],
    ["given", "unsure", "safety"],
    ["unsure", "unsure", "safety"],
  ])(
    "weighs %s rights and %s safety for an editor and a publisher",
    async (source, safety, reason) => {
      const asset = await picture();
      await expect(
        record(asset, 0, { actor: editor, action: "save", source, safety }),
      ).resolves.toMatchObject({
        rows: [
          {
            result: {
              reason: reason === "confirmed" ? "confirmation" : reason,
            },
          },
        ],
      });
      await expect(record(asset, 1, { source, safety })).resolves.toMatchObject(
        { rows: [{ result: { reason } }] },
      );
    },
  );

  it("admits the whole last UTC day, then refuses the next visitor and a waiting publish at midnight", async () => {
    const asset = await picture();

    const day = readText(
      readColumn(
        (
          await db.query(
            "select (clock_timestamp() at time zone 'UTC')::date::text as day",
          )
        ).rows[0],
        "day",
      ),
    );

    await expect(record(asset, 0, { day })).resolves.toMatchObject({
      rows: [{ result: { state: "allowed", lastDay: day } }],
    });
    await expect((await request(asset)).fulfil()).resolves.toMatchObject({
      code: null,
    });
    await expect(admitted(asset)).resolves.toBe(1);
    const next = await request(asset);
    const extended = await picture();
    await expect(record(extended, 0, { day })).resolves.toMatchObject({
      code: null,
    });
    await expect((await request(extended)).fulfil()).resolves.toMatchObject({
      code: null,
    });
    await expect(
      record(extended, 1, { day: "9999-12-31" }),
    ).resolves.toMatchObject({ code: null });
    await db.query("savepoint midnight");

    try {
      await db.query(`do $$ begin execute replace(pg_get_functiondef('private.cms_picture_decision(uuid,uuid,text,uuid)'::regprocedure),
        'clock_timestamp()', '(clock_timestamp()+interval ''1 day'')'); end $$`);
      await expect(next.fulfil()).resolves.toMatchObject({
        code: "42501",
        message: "expired",
      });
      await expect(admitted(asset)).resolves.toBe(0);
      await expect(read(asset)).resolves.toMatchObject({
        rows: [{ result: { state: "blocked", reason: "expired" } }],
      });
      await expect(
        record(asset, 1, { day: "9999-12-31" }),
      ).resolves.toMatchObject({
        rows: [{ result: { state: "allowed" } }],
      });
      await expect(admitted(asset)).resolves.toBe(0);
      await expect(admitted(extended)).resolves.toBe(1);
      await expect(next.fulfil()).resolves.toMatchObject({ code: null });
      await expect(admitted(asset)).resolves.toBe(1);
    } finally {
      await db.query("rollback to savepoint midnight");
    }
  });

  it("does not expose another organization’s answers or accept a confirmation for its picture", async () => {
    const asset = await picture();
    await record(asset, 0);
    const outsider = who(id, "UBS", "mBS", "TB");
    await expect(
      run(
        "authenticated",
        outsider,
        `select public.read_cms_picture_uses('${id.TB}','${site}',array['${asset}']::uuid[]) as result`,
      ),
    ).resolves.toMatchObject({ rows: [{ result: [] }] });
    await expect(record(asset, 1, { actor: outsider })).resolves.toMatchObject({
      code: "42501",
    });
    await db.query(
      "update public.media_assets set status='contained' where id=$1",
      [asset],
    );
    await expect(read(asset)).resolves.toMatchObject({
      rows: [{ result: { state: "blocked", reason: "not_ready" } }],
    });
  });
});
