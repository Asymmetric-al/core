import { randomUUID } from "node:crypto";

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
} from "vitest";

import { generateLabelFromValue } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/views/Version/RenderFieldsToDiff/fields/Relationship/generateLabelFromValue.js";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import type { CmsStack, Doc, Person } from "./cms-harness";
import { signInWithPicture } from "./core-picture-session";
import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const API = "/web-studio/api";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1346: Web Studio's rules hold on every request a person can send (real stack, as cms_runtime)",
  { timeout: 120_000 },
  () => {
    let s: CmsStack;
    const A = randomUUID();
    const B = randomUUID();
    let siteA: Doc;
    let siteB: Doc;
    let mediaA: Doc;
    let mediaB: Doc;
    let pageB: Doc;
    let navA: Doc;
    let ana: Person;
    let ben: Person;
    let eve: Person;
    let anasPage: string;
    let bensPage: string;

    const createPage = async (person: Person, site: Doc, title: string) => {
      const answer = await s.restAs(person, "POST", `${API}/pages?draft=true`, {
        title,
        slug: `page-${randomUUID().slice(0, 8)}`,
        site: site.id,
      });

      expect(answer.status).toBe(201);

      const id = readText(readColumn(readRow(answer.json?.doc), "id"));
      s.created.push(["pages", id]);

      return id;
    };

    const idsInOrder = (json: JsonBodyObject | null, column = "id") =>
      Array.isArray(json?.docs)
        ? readRows(json.docs).map((doc) => readText(readColumn(doc, column)))
        : [];

    const ids = (json: JsonBodyObject | null, column?: string) =>
      idsInOrder(json, column).toSorted();

    const stored = async (table: string, id: string) =>
      readRow(
        (await s.admin.query(`select * from cms.${table} where id = $1`, [id]))
          .rows[0],
      );

    beforeAll(async () => {
      s = await bootCmsStack();
      siteA = await s.site(A);
      siteB = await s.site(B);
      mediaA = await s.media(A);
      mediaB = await s.media(B);
      pageB = await s.page(B, siteB.id);
      navA = await s.navigation(A, siteA.id);
      ana = { ...(await s.person(A)), selectedWebsite: siteA.id };
      ben = { ...(await s.person(A)), selectedWebsite: siteA.id };
      eve = { ...(await s.person(B)), selectedWebsite: siteB.id };
      anasPage = await createPage(ana, siteA, "Ana's page");
      bensPage = await createPage(ben, siteA, "Ben's page");
    }, 180_000);

    afterAll(async () => {
      await s?.cleanup();
    }, 120_000);

    it("keeps one menu per purpose even for simultaneous creates and protects pages in groups", async () => {
      const site = await s.site(A);
      const page = await s.page(A, site.id);
      const anaOnSite = { ...ana, selectedWebsite: site.id };

      const data = {
        site: site.id,
        label: "Links",
        purpose: "footer",
        items: [
          {
            kind: "group",
            label: "Our work",
            links: [{ page: page.id, label: "Visit" }],
          },
        ],
      };

      const create = () =>
        s.restAs(anaOnSite, "POST", `${API}/navigation`, data);

      const results = await Promise.all([create(), create()]);

      for (const result of results) {
        if (result.status === 201) {
          s.created.push([
            "navigation",
            readText(readColumn(readRow(result.json?.doc), "id")),
          ]);
        }
      }

      expect(
        results.map((answer) => answer.status).toSorted((a, b) => a - b),
      ).toEqual([201, 400]);
      expect(
        JSON.stringify(results.find((answer) => answer.status === 400)?.json),
      ).toContain(
        "This website already has a footer menu. Open it to change it.",
      );

      const saved = readRow(
        results.find((answer) => answer.status === 201)?.json?.doc,
      );

      const menu = readText(readColumn(saved, "id"));
      expect(saved).toMatchObject({
        purpose: "footer",
        items: [{ kind: "group", links: [{ label: "Visit" }] }],
      });
      await s.navigation(A, site.id);

      for (const foreign of [anasPage, pageB.id]) {
        const change = await s.restAs(
          anaOnSite,
          "PATCH",
          `${API}/navigation/${menu}`,
          {
            items: [
              {
                kind: "group",
                label: "Our work",
                links: [{ page: foreign, label: "Visit" }],
              },
            ],
          },
        );

        expect(change.status).toBe(400);
        expect(JSON.stringify(change.json)).toContain("items.0.links.0.page");
        expect(JSON.stringify(change.json)).toContain("Link 1 in “Our work”");
      }

      for (const change of [{ site: siteA.id }, { purpose: "primary" }]) {
        const result = await s.restAs(
          anaOnSite,
          "PATCH",
          `${API}/navigation/${menu}`,
          change,
        );

        expect(result.status).toBe(400);
      }

      const stolen = await s.restAs(eve, "PATCH", `${API}/navigation/${menu}`, {
        label: "Foreign",
      });

      expect(stolen.status).toBeGreaterThanOrEqual(400);
      await s.service.serviceDelete(s.payload, {
        collection: "pages",
        id: page.id,
      });

      const broken = await s.restAs(
        anaOnSite,
        "PATCH",
        `${API}/navigation/${menu}`,
        {
          label: "Edited",
        },
      );

      expect(broken.status).toBe(400);
      expect(JSON.stringify(broken.json)).toContain("This page was deleted.");
    });

    describe("filters", () => {
      const samplePages = async (title: string) => ({
        title,
        match: await createPage(ana, siteA, title),
        sameTitle: await createPage(ana, siteA, title),
        sameList: await createPage(ana, siteA, "Listed"),
      });

      type SamplePages = Awaited<ReturnType<typeof samplePages>>;

      const groupsFor = (
        pages: SamplePages,
        { id = "id", root = "where", title = "title" } = {},
      ) => ({
        and: `${root}[and][0][${title}][equals]=${encodeURIComponent(pages.title)}`,
        or: `${root}[or][0][${id}][equals]=${pages.match}&${root}[or][1][${id}][equals]=${pages.sameList}`,
      });

      const filterFor = (
        first: "and" | "or",
        pages: SamplePages,
        fields?: { id?: string; root?: string; title?: string },
      ) => {
        const { and, or } = groupsFor(pages, fields);

        return first === "and" ? `${and}&${or}` : `${or}&${and}`;
      };

      it("each group of the sample filter alone finds a second page", async () => {
        const pages = await samplePages("Alone");
        const { and, or } = groupsFor(pages);
        const byTitle = await s.restAs(ana, "GET", `${API}/pages?${and}`);
        const byList = await s.restAs(ana, "GET", `${API}/pages?${or}`);

        expect(ids(byTitle.json)).toEqual(
          [pages.match, pages.sameTitle].toSorted(),
        );
        expect(ids(byList.json)).toEqual(
          [pages.match, pages.sameList].toSorted(),
        );
      });

      it.each(["and", "or"] as const)(
        "a list, a count and a version list match every group of a filter, whichever is written first (%s)",
        async (first) => {
          const pages = await samplePages(`Read, ${first} first`);
          const filter = filterFor(first, pages);

          for (const draft of ["", "&draft=true"]) {
            const list = await s.restAs(
              ana,
              "GET",
              `${API}/pages?${filter}${draft}`,
            );

            expect([list.status, ids(list.json)]).toEqual([200, [pages.match]]);
          }

          const count = await s.providerRestAs(
            ana,
            "GET",
            `${API}/pages/count?${filter}`,
          );

          expect([count.status, count.json?.totalDocs]).toEqual([200, 1]);

          const versions = await s.providerRestAs(
            ana,
            "GET",
            `${API}/pages/versions?depth=0&${filterFor(first, pages, { id: "parent", title: "version.title" })}`,
          );

          expect([versions.status, ids(versions.json, "parent")]).toEqual([
            200,
            [pages.match],
          ]);
        },
      );

      it.each(["and", "or"] as const)(
        "a filter nested in a group matches every group too (%s first)",
        async (first) => {
          const pages = await samplePages(`Nested, ${first} first`);

          const list = await s.restAs(
            ana,
            "GET",
            `${API}/pages?${filterFor(first, pages, { root: "where[and][0]" })}`,
          );

          expect([list.status, ids(list.json)]).toEqual([200, [pages.match]]);
        },
      );

      it.each(["and", "or"] as const)(
        "a change of several documents reaches only the page that matches every group (%s first)",
        async (first) => {
          const pages = await samplePages(`Changed, ${first} first`);

          const changed = await s.providerRestAs(
            ana,
            "PATCH",
            `${API}/pages?draft=true&${filterFor(first, pages)}`,
            { summary: "Changed" },
          );

          expect([
            changed.status,
            ids(changed.json),
            changed.json?.errors,
          ]).toEqual([200, [pages.match], []]);

          const summaries = await Promise.all(
            [pages.match, pages.sameTitle, pages.sameList].map(async (id) => {
              const page = await s.restAs(
                ana,
                "GET",
                `${API}/pages/${id}?draft=true&depth=0`,
              );

              return [page.status, page.json?.summary ?? null];
            }),
          );

          expect(summaries).toEqual([
            [200, "Changed"],
            [200, null],
            [200, null],
          ]);
        },
      );

      it("a filter on a related Site or page finds nothing of another organization, in lists, drafts and versions", async () => {
        for (const path of [
          `pages?where[site.tenant][equals]=${B}`,
          `pages?draft=true&where[site.tenant][equals]=${B}`,
          `pages/versions?where[version.site.tenant][equals]=${B}`,
          `pages?where[or][0][tenant][equals]=${B}&where[and][0][id][exists]=true`,
          `navigation?where[items.page.tenant][equals]=${B}`,
        ]) {
          const send = path.startsWith("pages?") ? s.restAs : s.providerRestAs;
          const list = await send(ana, "GET", `${API}/${path}`);

          expect([path, list.status, list.json?.totalDocs]).toEqual([
            path,
            200,
            0,
          ]);
        }
      });
    });

    describe("people", () => {
      it("a colleague's sign-in address is neither shown nor a filter", async () => {
        const read = await s.restAs(
          ana,
          "GET",
          `${API}/pages/${bensPage}?depth=2&draft=true`,
        );

        expect(read.status).toBe(200);
        expect(JSON.stringify(read.json)).not.toContain(`${ben.id}@`);

        for (const field of ["createdBy", "updatedBy"]) {
          for (const path of [`${field}.email`, `${field}.value.email`]) {
            for (const [list, prefix] of [
              ["pages?", ""],
              ["pages?draft=true&", ""],
              ["pages/versions?", "version."],
            ]) {
              const send =
                list === "pages/versions?" ? s.providerRestAs : s.restAs;

              const answer = await send(
                ana,
                "GET",
                `${API}/${list}where[${prefix}${path}][like]=${ben.id}`,
              );

              expect([list, path, answer.status]).toEqual([list, path, 400]);
            }
          }
        }
      });

      it.each([
        "createdBy.email",
        "createdBy.value.email",
        "updatedBy.email",
        "updatedBy.value.email",
      ])("a colleague's sign-in address orders no list (%s)", async (path) => {
        const [plain, up, down] = await Promise.all(
          ["", `&sort=${path}`, `&sort=-${path}`].map((sort) =>
            s.restAs(ana, "GET", `${API}/pages?limit=100${sort}`),
          ),
        );

        expect([plain?.status, up?.status, down?.status]).toEqual([
          200, 200, 200,
        ]);

        const everyPage = ids(plain?.json ?? null);

        expect(everyPage).toEqual(expect.arrayContaining([anasPage, bensPage]));
        expect(ids(up?.json ?? null)).toEqual(everyPage);
        expect(idsInOrder(down?.json ?? null)).toEqual(
          idsInOrder(up?.json ?? null),
        );
      });

      it("comparing versions names another person by their ID, and yourself by your address", async () => {
        const req = await s.reqFor(ana);

        const label = async (person: Person) =>
          await generateLabelFromValue({
            field: {
              name: "updatedBy",
              type: "relationship",
              relationTo: ["principal-links"],
            },
            locale: "en",
            parentIsLocalized: false,
            req,
            value: { relationTo: "principal-links", value: person.id },
          });

        for (const person of [ben, eve]) {
          const text = await label(person);

          expect(text).toContain(person.id);
          expect(text).not.toContain("@");
        }

        await expect(label(ana)).resolves.toContain(`${ana.id}@`);
      });

      it("keeps the raw activity response and a reset on the selected website", async () => {
        const tenant = randomUUID();
        const user = await s.person(tenant);
        const first = await s.site(tenant);
        const second = await s.site(tenant);
        const root = `${API}/payload-preferences`;
        const keys = ["pinned-documents", "recently-viewed"];
        const firstItem = randomUUID();
        const secondItem = randomUUID();

        for (const [selectedWebsite, id] of [
          [first.id, firstItem],
          [second.id, secondItem],
        ] as const) {
          for (const key of keys) {
            const written = await s.restAs(
              user,
              "POST",
              `${root}/${key}`,
              { value: { items: [{ collectionSlug: "pages", id }] } },
              { selectedWebsite },
            );

            expect(written.status).toBe(200);
          }
        }

        const list = (selectedWebsite: string) =>
          s.providerRestAs(
            user,
            "GET",
            `${root}?limit=100&depth=0`,
            undefined,
            { selectedWebsite },
          );

        for (const [selectedWebsite, wanted, absent] of [
          [first.id, firstItem, secondItem],
          [second.id, secondItem, firstItem],
        ] as const) {
          const answer = await list(selectedWebsite);
          expect(answer.status).toBe(200);
          expect(answer.json?.totalDocs).toBe(2);
          expect(JSON.stringify(answer.json)).toContain(wanted);
          expect(JSON.stringify(answer.json)).not.toContain(absent);
        }

        const reset = await s.restAs(
          user,
          "DELETE",
          `${root}?where[key][exists]=true`,
          undefined,
          { selectedWebsite: first.id },
        );

        expect(reset.status).toBe(200);
        expect((await list(first.id)).json?.totalDocs).toBe(0);
        expect((await list(second.id)).json?.totalDocs).toBe(2);

        for (const key of keys) {
          const remaining = await s.restAs(
            user,
            "GET",
            `${root}/${key}`,
            undefined,
            { selectedWebsite: second.id },
          );

          expect(JSON.stringify(remaining.json?.value)).toContain(secondItem);
          await s.providerRestAs(user, "DELETE", `${root}/${key}`, undefined, {
            selectedWebsite: second.id,
          });
        }
      });

      it("preferences belong to one person, and stored editor notes to nobody", async () => {
        const key = `rules-${randomUUID()}`;
        const own = `${API}/payload-preferences/${key}`;

        const saved = await s.restAs(ben, "POST", own, { value: { b: 1 } });
        expect(saved.status).toBe(200);

        const list = await s.providerRestAs(
          ana,
          "GET",
          `${API}/payload-preferences?where[key][equals]=${key}`,
        );

        expect(list.json?.totalDocs).toBe(0);

        const read = await s.restAs(ana, "GET", own);
        expect(read.json?.value ?? null).toBeNull();

        const bulk = await s.restAs(
          ana,
          "DELETE",
          `${API}/payload-preferences?where[key][equals]=${key}`,
        );

        expect(bulk.json?.docs ?? []).toEqual([]);

        const kept = await s.restAs(ben, "GET", own);
        expect(kept.json?.value).toEqual({ b: 1 });
        await s.providerRestAs(ben, "DELETE", own);

        const notes = await s.providerRestAs(ana, "GET", `${API}/payload-kv`);
        expect(notes.status).toBe(403);
      });

      it.each(["and", "or"] as const)(
        "a delete of several preferences removes only the one that matches every group (%s first)",
        async (first) => {
          const [match, inAnd, inOr] = ["match", "and", "or"].map(
            (name) => `${name}-${randomUUID()}`,
          );

          const at = (key = "") => `${API}/payload-preferences/${key}`;

          for (const key of [match, inAnd, inOr]) {
            const saved = await s.restAs(ana, "POST", at(key), { value: key });
            expect(saved.status).toBe(200);
          }

          const and = `where[and][0][key][in]=${match},${inAnd}`;
          const or = `where[or][0][key][equals]=${match}&where[or][1][key][equals]=${inOr}`;

          const removed = await s.restAs(
            ana,
            "DELETE",
            `${API}/payload-preferences?${first === "and" ? `${and}&${or}` : `${or}&${and}`}`,
          );

          expect([removed.status, idsInOrder(removed.json, "key")]).toEqual([
            200,
            [match],
          ]);

          const left = await Promise.all(
            [match, inAnd, inOr].map(async (key) => {
              const { json } = await s.restAs(ana, "GET", at(key));

              return json?.value ?? null;
            }),
          );

          expect(left).toEqual([null, inAnd, inOr]);
        },
      );

      it("nobody registers a first person, and there is no job to read or run", async () => {
        const register = await s.providerRestAs(
          ana,
          "POST",
          `${API}/principal-links/first-register`,
          { email: "first@example.org", password: "first-person" },
        );

        expect(register.status).toBe(403);

        for (const path of [
          "payload-jobs",
          "payload-jobs/run",
          "payload-jobs/handle-schedules",
          "globals/payload-jobs-stats",
        ]) {
          const answer = await s.restAs(ana, "GET", `${API}/${path}`);
          expect([path, answer.status]).toEqual([path, 404]);
        }
      });
    });

    describe("copies and saves", () => {
      it("nobody can copy even their own person record", async () => {
        const people = async () => {
          const result = await s.admin.query(
            "select id from cms.principal_links order by id",
          );

          return readRows(result.rows);
        };

        const before = await people();

        const copy = await s.restAs(
          ana,
          "POST",
          `${API}/principal-links/${ana.id}/duplicate`,
          {},
        );

        expect(copy.status).toBe(404);
        await expect(people()).resolves.toEqual(before);
      });

      it("a copy is made only inside the organization, as a draft of the person who copies", async () => {
        const foreign = await s.restAs(
          ana,
          "POST",
          `${API}/pages/${pageB.id}/duplicate?draft=true`,
          {},
        );

        expect([403, 404]).toContain(foreign.status);

        const slug = `copy-${randomUUID().slice(0, 8)}`;

        const copy = await s.restAs(
          ana,
          "POST",
          `${API}/pages/${bensPage}/duplicate?draft=true`,
          { slug },
        );

        expect(copy.status).toBe(200);

        const id = readText(readColumn(readRow(copy.json?.doc), "id"));
        s.created.push(["pages", id]);

        const row = await stored("pages", id);
        expect(readColumn(row, "tenant")).toBe(A);
        expect(readColumn(row, "_status")).toBe("draft");

        const authors = await s.admin.query(
          "select distinct principal_links_id from cms.pages_rels where parent_id = $1",
          [id],
        );

        expect(readRows(authors.rows)).toEqual([
          { principal_links_id: ana.id },
        ]);
      });

      it("a save stores fields only: a key that is no field changes nothing", async () => {
        const saved = await s.restAs(
          ana,
          "PATCH",
          `${API}/pages/${anasPage}?draft=true`,
          {
            summary: "Saved",
            $set: { tenant: B, title: "Set" },
            $inc: { title: 1 },
          },
        );

        expect(saved.status).toBe(200);
        expect(saved.json?.doc).toMatchObject({
          summary: "Saved",
          title: "Ana's page",
          tenant: A,
        });

        const row = await stored("pages", anasPage);
        expect(readColumn(row, "tenant")).toBe(A);
        expect(readColumn(row, "title")).toBe("Ana's page");
      });

      it("a save keeps its organization and its address whatever extra keys the body carries", async () => {
        const body: unknown = JSON.parse(
          `{"summary":"Extra","__proto__":{"tenant":"${B}","slug":"other"}}`,
        );

        const before = await stored("pages", anasPage);

        const saved = await s.restAs(
          ana,
          "PATCH",
          `${API}/pages/${anasPage}?draft=true`,
          body,
        );

        expect(saved.status).toBe(200);
        expect(saved.json?.doc).toMatchObject({
          summary: "Extra",
          tenant: A,
          slug: readColumn(before, "slug"),
        });
        expect("tenant" in {}).toBe(false);
      });

      it("a menu's links are saved as a whole list", async () => {
        await s.restAs(ana, "PATCH", `${API}/navigation/${navA.id}`, {
          items: { $push: { label: "Added", page: pageB.id } },
        });

        const links = await s.admin.query(
          "select label, page_id from cms.navigation_items where _parent_id = $1",
          [navA.id],
        );

        expect(readRows(links.rows)).toEqual([{ label: "Out", page_id: null }]);
      });

      it("a section that changes its kind is checked like a new one", async () => {
        const id = randomUUID().replaceAll("-", "").slice(0, 24);
        const address = `${API}/pages/${anasPage}?draft=true`;

        const core = await signInWithPicture(s, ana, {
          siteId: siteA.id,
          pictureId: mediaA.id,
        });

        onTestFinished(core.remove);

        const save = (section: JsonBodyObject) =>
          s.restAs(
            ana,
            "PATCH",
            address,
            { layout: [{ id, ...section }] },
            { extraCookie: core.extraCookie },
          );

        const heroSection = {
          blockType: "hero",
          headline: "Hero",
          backgroundImage: mediaA.id,
        };

        const unconfirmed = await save(heroSection);
        expect(unconfirmed.status).toBe(400);
        expect(JSON.stringify(unconfirmed.json)).toContain(
          "Answer the questions in the media library.",
        );
        await expect(core.confirm()).resolves.toMatchObject({
          status: 200,
          json: {
            assetId: mediaA.id,
            website: "Site 1",
            revision: 1,
            state: "allowed",
          },
        });

        const hero = await save(heroSection);

        expect(hero.status).toBe(200);

        const foreign = await save({
          blockType: "media-feature",
          title: "Feature",
          media: mediaB.id,
        });

        expect(foreign.status).toBe(400);

        const own = await save({
          blockType: "media-feature",
          title: "Feature",
          media: mediaA.id,
        });

        expect(own.status).toBe(200);
        expect(JSON.stringify(own.json)).not.toContain("backgroundImage");
      });
    });
  },
);
