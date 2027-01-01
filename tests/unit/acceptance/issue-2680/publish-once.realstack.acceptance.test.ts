import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  afterEach,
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
  keepAs,
  lit,
  who,
} from "./harness";
import { confirmPicture } from "./picture-fixture";
import { readColumn, readRow, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("Web Studio confirmations", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = fixtureIds();
  const run = keepAs(db, id);
  const author = who(id, "UST", "mST", "TA");
  const colleague = who(id, "U_development", "m_development", "TA");
  const anotherOrg = who(id, "UBS", "mBS", "TB");
  const site = randomUUID();
  const otherSite = randomUUID();
  const page = randomUUID();
  const version = randomUUID();
  const menu = randomUUID();
  const media = randomUUID();
  const key = randomUUID();
  const saved = "2026-12-01T00:00:00.000Z";

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await db.query(fixtureSql(id));
    await db.query(
      "insert into public.sites (id, tenant_id, name, status) values ($1,$2,'First','active'), ($3,$4,'Second','active')",
      [site, id.TA, otherSite, id.TB],
    );
    await db.query(
      `insert into public.media_assets
        (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
         content_hash, master_key, byte_size, width, height, created_by)
       values ($1::uuid,$2,'ready',1000,'image/webp','image/webp',
          encode(sha256(convert_to($1::text,'UTF8')),'hex'),'cms/' || $1::text,1000,10,10,$3)`,
      [media, id.TA, id.UST],
    );

    const confirmation = await run(
      "authenticated",
      author,
      confirmPicture(id.TA, site, media),
    );

    if (confirmation.code !== null) {
      throw new Error(confirmation.message);
    }
  });

  beforeEach(async () => {
    await db.query("savepoint scenario");
  });
  afterEach(async () => {
    await db.query("rollback to scenario");
  });

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  const open = (
    options: {
      actor?: typeof author;
      requestKey?: string;
      fingerprint?: string;
      pageId?: string;
      menuId?: string;
    } = {},
  ) => {
    const actor = options.actor ?? author;
    const other = actor === anotherOrg;

    return run(
      "authenticated",
      actor,
      `select public.request_site_publish(
      ${lit(other ? id.TB : id.TA)}, ${lit(other ? otherSite : site)}, ${lit(page)}, ${lit(version)}, 'news',
      'standard', null, null, '{}','{}', ${lit(menu)}, ${lit(saved)}, 'listed', 'en',
      p_page_version_updated_at => ${lit(saved)},
      p_request_key => ${lit(options.requestKey ?? key)},
      p_request_fingerprint => ${lit(options.fingerprint ?? "a".repeat(64))},
      p_expected_page_release_id => ${lit(options.pageId ?? null)},
      p_expected_navigation_release_id => ${lit(options.menuId ?? null)}) as receipt`,
    );
  };

  const result = (
    actor = author,
    requestKey: string = key,
    withdrawal = false,
  ) =>
    run(
      "authenticated",
      actor,
      `select public.read_site_publish_result(
       ${lit(id.TA)}, ${lit(site)}, ${lit(requestKey)}, p_withdrawal => ${withdrawal}) as receipt`,
    );

  async function receipt(query: ReturnType<typeof open>) {
    const answer = await query;
    expect(answer.code, answer.message).toBeNull();

    return readColumn(answer.rows[0], "receipt");
  }

  const field = (row: unknown, name: string) => readText(readColumn(row, name));

  const fulfil = (intent: string) =>
    run(
      "service_role",
      {},
      `select public.fulfil_site_publish(
    ${lit(intent)},${lit(page)},${lit(version)},'news','{"title":"Private draft"}',array[${lit(media)}::uuid],
    '{}','{}',${lit(menu)},${lit(saved)},'{"items":[]}',repeat('b',64),p_page_version_updated_at => ${lit(saved)}) as receipt`,
    );

  const withdraw = (release: string, actor = author, reason = "Review") =>
    run(
      "authenticated",
      actor,
      `select public.withdraw_site_release(
      ${lit(id.TA)}, ${lit(site)}, 'page', ${lit(page)}, 'en', ${lit(reason)}, ${lit(release)}) as receipt`,
    );

  async function counts() {
    const rows = await db.query(
      `select
        (select count(*)::int from public.publish_intents where tenant_id=$1) intents,
        (select count(*)::int from public.publish_intents where tenant_id=$1 and status='fulfilled') done,
        (select count(*)::int from public.site_releases where tenant_id=$1) releases,
        (select coalesce(sum(head_revision),0)::int from public.site_release_heads where tenant_id=$1) revisions,
        (select count(*)::int from public.media_uses where tenant_id=$1) uses,
        (select count(*)::int from public.audit_logs where tenant_id=$1 and action like 'site_release.%') audits`,
      [id.TA],
    );

    return readRow(rows.rows[0]);
  }

  const once = {
    intents: 1,
    done: 1,
    releases: 2,
    revisions: 2,
    uses: 1,
    audits: 1,
  };

  it("returns the first receipt even after expiry and a subsequent publish, and fences both members", async () => {
    const intent = field(await receipt(open()), "intent_id");
    await expect(receipt(open())).resolves.toMatchObject({
      intent_id: intent,
      already_fulfilled: false,
    });
    const first = await receipt(fulfil(intent));
    const pageId = field(first, "page_release_id");
    const menuId = field(first, "navigation_release_id");
    await db.query(
      "update public.publish_intents set expires_at=now()-interval '1 second' where id=$1",
      [intent],
    );
    await expect(receipt(open())).resolves.toMatchObject({
      intent_id: intent,
      already_fulfilled: true,
    });
    await expect(receipt(result())).resolves.toMatchObject({
      status: "published",
      pageReleaseId: pageId,
      navigationReleaseId: menuId,
      pageState: "current",
      navigationState: "current",
    });

    for (const stale of [{ pageId }, { menuId }, {}]) {
      await expect(
        open({ ...stale, requestKey: randomUUID() }),
      ).resolves.toMatchObject({ code: "40001" });
    }

    await expect(counts()).resolves.toEqual(once);

    const next = await receipt(
      open({ pageId, menuId, requestKey: randomUUID(), actor: colleague }),
    );

    const second = await receipt(fulfil(field(next, "intent_id")));
    await expect(receipt(open())).resolves.toMatchObject({
      intent_id: intent,
      already_fulfilled: true,
    });
    await expect(receipt(result())).resolves.toMatchObject({
      pageReleaseId: pageId,
      pageState: "replaced",
      navigationState: "replaced",
      pageHeadRevision: 1,
    });
    await expect(counts()).resolves.toEqual({
      intents: 2,
      done: 2,
      releases: 4,
      revisions: 4,
      uses: 2,
      audits: 2,
    });

    const live = await db.query(
      "select release_id from public.site_release_heads where doc_id=$1",
      [page],
    );

    expect(live.rows).toEqual([
      { release_id: field(second, "page_release_id") },
    ]);
  });

  it("separates changed choices, people and tenants and refuses a revoked assignment", async () => {
    const first = await receipt(open());
    await expect(open({ fingerprint: "f".repeat(64) })).resolves.toMatchObject({
      code: "23505",
    });
    await expect(open({ actor: colleague })).resolves.toMatchObject({
      code: "23505",
    });
    await expect(receipt(result(colleague))).resolves.toEqual({
      status: "not_published",
    });
    const other = await receipt(open({ actor: anotherOrg }));
    expect(field(other, "intent_id")).not.toBe(field(first, "intent_id"));
    await receipt(fulfil(field(first, "intent_id")));
    await db.query(
      "update authz.memberships set is_active=false,revoked_at=now() where id=$1",
      [id.mST],
    );
    await expect(result()).resolves.toMatchObject({ code: "42501" });
    await expect(open()).resolves.toMatchObject({ code: "42501" });
    await expect(counts()).resolves.toEqual(once);
  });

  it("never reopens an expired pending intent", async () => {
    await expect(receipt(result())).resolves.toEqual({
      status: "not_published",
    });
    const intent = field(await receipt(open()), "intent_id");
    await expect(receipt(result())).resolves.toEqual({ status: "pending" });
    await db.query(
      "update public.publish_intents set expires_at=now()-interval '1 second' where id=$1",
      [intent],
    );
    await expect(receipt(result())).resolves.toEqual({ status: "expired" });
    await expect(open()).resolves.toMatchObject({ code: "22023" });
    await expect(counts()).resolves.toEqual({
      intents: 1,
      done: 0,
      releases: 0,
      revisions: 0,
      uses: 0,
      audits: 0,
    });
  });

  it("can confirm a withdrawal on an inactive site without allowing a publish lookup", async () => {
    const first = await receipt(
      fulfil(field(await receipt(open()), "intent_id")),
    );

    const release = field(first, "page_release_id");
    await db.query("update public.sites set status='inactive' where id=$1", [
      site,
    ]);
    await receipt(withdraw(release));
    await expect(receipt(result(author, release, true))).resolves.toMatchObject(
      {
        status: "withdrawn",
        replaced: false,
      },
    );
    await expect(result()).resolves.toMatchObject({ code: "42501" });
  });

  it("attributes a withdrawal to its author and never withdraws a successor on replay", async () => {
    const first = await receipt(
      fulfil(field(await receipt(open()), "intent_id")),
    );

    const release = field(first, "page_release_id");
    const removed = await receipt(withdraw(release));
    expect(removed).not.toHaveProperty("already_withdrawn", true);
    const replayed = { ...readRow(removed), already_withdrawn: true };
    await expect(receipt(withdraw(release))).resolves.toEqual(replayed);
    await expect(withdraw(release, colleague)).resolves.toMatchObject({
      code: "P0002",
    });
    await expect(
      withdraw(release, author, "Another reason"),
    ).resolves.toMatchObject({ code: "P0002" });
    await expect(receipt(result(author, release, true))).resolves.toMatchObject(
      { status: "withdrawn", replaced: false },
    );
    await expect(receipt(result(colleague, release, true))).resolves.toEqual({
      status: "not_withdrawn",
    });
    await expect(receipt(result())).resolves.toMatchObject({
      pageState: "withdrawn",
      navigationState: "current",
    });
    await expect(counts()).resolves.toEqual({
      ...once,
      revisions: 3,
      audits: 2,
    });

    const next = await receipt(
      open({
        requestKey: randomUUID(),
        menuId: field(first, "navigation_release_id"),
        actor: colleague,
      }),
    );

    await receipt(fulfil(field(next, "intent_id")));
    await expect(receipt(withdraw(release))).resolves.toEqual(replayed);
    await expect(receipt(result(author, release, true))).resolves.toMatchObject(
      { status: "withdrawn", replaced: true },
    );
    await expect(counts()).resolves.toEqual({
      intents: 2,
      done: 2,
      releases: 4,
      revisions: 5,
      uses: 2,
      audits: 3,
    });
  });

  const fault = (table: string, when: string) =>
    db.query(`
    create function public.interrupt_confirmation() returns trigger language plpgsql as $$
    begin raise exception 'Interrupted'; end $$;
    create trigger interrupt_confirmation after insert or update on public.${table}
      for each row when (new.tenant_id='${id.TA}' and ${when}) execute function public.interrupt_confirmation()`);

  it.each([
    ["publish_intents", "new.status='fulfilled'"],
    ["site_releases", "new.doc_kind='navigation'"],
    ["site_release_heads", "new.doc_kind='navigation'"],
    ["site_releases", "new.doc_kind='page'"],
    ["media_uses", "true"],
    ["site_release_heads", "new.doc_kind='page'"],
    ["audit_logs", "new.action='site_release.published'"],
  ])("rolls back a publish interrupted at %s %s", async (table, when) => {
    const intent = field(await receipt(open()), "intent_id");
    await fault(table, when);
    await expect(fulfil(intent)).resolves.toMatchObject({
      code: "P0001",
      message: "Interrupted",
    });
    await expect(counts()).resolves.toEqual({
      intents: 1,
      done: 0,
      releases: 0,
      revisions: 0,
      uses: 0,
      audits: 0,
    });
  });

  it.each(["site_release_heads", "audit_logs"])(
    "rolls back a withdrawal interrupted at %s",
    async (table) => {
      const first = await receipt(
        fulfil(field(await receipt(open()), "intent_id")),
      );

      await fault(table, "true");
      await expect(
        withdraw(field(first, "page_release_id")),
      ).resolves.toMatchObject({ code: "P0001", message: "Interrupted" });
      await expect(counts()).resolves.toEqual(once);
    },
  );
});
