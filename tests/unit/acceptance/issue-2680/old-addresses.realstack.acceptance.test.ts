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

import { readColumn, readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";
import {
  admissionIds,
  insertRelease,
  seedAdmission,
} from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("Old page addresses", () => {
  const id = admissionIds();
  const site = { tenant: id.TA, site: id.sites.a };
  const db = new Client({ connectionString: ADMIN_URL });
  const generations = new Map<string, string>();

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await seedAdmission(db, id);

    const names = await db.query<{ host: string; generation: string }>(
      "select host, generation from public.site_domains where host = any($1::text[])",
      [Object.values(id.hosts)],
    );

    for (const row of names.rows) {
      generations.set(row.host, row.generation);
    }
  });

  beforeEach(async () => {
    await db.query("savepoint example");
  });

  afterEach(async () => {
    await db.query("rollback to savepoint example");
  });

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  async function publish(
    path: string,
    options: Partial<Parameters<typeof insertRelease>[2]> = {},
  ) {
    const release = await insertRelease(db, id, {
      ...site,
      ...options,
      kind: "page",
      path,
    });

    const { rows } = await db.query(
      "select doc_id from public.site_releases where id=$1",
      [release],
    );

    return readText(readColumn(rows[0], "doc_id"));
  }

  async function lookup(path: string, host = id.hosts.a, role = "anon") {
    await db.query(`set local role ${role}`);

    const result = await db.query<{
      generation: string;
      site_id: string;
      path: string;
    }>("select * from public.read_public_old_address($1, $2)", [host, path]);

    await db.query("reset role");

    return result.rows;
  }

  const target = (path: string) => [
    {
      path,
      site_id: id.sites.a,
      generation: generations.get(id.hosts.a),
    },
  ];

  it("backfills incumbents and unambiguous history but never guesses a disputed owner", async () => {
    await db.query(`drop trigger check_site_page_address on public.site_release_heads;
      drop trigger record_site_page_address on public.site_release_heads;
      drop trigger clear_site_page_addresses on public.site_release_heads;
      drop function private.check_site_page_address(),private.record_site_page_address(),public.read_public_old_address(text,text);
      drop table private.site_page_addresses`);

    const first = await publish("/incumbent");
    await publish("/disputed", { pageId: first });
    await publish("/single", { pageId: first, reach: "link_only" });
    await publish("/today", { pageId: first, reach: "link_only" });
    const second = await publish("/disputed");
    await publish("/incumbent", { pageId: second });
    const cleared = await publish("/cleared");

    await db.query(
      "update public.site_release_heads set status='withdrawn',withdrawal_cause='manual',release_id=null,path=null where doc_id=$1",
      [cleared],
    );

    await db.query(migrationBody(migration("_al1355_site_page_addresses")));

    const entries = await db.query(
      `select path, page_id from private.site_page_addresses where site_id=$1
         and path_key in (sha256(convert_to('/disputed','UTF8')),sha256(convert_to('/cleared','UTF8')),
                          sha256(convert_to('/','UTF8')),sha256(convert_to('/w-ok','UTF8')))
         order by page_id nulls last`,
      [site.site],
    );

    expect(entries.rows).toEqual([
      { path: null, page_id: cleared },
      { path: null, page_id: null },
    ]);
    await publish("/cleared", { pageId: cleared });
    await expect(lookup("/single")).resolves.toEqual(target("/today"));
    await expect(lookup("/disputed")).resolves.toEqual([]);
    await publish("/other", { pageId: second });
    await expect(lookup("/incumbent")).resolves.toEqual(target("/other"));
    await expect(publish("/disputed")).rejects.toMatchObject({
      hint: "address_reserved",
    });
  });

  it("backfill preserves live worker and project incumbents even after earlier ordinary pages used those addresses", async () => {
    await db.query(`drop trigger check_site_page_address on public.site_release_heads;
      drop trigger record_site_page_address on public.site_release_heads;
      drop trigger clear_site_page_addresses on public.site_release_heads;
      drop function private.check_site_page_address(),private.record_site_page_address(),public.read_public_old_address(text,text);
      drop table private.site_page_addresses`);

    const moved = await publish("/worker-service");
    await publish("/worker-moved", { pageId: moved });

    const workerIncumbent = await publish("/worker-service", {
      subject: { kind: "missionary", worker: id.workers.ok },
    });

    const disputeA = await publish("/project-incumbent");
    await publish("/project-a", { pageId: disputeA });
    const disputeB = await publish("/project-incumbent");
    await publish("/project-b", { pageId: disputeB });

    const projectIncumbent = await publish("/project-incumbent", {
      subject: { kind: "project", fund: id.funds.open },
    });

    const deleted = await publish("/worker-deleted");
    await db.query("delete from public.site_release_heads where doc_id=$1", [
      deleted,
    ]);

    const workerAfterDelete = await publish("/worker-deleted", {
      subject: { kind: "missionary", worker: id.workers.ok },
    });

    await db.query(migrationBody(migration("_al1355_site_page_addresses")));

    const entries = await db.query(
      `select path, page_id from private.site_page_addresses where site_id=$1
         and path_key in (sha256(convert_to('/worker-service','UTF8')),
                          sha256(convert_to('/project-incumbent','UTF8')),
                          sha256(convert_to('/worker-deleted','UTF8')))`,
      [site.site],
    );

    expect(entries.rows).toEqual([]);
    await publish("/worker-service", {
      pageId: workerIncumbent,
      subject: { kind: "missionary", worker: id.workers.ok },
    });
    await publish("/project-incumbent", {
      pageId: projectIncumbent,
      subject: { kind: "project", fund: id.funds.open },
    });
    await publish("/worker-deleted", {
      pageId: workerAfterDelete,
      subject: { kind: "missionary", worker: id.workers.ok },
    });
  });

  it("keeps a miss bounded with 100,000 addresses on one site", async () => {
    await db.query(
      `insert into private.site_page_addresses(tenant_id,site_id,locale,path,path_key,page_id,reach)
      select $1,$2,'en',path,sha256(convert_to(path,'UTF8')),gen_random_uuid(),'listed'
        from (select '/old-' || n as path from generate_series(1,100000) n) paths`,
      [site.tenant, site.site],
    );

    await db.query("analyze private.site_page_addresses");
    await db.query("set local statement_timeout='2s'");
    await expect(lookup("/unknown")).resolves.toEqual([]);
    const samples: number[] = [];

    for (let n = 0; n < 25; n++) {
      const start = performance.now();
      await expect(lookup(`/unknown-${n}`)).resolves.toEqual([]);
      samples.push(performance.now() - start);
    }

    samples.sort((a, b) => a - b);
    const median = samples[12];
    console.info("100,000 addresses, median miss in ms", median);
    expect(median).toBeLessThan(100);
  }, 30_000);

  it("three moves lead each old link straight to today's admitted page", async () => {
    const pageId = await publish("/first");

    for (const path of ["/second", "/third", "/about/team"]) {
      await publish(path, { pageId });
    }

    for (const path of ["/first", "/second", "/third"]) {
      await expect(lookup(path)).resolves.toEqual(target("/about/team"));
    }

    await expect(lookup("/about/team")).resolves.toEqual([]);
    await expect(lookup("/first/child")).resolves.toEqual([]);
    await expect(lookup("/FIRST")).resolves.toEqual([]);
  });

  it("binds the same spelling to the verified website and organization, never a supplied identity", async () => {
    for (const [tenant, website, host, path] of [
      [id.TA, id.sites.a, id.hosts.a, "/here"],
      [id.TA, id.sites.a3, id.hosts.a3, "/there"],
      [id.TB, id.sites.b, id.hosts.b, "/abroad"],
    ] as const) {
      const scope = { tenant, site: website };
      const pageId = await publish("/original", scope);
      await publish(path, { ...scope, pageId });

      for (const role of ["anon", "authenticated", "service_role"]) {
        await expect(lookup("/original", host, role)).resolves.toEqual([
          {
            path,
            site_id: website,
            generation: generations.get(host),
          },
        ]);
      }
    }

    for (const host of [id.hosts.ready, id.hosts.account, id.hosts.unknown]) {
      await expect(lookup("/original", host)).resolves.toEqual([]);
    }

    await db.query(
      "update public.sites set status='inactive', is_default=false where id=$1",
      [site.site],
    );
    await expect(lookup("/original")).resolves.toEqual([]);
  });

  it("uses the last reach at each old address and rechecks the target on every visit", async () => {
    const pageId = await publish("/listed");
    await publish("/shared", { pageId });
    await publish("/shared", { pageId, reach: "link_only" });
    await publish("/private-link", { pageId, reach: "link_only" });
    await expect(lookup("/listed")).resolves.toEqual([]);
    await expect(lookup("/shared")).resolves.toEqual(target("/private-link"));
    await publish("/listed-again", { pageId });
    await expect(lookup("/listed")).resolves.toEqual(target("/listed-again"));
    await publish("/denied", { pageId, workers: [id.workers.dnp] });
    await expect(lookup("/listed")).resolves.toEqual([]);
  });

  it("screens the old spelling even if only a clean page remains live", async () => {
    await db.query(
      "update public.parties set display_name='Jane Bailey', public_alias='Field team' where id=$1",
      [id.parties.ok],
    );
    const pageId = await publish("/jane-bailey");
    await publish("/team", { pageId });
    await expect(lookup("/jane-bailey")).resolves.toEqual(target("/team"));
    await db.query(
      "update public.parties set security_level='restricted' where id=$1",
      [id.parties.ok],
    );
    await expect(lookup("/jane-bailey")).resolves.toEqual([]);

    const live = await db.query(
      "select listed from public.admit_public_request_v2($1,'/team')",
      [id.hosts.a],
    );

    expect(live.rows).toEqual([{ listed: true }]);
  });

  it.each(["restriction", "deletion"])(
    "scrubs the address book in the same transaction as %s and keeps reservations",
    async (change) => {
      const pageId = await publish("/earlier");
      await publish("/now", { pageId, body: { title: "Worker ok" } });
      await expect(lookup("/earlier")).resolves.toEqual(target("/now"));
      await db.query("savepoint before_scrub");

      const erase =
        change === "restriction"
          ? db.query(
              "update public.parties set do_not_publish=true where id=$1",
              [id.parties.ok],
            )
          : db.query("delete from public.site_release_heads where doc_id=$1", [
              pageId,
            ]);

      await erase;
      await expect(lookup("/earlier")).resolves.toEqual([]);

      const names = await db.query(
        "select path from private.site_page_addresses where tenant_id=$1 and path in ('/earlier','/now')",
        [id.TA],
      );

      expect(names.rows).toEqual([]);
      await expect(publish("/earlier")).rejects.toMatchObject({
        hint: "address_reserved",
      });
      await db.query("rollback to savepoint before_scrub");
      await expect(lookup("/earlier")).resolves.toEqual(target("/now"));
    },
  );

  it("restores every safe old link after a restriction but refuses a return to a former address", async () => {
    const pageId = await publish("/original");
    await publish("/current", { pageId, body: { title: "Worker ok" } });

    await db.query(
      "update public.parties set do_not_publish=true where id=$1",
      [id.parties.ok],
    );
    await db.query(
      "update public.parties set do_not_publish=false where id=$1",
      [id.parties.ok],
    );
    await expect(lookup("/original")).resolves.toEqual([]);

    for (const attempt of [
      () => publish("/original", { pageId }),
      () => publish("/current"),
    ]) {
      await db.query("savepoint refused");
      await expect(attempt()).rejects.toMatchObject({
        hint: "address_reserved",
      });
      await db.query("rollback to savepoint refused");
    }

    await publish("/current", { pageId });
    await expect(lookup("/original")).resolves.toEqual(target("/current"));
    await publish("/after", { pageId });
    await expect(lookup("/current")).resolves.toEqual(target("/after"));
  });

  it.each(["manual", "deletion"])(
    "keeps the owner through %s clearing and restores only the last address",
    async (cause) => {
      const pageId = await publish("/then");
      await publish("/latest", { pageId });

      if (cause === "manual") {
        await db.query(
          "update public.site_release_heads set status='withdrawn',withdrawal_cause='manual',release_id=null,path=null where doc_id=$1",
          [pageId],
        );
        await publish("/latest", { pageId });
      } else {
        await db.query(
          "delete from public.site_release_heads where doc_id=$1",
          [pageId],
        );
        await db.query(
          `insert into public.site_release_heads (tenant_id,site_id,locale,doc_kind,doc_id,path,release_id,status)
           select tenant_id,site_id,locale,doc_kind,doc_id,path,id,'live' from public.site_releases
           where doc_id=$1 and path='/latest'`,
          [pageId],
        );
      }

      await expect(lookup("/then")).resolves.toEqual(target("/latest"));
      await expect(publish("/then", { pageId })).rejects.toMatchObject({
        hint: "address_reserved",
      });
    },
  );

  it("allows a replacement home page to move away and come back without reserving the root", async () => {
    await db.query(
      "delete from public.site_release_heads where site_id=$1 and path='/'",
      [site.site],
    );
    const pageId = await publish("/");
    await publish("/away", { pageId });
    await publish("/", { pageId });
    await expect(lookup("/away")).resolves.toEqual([]);

    const root = await db.query(
      "select 1 from private.site_page_addresses where site_id=$1 and path_key=sha256(convert_to('/','UTF8'))",
      [site.site],
    );

    expect(root.rows).toEqual([]);
    await expect(publish("/away", { pageId })).rejects.toMatchObject({
      hint: "address_reserved",
    });
  });

  it("allows worker and fund pages to reuse their addresses but protects ordinary pages from both", async () => {
    const worker = { kind: "missionary", worker: id.workers.ok } as const;
    const fund = { kind: "project", fund: id.funds.open } as const;
    const workerId = await publish("/service", { subject: worker });
    await publish("/worker", { pageId: workerId, subject: worker });
    const fundId = await publish("/service", { subject: fund });
    await publish("/fund", { pageId: fundId, subject: fund });
    await publish("/service", { pageId: workerId, subject: worker });
    const pageId = await publish("/ordinary");
    await publish("/new", { pageId });

    for (const subject of [worker, fund]) {
      await db.query("savepoint takeover");
      await expect(publish("/ordinary", { subject })).rejects.toMatchObject({
        hint: "address_reserved",
      });
      await db.query("rollback to savepoint takeover");
    }
  });

  it("keeps a manual withdrawal dark, then allows the same page at its unchanged address", async () => {
    const pageId = await publish("/before");
    await publish("/after", { pageId });
    await db.query(
      "update public.site_release_heads set status='withdrawn',withdrawal_cause='manual',release_id=null where doc_id=$1",
      [pageId],
    );
    await expect(lookup("/before")).resolves.toEqual([]);
    await publish("/after", { pageId });
    await expect(lookup("/before")).resolves.toEqual(target("/after"));
  });

  it.each(["anon", "authenticated", "service_role"])(
    "gives %s only the public definer and no access to the private schema",
    async (role) => {
      const grants = await db.query(
        `select prosecdef, to_regprocedure('private.read_public_old_address(text,text)') as twin,
           has_function_privilege($1,oid,'EXECUTE') as allowed,
           has_schema_privilege($1,'private','USAGE') as internal
         from pg_proc where oid='public.read_public_old_address(text,text)'::regprocedure`,
        [role],
      );

      expect(grants.rows).toEqual([
        { prosecdef: true, twin: null, allowed: true, internal: false },
      ]);
    },
  );

  it.each(["anon", "authenticated", "service_role", "tenant_guard"])(
    "gives %s no direct access",
    async (role) => {
      const privileges = await db.query(
        `select relrowsecurity,relforcerowsecurity,has_table_privilege($1,oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as direct
      from pg_class where oid='private.site_page_addresses'::regclass`,
        [role],
      );

      expect(privileges.rows).toEqual([
        { relrowsecurity: true, relforcerowsecurity: true, direct: false },
      ]);
    },
  );
});
