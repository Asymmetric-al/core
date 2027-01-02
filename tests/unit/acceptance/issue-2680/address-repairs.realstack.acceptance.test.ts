import { randomUUID } from "node:crypto";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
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

import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import { claimSql } from "../issue-2676/site-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  keepAs,
  lit,
  waitsOn,
} from "./harness";
import {
  admissionIds,
  insertRelease,
  seedAdmission,
} from "./public-admission-fixture";

import type { AdmissionIds } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type Published = { pageId: string; release: string };

function webStudio(db: Client, id: AdmissionIds) {
  const site = id.sites.a;
  const scope = `${lit(id.TA)},${lit(site)}`;
  const run = keepAs(db, { user: id.user });

  const actor = {
    sub: "user",
    headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.assignment },
  };

  async function publish(
    path: string,
    options: Partial<Parameters<typeof insertRelease>[2]> = {},
  ) {
    const release = await insertRelease(db, id, {
      tenant: id.TA,
      site,
      body: { title: "Welcome" },
      ...options,
      kind: "page",
      path,
    });

    const result = await db.query(
      "select doc_id from public.site_releases where id=$1",
      [release],
    );

    return { release, pageId: readText(readColumn(result.rows[0], "doc_id")) };
  }

  function command(sql: string) {
    return run("authenticated", actor, `select public.${sql} as result`);
  }

  async function success(pending: ReturnType<typeof command>) {
    const answer = await pending;
    expect(answer.code, answer.message).toBeNull();

    return readColumn(answer.rows[0], "result");
  }

  function repair(
    path: string,
    target: string | null,
    revision: string | null = null,
    key: string = randomUUID(),
  ) {
    return command(
      `repair_site_address(${scope},${lit(path)},${lit(target)},${lit(revision)},${lit(key)})`,
    );
  }

  async function lookup(path: string, host = id.hosts.a) {
    const response = await run(
      "anon",
      {},
      `select path from public.read_public_old_address(${lit(host)},${lit(path)})`,
    );

    expect(response.code, response.message).toBeNull();

    return response.rows;
  }

  function withdraw(source: Published, target?: string, reason = "Retired") {
    return target
      ? command(
          `withdraw_site_page_to(${scope},${lit(source.pageId)},${lit(reason)},${lit(source.release)},${lit(target)})`,
        )
      : command(
          `withdraw_site_release(${scope},'page',${lit(source.pageId)},'en',${lit(reason)},${lit(source.release)})`,
        );
  }

  function conflict(source: Published, target: string) {
    return run(
      "authenticated",
      actor,
      `do $$
      declare reason text;
      begin
        perform public.withdraw_site_page_to(${scope},${lit(source.pageId)},'Camp ended',${lit(source.release)},${lit(target)});
      exception when serialization_failure then
        get stacked diagnostics reason = pg_exception_hint;
        raise exception 'conflict %', reason;
      end $$`,
    );
  }

  async function headRelease(pageId: string) {
    const head = await db.query<{ release_id: string | null }>(
      "select release_id from public.site_release_heads where site_id=$1 and doc_id=$2",
      [site, pageId],
    );

    return head.rows[0]?.release_id ?? null;
  }

  const liveRelease = async (pageId: string) =>
    readText(await headRelease(pageId));

  async function request(
    pageId: string,
    slug: string,
    family: "standard" | "article" = "standard",
  ) {
    const version = randomUUID();
    const key = randomUUID();

    const body = {
      title: slug,
      slug,
      path: `/${slug}`,
      ...(family === "article"
        ? { family, articleDate: "2026-12-01" }
        : undefined),
    };

    const review = await success(
      command(
        `review_site_page_branch(${scope},${lit(pageId)},${lit(body.path)})`,
      ),
    );

    const branchDigest = readText(readColumn(review, "digest"));

    const receipt = await success(
      command(
        `request_site_publish(
          ${scope},${lit(pageId)},${lit(version)},${lit(slug)},${lit(family)},null,null,'{}','{}',null,null,'listed','en',
          p_page_body=>${lit(JSON.stringify({ ...body, branchDigest }))},p_request_key=>${lit(key)},
          p_request_fingerprint=>repeat('f',64),p_expected_page_release_id=>${lit(await headRelease(pageId))})`,
      ),
    );

    const intent = readText(readColumn(receipt, "intent_id"));

    const fulfil = async () => {
      const result = await success(
        run(
          "service_role",
          {},
          `select public.fulfil_site_publish(
            ${lit(intent)},${lit(pageId)},${lit(version)},${lit(slug)},${lit(JSON.stringify(body))},
            '{}','{}','{}',null,null,null,repeat('a',64)) as result`,
        ),
      );

      return {
        pageId,
        release: readText(readColumn(result, "page_release_id")),
      };
    };

    return { key, fulfil };
  }

  async function publishAt(pageId: string, slug: string) {
    const { key, fulfil } = await request(pageId, slug);

    return { key, ...(await fulfil()) };
  }

  const readResult = (key: string, target: string | null, withdrawal = true) =>
    command(
      `read_site_publish_result(${scope},${lit(key)},${lit(target)},${withdrawal})`,
    );

  async function links(
    paths: (string | null)[],
    website = site,
    tenant = id.TA,
    publishing: string | null = null,
    field: "links" | "redirects" | "returning" = "links",
  ) {
    const answer = await success(
      command(
        `web_studio_page_links(${lit(tenant)},${lit(website)},array[${paths.map(lit).join(",")}]::text[],${lit(publishing)})`,
      ),
    );

    return answer === null ? null : readColumn(answer, field);
  }

  async function total(sql: string) {
    const { rows } = await db.query<{ total: number }>(sql);

    return rows[0]?.total ?? 0;
  }

  const namesScreened = () =>
    total(
      "select coalesce(sum(calls),0)::integer as total from pg_stat_xact_user_functions where funcname='screen_publish_withheld_names'",
    );

  const pagesRead = () =>
    total(
      "select sum(seq_tup_read+coalesce(idx_tup_fetch,0))::integer as total from pg_stat_xact_user_tables where relname in ('site_release_heads','site_releases')",
    );

  async function visited(paths: string[], host = id.hosts.a) {
    const found: Record<string, string> = {};

    for (const path of paths) {
      for (const row of await lookup(path, host)) {
        found[path] = readText(readColumn(row, "path"));
      }
    }

    return found;
  }

  return {
    site,
    scope,
    run,
    actor,
    publish,
    command,
    success,
    repair,
    lookup,
    withdraw,
    conflict,
    liveRelease,
    request,
    publishAt,
    readResult,
    links,
    visited,
    namesScreened,
    pagesRead,
  };
}

