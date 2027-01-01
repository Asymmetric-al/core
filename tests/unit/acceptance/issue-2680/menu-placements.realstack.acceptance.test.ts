import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { readLiveMenuPlacements } from "@asym/api/cms/publish/reads";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB, asRole, lit } from "./harness";
import {
  admissionIds,
  insertRelease,
  seedAdmission,
} from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FORWARD = "supabase/migrations/20270357366846_al1357_menu_places.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366846_al1357_menu_places.sql";

const PLACEMENTS = "public.web_studio_menu_placements(uuid,uuid,uuid)";

const LINKS = "public.web_studio_links_to_page(uuid,uuid,uuid,text[])";

const rpcInput = z.object({
  p_tenant_id: z.string(),
  p_site_id: z.string(),
  p_page_doc_id: z.string(),
});

function inTransaction(file: string) {
  const text = readFileSync(file, "utf-8");
  const start = text.indexOf("\nBEGIN;\n");
  const end = text.lastIndexOf("\nCOMMIT;");

  if (start === -1 || end < start) {
    throw new Error(`${file} does not run in one transaction`);
  }

  return text.slice(start + "\nBEGIN;\n".length, end);
}

describe.skipIf(!ADMIN_URL)(
  "AL-1357 where a page stands in the live menus (real database, rolled back)",
  { timeout: 120_000 },
  () => {
    const id = admissionIds();

    const people = {
      editorA: randomUUID(),
      editorB: randomUUID(),
      workerA: randomUUID(),
    };

    type Person = keyof typeof people;

    const assignments = {
      editorA: randomUUID(),
      editorB: randomUUID(),
      workerA: randomUUID(),
    };

    const tenantOf = { editorA: id.TA, editorB: id.TB, workerA: id.TA };
    const at = { tenant: id.TA, site: id.sites.a3 };
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      await seedAdmission(db, id);

      for (const person of ["editorA", "editorB", "workerA"] as const) {
        await db.query("insert into auth.users (id, email) values ($1, $2)", [
          people[person],
          `places-${people[person]}@example.test`,
        ]);
        await db.query("delete from authz.memberships where user_id = $1", [
          people[person],
        ]);
        await db.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active)
           values ($1, $2, $3, $4, $5, true)`,
          [
            assignments[person],
            people[person],
            tenantOf[person],
            ...(person === "workerA"
              ? ["missionary", null]
              : ["staff", "development"]),
          ],
        );
      }

      await insertRelease(db, id, { ...at, kind: "page", path: "/" });
    });

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    async function aside(run: () => Promise<void>) {
      await db.query("savepoint aside");

      try {
        await run();
      } finally {
        await db.query("rollback to savepoint aside");
      }
    }

    async function publish(
      release: Partial<Parameters<typeof insertRelease>[2]> & {
        kind: "page" | "navigation";
      },
    ) {
      const key = await insertRelease(db, id, {
        ...at,
        path: null,
        ...release,
      });

      const { rows } = await db.query(
        "select doc_id from public.site_releases where id = $1",
        [key],
      );

      return readText(readColumn(rows[0], "doc_id"));
    }

    const publishPage = (
      path: string,
      extra: Partial<Parameters<typeof insertRelease>[2]> = {},
    ) => publish({ ...extra, kind: "page", path });

    const publishMenu = (
      items: unknown[],
      menuPurpose: "primary" | "footer" = "primary",
      schemaVersion = 2,
    ) =>
      publish({
        kind: "navigation",
        menuPurpose,
        body: { schemaVersion, purpose: menuPurpose, label: "Top", items },
      });

    const link = (label: string, href: string, pageId?: string) => ({
      label,
      href,
      openInNewTab: false,
      pageId,
    });

    const ask = (
      page: string,
      person: Person = "editorA",
      site: string = at.site,
      tenant: string = tenantOf[person],
    ) =>
      asRole(db, people)(
        "authenticated",
        {
          sub: person,
          headers: {
            "x-asym-tenant": tenantOf[person],
            "x-asym-assignment": assignments[person],
            "x-asym-live-fund-links": "1",
          },
        },
        `select public.web_studio_menu_placements(${lit(tenant)}, ${lit(site)}, ${lit(page)}) as res`,
      );

    const places = (
      page: string,
      person?: Person,
      site: string = at.site,
      tenant: string = id.TA,
    ) =>
      readLiveMenuPlacements(
        createFakeSupabaseClient(async (_input, init) => {
          const input = await parsePostgrestJsonBody(init, rpcInput);

          const answer = await ask(
            input.p_page_doc_id,
            person,
            input.p_site_id,
            input.p_tenant_id,
          );

          return answer.code
            ? Response.json({ code: answer.code }, { status: 403 })
            : Response.json(readColumn(answer.rows[0], "res"));
        }),
        { tenantId: tenant, siteId: site, pageId: page },
      );

    it("keeps links to the chosen page and its former address beside Home while the website has an address", async () => {
      await aside(async () => {
        const host = id.hosts.a3;

        await db.query(
          "update public.sites set primary_domain = $2 where id = $1",
          [at.site, host],
        );

        const { rows } = await db.query(
          "select doc_id from public.site_release_heads where site_id = $1 and path = '/'",
          [at.site],
        );

        await publishPage("/first", {
          pageId: readText(readColumn(rows[0], "doc_id")),
        });

        const page = await publishPage("/welcome");

        const menuId = await publishMenu([
          link("Chosen", "/welcome", page),
          link("Typed", `https://${host}/welcome`),
          link("Home", "/?from=menu"),
        ]);

        await publishPage("/", { pageId: page });

        const read = async () => {
          const editorRead = async (statement: string) => {
            const result = await asRole(db, people)(
              "authenticated",
              {
                sub: "editorA",
                headers: {
                  "x-asym-tenant": id.TA,
                  "x-asym-assignment": assignments.editorA,
                  "x-asym-live-fund-links": "1",
                },
              },
              statement,
            );

            expect(result.code, result.message).toBeNull();

            return result.rows;
          };

          const answers = new Map<string, unknown>([
            [
              "web_studio_menu_placements",
              readColumn((await ask(page)).rows[0], "res"),
            ],
            [
              "web_studio_site_live_host",
              await editorRead(
                `select host from public.web_studio_site_live_host(${lit(id.TA)}, ${lit(at.site)})`,
              ),
            ],
            [
              "site_release_heads",
              await editorRead(
                `select doc_id, menu_purpose from public.site_release_heads where site_id = ${lit(at.site)} and doc_kind = 'navigation' and status = 'live'`,
              ),
            ],
            [
              "read_public_site",
              await editorRead(
                `select site_id, navigation from public.read_public_site(${lit(host)})`,
              ),
            ],
          ]);

          const client = createFakeSupabaseClient(async (input) =>
            Response.json(
              answers.get(
                postgrestRequestUrl(input).pathname.split("/").at(-1) ?? "",
              ),
            ),
          );

          return await readLiveMenuPlacements(client, {
            tenantId: id.TA,
            siteId: at.site,
            pageId: page,
            home: true,
          });
        };

        await expect(read()).resolves.toEqual([
          {
            menuId,
            places: [
              { group: null, label: "Chosen" },
              { group: null, label: "Typed" },
              { group: null, label: "Home", home: true },
            ],
          },
        ]);

        await db.query(
          "update public.sites set primary_domain = null where id = $1",
          [at.site],
        );
        await db.query("delete from public.site_domains where site_id = $1", [
          at.site,
        ]);
        await expect(read()).resolves.toEqual([]);
      });
    });

    it("names the group and label of each live link in both menus, and never sends a hidden link's label or a page ID", async () => {
      await aside(async () => {
        const team = await publishPage("/about/team");

        const secret = await publishPage("/quiet-worker", {
          reach: "link_only",
        });

        const gone = await publishPage("/closed-office", {
          status: "withdrawn",
        });

        const main = await publishMenu([
          link("Home", "/"),
          { ...link("Join us", "/about/team", team), prominent: true },
          link("Hidden colleague", "/quiet-worker", secret),
          {
            label: "About us",
            items: [
              link("Old office", "/closed-office", gone),
              link("Our team", "/about/team", team),
            ],
          },
          {
            label: "Private group",
            items: [link("One", "/quiet-worker", secret)],
          },
        ]);

        const footer = await publishMenu(
          [{ label: "More", items: [link("People", "/about/team", team)] }],
          "footer",
        );

        await expect(places(team)).resolves.toEqual(
          [
            {
              menuId: main,
              places: [
                { group: null, label: "Join us" },
                { group: "About us", label: "Our team" },
              ],
            },
            { menuId: footer, places: [{ group: "More", label: "People" }] },
          ].toSorted((first, second) =>
            first.menuId < second.menuId ? -1 : 1,
          ),
        );

        const sent = JSON.stringify((await ask(team)).rows);

        for (const hidden of [
          "Hidden colleague",
          "Old office",
          "Private group",
          "quiet-worker",
          "closed-office",
          team,
          secret,
          gone,
        ]) {
          expect(sent).not.toContain(hidden);
        }

        await expect(places(secret)).resolves.toEqual([]);
        await expect(places(gone)).resolves.toEqual([]);
      });
    });

    it.each([
      ["shared by link only", { reach: "link_only" as const }],
      ["taken offline", { status: "withdrawn" as const }],
      ["about a protected person", { workers: [id.workers.restricted] }],
      [
        "about a person whose review is missing",
        { workers: [id.workers.unreviewed] },
      ],
    ])("shows no live place for a page %s", async (_state, extra) => {
      await aside(async () => {
        const page = await publishPage("/letters", extra);
        await publishMenu([link("Letters", "/letters", page)]);
        await expect(places(page)).resolves.toEqual([]);
      });
    });

    it("keeps the place of a page about a closed fund, which visitors still get", async () => {
      await aside(async () => {
        const page = await publishPage("/wells", {
          subject: { kind: "project", fund: id.funds.closed },
        });

        const menuId = await publishMenu([link("Wells", "/wells", page)]);
        await expect(places(page)).resolves.toEqual([
          { menuId, places: [{ group: null, label: "Wells" }] },
        ]);
      });
    });

    it("follows a page that moved, by its identity and not by the address saved in the menu", async () => {
      await aside(async () => {
        const page = await publishPage("/crew");
        const other = await publishPage("/history");

        const menuId = await publishMenu([
          { label: "About", items: [link("Our crew", "/history", page)] },
        ]);

        await insertRelease(db, id, {
          ...at,
          kind: "page",
          path: "/about/crew",
          pageId: page,
        });

        await expect(places(page)).resolves.toEqual([
          { menuId, places: [{ group: "About", label: "Our crew" }] },
        ]);
        await expect(places(other)).resolves.toEqual([]);
      });
    });

    it("matches a menu published before page IDs by its current address, except the home page", async () => {
      await aside(async () => {
        const page = await publishPage("/history");

        const menuId = await publishMenu(
          [link("Home", "/"), link("History", "/history")],
          "primary",
          1,
        );

        const { rows } = await db.query(
          "select doc_id from public.site_release_heads where site_id = $1 and path = '/'",
          [at.site],
        );

        await expect(places(page)).resolves.toEqual([
          { menuId, places: [{ group: null, label: "History" }] },
        ]);
        await expect(
          places(readText(readColumn(rows[0], "doc_id"))),
        ).resolves.toEqual([]);
      });
    });

    it("refuses another organization and people who cannot edit, and finds nothing on a second website", async () => {
      await aside(async () => {
        const page = await publishPage("/about");
        await publishMenu([link("About", "/about", page)]);

        await expect(places(page)).resolves.toHaveLength(1);
        await expect(places(page, "editorB")).resolves.toBeNull();
        await expect(
          places(page, "editorB", at.site, id.TB),
        ).resolves.toBeNull();
        await expect(places(page, "workerA")).resolves.toBeNull();
        await expect(places(page, "editorA", id.sites.b)).resolves.toBeNull();
        await expect(places(page, "editorA", id.sites.a)).resolves.toEqual([]);

        for (const role of ["anon", "service_role"]) {
          const scope = `${lit(id.TA)}, ${lit(at.site)}, ${lit(page)}`;

          for (const call of [
            `web_studio_menu_placements(${scope})`,
            `web_studio_links_to_page(${scope}, array['/about'])`,
          ]) {
            const refused = await asRole(db, {})(
              role,
              { headers: {} },
              `select public.${call}`,
            );

            expect(refused.code).toBe("42501");
          }
        }
      });
    });

    it("rolls back to the ID-only answer, which the editor reads as a failed check, and applies again with the same owner and grants", async () => {
      await aside(async () => {
        const page = await publishPage("/about");
        const menuId = await publishMenu([link("About", "/about", page)]);

        const committed = async () => {
          const check = /^-- Check begins\n([\s\S]*?)^-- Check ends$/m.exec(
            readFileSync(FORWARD, "utf-8"),
          )?.[1];

          const { rows } = await db.query({
            text: readText(check).replaceAll(/^-- /gm, ""),
            rowMode: "array",
          });

          return rows as unknown[];
        };

        const definition = async (signature = PLACEMENTS) => {
          const { rows } = await db.query(
            `select pg_get_functiondef(oid) as source, proowner::regrole::text as owner, proacl::text as grants
               from pg_proc where oid = to_regprocedure($1)`,
            [signature],
          );

          return rows[0] as unknown;
        };

        const before = await definition();
        const links = await definition(LINKS);
        await expect(committed()).resolves.toEqual([[true]]);
        await db.query(inTransaction(ROLLBACK));
        await db.query("set local search_path = public");
        const older = await definition();

        await expect(committed()).resolves.toEqual([[false]]);
        expect(links).toBeDefined();
        await expect(definition(LINKS)).resolves.toBeUndefined();
        expect(readColumn(older, "source")).not.toBe(
          readColumn(before, "source"),
        );
        expect(readColumn(older, "owner")).toBe(readColumn(before, "owner"));
        expect(readColumn(older, "grants")).toBe(readColumn(before, "grants"));
        expect((await ask(page)).rows).toEqual([{ res: [menuId] }]);
        await expect(places(page)).resolves.toBeNull();

        await db.query(inTransaction(FORWARD));
        await db.query("set local search_path = public");
        await expect(committed()).resolves.toEqual([[true]]);
        await expect(definition(LINKS)).resolves.toEqual(links);
        await expect(definition()).resolves.toEqual(before);
        await expect(places(page)).resolves.toEqual([
          { menuId, places: [{ group: null, label: "About" }] },
        ]);
      });
    });

    it("leaves out a link that names a closed fund, also after it is rolled back", async () => {
      await aside(async () => {
        const page = await publishPage("/wells");
        await publishMenu([
          link(
            "Wells",
            `https://${id.hosts.a3}/wells?fund_id=${id.funds.closed}`,
            page,
          ),
        ]);

        expect((await ask(page)).rows).toEqual([{ res: [] }]);

        await db.query(inTransaction(ROLLBACK));
        await db.query("set local search_path = public");

        expect((await ask(page)).rows).toEqual([{ res: [] }]);
      });
    });

    it("counts no place for a typed link that names a closed fund, also after it is rolled back", async () => {
      await aside(async () => {
        const page = await publishPage("/wells");

        const typed = link(
          "Wells",
          `https://${id.hosts.a3}/wells?fund_id=${id.funds.closed}`,
        );

        await publishMenu([typed, { label: "Give", items: [typed] }]);

        const live = await places(page);

        expect(live?.flatMap((menu) => menu.places)).toEqual([]);

        await db.query(inTransaction(ROLLBACK));
        await db.query("set local search_path = public");

        expect((await ask(page)).rows).toEqual([{ res: [] }]);
      });
    });
  },
);
