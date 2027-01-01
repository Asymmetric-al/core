import { randomUUID } from "node:crypto";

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
  vi,
} from "vitest";
import { z } from "zod";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { readSavedMenu } from "../../../../apps/admin/src/cms/preview/saved-menu";
import { serializeNavigationForPublish } from "../../../../apps/admin/src/cms/publish-serializer";
import { isString } from "../../../../apps/admin/lib/value-guards";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { readPublicSite } from "../../../../packages/api/src/cms/public";
import {
  readLinksToPage,
  readMenuPreview,
} from "../../../../packages/api/src/cms/publish/reads";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { claimSql } from "../issue-2676/site-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  migration,
  who,
} from "./harness";
import type { Who } from "./harness";
import { insertRelease, releaseState } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type PageChange = Partial<Parameters<typeof insertRelease>[2]>;

type Menu = ReturnType<typeof serializeNavigationForPublish>;

type Purpose = "primary" | "footer";

const ANSWERS_IN_ROWS = new Set([
  "admit_public_request_v2",
  "read_public_site",
  "web_studio_live_site_pages",
  "web_studio_publish_hosts",
]);

describe.skipIf(!ADMIN_URL)("Previewing a saved menu", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = fixtureIds();
  const run = keepAs(db, id);
  const editor = who(id, "UST", "mST", "TA");
  const site = randomUUID();
  const host = `menu-${site}.example.test`;
  const siteName = "Harbor Light Mission";
  let homePage = "";
  let about = "";
  let team = "";
  let story = "";

  async function addSite(
    name: string,
    tenant = id.TA,
    website: string = randomUUID(),
  ) {
    await db.query(
      "insert into public.sites (id, tenant_id, name, status) values ($1, $2, $3, 'active')",
      [website, tenant, name],
    );

    return website;
  }

  async function addFund(tenant = id.TA) {
    const fund = randomUUID();
    await db.query(
      `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility)
       values ($1, $2, $2, 'Wells', true, 'organization', 'listed')`,
      [fund, tenant],
    );

    return fund;
  }

  async function showPage(path: string, change: PageChange = {}) {
    const release = await insertRelease(
      db,
      change.tenant === id.TB
        ? { user: id.UBS, assignment: id.mBS }
        : { user: id.UST, assignment: id.mST },
      { tenant: id.TA, site, kind: "page", path, ...change },
    );

    const { rows } = await db.query(
      "select doc_id from public.site_releases where id = $1",
      [release],
    );

    return readText(readColumn(rows[0], "doc_id"));
  }

  const json = (value: unknown) => lit(JSON.stringify(value));

  const overPostgres =
    (role: "anon" | "authenticated", person: Partial<Who>): typeof fetch =>
    async (input, init) => {
      const command = postgrestRequestUrl(input).pathname.split("/").at(-1);

      const values = Object.entries(
        await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
      ).map(([name, value]) => {
        const list = z.array(z.string()).safeParse(value);

        return list.success
          ? `${name}=>array[${list.data.map(lit).join(",")}]::text[]`
          : `${name}=>${value === null || isString(value) ? lit(value) : json(value)}`;
      });

      const call = `public.${command}(${values.join(",")})`;

      const reply = await run(
        role,
        person,
        ANSWERS_IN_ROWS.has(command ?? "")
          ? `select jsonb_agg(answer) as answer from (select * from ${call}) answer`
          : `select ${call} as answer`,
      );

      return reply.code === null
        ? Response.json(readColumn(reply.rows[0], "answer"))
        : Response.json(
            { code: reply.code, message: reply.message },
            { status: 400 },
          );
    };

  async function save(items: JsonBodyObject[], purpose: Purpose = "primary") {
    const live = await run(
      "authenticated",
      editor,
      `select doc_id, path from public.web_studio_live_site_pages(${lit(id.TA)},${lit(site)},'en')`,
    );

    expect(live.code, live.message).toBeNull();

    return serializeNavigationForPublish(
      { label: "Saved menu", purpose, items },
      new Map(
        live.rows.map((page) => [
          readText(readColumn(page, "doc_id")),
          readText(readColumn(page, "path")),
        ]),
      ),
      undefined,
      new Set([host]),
    );
  }

  async function publish({ body }: Pick<Menu, "body">) {
    const menu = lit(randomUUID());

    const requested = await run(
      "authenticated",
      editor,
      `select public.request_site_publish(${lit(id.TA)},${lit(site)},null,null,null,null,null,null,'{}','{}',${menu},now(),null,'en',p_navigation_body=>${json(body)}) as receipt`,
    );

    expect(requested.code, requested.message).toBeNull();

    const intent = readText(
      readColumn(requested.rows[0], "receipt", "intent_id"),
    );

    const released = await run(
      "service_role",
      {},
      `select public.fulfil_site_publish(${lit(intent)},null,null,null,null,'{}','{}','{}',${menu},now(),${json(body)},repeat('a',64)) as receipt`,
    );

    expect(released.code, released.message).toBeNull();
  }

  const preview = (
    { body }: { body: unknown },
    purpose: Purpose = "primary",
    siteId: string = site,
  ) =>
    readMenuPreview(
      createFakeSupabaseClient(overPostgres("authenticated", editor)),
      { tenantId: id.TA, siteId, body, purpose },
    );

  async function visitorsSee(purpose: Purpose = "primary") {
    const shown = await readPublicSite(host);

    return {
      siteName: shown?.name,
      items: (purpose === "footer" ? shown?.footerMenu : shown?.menu) ?? [],
    };
  }

  beforeAll(async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", FAKE_SUPABASE_URL);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
    vi.stubGlobal("fetch", overPostgres("anon", {}));
    await db.connect();
    await db.query("begin");
    await db.query(fixtureSql(id));
    await addSite(siteName, id.TA, site);
    await db.query(claimSql({ host, tenant: id.TA, site }));
    await db.query(
      "update public.sites set primary_domain = $2 where id = $1",
      [site, host],
    );
    homePage = await showPage("/");
    about = await showPage("/about");
    team = await showPage("/about/team");
    story = await showPage("/about/story");
  }, 60_000);

  beforeEach(async () => {
    await db.query("savepoint scenario");
  });

  afterEach(async () => {
    await db.query("rollback to savepoint scenario");
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await db.query("rollback");
    await db.end();
  });

  const grouped = (label = "Meet the team") => [
    { label: "Home", sitePath: "/" },
    { kind: "group", label: "About", links: [{ label, page: team }] },
    { label: "Partner", href: "https://partner.example/", openInNewTab: true },
  ];

  it.each<[Purpose, string]>([
    ["primary", "Meet the team"],
    ["footer", "Our people"],
  ])(
    "follows a renamed page to its parent's new address in a group of the %s menu and keeps its saved label, saved before the move or after it",
    async (purpose, label) => {
      const before = await save(grouped(label), purpose);
      await publish(before);
      await showPage("/who-we-are", { pageId: about });
      await showPage("/who-we-are/team", {
        pageId: team,
        body: { title: "Our staff" },
      });

      const shown = {
        siteName,
        items: [
          { label: "Home", href: "/" },
          { label: "About", items: [{ label, href: "/who-we-are/team" }] },
          {
            label: "Partner",
            href: "https://partner.example/",
            opensInNewTab: true,
          },
        ],
      };

      const after = await save(grouped(label), purpose);

      await expect(visitorsSee(purpose)).resolves.toEqual(shown);
      await expect(preview(before, purpose)).resolves.toEqual(shown);
      await expect(preview(after, purpose)).resolves.toEqual(shown);
    },
  );

  const protect = "security_level_source = 'unreviewed_default'";
  const release = "security_level_source = 'manual', do_not_publish = false";

  const setWorker = (change: string) =>
    db.query(`update public.parties set ${change} where id = $1`, [id.pMA]);

  it.each<[string, (page: string, path: string) => Promise<void>]>([
    [
      "is only shared by link",
      async (page, path) => {
        await showPage(path, { pageId: page, reach: "link_only" });
      },
    ],
    [
      "is taken down",
      async (page) => {
        await db.query(
          "update public.site_release_heads set status = 'withdrawn', withdrawal_cause = 'manual', release_id = null, path = null where doc_id = $1",
          [page],
        );
      },
    ],
    [
      "shows a worker who may not be shown now",
      async (page, path) => {
        await showPage(path, { pageId: page, workers: [id.mA] });
        await setWorker(protect);
      },
    ],
  ])(
    "leaves out a page that %s, then its group once nothing is left in it, exactly as the public site does",
    async (_reason, hide) => {
      await setWorker(release);

      const footer = await save(
        [
          {
            kind: "group",
            label: "About",
            links: [
              { label: "Meet the team", page: team },
              { label: "Our story", page: story },
            ],
          },
          { label: "Privacy", sitePath: "/privacy" },
        ],
        "footer",
      );

      await publish(footer);

      const privacy = { label: "Privacy", href: "/privacy" };

      const oneLeft = {
        siteName,
        items: [
          {
            label: "About",
            items: [{ label: "Our story", href: "/about/story" }],
          },
          privacy,
        ],
      };

      await hide(team, "/about/team");
      await expect(visitorsSee("footer")).resolves.toEqual(oneLeft);
      await expect(preview(footer, "footer")).resolves.toEqual(oneLeft);

      await hide(story, "/about/story");
      await expect(visitorsSee("footer")).resolves.toEqual({
        siteName,
        items: [privacy],
      });
      await expect(preview(footer, "footer")).resolves.toEqual({
        siteName,
        items: [privacy],
      });
    },
  );

  const workerAddress = `https://${host}/workers/${id.mA}`;

  it.each<[string, string, string, () => Promise<JsonBodyObject>]>([
    [
      "leads to the page of a worker who may not be shown now",
      protect,
      "/field-worker",
      async () => ({
        page: await showPage("/field-worker", {
          subject: { kind: "missionary", worker: id.mA },
        }),
      }),
    ],
    [
      "leads straight to a worker who has become restricted",
      "security_level = 'restricted', public_alias = 'A friend'",
      workerAddress,
      () => Promise.resolve({ href: workerAddress }),
    ],
  ])(
    "confirms an empty menu when the public site withholds the whole menu, because it %s",
    async (_reason, change, href, destination) => {
      await setWorker(release);

      const menu = await save([
        { label: "Home", sitePath: "/" },
        { label: "Our worker", ...(await destination()) },
      ]);

      await publish(menu);

      const shown = {
        siteName,
        items: [
          { label: "Home", href: "/" },
          { label: "Our worker", href },
        ],
      };

      await expect(visitorsSee()).resolves.toEqual(shown);
      await expect(preview(menu)).resolves.toEqual(shown);

      await setWorker(change);
      await expect(visitorsSee()).resolves.toEqual({ siteName, items: [] });
      await expect(preview(menu)).resolves.toEqual({ siteName, items: [] });
    },
  );

  it("leaves out only the link that gives to a fund which has closed, as the public site does", async () => {
    const fund = await addFund();
    const give = `https://${host}/checkout?fund_id=${fund}`;

    const menu = await save([
      { label: "Give to wells", href: give },
      { label: "Meet the team", page: team },
    ]);

    await publish(menu);

    const open = {
      siteName,
      items: [
        { label: "Give to wells", href: give },
        { label: "Meet the team", href: "/about/team" },
      ],
    };

    await expect(visitorsSee()).resolves.toEqual(open);
    await expect(preview(menu)).resolves.toEqual(open);

    await db.query("update public.funds set is_active = false where id = $1", [
      fund,
    ]);
    await expect(visitorsSee()).resolves.toEqual({
      siteName,
      items: open.items.slice(1),
    });
    await expect(preview(menu)).resolves.toEqual({
      siteName,
      items: open.items.slice(1),
    });
  });

  it("keeps a link to this website in the same tab, and knows no address of its own before the website is live", async () => {
    const own = `https://${host}/privacy`;

    const menu = await save([
      { label: "Privacy", href: own, openInNewTab: true },
      { label: "Meet the team", page: team },
    ]);

    await publish(menu);

    const [privacy, people] = [
      { label: "Privacy", href: own },
      { label: "Meet the team", href: "/about/team" },
    ];

    await expect(visitorsSee()).resolves.toEqual({
      siteName,
      items: [privacy, people],
    });
    await expect(preview(menu)).resolves.toEqual({
      siteName,
      items: [privacy, people],
    });

    await db.query(
      "update public.sites set primary_domain = null where id = $1",
      [site],
    );
    await expect(preview(menu)).resolves.toEqual({
      siteName,
      items: [{ ...privacy, opensInNewTab: true }, people],
    });
  });

  it("never shows a page of another website of the same organization", async () => {
    const other = await addSite("Second website");
    await showPage("/about/team", { site: other });

    await expect(
      preview(await save(grouped()), "primary", other),
    ).resolves.toEqual({
      siteName: "Second website",
      items: [
        { label: "Home", href: "/" },
        {
          label: "Partner",
          href: "https://partner.example/",
          opensInNewTab: true,
        },
      ],
    });
  });

  const ask = (
    body: unknown,
    {
      role = "authenticated",
      person = editor,
      tenant = id.TA,
      website = site,
    }: {
      role?: string;
      person?: Partial<Who>;
      tenant?: string;
      website?: string;
    } = {},
  ) =>
    run(
      role,
      person,
      `select public.web_studio_menu_preview(${lit(tenant)},${lit(website)},${json(body)}) as answer`,
    );

  const nothing = { code: null, rows: [{ answer: null }] };

  it.each([
    ["a missionary", "UM", "mM", "TA"],
    ["a donor", "UDA", "mDA", "TA"],
    ["an editor of another organization", "UBS", "mBS", "TB"],
    ["a colleague who left", "U_hr", "m_hr", "TA"],
  ] as const)(
    "confirms nothing to %s",
    async (_person, user, assignment, tenant) => {
      const { body } = await save(grouped());
      const person = who(id, user, assignment, tenant);

      await db.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [id.m_hr],
      );
      await expect(ask(body, { person })).resolves.toMatchObject(nothing);
      await expect(
        ask(body, { person, tenant: id[tenant] }),
      ).resolves.toMatchObject(nothing);
    },
  );

  async function openAs(person: Who, items: JsonBodyObject[]) {
    const payload = new BasePayload();
    payload.config = await (
      await import("../../../../apps/admin/payload.config")
    ).default;

    return [
      await createPayloadRequest({ payload }),
      {
        client: createFakeSupabaseClient(overPostgres("authenticated", person)),
        tenantId: id.TA,
      },
      { tenant: id.TA, site, label: "Saved menu", purpose: "primary", items },
    ] as const;
  }

  const readAs = async (person: Who, items: JsonBodyObject[]) =>
    await readSavedMenu(...(await openAs(person, items)));

  const typed = [{ label: "Our people", href: `https://${host}/about/team` }];

  const colleague = who(id, "U_member_care", "m_member_care", "TA");

  const askOldAddress = (person: Who) =>
    run(
      "authenticated",
      person,
      `select public.web_studio_page_links(${lit(id.TA)},${lit(site)},array['/about/team']) as answer`,
    );

  async function editorsSee(items: JsonBodyObject[]) {
    const shown = [];

    for (const person of [colleague, editor]) {
      const saved = await readAs(person, items);
      shown.push(saved.status === "ready" ? await preview(saved) : saved);
    }

    return shown;
  }

  const moved = {
    code: null,
    rows: [{ answer: { links: { "/about/team": "/who-we-are/team" } } }],
  };

  async function moveTeam() {
    await showPage("/who-we-are", { pageId: about });
    await showPage("/who-we-are/team", { pageId: team });
  }

  it("reads a menu that uses an address its page has left for a colleague who may edit but not publish, as for a publisher", async () => {
    await moveTeam();

    const saved = await readAs(colleague, typed);

    expect(saved).toMatchObject({
      status: "ready",
      siteId: site,
      body: {
        items: [
          { label: "Our people", href: `https://${host}/who-we-are/team` },
        ],
      },
    });
    await expect(readAs(editor, typed)).resolves.toEqual(saved);
  });

  it("keeps showing a saved menu to an editor after pages in it were taken down, without their links and the group left empty, as visitors get it", async () => {
    const camp = await showPage("/camp");

    const items = [
      { label: "Our people", page: team },
      {
        kind: "group",
        label: "Summer",
        links: [{ label: "Camp", page: camp }],
      },
      { label: "Our story", page: story },
    ];

    const before = await readAs(editor, items);

    if (before.status !== "ready") {
      throw new Error("This menu could not be prepared.");
    }

    await publish(before);

    for (const page of [team, camp]) {
      const answer = await run(
        "authenticated",
        editor,
        `select public.withdraw_site_release(${lit(id.TA)},${lit(site)},'page',${lit(page)},'en','Season ended',release_id)
           from public.site_release_heads where doc_id = ${lit(page)}`,
      );

      expect(answer.code, answer.message).toBeNull();
    }

    const shown = {
      siteName,
      items: [{ label: "Our story", href: "/about/story" }],
    };

    await expect(visitorsSee()).resolves.toEqual(shown);
    await expect(editorsSee(items)).resolves.toEqual([shown, shown]);
  });

  it("keeps showing a saved menu to an editor after a page in it became the home page, which the menu names already, as visitors get it", async () => {
    const items = [
      { label: "Home", sitePath: "/" },
      { label: "Our story", page: story },
      { label: "Privacy", sitePath: "/privacy" },
    ];

    const before = await readAs(editor, items);

    if (before.status !== "ready") {
      throw new Error("This menu could not be prepared.");
    }

    await publish(before);
    await showPage("/former-home", { pageId: homePage });
    await showPage("/", { pageId: story });

    const shown = {
      siteName,
      items: [
        { label: "Home", href: "/" },
        { label: "Privacy", href: "/privacy" },
      ],
    };

    await expect(visitorsSee()).resolves.toEqual(shown);
    await expect(editorsSee(items)).resolves.toEqual([shown, shown]);
  });

  const addressOf = (path: string) => `https://${host}${path}`;

  async function moveRepairAndReplace() {
    await moveTeam();

    const camp = await showPage("/camp");

    const { rows } = await db.query(
      `select path, doc_id as page, release_id as release
         from public.site_release_heads where site_id = $1 and doc_kind = 'page'`,
      [site],
    );

    const live = new Map(
      rows.map((row) => [
        readText(readColumn(row, "path")),
        {
          page: readText(readColumn(row, "page")),
          release: lit(readText(readColumn(row, "release"))),
        },
      ]),
    );

    const scope = `${lit(id.TA)},${lit(site)}`;

    for (const command of [
      `repair_site_address(${scope},'/our-story',${live.get("/about/story")?.release},null,${lit(randomUUID())})`,
      `withdraw_site_page_to(${scope},${lit(camp)},'Camp ended',${live.get("/camp")?.release},${live.get("/who-we-are/team")?.release})`,
    ]) {
      const answer = await run(
        "authenticated",
        editor,
        `select public.${command}`,
      );

      expect(answer.code, answer.message).toBeNull();
    }

    return { camp, home: live.get("/")?.page ?? "" };
  }

  it("shows the page behind an address that it left or that was repaired by hand, and leaves out one whose page was replaced, as visitors get them", async () => {
    await moveRepairAndReplace();

    const saved = await readAs(editor, [
      { label: "Our people", href: addressOf("/about/team?from=menu#dates") },
      { label: "Our story", href: addressOf("/our-story") },
      { label: "Camp", href: addressOf("/camp") },
      {
        kind: "group",
        label: "Summer",
        links: [{ label: "Camp dates", href: addressOf("/camp#dates") }],
      },
    ]);

    if (saved.status !== "ready") {
      throw new Error("This menu could not be prepared.");
    }

    await publish(saved);

    const shown = {
      siteName,
      items: [
        {
          label: "Our people",
          href: addressOf("/who-we-are/team?from=menu#dates"),
        },
        { label: "Our story", href: addressOf("/about/story") },
      ],
    };

    await expect(visitorsSee()).resolves.toEqual(shown);
    await expect(preview(saved)).resolves.toEqual(shown);
  });

  const draftLinks = (
    page: string,
    hrefs: string[],
    person = colleague,
    website: string = site,
    tenant = id.TA,
  ) =>
    run(
      "authenticated",
      person,
      `select public.web_studio_links_to_page(${lit(tenant)}, ${lit(website)}, ${lit(page)}, array[${hrefs.map(lit).join(",")}]::text[]) as answer`,
    );

  it("answers only an editor about pages of the selected website and organization", async () => {
    const other = await addSite("Another organization", id.TB);

    const foreign = await showPage("/about/team", {
      tenant: id.TB,
      site: other,
    });

    const hrefs = ["/about/team"];

    await expect(draftLinks(team, hrefs)).resolves.toMatchObject({
      code: null,
      rows: [{ answer: hrefs }],
    });

    for (const person of [
      who(id, "UM", "mM", "TA"),
      who(id, "UDA", "mDA", "TA"),
      who(id, "UBS", "mBS", "TB"),
    ]) {
      await expect(draftLinks(team, hrefs, person)).resolves.toMatchObject(
        nothing,
      );
    }

    for (const tenant of [id.TA, id.TB]) {
      await expect(
        draftLinks(foreign, hrefs, colleague, other, tenant),
      ).resolves.toMatchObject(nothing);
    }

    await expect(draftLinks(foreign, hrefs)).resolves.toMatchObject({
      code: null,
      rows: [{ answer: [] }],
    });
  });

  it("keeps a page’s former address when it becomes Home, while / belongs to no page", async () => {
    const website = await addSite("New home");
    const pageId = await showPage("/welcome", { site: website });
    await showPage("/", { site: website, pageId });

    await expect(
      draftLinks(pageId, ["/", "/welcome"], colleague, website),
    ).resolves.toMatchObject({
      code: null,
      rows: [{ answer: ["/welcome"] }],
    });
  });

  it("accepts 500 links and refuses 501, even when the same link repeats", async () => {
    const hrefs = Array.from({ length: 500 }, () => "/about/team");

    const accepted = await draftLinks(team, hrefs);

    expect(accepted.code, accepted.message).toBeNull();
    expect(readColumn(accepted.rows[0], "answer")).toContain("/about/team");
    await expect(
      draftLinks(team, [...hrefs, "/about/team"]),
    ).resolves.toMatchObject(nothing);
  });

  it("keeps the links of a page taken offline by hand, including a repaired address, but no links after a safety withdrawal", async () => {
    await moveRepairAndReplace();

    const hrefs = ["/about/story", "/our-story"];

    for (const cause of ["manual", "worker_restriction"]) {
      await db.query(
        "update public.site_release_heads set status = 'withdrawn', withdrawal_cause = $1, release_id = null where doc_id = $2",
        [cause, story],
      );

      await expect(draftLinks(story, hrefs)).resolves.toMatchObject({
        code: null,
        rows: [{ answer: cause === "manual" ? hrefs : [] }],
      });
    }
  });

  it("returns each typed link to the live address with its query intact", async () => {
    const address = addressOf("/about/team?from=River%20Sparrow");
    const hrefs = ["/about/team", address];

    await setWorker(`display_name = 'River Sparrow', ${release}`);
    await expect(draftLinks(team, hrefs)).resolves.toMatchObject({
      code: null,
      rows: [{ answer: hrefs }],
    });

    await setWorker("do_not_publish = true");
    await expect(draftLinks(team, hrefs)).resolves.toMatchObject({
      code: null,
      rows: [{ answer: hrefs }],
    });
    await expect(draftLinks(team, [address])).resolves.toMatchObject({
      code: null,
      rows: [{ answer: [address] }],
    });
  });

  it("screens the stored former path and keeps the current address", async () => {
    await setWorker(`display_name = 'River Sparrow', ${release}`);
    const path = "/river-sparrow";
    const pageId = await showPage(path);
    const hrefs = [path, addressOf(`${path}?from=menu`), "/people"];

    await showPage("/people", { pageId });
    await expect(draftLinks(pageId, hrefs)).resolves.toMatchObject({
      code: null,
      rows: [{ answer: hrefs }],
    });

    await setWorker("do_not_publish = true");
    await expect(draftLinks(pageId, hrefs)).resolves.toMatchObject({
      code: null,
      rows: [{ answer: ["/people"] }],
    });
    await expect(draftLinks(pageId, [path, "/nowhere"])).resolves.toMatchObject(
      {
        code: null,
        rows: [{ answer: [] }],
      },
    );
  });

  it("finds the page behind each typed address of a draft by the same rule as the public menu", async () => {
    await setWorker(release);

    const showMoved = async (path: string, now: PageChange, before = now) => {
      const pageId = await showPage(path, before);
      await showPage(`${path}-today`, { ...now, pageId });

      return pageId;
    };

    const crew = await showMoved("/crew", {
      subject: { kind: "missionary", worker: id.mA },
    });

    const wells = await showMoved("/wells", {
      subject: { kind: "project", fund: await addFund() },
    });

    const retreat = await showMoved("/retreat", { reach: "link_only" }, {});
    const { camp, home } = await moveRepairAndReplace();

    const pages = [
      { page: team, own: ["/who-we-are/team?from=menu#dates", "/about/team"] },
      { page: story, own: ["/our-story", "/about/story"] },
      { page: crew, own: ["/crew", "/crew-today"] },
      { page: wells, own: ["/wells"] },
      { page: retreat, own: ["/retreat"] },
      { page: camp, own: ["/camp"] },
      { page: about, own: [] },
      { page: home, own: [] },
    ];

    const links = [
      ...pages.flatMap(({ own }) => own.map(addressOf)),
      addressOf("/nowhere"),
      addressOf("/"),
      "https://partner.example/about/team",
    ].map((href) => ({ label: "Open", href }));

    const client = createFakeSupabaseClient(
      overPostgres("authenticated", colleague),
    );

    const hrefs = links.map(({ href }) => href);
    const visited: Set<string>[] = [];
    const found: Awaited<ReturnType<typeof readLinksToPage>>[] = [];

    for (const { page } of pages) {
      const { rows } = await db.query(
        `select link->>'href' as href
           from jsonb_array_elements($1::jsonb) as link
          cross join lateral private.menu_link_page(
            (select r from public.site_releases as r where r.site_id = $2 limit 1), link
          ) as target
          where target.page_id = $3`,
        [JSON.stringify(links), site, page],
      );

      visited.push(
        new Set(rows.map((row) => readText(readColumn(row, "href")))),
      );
      found.push(
        await readLinksToPage(client, {
          tenantId: id.TA,
          siteId: site,
          pageId: page,
          hrefs,
        }),
      );
    }

    const expected = pages.map(({ own }) => new Set(own.map(addressOf)));

    expect(visited).toEqual(expected);
    expect(found).toEqual(expected);
  });

  it.each([
    ["a missionary", "UM", "mM"],
    ["a donor", "UDA", "mDA"],
  ] as const)(
    "tells %s, who may neither edit nor publish, nothing about an address a page has left",
    async (_person, user, assignment) => {
      await moveTeam();
      await expect(askOldAddress(colleague)).resolves.toMatchObject(moved);
      await expect(
        askOldAddress(who(id, user, assignment, "TA")),
      ).resolves.toMatchObject(nothing);
    },
  );

  it("rolls back to an answer for publishers only, and applies again with the same rule, owner and grants", async () => {
    await moveTeam();

    const forward = migration("_al1357_menu_preview");

    const installed = async () => {
      const { rows } = await db.query(
        `select pg_get_functiondef(oid) as source, proowner::regrole::text as owner, proacl::text as grants
           from pg_catalog.pg_proc where proname in ('web_studio_page_links', 'web_studio_menu_preview')
          order by proname`,
      );

      return rows as unknown[];
    };

    const before = await installed();
    expect(before).toHaveLength(2);

    await db.query(migrationBody(forward.replace(/([^/]+)$/, "rollback_$1")));
    await expect(installed()).resolves.toHaveLength(1);
    await expect(askOldAddress(colleague)).resolves.toMatchObject(nothing);
    await expect(askOldAddress(editor)).resolves.toMatchObject(moved);

    await db.query(migrationBody(forward));
    await expect(installed()).resolves.toEqual(before);
    await expect(askOldAddress(colleague)).resolves.toMatchObject(moved);
  });

  it("answers the same about another organization's website and one that does not exist, and refuses visitors", async () => {
    const foreign = await addSite("Not yours", id.TB);
    const { body } = await save(grouped());

    await expect(ask(body)).resolves.toMatchObject({
      code: null,
      rows: [{ answer: { name: siteName } }],
    });

    for (const scope of [
      { website: foreign },
      { website: randomUUID() },
      { tenant: id.TB, website: foreign },
      { tenant: id.TB },
      { tenant: randomUUID() },
    ]) {
      await expect(ask(body, scope)).resolves.toMatchObject(nothing);
    }

    await expect(
      ask(body, { role: "anon", person: {} }),
    ).resolves.toMatchObject({ code: "42501" });
  });

  it("answers the same about another organization's page, worker and fund as about ones that do not exist", async () => {
    await setWorker(release);

    const theirPage = await showPage("/about/team", {
      tenant: id.TB,
      site: await addSite("Not yours", id.TB),
    });

    const linkTo = {
      page: (pageId: string) => ({ href: "/about/team", pageId }),
      worker: (worker: string) => ({ href: `/workers/${worker}` }),
      fund: (fund: string) => ({ href: `/checkout?fund_id=${fund}` }),
    };

    for (const [kind, own, theirs] of [
      ["page", team, theirPage],
      ["worker", id.mA, id.mB],
      ["fund", await addFund(), await addFund(id.TB)],
    ] as const) {
      const linked = (value: string) =>
        ask({ items: [{ label: "Link", ...linkTo[kind](value) }] });

      const unlinked = {
        code: null,
        rows: [{ answer: { menu: { items: [] } } }],
      };

      await expect(linked(own), kind).resolves.toMatchObject({
        code: null,
        rows: [{ answer: { menu: { items: [{ label: "Link" }] } } }],
      });
      await expect(linked(theirs), kind).resolves.toMatchObject(unlinked);
      await expect(linked(randomUUID()), kind).resolves.toMatchObject(unlinked);
    }
  });

  const link = { label: "Privacy", href: "/privacy" };

  const group = (count: number) => ({
    label: "Group",
    items: Array.from({ length: count }, () => link),
  });

  it("takes the largest menu Web Studio can save", async () => {
    await expect(
      ask({ items: Array.from({ length: 12 }, () => group(8)) }),
    ).resolves.toMatchObject({
      code: null,
      rows: [{ answer: { name: siteName } }],
    });
  });

  it.each<[string, unknown]>([
    ["that is not a menu", [link]],
    ["without a list of links", { items: link }],
    [
      "with a thirteenth item",
      { items: Array.from({ length: 13 }, () => link) },
    ],
    ["with a ninth link in a group", { items: [group(9)] }],
    [
      "with a group inside a group",
      { items: [{ label: "Group", items: [group(1)] }] },
    ],
    [
      "that brings a second menu along",
      { items: [link], footer: { items: [] } },
    ],
    ["for another place on the page", { items: [link], purpose: "sidebar" }],
    [
      "of more than 64 KB",
      { items: [{ ...link, href: `/privacy?${"a".repeat(65_536)}` }] },
    ],
  ])("confirms nothing about a body %s", async (_reason, body) => {
    await expect(ask(body)).resolves.toMatchObject(nothing);
  });

  it("publishes and stores nothing", async () => {
    const menu = await save(grouped());
    const before = await releaseState(db, id.TA);

    await expect(preview(menu)).resolves.not.toBeNull();
    await expect(releaseState(db, id.TA)).resolves.toEqual(before);
    await expect(visitorsSee()).resolves.toEqual({ siteName, items: [] });
  });
});