describe.skipIf(!ADMIN_URL)("Old web addresses in Web Studio", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = admissionIds();

  const {
    site,
    scope,
    run,
    actor,
    publish,
    command,
    success,
    repair,
    lookup,
    withdraw,
    conflict,
    liveRelease,
    request,
    publishAt,
    readResult,
    links,
    visited,
    namesScreened,
    pagesRead,
  } = webStudio(db, id);

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await seedAdmission(db, id);
    await db.query("delete from authz.memberships where user_id=$1", [id.user]);
    await db.query(
      "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active) values ($1,$2,$3,'staff','development',true)",
      [id.assignment, id.user, id.TA],
    );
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

  it("a repaired address under an article is only a redirect and cannot place a page there", async () => {
    const story = await request(randomUUID(), "news", "article");
    await story.fulfil();
    const target = await publish("/school");

    const heads = async () => {
      const { rows } = await db.query(
        "select * from public.site_release_heads where site_id=$1 order by id",
        [site],
      );

      return readRows(rows);
    };

    const before = await heads();
    await success(repair("/news/school", target.release));
    await expect(lookup("/news/school")).resolves.toEqual([
      { path: "/school" },
    ]);
    await expect(heads()).resolves.toEqual(before);

    await expect(
      command(
        `review_site_page_branch(${scope},${lit(target.pageId)},'/news/school')`,
      ),
    ).resolves.toMatchObject({
      code: "22023",
      message: "Publish an ordinary page at the parent address first.",
    });
    await expect(heads()).resolves.toEqual(before);
  });

  it("publishes one exact repair, follows moves and reports whether a repeated confirmation is still current", async () => {
    const first = await publish("/welcome");
    const second = await publish("/next");
    const key = randomUUID();
    const create = () => repair("/former", first.release, null, key);
    await expect
      .soft(success(create()))
      .resolves.toEqual({ revision: key, current: true });
    await expect(lookup("/former")).resolves.toEqual([{ path: "/welcome" }]);
    await publish("/new-place", { pageId: first.pageId });
    await expect(lookup("/former")).resolves.toEqual([{ path: "/new-place" }]);
    await expect
      .soft(success(create()))
      .resolves.toEqual({ revision: key, current: true });
    const change = randomUUID();
    const edit = () => repair("/former", second.release, key, change);
    await expect
      .soft(success(edit()))
      .resolves.toEqual({ revision: change, current: true });
    await expect
      .soft(success(create()))
      .resolves.toEqual({ revision: key, current: false });
    await expect(lookup("/former")).resolves.toEqual([{ path: "/next" }]);
    await expect(repair("/former", null, key)).resolves.toMatchObject({
      code: "40001",
    });
    await expect(
      repair("/different", first.release, null, key),
    ).resolves.toMatchObject({ code: "23505" });
    const removal = randomUUID();
    const remove = () => repair("/former", null, change, removal);
    await success(remove());
    await expect
      .soft(success(remove()))
      .resolves.toEqual({ revision: removal, current: true });
    await expect
      .soft(success(edit()))
      .resolves.toEqual({ revision: change, current: false });
    await expect(lookup("/former")).resolves.toEqual([]);
    await expect(repair("/former", second.release)).resolves.toMatchObject({
      code: "23505",
    });
    await expect(publish("/former")).rejects.toMatchObject({
      hint: "address_reserved",
    });
  });

  it("confirms a repeated repair only while visitors still reach the chosen page", async () => {
    const page = await publish("/welcome");
    const other = await publish("/other");
    const key = randomUUID();
    const repeat = () => repair("/former", page.release, null, key);

    const answers = (current: boolean) =>
      expect(success(repeat())).resolves.toEqual({ revision: key, current });

    await answers(true);
    await success(withdraw(page, other.release));
    await expect(lookup("/former")).resolves.toEqual([]);
    await answers(false);

    const again = await publish("/welcome", { pageId: page.pageId });
    await expect(lookup("/former")).resolves.toEqual([{ path: "/welcome" }]);
    await answers(true);

    await publish("/welcome", { pageId: page.pageId, reach: "link_only" });
    await expect(lookup("/former")).resolves.toEqual([]);
    await answers(false);

    const listed = await publish("/welcome", { pageId: page.pageId });
    await answers(true);
    await success(withdraw({ ...again, release: listed.release }));
    await answers(false);

    const removal = randomUUID();
    const remove = () => repair("/former", null, key, removal);
    await success(remove());
    await expect(success(remove())).resolves.toEqual({
      revision: removal,
      current: true,
    });
  });

  it("distinguishes a changed destination from a changed source and lets the publisher choose again", async () => {
    const source = await publish("/source");
    const target = await publish("/destination");
    const next = await publish("/current", { pageId: target.pageId });

    await expect(conflict(source, target.release)).resolves.toMatchObject({
      message: "conflict destination_changed",
    });

    for (const destination of [next.release, target.release]) {
      await expect(
        conflict({ ...source, release: randomUUID() }, destination),
      ).resolves.toMatchObject({ message: "conflict live_release_changed" });
    }

    await success(withdraw(source, next.release));
    await expect(lookup("/source")).resolves.toEqual([{ path: "/current" }]);
  });

  it("resumes only assigned, safe repairs after a restriction ends and the page is published again", async () => {
    const page = await publish("/camp", { body: { title: "Worker ok" } });
    const other = await publish("/other");
    const removed = randomUUID();
    const key = randomUUID();
    const repeat = () => success(repair("/old-camp", page.release, null, key));
    await expect(repeat()).resolves.toEqual({ revision: key, current: true });
    await success(repair("/worker-ok", page.release));
    await success(repair("/removed", page.release, null, removed));
    await success(repair("/removed", null, removed));

    const history = () =>
      success(
        command(`web_studio_old_addresses(${scope},${lit(page.pageId)},0)`),
      );

    const restrict = (value: boolean) =>
      db.query("update public.parties set do_not_publish=$1 where id=$2", [
        value,
        id.parties.ok,
      ]);

    const noNames = async () => {
      const stored = await db.query(
        "select path from private.site_page_addresses where site_id=$1 and kind='repair' and path is not null",
        [site],
      );

      expect(stored.rows).toEqual([]);
      await expect(history()).resolves.toEqual({
        rows: [],
        hidden: 2,
        more: false,
      });
    };

    await expect(lookup("/old-camp")).resolves.toEqual([{ path: "/camp" }]);
    await restrict(true);
    await noNames();
    await expect(lookup("/old-camp")).resolves.toEqual([]);
    await expect(lookup("/worker-ok")).resolves.toEqual([]);
    await restrict(false);
    await expect(lookup("/old-camp")).resolves.toEqual([]);
    await publish("/camp", { pageId: page.pageId, reach: "link_only" });
    await expect(lookup("/old-camp")).resolves.toEqual([]);
    await publish("/camp", { pageId: page.pageId });
    await noNames();
    await expect(lookup("/removed")).resolves.toEqual([]);
    await expect(repair("/removed", other.release)).resolves.toMatchObject({
      code: "23505",
      message: "This address is reserved. Choose another web address.",
    });
    await expect(repair("/old-camp", other.release)).resolves.toMatchObject({
      code: "23505",
      message: "This address is reserved. Choose another web address.",
    });
    await expect(lookup("/old-camp")).resolves.toEqual([{ path: "/camp" }]);
    await expect(lookup("/worker-ok")).resolves.toEqual([{ path: "/camp" }]);
    await expect(repeat()).resolves.toEqual({ revision: key, current: false });
    await restrict(true);
    await expect(lookup("/worker-ok")).resolves.toEqual([]);
    await expect(lookup("/old-camp")).resolves.toEqual([{ path: "/camp" }]);
    const moved = await publish("/new-camp", { pageId: page.pageId });
    await expect(lookup("/old-camp")).resolves.toEqual([{ path: "/new-camp" }]);
    await expect(lookup("/worker-ok")).resolves.toEqual([]);
    await success(withdraw(moved, other.release));
    await expect(lookup("/old-camp")).resolves.toEqual([]);
    await expect(lookup("/removed")).resolves.toEqual([]);
  });

  it("does not repeat erased repair names or name an unavailable owner in a publish refusal", async () => {
    const owner = await publish("/guide", { body: { title: "Summer guide" } });
    const key = randomUUID();
    await success(repair("/camp", owner.release));
    await success(repair("/removed", owner.release, null, key));
    await success(repair("/removed", null, key));

    const reserved = async (path: string) => {
      await db.query("savepoint refused");
      await expect(publish(path)).rejects.toMatchObject({
        hint: "address_reserved",
        message: "This address is reserved. Choose another web address.",
      });
      await db.query("rollback to savepoint refused");
    };

    await reserved("/removed");
    await publish("/guide", { pageId: owner.pageId, reach: "link_only" });
    await reserved("/camp");
    await db.query(
      "update public.site_release_heads set status='withdrawn', withdrawal_cause='worker_restriction',path=null,release_id=null where doc_id=$1",
      [owner.pageId],
    );
    await publish("/guide", { pageId: owner.pageId });
    await reserved("/camp");
  });

  it("names a listed owner and the correct next action for a visible reservation", async () => {
    const first = await publish("/first");

    const owner = await publish("/guide", {
      pageId: first.pageId,
      body: { title: "Summer guide" },
    });

    const other = await publish("/other");
    await success(repair("/camp", owner.release));
    await expect(repair("/camp", other.release)).resolves.toMatchObject({
      code: "23505",
      message:
        "“/camp” leads to “Summer guide”. Open that page and choose Change under Old web addresses.",
    });

    for (const path of ["/first", "/guide"]) {
      await expect(repair(path, other.release)).resolves.toMatchObject({
        code: "23505",
        message: `“${path}” belongs to “Summer guide”. Choose another web address.`,
      });
    }

    await expect(lookup("/camp")).resolves.toEqual([{ path: "/guide" }]);
    await expect(publish("/camp")).rejects.toMatchObject({
      hint: "address_reserved",
      message:
        "“/camp” is an old link to “Summer guide”. Choose another web address for this page.",
    });
  });

  it("offers no owner information for a hidden, unlisted, withdrawn or abandoned reservation", async () => {
    const owner = await publish("/guide", { body: { title: "Summer guide" } });
    const other = await publish("/other");
    await success(repair("/camp", owner.release));

    const neutral = async () => {
      for (const path of ["/camp", "/guide"]) {
        await expect(repair(path, other.release)).resolves.toMatchObject({
          code: "23505",
          message: "This address is reserved. Choose another web address.",
        });
      }
    };

    await publish("/guide", {
      pageId: owner.pageId,
      body: { title: "Worker dnp" },
    });
    await neutral();
    await publish("/guide", { pageId: owner.pageId, reach: "link_only" });
    await neutral();
    const live = await publish("/guide", { pageId: owner.pageId });
    await success(withdraw(live));
    await neutral();
    await db.query("delete from public.site_release_heads where doc_id=$1", [
      owner.pageId,
    ]);
    await neutral();
    await expect(lookup("/camp")).resolves.toEqual([]);
  });

  it("withdraws all predecessors directly, never follows a second replacement and expires the choice on republish", async () => {
    const early = await publish("/early");
    const source = await publish("/source", { pageId: early.pageId });
    const next = await publish("/next");
    const last = await publish("/last");
    await success(repair("/manual", source.release));
    await success(withdraw(source, next.release));

    for (const path of ["/source", "/early"]) {
      await expect(lookup(path)).resolves.toEqual([{ path: "/next" }]);
    }

    await expect(lookup("/manual")).resolves.toEqual([]);
    const moved = await publish("/new-place", { pageId: next.pageId });
    await expect(lookup("/source")).resolves.toEqual([{ path: "/new-place" }]);
    await success(withdraw(moved, last.release));
    await expect(lookup("/next")).resolves.toEqual([{ path: "/last" }]);
    await expect(lookup("/source")).resolves.toEqual([]);
    await expect(lookup("/early")).resolves.toEqual([]);
    const again = await publish("/back", { pageId: source.pageId });
    await expect(lookup("/early")).resolves.toEqual([{ path: "/back" }]);
    await success(withdraw(again));
    await publish("/returned", { pageId: next.pageId });
    await expect(lookup("/back")).resolves.toEqual([]);
    await expect(lookup("/source")).resolves.toEqual([]);
    await expect(lookup("/early")).resolves.toEqual([]);
  });

  it("reconciles an interrupted withdrawal only for the reviewed destination, actor and reason", async () => {
    const page = await publish("/submit");
    const target = await publish("/next");
    const runAgain = () => withdraw(page, target.release);
    await success(runAgain());
    await expect(success(runAgain())).resolves.toMatchObject({
      already_withdrawn: true,
    });
    await expect(withdraw(page)).resolves.toMatchObject({ code: "P0002" });
    await expect(
      withdraw(page, target.release, "Changed"),
    ).resolves.toMatchObject({ code: "23505" });
    await expect(withdraw(page, randomUUID())).resolves.toMatchObject({
      code: "23505",
    });

    const check = (choice: string | null) => readResult(page.release, choice);

    await expect(success(check(target.release))).resolves.toMatchObject({
      status: "withdrawn",
      replaced: false,
    });
    await expect(check(null)).resolves.toMatchObject({ code: "23505" });
    await expect(check(randomUUID())).resolves.toMatchObject({ code: "23505" });
    await publish("/submit", { pageId: page.pageId });
    await expect(success(runAgain())).resolves.toMatchObject({
      already_withdrawn: true,
    });
    await expect(success(check(target.release))).resolves.toMatchObject({
      status: "withdrawn",
      replaced: true,
    });
    await expect(lookup("/submit")).resolves.toEqual([]);

    const count = await db.query(
      "select count(*)::int from public.audit_logs where action='site_release.withdrawn' and tenant_id=$1",
      [id.TA],
    );

    expect(count.rows).toEqual([{ count: 1 }]);
  });

  async function team() {
    const root = await publish("/about");
    const first = await publish("/about/team");
    const source = await publishAt(first.pageId, "about/team");
    await db.query(
      "insert into cms.site_presentations(id,tenant) values($1,$2)",
      [site, id.TA],
    );
    await db.query(
      "insert into cms.pages(id,site_id,tenant,slug) values($1,$3,$4,'about'),($2,$3,$4,'team')",
      [root.pageId, source.pageId, site, id.TA],
    );

    return { root, source };
  }

  async function footerWith(path: string, linked: Published) {
    const href = `https://${id.hosts.a}${path}?from=menu#dates`;
    const unknown = { label: "Other", href: "/unknown#place" };
    const pinned = { label: "Pinned", href, pageId: linked.pageId };

    const group = (current: string) => ({
      label: "Visit",
      items: [{ label: "Dates", href: href.replace(path, current) }],
    });

    await insertRelease(db, id, {
      tenant: id.TA,
      site,
      path: null,
      kind: "navigation",
      menuPurpose: "footer",
      body: {
        schemaVersion: 2,
        purpose: "footer",
        label: "Footer",
        items: [group(path), pinned, unknown],
      },
    });

    return {
      group,
      unknown,
      items: () =>
        success(
          run(
            "anon",
            {},
            `select navigation#>'{footer,items}' as result from public.read_public_site(${lit(id.hosts.a)})`,
          ),
        ),
      placements: (page: Published) =>
        success(
          run(
            "authenticated",
            actor,
            `select jsonb_path_query_array(public.web_studio_menu_placements_v2(${scope},${lit(page.pageId)}),
              'strict $[*].body.items.** ? (@.placement == true).label') as result`,
          ),
        ),
    };
  }

  it("hides a withdrawn child at an address it acquired while offline and follows it when it returns", async () => {
    const { root, source } = await team();
    const next = await publish("/next");
    await success(withdraw(source, next.release));
    await publishAt(root.pageId, "work");
    const menu = await footerWith("/work/team", source);

    await expect(lookup("/work/team")).resolves.toEqual([{ path: "/next" }]);
    await expect(menu.items()).resolves.toEqual([menu.unknown]);
    await expect(menu.placements(source)).resolves.toEqual([]);
    await expect(menu.placements(next)).resolves.toEqual([]);

    await publishAt(root.pageId, "news");
    await publishAt(source.pageId, "news/team");
    await expect(menu.items()).resolves.toEqual([
      menu.group("/news/team"),
      {
        label: "Pinned",
        href: `https://${id.hosts.a}/news/team?from=menu#dates`,
      },
      menu.unknown,
    ]);
    await expect(menu.placements(source)).resolves.toEqual(["Dates", "Pinned"]);
  });

  it("hides a removed repair and its empty footer group but keeps explicit pages and unknown links", async () => {
    const camp = await publish("/camp");
    const guide = await publish("/guide");
    const key = randomUUID();
    await success(repair("/former", camp.release, null, key));
    const menu = await footerWith("/former", guide);

    const pinned = {
      label: "Pinned",
      href: `https://${id.hosts.a}/guide?from=menu#dates`,
    };

    await expect(menu.items()).resolves.toEqual([
      menu.group("/camp"),
      pinned,
      menu.unknown,
    ]);
    await expect(menu.placements(camp)).resolves.toEqual(["Dates"]);

    await success(repair("/former", null, key));
    await expect(menu.items()).resolves.toEqual([pinned, menu.unknown]);
    await expect(menu.placements(camp)).resolves.toEqual([]);
    await expect(menu.placements(guide)).resolves.toEqual(["Pinned"]);
  });

  async function records(pageId: string) {
    const { rows } = await db.query(
      `select
        (select jsonb_agg(jsonb_build_object('confirmed',x.request_key,'actor',x.actor_id,'assignment',x.assignment_id,
                                             'page',x.target_page_id,'release',x.target_release_id,'revision',x.head_revision))
           from private.site_address_receipts x where x.head_id=h.id) as choices,
        (select jsonb_agg(jsonb_build_object('confirmed',a.details->>'withdrawn_release_id','actor',a.user_id,
                                             'reason',a.details->>'reason','revision',(a.details->>'head_revision')::int))
           from public.audit_logs a where a.resource_id=h.id::text and a.action='site_release.withdrawn') as withdrawals,
        h.head_revision::int as revision, h.status
       from public.site_release_heads h where h.doc_id=$1`,
      [pageId],
    );

    return rows[0] as unknown;
  }

  it.each([
    { moves: "one ancestor move", parents: ["work"] },
    { moves: "repeated ancestor moves", parents: ["work", "news", "company"] },
  ])(
    "sends visitors to the chosen page after $moves and keeps the publisher's first confirmation",
    async ({ parents }) => {
      const { root, source } = await team();
      const target = await publish("/next");

      for (const parent of parents) {
        await publishAt(root.pageId, parent);
      }

      await expect(liveRelease(source.pageId)).resolves.not.toBe(
        source.release,
      );
      await expect(
        success(readResult(source.key, null, false)),
      ).resolves.toMatchObject({ pageState: "current" });

      const revision = 3 + parents.length;

      const receipt = {
        withdrawn_release_id: source.release,
        head_revision: revision,
        status: "withdrawn",
      };

      const answer = await success(withdraw(source, target.release));
      expect(answer).toMatchObject(receipt);
      expect(answer).not.toHaveProperty("already_withdrawn");

      for (const parent of ["about", ...parents]) {
        await expect(lookup(`/${parent}/team`)).resolves.toEqual([
          { path: "/next" },
        ]);
      }

      const recorded = {
        choices: [
          {
            confirmed: source.release,
            actor: id.user,
            assignment: id.assignment,
            page: target.pageId,
            release: target.release,
            revision,
          },
        ],
        withdrawals: [
          {
            confirmed: source.release,
            actor: id.user,
            reason: "Retired",
            revision,
          },
        ],
        revision,
        status: "withdrawn",
      };

      await expect(records(source.pageId)).resolves.toEqual(recorded);
      await expect(success(withdraw(source, target.release))).resolves.toEqual({
        ...receipt,
        head_id: readColumn(answer, "head_id"),
        already_withdrawn: true,
      });
      await expect(
        withdraw(source, target.release, "Changed"),
      ).resolves.toMatchObject({ code: "23505" });
      await expect(withdraw(source, randomUUID())).resolves.toMatchObject({
        code: "23505",
      });
      await expect(withdraw(source)).resolves.toMatchObject({ code: "P0002" });
      await expect(
        success(readResult(source.release, target.release)),
      ).resolves.toEqual({
        status: "withdrawn",
        withdrawnReleaseId: source.release,
        replaced: false,
      });
      await expect(readResult(source.release, null)).resolves.toMatchObject({
        code: "23505",
      });
      await expect(
        success(readResult(source.key, null, false)),
      ).resolves.toMatchObject({ pageState: "withdrawn" });
      await expect(records(source.pageId)).resolves.toEqual(recorded);
    },
  );

  it("refuses a source that was published again or belongs to another page, and a destination that moved or changed", async () => {
    const { root, source } = await team();
    const other = await publish("/other");
    const sibling = await publish("/about/school");
    await publishAt(root.pageId, "work");
    const moved = await liveRelease(sibling.pageId);

    for (const destination of [
      sibling.release,
      await liveRelease(source.pageId),
    ]) {
      await expect(conflict(source, destination)).resolves.toMatchObject({
        message: "conflict destination_changed",
      });
    }

    for (const release of [sibling.release, moved, other.release]) {
      await expect(
        conflict({ ...source, release }, sibling.release),
      ).resolves.toMatchObject({ message: "conflict live_release_changed" });
    }

    const changed = await publish("/other", { pageId: other.pageId });
    await expect(conflict(source, other.release)).resolves.toMatchObject({
      message: "conflict destination_changed",
    });
    const newest = await publishAt(source.pageId, "work/team");
    await publishAt(root.pageId, "news");
    const before = await records(source.pageId);
    expect(before).toMatchObject({
      choices: null,
      withdrawals: null,
      status: "live",
    });
    await expect(conflict(source, changed.release)).resolves.toMatchObject({
      message: "conflict live_release_changed",
    });
    await expect(conflict(newest, moved)).resolves.toMatchObject({
      message: "conflict destination_changed",
    });
    await expect(records(source.pageId)).resolves.toEqual(before);
    await success(withdraw(newest, await liveRelease(sibling.pageId)));
    await expect(lookup("/about/team")).resolves.toEqual([
      { path: "/news/school" },
    ]);
  });

  it("keeps the reviewed choice while both pages move with their parent and ends it when the source is published again", async () => {
    const { root, source } = await team();
    const school = await publish("/about/school");
    await success(repair("/our-team", source.release));
    await publishAt(root.pageId, "work");
    const chosen = await liveRelease(school.pageId);
    const answer = await success(withdraw(source, chosen));
    await publishAt(root.pageId, "news");
    await expect(liveRelease(school.pageId)).resolves.not.toBe(chosen);
    const addresses = ["/about/team", "/work/team", "/news/team"];

    const supplied = [
      "/about/team",
      "/our-team",
      "/news/school",
      "/unknown",
      "/about/team",
    ];

    await expect(
      links(supplied, site, id.TA, source.pageId, "returning"),
    ).resolves.toEqual({ "/about/team": "page", "/our-team": "repair" });

    for (const [website, publishing] of [
      [site, root.pageId],
      [site, null],
      [id.sites.a3, source.pageId],
    ] as const) {
      await expect(
        links(supplied, website, id.TA, publishing, "returning"),
      ).resolves.toEqual({});
    }

    await expect(links(addresses, site, id.TA, source.pageId)).resolves.toEqual(
      {},
    );
    await expect(links(addresses, site, id.TA, root.pageId)).resolves.toEqual({
      "/about/team": "/news/school",
      "/work/team": "/news/school",
      "/news/team": "/news/school",
    });

    for (const path of addresses) {
      await expect(lookup(path)).resolves.toEqual([{ path: "/news/school" }]);
    }

    const repeated = {
      head_id: readColumn(answer, "head_id"),
      already_withdrawn: true,
    };

    await expect(success(withdraw(source, chosen))).resolves.toMatchObject(
      repeated,
    );
    await expect(
      withdraw(source, await liveRelease(school.pageId)),
    ).resolves.toMatchObject({ code: "23505" });

    const outcome = () => success(readResult(source.release, chosen));
    await expect(outcome()).resolves.toMatchObject({ replaced: false });
    await publishAt(source.pageId, "news/team");
    await expect(visited(addresses)).resolves.toEqual({
      "/about/team": "/news/team",
      "/work/team": "/news/team",
    });
    await expect(outcome()).resolves.toMatchObject({
      status: "withdrawn",
      withdrawnReleaseId: source.release,
      replaced: true,
    });
    await expect(
      success(readResult(source.key, null, false)),
    ).resolves.toMatchObject({ pageState: "replaced" });
    await publishAt(root.pageId, "company");
    await expect(success(withdraw(source, chosen))).resolves.toMatchObject(
      repeated,
    );
    await expect(lookup("/about/team")).resolves.toEqual([
      { path: "/company/team" },
    ]);
  });

  it("recognizes the same repaired and withdrawn addresses for a draft link as a visitor can follow, each in one step", async () => {
    const early = await publish("/early");
    const source = await publish("/source", { pageId: early.pageId });
    const first = await publish("/first");
    const next = await publish("/next", { pageId: first.pageId });
    const last = await publish("/last");
    const removed = randomUUID();
    await success(repair("/fixed", next.release));
    await success(repair("/manual", source.release));
    await success(repair("/removed", next.release, null, removed));
    await success(repair("/removed", null, removed));
    await success(withdraw(source, next.release));

    const asked = [
      "/early",
      "/source",
      "/source",
      "/first",
      "/fixed",
      "/fixed",
      "/manual",
      "/removed",
      "/next",
      "/last",
      "/unknown",
      "/Upper",
      "/",
    ];

    const check = async (expected: Record<string, string>) => {
      await expect(visited(asked)).resolves.toEqual(expected);
      await expect(links([...asked, null])).resolves.toEqual(expected);
    };

    const redirects = () => links(asked, site, id.TA, null, "redirects");

    await check({
      "/early": "/next",
      "/source": "/next",
      "/first": "/next",
      "/fixed": "/next",
    });
    await expect(redirects()).resolves.toEqual({
      "/early": "replacement",
      "/source": "replacement",
      "/fixed": "repair",
    });
    const moved = await publish("/place", { pageId: next.pageId });
    await check({
      "/early": "/place",
      "/source": "/place",
      "/first": "/place",
      "/next": "/place",
      "/fixed": "/place",
    });
    await success(withdraw(moved, last.release));
    await check({ "/first": "/last", "/next": "/last" });
    await publish("/back", { pageId: source.pageId });
    await check({
      "/early": "/back",
      "/source": "/back",
      "/manual": "/back",
      "/first": "/last",
      "/next": "/last",
    });
    await expect(redirects()).resolves.toEqual({
      "/manual": "repair",
      "/first": "replacement",
      "/next": "replacement",
    });
  });

  it("looks an unknown address up in the book and reads no page beyond admitting the website", async () => {
    const page = await publish("/guide");
    await success(repair("/camp", page.release));
    await db.query("discard plans");
    await db.query("set local plan_cache_mode = force_generic_plan");
    await db.query("set local enable_nestloop = off");
    const start = await pagesRead();

    await db.query("select * from public.admit_public_request_v2($1,null)", [
      id.hosts.a,
    ]);

    const admitted = await pagesRead();
    await expect(lookup("/unknown")).resolves.toEqual([]);
    await expect(pagesRead()).resolves.toBe(admitted + (admitted - start));
    await expect(lookup("/camp")).resolves.toEqual([{ path: "/guide" }]);
  });

  it("checks only the pages it can offer for protected names, and only after the search", async () => {
    for (const number of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      await publish(`/class-${number}`, {
        body: { title: `School ${number}` },
      });
    }

    await db.query("set local track_functions = 'all'");

    const search = async (words: string) => {
      const before = await namesScreened();

      const answer = await success(
        command(`web_studio_address_targets(${scope},null,${lit(words)},0)`),
      );

      return {
        more: readColumn(answer, "more"),
        screened: (await namesScreened()) - before,
      };
    };

    await expect(search("School")).resolves.toEqual({
      more: true,
      screened: 6,
    });
    await expect(search("School 7")).resolves.toEqual({
      more: false,
      screened: 1,
    });
  });

  it("checks one address and one page for protected names when a confirmation is repeated", async () => {
    const page = await publish("/guide");

    for (const number of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      await publish(`/class-${number}`);
    }

    const key = randomUUID();
    const repeat = () => success(repair("/camp", page.release, null, key));
    await repeat();
    await db.query("set local track_functions = 'all'");
    await db.query("set local enable_indexscan = off");
    await db.query("set local enable_bitmapscan = off");
    await db.query("set local enable_nestloop = off");
    const before = await namesScreened();
    await expect(repeat()).resolves.toEqual({ revision: key, current: true });
    await expect(namesScreened()).resolves.toBe(before + 2);
  });

  it("forgets a chosen destination when the page is published again and then withdrawn without one", async () => {
    const source = await publish("/source");
    const target = await publish("/target");
    await success(withdraw(source, target.release));
    await expect(links(["/source"])).resolves.toEqual({ "/source": "/target" });
    const again = await publish("/source", { pageId: source.pageId });
    await expect(links(["/source"])).resolves.toEqual({});
    await success(withdraw(again));
    await expect(visited(["/source"])).resolves.toEqual({});
    await expect(links(["/source"])).resolves.toEqual({});
  });

  it("keeps link-only destinations, protected names and unsafe pages out of the draft link answer", async () => {
    const shared = await publish("/shared", { reach: "link_only" });
    await publish("/shared-now", { pageId: shared.pageId, reach: "link_only" });
    const source = await publish("/quiet", { reach: "link_only" });
    const target = await publish("/target");
    const guide = await publish("/guide");
    await publish("/index/former").then(({ pageId }) =>
      publish("/former-list", { pageId }),
    );

    await success(withdraw(source, target.release));
    await success(repair("/fixed", target.release));
    await success(repair("/worker-ok", guide.release));
    await success(repair("/plain", guide.release));

    const asked = [
      "/shared",
      "/quiet",
      "/fixed",
      "/worker-ok",
      "/plain",
      "/index/former",
    ];

    const check = async (expected: Record<string, string>) => {
      await expect(visited(asked)).resolves.toEqual(expected);
      await expect(links(asked)).resolves.toEqual(expected);
    };

    const open = {
      "/shared": "/shared-now",
      "/quiet": "/target",
      "/fixed": "/target",
      "/worker-ok": "/guide",
      "/plain": "/guide",
    };

    await check(open);
    await publish("/target", { pageId: target.pageId, reach: "link_only" });
    await check({
      "/shared": "/shared-now",
      "/worker-ok": "/guide",
      "/plain": "/guide",
    });
    await publish("/target", {
      pageId: target.pageId,
      workers: [id.workers.dnp],
    });
    await check({
      "/shared": "/shared-now",
      "/worker-ok": "/guide",
      "/plain": "/guide",
    });
    await publish("/target", { pageId: target.pageId });
    await check(open);
    await db.query(
      "update public.parties set do_not_publish=true where id=$1",
      [id.parties.ok],
    );
    await check({
      "/shared": "/shared-now",
      "/quiet": "/target",
      "/fixed": "/target",
      "/plain": "/guide",
    });
    await db.query(
      "update public.parties set display_name='Target Ok',public_alias='Field team' where id=$1",
      [id.parties.ok],
    );
    await publish("/target-ok", { pageId: target.pageId });
    await check({
      "/shared": "/shared-now",
      "/worker-ok": "/guide",
      "/plain": "/guide",
    });
  });

  it("answers no repaired or withdrawn address after a safety withdrawal, on another website or without the right to edit or publish", async () => {
    const source = await publish("/source");
    const target = await publish("/target");
    await success(repair("/fixed", target.release));
    await success(withdraw(source, target.release));
    const asked = ["/source", "/fixed"];
    const found = { "/source": "/target", "/fixed": "/target" };
    await expect(links(asked)).resolves.toEqual(found);
    await expect(links(asked, id.sites.a3)).resolves.toEqual({});
    await expect(links(asked, id.sites.inactive)).resolves.toBeNull();
    await expect(links(asked, id.sites.b)).resolves.toBeNull();
    await expect(links(asked, id.sites.b, id.TB)).resolves.toBeNull();

    const batch = (size: number) => [
      ...asked,
      ...Array.from({ length: size - 2 }, (_, index) => `/gap-${index}`),
    ];

    await expect(links(batch(500))).resolves.toEqual(found);
    await expect(links(batch(501))).resolves.toBeNull();
    await db.query("savepoint rights");
    await db.query(
      "update authz.memberships set staff_role='finance' where id=$1",
      [id.assignment],
    );
    await expect(links(asked)).resolves.toEqual(found);
    await db.query(
      "update authz.memberships set role='donor',staff_role=null where id=$1",
      [id.assignment],
    );
    await expect(links(asked)).resolves.toBeNull();
    await db.query("rollback to rights");

    for (const cause of ["manual", "worker_restriction"]) {
      await db.query("savepoint cleared");
      await db.query(
        "update public.site_release_heads set withdrawal_cause=$2,path=null where doc_id=$1",
        [source.pageId, cause],
      );
      await expect(visited(asked)).resolves.toEqual({ "/fixed": "/target" });
      await expect(links(asked)).resolves.toEqual({ "/fixed": "/target" });
      await db.query("rollback to cleared");
    }

    await db.query(
      "update public.site_release_heads set status='withdrawn',withdrawal_cause='worker_restriction',path=null,release_id=null where doc_id=$1",
      [target.pageId],
    );
    await expect(links(asked)).resolves.toEqual({});
    await publish("/target", { pageId: target.pageId });
    await expect(visited(asked)).resolves.toEqual(found);
    await expect(links(asked)).resolves.toEqual(found);
  });

  it("rejects patterns, owned paths, automatic edits and attempts to publish over a manual repair", async () => {
    const before = await publish("/automatic");
    const page = await publish("/destination", { pageId: before.pageId });

    for (const path of [
      "/",
      "/home",
      "/index/old",
      "/give/sarah",
      "/workers/team",
      "/help/about",
      "/missionaries/name",
      "/api/files",
      "/Upper",
      "/trailing/",
      "//external",
      "/test?new",
      "/a#b",
      "/a%20b",
      "/a/../b",
      "/*",
      "/a//b",
      "external",
      "https://example.org",
      `/${"a".repeat(81)}`,
    ]) {
      await expect(repair(path, page.release)).resolves.toMatchObject({
        code: "22023",
      });
    }

    for (const path of ["/automatic", "/destination", "/w-ok", "/p-closed"]) {
      await expect(repair(path, page.release)).resolves.toMatchObject({
        code: "23505",
      });
    }

    await expect(
      repair("/automatic", null, randomUUID()),
    ).resolves.toMatchObject({ code: "40001" });
    await success(repair("/manual", page.release));
    await expect(
      publish("/manual", { pageId: page.pageId }),
    ).rejects.toMatchObject({ hint: "address_reserved" });
  });

  it("refuses stale, private, cross-site and unsafe targets without changing the live source", async () => {
    const source = await publish("/source");
    const prior = await publish("/before");
    const target = await publish("/eligible", { pageId: prior.pageId });
    const second = await publish("/eligible", { site: id.sites.a3 });

    const foreign = await publish("/other", {
      site: id.sites.b,
      tenant: id.TB,
    });

    const secret = await publish("/secret", { reach: "link_only" });
    const unsafe = await publish("/unsafe", { workers: [id.workers.dnp] });
    const hidden = await publish("/unpublished");
    await success(withdraw(hidden));

    const special = await db.query<{ release_id: string }>(
      "select release_id from public.site_release_heads where site_id=$1 and path in ('/','/w-ok','/p-closed')",
      [site],
    );

    for (const release of [
      prior.release,
      second.release,
      foreign.release,
      secret.release,
      unsafe.release,
      hidden.release,
      ...special.rows.map((row) => row.release_id),
    ]) {
      await expect(repair("/former", release)).resolves.toMatchObject({
        code: "40001",
      });
      await expect(withdraw(source, release)).resolves.toMatchObject({
        code: "40001",
      });
    }

    await expect(withdraw(source, source.release)).resolves.toMatchObject({
      code: "40001",
    });

    const matches = await success(
      command(
        `web_studio_address_targets(${scope},${lit(source.pageId)},'eligible',0)`,
      ),
    );

    expect(matches).toEqual({
      pages: [
        { title: "Welcome", releaseId: target.release, path: "/eligible" },
      ],
      more: false,
    });
    await success(repair("/former", target.release));
    await expect(lookup("/former", id.hosts.a3)).resolves.toEqual([]);
    await success(withdraw(source, target.release));
    await publish("/shared", { pageId: target.pageId, reach: "link_only" });
    await expect(lookup("/former")).resolves.toEqual([]);
    await expect(lookup("/source")).resolves.toEqual([]);
    await publish("/restricted", {
      pageId: target.pageId,
      workers: [id.workers.dnp],
    });
    await expect(lookup("/former")).resolves.toEqual([]);
    await expect(lookup("/source")).resolves.toEqual([]);
  });

  it("pages only current listed English releases and never suggests a draft, another site or the page itself", async () => {
    const source = await publish("/school");

    const choose = (offset: number) =>
      success(
        command(
          `web_studio_address_targets(${scope},${lit(source.pageId)},'SCHOOL',${offset})`,
        ),
      );

    const pages = [];

    for (const number of [1, 2, 3, 4, 5, 6]) {
      const path = `/class-${number}`;
      const title = `School ${number}`;
      const page = await publish(path, { body: { title } });
      pages.push({ path, title, releaseId: page.release });
    }

    await publish("/school-elsewhere", { site: id.sites.a3 });
    await publish("/school-secret", { reach: "link_only" });
    await expect(choose(0)).resolves.toEqual({
      pages: pages.slice(0, 5),
      more: true,
    });
    await expect(choose(5)).resolves.toEqual({
      pages: pages.slice(5),
      more: false,
    });

    const allowed = (release: string) =>
      success(command(`web_studio_address_source(${scope},${lit(release)})`));

    await expect(allowed(source.release)).resolves.toBe(true);
    await success(withdraw(source));
    await expect(allowed(source.release)).resolves.toBe(false);
  });

  it("keeps a confirmation private to the publisher who made it and refuses another organization's website", async () => {
    const page = await publish("/welcome");
    const key = randomUUID();
    const other = randomUUID();
    const assignment = randomUUID();
    await success(repair("/former", page.release, null, key));
    await db.query("insert into auth.users(id) values ($1)", [other]);
    await db.query("delete from authz.memberships where user_id=$1", [other]);
    await db.query(
      "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active) values ($1,$2,$3,'staff','development',true)",
      [assignment, other, id.TA],
    );

    const publisher = keepAs(db, { other });

    const replay = await publisher(
      "authenticated",
      {
        sub: "other",
        headers: { "x-asym-tenant": id.TA, "x-asym-assignment": assignment },
      },
      `select public.repair_site_address(${scope},'/former',${lit(page.release)},null,${lit(key)})`,
    );

    expect(replay.code).toBe("23505");
    await expect(
      command(
        `web_studio_address_targets(${lit(id.TA)},${lit(id.sites.b)},null,'',0)`,
      ),
    ).resolves.toMatchObject({ code: "42501" });
    await expect(
      command(
        `repair_site_address(${lit(id.TB)},${lit(id.sites.b)},'/other',${lit(page.release)},null,${lit(key)})`,
      ),
    ).resolves.toMatchObject({ code: "42501" });
  });

  it("hides protected spellings from visitors and staff and clears repairs when the head is scrubbed", async () => {
    await db.query(
      "update public.parties set display_name='Jane Bailey',public_alias='Field team' where id=$1",
      [id.parties.ok],
    );

    const named = await publish("/staff-profile", {
      body: { title: "Jane Bailey" },
    });

    const search = () =>
      success(
        command(`web_studio_address_targets(${scope},null,'Jane Bailey',0)`),
      );

    await expect(search()).resolves.toMatchObject({
      pages: [
        {
          releaseId: named.release,
          title: "Jane Bailey",
          path: "/staff-profile",
        },
      ],
    });

    const old = await publish("/jane-bailey");
    const page = await publish("/our-team", { pageId: old.pageId });
    const key = randomUUID();
    const namedKey = randomUUID();

    const answers = async () => ({
      ordinary: readColumn(
        await success(repair("/ordinary", page.release, null, key)),
        "current",
      ),
      named: readColumn(
        await success(
          repair("/team/jane-bailey", page.release, null, namedKey),
        ),
        "current",
      ),
    });

    await expect(answers()).resolves.toEqual({ ordinary: true, named: true });
    await db.query(
      "update public.parties set security_level='restricted' where id=$1",
      [id.parties.ok],
    );

    const history = () =>
      success(
        command(`web_studio_old_addresses(${scope},${lit(page.pageId)},0)`),
      );

    await expect(history()).resolves.toEqual({
      rows: [{ path: "/ordinary", revision: key }],
      hidden: 2,
      more: false,
    });
    await expect(search()).resolves.toEqual({ pages: [], more: false });
    await expect(lookup("/team/jane-bailey")).resolves.toEqual([]);
    await expect(answers()).resolves.toEqual({ ordinary: true, named: false });
    await expect(
      repair("/jane-bailey/archive", page.release),
    ).resolves.toMatchObject({ code: "22023" });
    await db.query(
      "update public.site_release_heads set status='withdrawn', withdrawal_cause='worker_restriction',path=null,release_id=null where doc_id=$1",
      [page.pageId],
    );
    await expect(history()).resolves.toEqual({
      rows: [],
      hidden: 3,
      more: false,
    });
    await expect(withdraw(page, randomUUID())).resolves.toMatchObject({
      code: "40001",
    });

    const visible = await db.query(
      "select path from private.site_page_addresses where page_id=$1 and path is not null",
      [page.pageId],
    );

    expect(visible.rows).toEqual([]);
  });

  it("leaves an old address with a protected name out of the editor's link check when the name has a joining character", async () => {
    await db.query(
      "update public.parties set display_name=$2,public_alias='Field team' where id=$1",
      [id.parties.ok, "José\u200CAna Jones"],
    );

    const live = await publish("/our-team");
    const offline = await publish("/our-school");
    const named = ["/team/jose-ana-jones", "/school/jose-ana-jones"] as const;
    const ordinary = ["/people", "/pupils"] as const;

    for (const [index, page] of [live, offline].entries()) {
      await success(repair(named[index] ?? "", page.release));
      await success(repair(ordinary[index] ?? "", page.release));
    }

    await success(withdraw(offline));
    const paths = [...named, ...ordinary];

    const redirects = () => links(paths, site, id.TA, null, "redirects");

    const returning = () =>
      links(paths, site, id.TA, offline.pageId, "returning");

    await expect(redirects()).resolves.toEqual({
      [named[0]]: "repair",
      [ordinary[0]]: "repair",
    });
    await expect(returning()).resolves.toEqual({
      [named[1]]: "repair",
      [ordinary[1]]: "repair",
    });
    await db.query(
      "update public.parties set security_level='restricted' where id=$1",
      [id.parties.ok],
    );
    await expect(redirects()).resolves.toEqual({ [ordinary[0]]: "repair" });
    await expect(returning()).resolves.toEqual({ [ordinary[1]]: "repair" });
  });

  it.each(["site_address.replaced", "site_release.withdrawn"])(
    "rolls back the book, receipt and withdrawal together if the %s audit cannot be written",
    async (action) => {
      const source = await publish("/source");
      const target = await publish("/target");
      await db.query(`create function pg_temp.reject_address_audit() returns trigger language plpgsql as $$
      begin raise exception 'Audit unavailable'; end $$;
      create trigger reject_address_audit before insert on public.audit_logs for each row
      when (new.action in ('site_address.repaired',${lit(action)})) execute function pg_temp.reject_address_audit()`);

      const key = randomUUID();
      const create = () => repair("/former", target.release, null, key);
      await expect(create()).resolves.toMatchObject({ code: "P0001" });
      await expect(withdraw(source, target.release)).resolves.toMatchObject({
        code: "P0001",
      });
      await expect(lookup("/former")).resolves.toEqual([]);
      await expect(lookup("/source")).resolves.toEqual([]);
      await db.query("drop trigger reject_address_audit on public.audit_logs");
      await success(create());
      await success(withdraw(source, target.release));
      await expect(lookup("/source")).resolves.toEqual([{ path: "/target" }]);

      const recorded = await db.query(
        `select action, details->'database_profile' as profile from public.audit_logs
          where tenant_id = $1 and action like any (array['site_address.%', 'site_release.withdrawn'])
          order by action`,
        [id.TA],
      );

      expect(recorded.rows).toEqual(
        [
          "site_address.repaired",
          "site_address.replaced",
          "site_release.withdrawn",
        ].map((name) => ({ action: name, profile: CAPACITY_PROFILE.version })),
      );
    },
  );

  it("requires the current publishing grant again even for a replay and does not grant direct reads", async () => {
    const page = await publish("/welcome");
    const key = randomUUID();
    const create = () => repair("/former", page.release, null, key);
    await success(create());
    await db.query(
      "update authz.memberships set is_active=false,revoked_at=now() where id=$1",
      [id.assignment],
    );
    await expect(create()).resolves.toMatchObject({ code: "42501" });
    await expect(
      command(`web_studio_old_addresses(${scope},${lit(page.pageId)},0)`),
    ).resolves.toMatchObject({ code: "42501" });

    for (const role of ["authenticated", "anon", "service_role"]) {
      await expect(
        run(role, {}, "select * from private.site_address_receipts"),
      ).resolves.toMatchObject({ code: "42501" });
    }
  });
});

describe.skipIf(!ADMIN_URL)("A withdrawal while other people publish", () => {
  type Studio = ReturnType<typeof webStudio>;

  type Pages = Record<"root" | "source" | "target", Published>;

  async function withSessions(
    scenario: (
      clients: { first: Client; second: Client; admin: Client },
      id: AdmissionIds,
    ) => Promise<void>,
  ) {
    const id = admissionIds();
    const admin = new Client({ connectionString: ADMIN_URL });
    const first = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });
    await admin.connect();

    try {
      await admin.query(
        "insert into public.tenants(id,name,slug) values ($1::uuid,'Address race','address-race-' || $1::text)",
        [id.TA],
      );
      await admin.query(
        "insert into public.legal_entities(id,tenant_id,name,country_code,currency,legal_name) values ($1,$1,'Race','US','usd','Race')",
        [id.TA],
      );
      await admin.query(
        "insert into auth.users(id,email,email_confirmed_at) values ($1::uuid,'address-race-' || $1::text || '@example.test',now())",
        [id.user],
      );
      await admin.query("delete from authz.memberships where user_id=$1", [
        id.user,
      ]);
      await admin.query(
        "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active) values ($1,$2,$3,'staff','development',true)",
        [id.assignment, id.user, id.TA],
      );
      await admin.query(
        "insert into public.sites(id,tenant_id,name,is_default,status) values ($1,$2,'Race',false,'active')",
        [id.sites.a, id.TA],
      );
      await admin.query(
        claimSql({ host: id.hosts.a, tenant: id.TA, site: id.sites.a }),
      );
      await first.connect();
      await second.connect();
      await scenario({ first, second, admin }, id);
    } finally {
      await first.end().catch(() => undefined);
      await second.end().catch(() => undefined);
      await admin.query("rollback").catch(() => undefined);

      for (const table of [
        "private.staff_session_proofs",
        "public.audit_logs",
        "public.site_domains",
        "public.site_release_heads",
        "public.site_releases",
        "public.publish_intents",
        "public.sites",
        "public.giving_target_entity_locks",
        "authz.memberships",
        "public.profiles",
        "public.legal_entities",
      ]) {
        await admin.query(`delete from ${table} where tenant_id=$1`, [id.TA]);
      }

      await admin.query("delete from public.tenants where id=$1", [id.TA]);
      await admin.query("delete from authz.memberships where user_id=$1", [
        id.user,
      ]);
      await admin.query(
        "delete from public.profiles where id=$1 or user_id=$1",
        [id.user],
      );
      await admin.query("delete from auth.users where id=$1", [id.user]);
      await admin.end();
    }
  }

  it.each([
    {
      change: "waits for another move of the parent and then succeeds",
      act: (studio: Studio, { root }: Pages) =>
        studio.publishAt(root.pageId, "news"),
      message: "",
      withdrawals: 1,
      visitors: { "/about/team": "/next", "/work/team": "/next" },
    },
    {
      change: "takes effect once when the same confirmation arrives twice",
      act: (studio: Studio, { source, target }: Pages) =>
        studio.conflict(source, target.release),
      message: "",
      withdrawals: 1,
      visitors: { "/about/team": "/next", "/work/team": "/next" },
    },
    {
      change: "stops when the moved source has just gone offline",
      act: (studio: Studio, { source }: Pages) =>
        studio.success(studio.withdraw(source)),
      message: "conflict live_release_changed",
      withdrawals: 1,
      visitors: {},
    },
    {
      change: "stops when the moved source has just been published again",
      act: (studio: Studio, { source }: Pages) =>
        studio.publishAt(source.pageId, "work/team"),
      message: "conflict live_release_changed",
      withdrawals: 0,
      visitors: { "/about/team": "/work/team" },
    },
    {
      change: "stops when the destination has just gone offline",
      act: (studio: Studio, { target }: Pages) =>
        studio.success(studio.withdraw(target)),
      message: "conflict destination_changed",
      withdrawals: 1,
      visitors: { "/about/team": "/work/team" },
    },
    {
      change: "stops when the destination has just been published again",
      act: (studio: Studio, { target }: Pages) =>
        studio.publishAt(target.pageId, "next"),
      message: "conflict destination_changed",
      withdrawals: 0,
      visitors: { "/about/team": "/work/team" },
    },
  ])(
    "$change",
    async ({ act, message, withdrawals, visitors }) => {
      await withSessions(async ({ first, second, admin }, id) => {
        const [writer, rival, setup] = [first, second, admin].map((client) =>
          webStudio(client, id),
        );

        if (!writer || !rival || !setup) {
          throw new Error("Expected three sessions");
        }

        await admin.query("begin");
        const root = await setup.publish("/about");
        const source = await setup.publish("/about/team");
        const target = await setup.publish("/next");
        await setup.publishAt(root.pageId, "work");
        await admin.query("commit");

        const holder = await backendPid(first);
        const waiter = await backendPid(second);
        await first.query("begin");
        await second.query("begin");
        await act(writer, { root, source, target });
        const pending = rival.conflict(source, target.release);
        await waitsOn(admin, waiter, holder);
        await first.query("commit");
        await expect(pending).resolves.toMatchObject({ message });
        await second.query("commit");

        const recorded = await admin.query(
          "select count(*)::int from public.audit_logs where tenant_id=$1 and action='site_release.withdrawn'",
          [id.TA],
        );

        expect(recorded.rows).toEqual([{ count: withdrawals }]);
        await admin.query("begin");
        await expect(
          setup.visited(["/about/team", "/work/team"]),
        ).resolves.toEqual(visitors);
        await admin.query("rollback");
      });
    },
    30_000,
  );
});
