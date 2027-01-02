import { randomUUID } from "node:crypto";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  bootCmsStack,
  lexical,
  typedLink,
} from "./cms-harness";
import { createRequests } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { signInWithPicture } from "./core-picture-session";

import type { CmsStack, Person } from "./cms-harness";

const LOADED = "x-asym-web-studio-loaded-at";
const KEY = "x-asym-web-studio-save-key";
const ACKNOWLEDGED = "x-asym-web-studio-acknowledged-at";
const tenant = randomUUID();

describe("AL-1347 Web Studio save receipts", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)("through Payload REST and Postgres", () => {
    let s: CmsStack;
    let site: string;
    let ana: Person;
    let ben: Person;

    beforeAll(async () => {
      s = await bootCmsStack();
      ana = await s.person(tenant);
      ben = await s.person(tenant);
    }, 120_000);

    beforeEach(async () => {
      site = (await s.site(tenant)).id;
      ana = { ...ana, selectedWebsite: site };
      ben = { ...ben, selectedWebsite: site };
    });

    afterAll(async () => {
      await s?.admin.query("delete from cms.save_receipts where tenant=$1", [
        tenant,
      ]);
      await s?.cleanup();
    });

    async function race(
      send: () => ReturnType<CmsStack["restAs"]>,
      count: number,
    ) {
      const replies = await Promise.all(Array.from({ length: count }, send));
      expect(replies.some((reply) => reply.status < 300)).toBe(true);

      for (const [index, reply] of replies.entries()) {
        if (reply.status !== 503) {
          continue;
        }

        expect(reply.json).toMatchObject({
          errors: [{ data: { code: "save_in_progress" } }],
        });

        replies[index] = await send();
      }

      return replies;
    }

    it("returns the original page after a lost answer without writing another version", async () => {
      const key = randomUUID();
      const data = { site, title: "Welcome", slug: randomUUID() };

      const create = () =>
        s.restAs(
          ana,
          "POST",
          "/web-studio/api/pages?depth=0&draft=true",
          data,
          { headers: { [KEY]: key } },
        );

      const answers = await race(create, 10);
      const first = answers[0];

      for (const reply of answers) {
        expect(reply).toEqual(first);
      }

      expect(first?.status, JSON.stringify(first?.json)).toBe(201);
      const id = readText(readColumn(first?.json, "doc", "id"));
      s.created.push(["pages", id]);
      await expect(create()).resolves.toEqual(first);

      const versions = await s.admin.query(
        "select id from cms._pages_v where parent_id = $1",
        [id],
      );

      expect(versions.rows).toHaveLength(1);
    });

    const menu = () => ({
      site,
      label: randomUUID(),
      items: [{ label: "Home", href: "https://example.org" }],
    });

    const receipts = async (key: string) =>
      (
        await s.admin.query<{
          document_id: string;
          stamp: Date;
          content_digest: string;
        }>(
          "select *, saved_at as stamp from cms.save_receipts where save_key = $1 and tenant = $2",
          [key, tenant],
        )
      ).rows;

    const versions = async (id: string) =>
      (
        await s.admin.query<{ id: string; saved: Date }>(
          "select id, version_updated_at as saved from cms._pages_v where parent_id=$1 order by latest desc nulls last, updated_at desc",
          [id],
        )
      ).rows;

    const docField = (
      answer: Awaited<ReturnType<CmsStack["restAs"]>>,
      field: string,
    ) => readText(readColumn(answer.json, "doc", field));

    it("answers immediately and quietly while another save holds the key", async () => {
      const key = randomUUID();
      const data = menu();
      const logged = vi.spyOn(s.payload.logger, "error");

      await s.admin.query("begin");
      await s.admin.query(
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`${tenant}:${key}`],
      );

      const pending = s.restAs(
        ana,
        "POST",
        "/web-studio/api/navigation",
        data,
        { headers: { [KEY]: key } },
      );

      const timeout = Promise.withResolvers<null>();
      const timer = setTimeout(() => timeout.resolve(null), 2000);

      try {
        const reply = await Promise.race([pending, timeout.promise]);

        expect(reply).toMatchObject({
          status: 503,
          json: { errors: [{ data: { code: "save_in_progress" } }] },
        });
        expect(reply).not.toHaveProperty("receiptChecked");
        expect(logged).not.toHaveBeenCalled();
      } finally {
        clearTimeout(timer);
        logged.mockRestore();
        await s.admin.query("rollback");
        const reply = await pending;

        if (reply.status === 201) {
          s.created.push(["navigation", docField(reply, "id")]);
        }
      }

      await expect(receipts(key)).resolves.toHaveLength(0);

      const documents = await s.admin.query(
        "select id from cms.navigation where label=$1",
        [data.label],
      );

      expect(documents.rows).toHaveLength(0);
    });

    it.each(["menu", "template"])(
      "only the original assignment and website can confirm a %s after a lost reply",
      async (kind) => {
        const key = randomUUID();
        const otherWebsite = await s.site(tenant);
        const otherRow = { ...ana, assignmentId: randomUUID() };
        const fromTemplate = kind === "template";

        const path = fromTemplate
          ? "/web-studio/api/web-studio/create-from-template"
          : "/web-studio/api/navigation";

        const data = fromTemplate
          ? {
              starterKey: "standard",
              site,
              title: "About us",
              slug: randomUUID(),
            }
          : menu();

        const send = (user: Person, selectedWebsite = site, claim = site) =>
          s.restAs(user, "POST", path, data, {
            selectedWebsite,
            headers: { [KEY]: key, "x-asym-web-studio-site": claim },
          });

        const first = await send(ana);
        expect(first.status, JSON.stringify(first.json)).toBe(
          fromTemplate ? 200 : 201,
        );

        const id = fromTemplate
          ? readText(first.json?.id)
          : docField(first, "id");

        s.created.push([fromTemplate ? "pages" : "navigation", id]);

        await expect(send(ana, otherWebsite.id)).resolves.toMatchObject({
          status: 409,
          refusal: "site_mismatch",
        });

        for (const result of [
          await send(otherRow),
          await send(ben),
          await send(ana, otherWebsite.id, otherWebsite.id),
        ]) {
          expect(result.status).toBe(409);
          expect(JSON.stringify(result)).not.toContain(id);
        }

        await expect(send(ana)).resolves.toEqual(first);
        await expect(receipts(key)).resolves.toHaveLength(1);
      },
    );

    it("serializes ten callers and a second copy of the same menu", async () => {
      const menus = async () => {
        const result = await s.admin.query(
          "select id from cms.navigation where tenant=$1",
          [tenant],
        );

        return result.rows.map((row) => readText(readColumn(row, "id"))).sort();
      };

      const before = await menus();
      const key = randomUUID();
      const data = menu();

      const create = () =>
        s.restAs(ana, "POST", "/web-studio/api/navigation", data, {
          headers: { [KEY]: key },
        });

      const answers = await race(create, 10);
      const first = answers[0];

      expect(first?.status, JSON.stringify(first?.json)).toBe(201);
      const id = readText(readColumn(first?.json, "doc", "id"));
      s.created.push(["navigation", id]);

      for (const answer of answers) {
        expect(answer).toEqual(first);
      }

      const copyKey = randomUUID();

      const copy = () =>
        s.restAs(
          ana,
          "POST",
          `/web-studio/api/navigation/${id}/duplicate?depth=0`,
          { label: "Copy", purpose: "footer" },
          { headers: { [KEY]: copyKey } },
        );

      const copied = await copy();
      expect(copied.status, JSON.stringify(copied.json)).toBe(200);
      const copiedId = docField(copied, "id");
      s.created.push(["navigation", copiedId]);
      expect(copiedId).not.toBe(id);
      await expect(copy()).resolves.toEqual(copied);

      await expect(menus()).resolves.toEqual([...before, id, copiedId].sort());
    });

    it.each(["pages", "autosave", "restore", "navigation", "media"] as const)(
      "keeps one document, its versions and a single receipt when the %s answer is lost after commit",
      async (kind) => {
        const collection =
          kind === "restore" || kind === "autosave" ? "pages" : kind;

        const create = {
          pages: () => s.page(tenant, site),
          navigation: () => s.navigation(tenant, site),
          media: () => s.media(tenant),
        };

        const doc = await create[collection]();
        const key = randomUUID();
        const before = await versions(doc.id);
        const restore = kind === "restore";

        const path = restore
          ? `pages/versions/${readText(readColumn(before[0], "id"))}`
          : `${collection}/${doc.id}`;

        const changes = {
          pages: { title: "New title" },
          autosave: { title: "Typing" },
          navigation: { label: "New menu" },
          media: { alt: "On the road" },
          restore: {},
        };

        const send = () =>
          s.restAs(
            ana,
            restore ? "POST" : "PATCH",
            `/web-studio/api/${path}?depth=0&draft=true&autosave=${kind === "autosave"}`,
            changes[kind],
            { headers: { [KEY]: key, [LOADED]: readText(doc.updatedAt) } },
          );

        const stored = async () => ({
          documents: (
            await s.admin.query(
              `select id,updated_at from cms.${collection} where tenant=$1 order by id`,
              [tenant],
            )
          ).rows,
          versions: await versions(doc.id),
          receipts: await receipts(key),
        });

        expect((await send()).status).toBe(200);
        const committed = await stored();
        expect(committed.documents).toContainEqual(
          expect.objectContaining({ id: doc.id }),
        );
        expect(committed.receipts).toHaveLength(1);
        expect(committed.versions).toHaveLength(
          before.length + Number(collection === "pages"),
        );
        const replay = await send();
        expect(replay.status).toBe(200);
        expect(replay.acknowledgedAt).toBe(
          committed.receipts[0]?.stamp.toISOString(),
        );
        await expect(stored()).resolves.toEqual(committed);
      },
    );

    it.each(["draft", "autosave", "menu"] as const)(
      "answers with the row IDs and the text that the editor sent (%s)",
      async (kind) => {
        const id = () => randomUUID().replaceAll("-", "").slice(0, 24);

        const links = ["One", "Two"].map((label) => ({
          id: id(),
          label,
          href: `https://example.org/${label}`,
        }));

        const questions = ["One", "Two"].map((question) => ({
          id: id(),
          question,
          answer: " Yes ",
        }));

        const rows =
          kind === "menu"
            ? { items: links }
            : {
                layout: [
                  { id: id(), blockType: "faq", items: questions },
                  {
                    id: id(),
                    blockType: "testimonial",
                    quote: " Quoted ",
                    attribution: "Ana",
                  },
                  {
                    id: id(),
                    blockType: "rich-text",
                    body: lexical([typedLink("/about?next=/give#year.2026")]),
                  },
                ],
              };

        const doc =
          kind === "menu"
            ? await s.navigation(tenant, site)
            : await s.page(tenant, site);

        const answer = await s.restAs(
          ana,
          "PATCH",
          `/web-studio/api/${kind === "menu" ? "navigation" : "pages"}/${doc.id}?depth=0&draft=true&autosave=${kind === "autosave"}`,
          rows,
          {
            headers: { [KEY]: randomUUID(), [LOADED]: readText(doc.updatedAt) },
          },
        );

        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        expect(answer.json?.doc).toMatchObject(rows);
      },
    );

    it.each(["autosave", "manual", "restore"])(
      "records one version for racing %s requests, even when the next replay meets a lock",
      async (mode) => {
        const page = await s.page(tenant, site);
        const before = await versions(page.id);
        const key = randomUUID();
        const restore = mode === "restore";

        const path = restore
          ? `pages/versions/${readText(readColumn(before[0], "id"))}`
          : `pages/${page.id}`;

        const send = () =>
          s.restAs(
            ana,
            restore ? "POST" : "PATCH",
            `/web-studio/api/${path}?draft=true&depth=0&autosave=${mode === "autosave"}`,
            restore ? {} : { title: "A new title" },
            { headers: { [KEY]: key, [LOADED]: readText(page.updatedAt) } },
          );

        const [first, next] = await race(send, 2);

        if (!first) {
          throw new Error("Missing first answer");
        }

        expect(first.status, JSON.stringify(first.json)).toBe(200);
        expect(next).toEqual(first);
        const saved = await versions(page.id);
        expect(saved).toHaveLength(before.length + 1);

        const time = restore
          ? readText(first.json?.updatedAt)
          : docField(first, "updatedAt");

        expect(readColumn(saved[0], "saved")).toEqual(new Date(time));
        expect(readColumn((await receipts(key))[0], "stamp")).toEqual(
          new Date(time),
        );

        await s.payload.db.create({
          collection: "payload-locked-documents",
          data: {
            document: { relationTo: "pages", value: page.id },
            user: { relationTo: "principal-links", value: ben.id },
          },
          req: await s.reqFor(ben),
        });

        try {
          await expect(send()).resolves.toEqual(first);
        } finally {
          await s.admin.query(
            "delete from cms.payload_locked_documents where id in (select parent_id from cms.payload_locked_documents_rels where pages_id=$1)",
            [page.id],
          );
        }

        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          id: page.id,
          draft: true,
          data: { title: "Later" },
        });

        const stale = await send();
        expect(stale.status).toBe(409);
        expect(stale.json).toMatchObject({
          errors: [{ data: { code: "stale_document", acknowledgedAt: time } }],
        });
      },
    );

    it("hides a used key from another person, another command and revoked access, and scopes it to an organization", async () => {
      const key = randomUUID();
      const a = await s.media(tenant);
      const b = await s.media(tenant);
      const otherTenant = randomUUID();
      const other = await s.person(otherTenant);
      const c = await s.media(otherTenant);

      const save = (
        actor: Person,
        id: string,
        alt = "Caption",
        signedIn = true,
      ) =>
        s.restAs(
          actor,
          "PATCH",
          `/web-studio/api/media/${id}?depth=0`,
          { alt },
          { headers: { [KEY]: key }, signedIn },
        );

      const logged = vi.spyOn(s.payload.logger, "error");
      const first = await save(ana, a.id);
      expect(first.status).toBe(200);
      await expect(save(ana, a.id)).resolves.toEqual(first);

      for (const answer of [
        await save(ben, a.id),
        await save(ana, b.id),
        await save(ana, a.id, "Other"),
      ]) {
        expect(answer.status).toBe(409);
        expect(answer.json).toMatchObject({
          errors: [{ data: { code: "save_key_used" } }],
        });
        expect(JSON.stringify(answer)).not.toContain(a.id);
      }

      expect(logged).not.toHaveBeenCalled();
      logged.mockRestore();

      expect([401, 403]).toContain(
        (await save({ ...ana, staffRole: null }, a.id)).status,
      );
      expect((await save(ana, a.id, "Caption", false)).status).toBe(401);
      expect((await save(other, c.id)).status).toBe(200);

      await s.admin.query("delete from cms.save_receipts where tenant=$1", [
        otherTenant,
      ]);

      await s.service.serviceDelete(s.payload, {
        collection: "media",
        id: a.id,
      });
      await expect(save(ana, a.id)).resolves.toMatchObject({
        status: 410,
        json: { errors: [{ data: { code: "saved_document_gone" } }] },
      });
    });

    const templatePath = "/web-studio/api/web-studio/create-from-template";

    const draft = async (id: string) => {
      const reply = await s.restAs(
        ana,
        "GET",
        `/web-studio/api/pages/${id}?draft=true&depth=0`,
      );

      return z
        .object({
          id: z.guid(),
          title: z.string(),
          slug: z.string(),
          updatedAt: z.string(),
          summary: z.string().nullish(),
          seoDescription: z.string().nullish(),
          family: z.string(),
          articleDate: z.string().nullish(),
          templateKey: z.string().nullish(),
          templateVersion: z.number().nullish(),
          templateDigest: z.string().nullish(),
          _status: z.string(),
          layout: z.array(
            z.looseObject({ id: z.string().min(1), blockType: z.string() }),
          ),
        })
        .parse(reply.json);
    };

    it("rejects mismatched template provenance even on a direct draft create", async () => {
      const { findPageStarter } =
        await import("../../../../apps/admin/src/cms/starters");

      const starter = findPageStarter("standard");

      const fields = {
        family: "article",
        title: "Field journal",
        site,
        slug: randomUUID(),
        templateKey: starter?.key,
        templateVersion: starter?.version,
        templateDigest: starter?.digest,
      };

      const response = await s.restAs(
        ana,
        "POST",
        "/web-studio/api/pages?draft=true",
        fields,
      );

      if (response.status === 201) {
        s.created.push(["pages", docField(response, "id")]);
      }

      expect(response.status).toBe(400);
      expect(JSON.stringify(response.json)).toMatch(/template/i);
    });

    it("rejects matching template provenance on a direct draft with an empty layout", async () => {
      const { findPageStarter } =
        await import("../../../../apps/admin/src/cms/starters");

      const starter = findPageStarter("standard");

      if (!starter) {
        throw new Error("Missing standard template");
      }

      const response = await s.restAs(
        ana,
        "POST",
        "/web-studio/api/pages?draft=true",
        {
          family: starter.family,
          title: "Field journal",
          site,
          slug: randomUUID(),
          layout: [],
          templateKey: starter.key,
          templateVersion: starter.version,
          templateDigest: starter.digest,
        },
      );

      if (response.status === 201) {
        s.created.push(["pages", docField(response, "id")]);
      }

      expect(response.status).toBe(400);
      expect(JSON.stringify(response.json)).toMatch(/template/i);
    });

    it("explains an impossible date when creating an article and refuses dates on a page", async () => {
      const start = (starterKey: string, articleDate: string) =>
        s.restAs(ana, "POST", templatePath, {
          site,
          starterKey,
          articleDate,
          title: "School news",
          slug: randomUUID(),
        });

      await expect(start("article", "2026-02-31")).resolves.toMatchObject({
        status: 400,
        json: { error: "This date doesn't exist. Choose another one." },
      });
      await expect(start("standard", "2026-02-28")).resolves.toMatchObject({
        status: 400,
      });
    });

    it("sets today on a direct article create and lets the editor clear it", async () => {
      const doc = await s.page(tenant, site, { family: "article" });

      const current = await draft(doc.id);
      expect(current.articleDate).toBe(new Date().toISOString().slice(0, 10));

      const changed = await s.restAs(
        ana,
        "PATCH",
        `/web-studio/api/pages/${doc.id}?draft=true`,
        { articleDate: null },
      );

      expect(changed.status).toBe(200);
      await expect(draft(doc.id)).resolves.toMatchObject({ articleDate: null });
    });

    it("can copy a just-started article into a page without inventing text", async () => {
      const answer = await s.restAs(ana, "POST", templatePath, {
        site,
        starterKey: "article",
        title: "Just started",
        slug: randomUUID(),
      });

      const id = readText(answer.json?.id);
      s.created.push(["pages", id]);
      const source = await draft(id);

      const copy = await s.restAs(ana, "POST", templatePath, {
        site,
        starterKey: "standard",
        slug: randomUUID(),
        source: { id, updatedAt: source.updatedAt },
      });

      expect(copy.status, JSON.stringify(copy.json)).toBe(200);
      const copyId = readText(copy.json?.id);
      s.created.push(["pages", copyId]);
      await expect(draft(copyId)).resolves.toMatchObject({
        family: "standard",
        title: "Just started",
        _status: "draft",
      });
    });

    it("article starts copy their template once, replay the original and keep separate section identities", async () => {
      const make = async () => {
        const body = {
          site,
          family: "article",
          starterKey: "article",
          title: "Journal",
          slug: randomUUID(),
        };

        const headers = { [KEY]: randomUUID() };

        const send = () =>
          s.restAs(ana, "POST", templatePath, body, { headers });

        const first = await send();
        expect(first.status, JSON.stringify(first.json)).toBe(200);
        const id = readText(first.json?.id);
        s.created.push(["pages", id]);
        await expect(send()).resolves.toEqual(first);

        return await draft(id);
      };

      const first = await make();
      const second = await make();
      expect(first.id).not.toBe(second.id);
      expect(first.layout).toMatchObject([{ blockType: "rich-text" }]);
      expect(first.layout[0]?.id).not.toBe(second.layout[0]?.id);
      expect(first.articleDate).toBe(new Date().toISOString().slice(0, 10));
      expect(first.templateKey).toBe("article");
      expect(first.templateVersion).toBe(1);
      expect(first.templateDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(first.templateDigest).toBe(second.templateDigest);

      const { STARTER_SEEDS } =
        await import("../../../../apps/admin/src/cms/starters/catalog");

      const seed = STARTER_SEEDS.find((entry) => entry.key === "article");

      if (!seed) {
        throw new Error("Missing article template");
      }

      const changed = vi.spyOn(seed, "layout").mockReturnValue([]);

      try {
        expect(seed.layout()).toEqual([]);
        await expect(draft(first.id)).resolves.toEqual(first);
        await expect(draft(second.id)).resolves.toEqual(second);
      } finally {
        changed.mockRestore();
      }

      for (const data of [
        { family: "standard" },
        { templateDigest: "changed" },
        { articleDate: "2025-02-31" },
        { slug: "home" },
        { layout: [{ blockType: "hero", headline: "Story" }] },
      ]) {
        const answer = await s.restAs(
          ana,
          "PATCH",
          `/web-studio/api/pages/${first.id}?draft=true`,
          data,
        );

        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      }

      await expect(versions(first.id)).resolves.toHaveLength(1);
    });

    it("an ordinary copy takes only the reviewed save and suitable sections, with fresh identities and a single receipt", async () => {
      const picture = await s.media(tenant);
      const images = [{ media: picture.id }, { media: picture.id }];

      const core = await signInWithPicture(s, ana, {
        siteId: site,
        pictureId: picture.id,
      });

      onTestFinished(core.remove);
      const { extraCookie } = core;

      const source = await s.page(tenant, site, {
        title: "Field report",
        summary: "Winter",
        seoDescription: "An update from the winter school",
        layout: [
          { blockType: "hero", headline: "Heading" },
          {
            blockType: "testimonial",
            quote: "Good news",
            attribution: "A friend",
          },
          { blockType: "gallery", images },
        ],
      });

      const original = await draft(source.id);
      const headers = { [KEY]: randomUUID() };

      const body = {
        starterKey: "article",
        family: "article",
        site,
        slug: randomUUID(),
        source: { id: source.id, updatedAt: original.updatedAt },
      };

      await expect(
        s.restAs(ana, "POST", templatePath, body, { extraCookie }),
      ).resolves.toMatchObject({
        status: 400,
        json: {
          error:
            "“Alt” can’t be used here. Answer the questions in the media library.",
        },
      });
      await expect(core.confirm()).resolves.toMatchObject({
        status: 200,
        json: { assetId: picture.id, revision: 1, state: "allowed" },
      });

      const send = () =>
        s.restAs(ana, "POST", templatePath, body, { headers, extraCookie });

      const first = await send();
      expect(first.status, JSON.stringify(first.json)).toBe(200);
      const id = readText(first.json?.id);
      s.created.push(["pages", id]);
      await expect(send()).resolves.toEqual(first);
      const copy = await draft(id);
      expect(copy).toMatchObject({
        family: "article",
        templateKey: null,
        templateVersion: null,
        templateDigest: null,
        _status: "draft",
        slug: body.slug,
        title: "Field report",
        summary: "Winter",
        seoDescription: "An update from the winter school",
        layout: [
          { blockType: "testimonial", quote: "Good news" },
          { blockType: "gallery", images },
        ],
      });
      expect(copy.layout[0]?.id).not.toBe(original.layout[1]?.id);
      const rows = z.array(z.object({ id: z.string().min(1) }));

      const rowIds = [
        ...rows.parse(original.layout[2]?.images),
        ...rows.parse(copy.layout[1]?.images),
      ].map((row) => row.id);

      expect(new Set(rowIds).size).toBe(4);
      await expect(versions(id)).resolves.toHaveLength(1);
      await expect(draft(source.id)).resolves.toEqual(original);
      const wrong = await s.person(randomUUID());
      const foreignSite = await s.site(wrong.tenantId);
      await expect(
        s.restAs(
          { ...wrong, selectedWebsite: foreignSite.id },
          "POST",
          templatePath,
          {
            ...body,
            site: foreignSite.id,
          },
        ),
      ).resolves.toMatchObject({ status: 404 });
      await expect(
        s.restAs(ana, "POST", templatePath, {
          ...body,
          source: { id, updatedAt: copy.updatedAt },
        }),
      ).resolves.toMatchObject({ status: 400 });
      await s.service.serviceUpdate(s.payload, {
        collection: "pages",
        id: source.id,
        draft: true,
        data: { title: "Later" },
      });
      await expect(
        s.restAs(ana, "POST", templatePath, { ...body, slug: randomUUID() }),
      ).resolves.toMatchObject({ status: 409 });
      await expect(send()).resolves.toEqual(first);
    });

    it("keeps the original template on a duplicate of a draft", async () => {
      const source = await s.restAs(ana, "POST", templatePath, {
        site,
        starterKey: "article",
        title: "School news",
        slug: randomUUID(),
      });

      const id = readText(source.json?.id);
      s.created.push(["pages", id]);
      const original = await draft(id);

      const reply = await s.restAs(
        ana,
        "POST",
        `/web-studio/api/pages/${id}/duplicate?draft=true`,
        { slug: randomUUID() },
      );

      expect(reply.status, JSON.stringify(reply.json)).toBe(200);
      const duplicate = docField(reply, "id");
      s.created.push(["pages", duplicate]);
      expect(duplicate).not.toBe(id);
      await expect(draft(duplicate)).resolves.toMatchObject({
        templateKey: "article",
        templateVersion: original.templateVersion,
        templateDigest: original.templateDigest,
      });
    });

    it.each([
      { templateKey: "standard" },
      { templateVersion: 999 },
      { templateDigest: "changed" },
    ])(
      "refuses changed template details on a duplicate: %o",
      async (change) => {
        const source = await s.restAs(ana, "POST", templatePath, {
          site,
          starterKey: "article",
          title: "School news",
          slug: randomUUID(),
        });

        const id = readText(source.json?.id);
        s.created.push(["pages", id]);

        const reply = await s.restAs(
          ana,
          "POST",
          `/web-studio/api/pages/${id}/duplicate?draft=true`,
          { ...change, slug: randomUUID() },
        );

        expect(reply.status, JSON.stringify(reply.json)).toBe(400);
        expect(JSON.stringify(reply.json)).toContain(
          "The starting template cannot be changed.",
        );
      },
    );

    it("refuses a change of kind on a duplicate, a bulk edit and a service update", async () => {
      const doc = await s.page(tenant, site, {
        family: "article",
        articleDate: "2025-11-10",
      });

      const data = {
        family: "standard",
        title: "A page",
        site,
        slug: randomUUID(),
      };

      await expect(
        s.payload.create({
          collection: "pages",
          user: ana,
          overrideAccess: false,
          draft: true,
          duplicateFromID: doc.id,
          data,
        }),
      ).rejects.toMatchObject({ status: 400 });

      const bulk = await s.payload.update({
        collection: "pages",
        user: ana,
        overrideAccess: false,
        draft: true,
        where: { id: { equals: doc.id } },
        data,
      });

      expect(bulk.docs).toHaveLength(0);
      expect(bulk.errors).toHaveLength(1);
      await expect(
        s.service.serviceUpdate(s.payload, {
          collection: "pages",
          id: doc.id,
          draft: true,
          data,
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(versions(doc.id)).resolves.toHaveLength(1);
    });

    it("checks access before a template replay and lets the same editor resume after sign-in", async () => {
      const key = randomUUID();
      const path = "/web-studio/api/web-studio/create-from-template";

      const data = {
        starterKey: "standard",
        site,
        title: "Draft",
        slug: randomUUID(),
      };

      const headers = { [KEY]: key };
      const first = await s.restAs(ana, "POST", path, data, { headers });
      expect(first.status).toBe(200);
      s.created.push(["pages", readText(first.json?.id)]);

      const ended = await s.restAs(ana, "POST", path, data, {
        headers,
        signedIn: false,
      });

      expect(ended.status).toBe(401);
      expect(ended.refusal).toBeTruthy();
      expect(ended).not.toHaveProperty("receiptChecked");
      await expect(
        s.restAs(ana, "POST", path, data, {
          headers,
          tenantHeader: randomUUID(),
        }),
      ).resolves.toMatchObject({ status: 409, refusal: "scope_mismatch" });
      await expect(
        s.restAs(ana, "POST", path, data, { headers, asDonor: true }),
      ).resolves.toMatchObject({ status: 403 });
      await expect(
        s.restAs(ana, "POST", path, data, { headers }),
      ).resolves.toEqual(first);
    });

    it("refuses media creates and copies before looking at malformed or used keys", async () => {
      const key = randomUUID();
      const media = await s.media(tenant);
      const path = `/web-studio/api/media/${media.id}`;

      await expect(
        s.restAs(
          ana,
          "PATCH",
          path,
          { alt: "Changed" },
          { headers: { [KEY]: key } },
        ),
      ).resolves.toMatchObject({ status: 200 });

      for (const url of ["/web-studio/api/media", `${path}/duplicate`]) {
        for (const value of [key, "bad"]) {
          await expect(
            s.restAs(ana, "POST", url, {}, { headers: { [KEY]: value } }),
          ).resolves.toMatchObject({ status: 404 });
          await expect(
            s.providerRestAs(
              ana,
              "POST",
              url,
              {},
              { headers: { [KEY]: value } },
            ),
          ).resolves.toMatchObject({ status: 403 });
        }
      }
    });

    it("replays only the requested menu and site fields and binds both choices to the key", async () => {
      const key = randomUUID();
      const data = menu();
      const selection = "select[label]=true&select[site]=true";
      const population = "populate[site-presentations][createdAt]=true";

      const send = (fields = selection, siteFields = population) =>
        s.restAs(
          ana,
          "POST",
          `/web-studio/api/navigation?depth=1&${fields}&${siteFields}`,
          data,
          { headers: { [KEY]: key } },
        );

      const first = await send();
      expect(first.status, JSON.stringify(first.json)).toBe(201);
      const id = docField(first, "id");
      s.created.push(["navigation", id]);

      const createdAt = readText(
        readColumn(first.json, "doc", "site", "createdAt"),
      );

      expect(first.json?.doc).toEqual({
        id,
        label: data.label,
        site: { id: site, createdAt },
      });
      await expect(send()).resolves.toEqual(first);
      await expect(send("select[label]=true")).resolves.toMatchObject({
        status: 409,
      });
      await expect(
        send(selection, "populate[site-presentations][updatedAt]=true"),
      ).resolves.toMatchObject({ status: 409 });
    });

    it("refuses invalid keys and keyed bulk writes without saving", async () => {
      const doc = await s.page(tenant, site);
      const key = randomUUID();

      const bulk = `/web-studio/api/pages?draft=true&where[id][equals]=${doc.id}`;
      const data = { title: "No" };
      const keyed = { headers: { [KEY]: key } };

      await expect(
        s.restAs(
          ana,
          "PATCH",
          `/web-studio/api/pages/${doc.id}?draft=true`,
          data,
          { headers: { [KEY]: "bad" } },
        ),
      ).resolves.toMatchObject({ status: 400 });
      await expect(
        s.restAs(ana, "PATCH", bulk, data, keyed),
      ).resolves.toMatchObject({ status: 404 });
      await expect(
        s.providerRestAs(ana, "PATCH", bulk, data, keyed),
      ).resolves.toMatchObject({ status: 400 });
      await expect(versions(doc.id)).resolves.toHaveLength(1);
      await expect(receipts(key)).resolves.toHaveLength(0);
    });

    it.each(["save", "autosave", "restore"])(
      "a page keeps its kind on %s",
      async (mode) => {
        const doc = await s.page(tenant, site);
        const first = (await versions(doc.id))[0];
        const version = readText(readColumn(first, "id"));
        const restore = mode === "restore";

        let loadedAt = readText(doc.updatedAt);

        if (restore) {
          const latest = await s.service.serviceUpdate(s.payload, {
            collection: "pages",
            id: doc.id,
            draft: true,
            data: { title: "Later draft" },
          });

          loadedAt = readText(latest.updatedAt);

          await s.admin.query(
            "update cms._pages_v set version_family = 'project' where id=$1",
            [version],
          );
        }

        const path = restore ? `pages/versions/${version}` : `pages/${doc.id}`;
        const key = randomUUID();

        const answer = await s.restAs(
          ana,
          restore ? "POST" : "PATCH",
          `/web-studio/api/${path}?draft=true&autosave=${mode === "autosave"}`,
          restore ? {} : { family: "project" },
          { headers: { [KEY]: key, [LOADED]: loadedAt } },
        );

        expect(answer.status).toBe(400);
        expect(JSON.stringify(answer.json)).toContain(
          "A page keeps the kind it was created with.",
        );
        await expect(receipts(key)).resolves.toHaveLength(0);
        await expect(versions(doc.id)).resolves.toHaveLength(restore ? 2 : 1);
      },
    );

    const FROM_TEMPLATE = "/web-studio/api/web-studio/create-from-template";

    const coreSignIn = (person: Person) =>
      `__Host-sb-example-auth-token=base64-${Buffer.from(
        JSON.stringify({
          access_token: "local",
          refresh_token: "local",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: person.id },
        }),
      ).toString("base64url")}`;

    const subjectRow = (starterKey: string, id: string) =>
      starterKey === "missionary-giving"
        ? {
            id,
            public_name: "Welcome",
            security_level: "standard",
            security_level_source: "confirmed",
          }
        : {
            id,
            public_name: "Welcome",
            public_description: null,
            is_active: true,
            missionary_id: null,
            worker_security_level: null,
            worker_security_level_source: null,
          };

    it.each([
      [
        "missionary-giving",
        "missionaryId",
        "This missionary already has a page on this website.",
      ],
      ["project", "fundId", "This fund already has a page on this website."],
    ])(
      "keeps one page from the %s template on each website",
      async (starterKey, field, refusal) => {
        const subject = randomUUID();
        const otherWebsite = (await s.site(tenant)).id;

        vi.stubGlobal("fetch", async () =>
          Response.json([subjectRow(starterKey, subject)]),
        );
        onTestFinished(() => {
          vi.unstubAllGlobals();
        });

        const create = (website: string) =>
          s.restAs(
            { ...ana, selectedWebsite: website },
            "POST",
            FROM_TEMPLATE,
            { starterKey, site: website, [field]: subject },
            {
              headers: { [KEY]: randomUUID() },
              extraCookie: coreSignIn(ana),
            },
          );

        const first = await create(site);
        const again = await create(site);
        const elsewhere = await create(otherWebsite);

        expect([first.status, again.status, elsewhere.status]).toEqual([
          200, 409, 200,
        ]);
        const ids = [first, elsewhere].map(({ json }) => readText(json?.id));
        s.created.push(...ids.map((id): [string, string] => ["pages", id]));
        expect(again.json).toEqual({ error: refusal, existingId: ids[0] });

        const pages = await s.admin.query<{ id: string; site_id: string }>(
          "select id, site_id from cms.pages where id = any($1)",
          [ids],
        );

        expect(
          new Map(pages.rows.map(({ id, site_id }) => [id, site_id])),
        ).toEqual(
          new Map([
            [ids[0], site],
            [ids[1], otherWebsite],
          ]),
        );
      },
    );

    it.each(["standard", "missionary-giving", "project"])(
      "replays a %s template before checking for an existing subject",
      async (starterKey) => {
        const key = randomUUID();
        const subject = randomUUID();

        const data = {
          starterKey,
          site,
          title: "Welcome",
          slug: randomUUID(),
          missionaryId: subject,
          fundId: subject,
        };

        const send = () =>
          s.restAs(ana, "POST", FROM_TEMPLATE, data, {
            headers: { [KEY]: key },
            extraCookie: coreSignIn(ana),
          });

        const subjectRead = vi.fn(async () =>
          Response.json([subjectRow(starterKey, subject)]),
        );

        vi.stubGlobal("fetch", subjectRead);

        try {
          const [first, next] = await race(send, 2);

          if (!first) {
            throw new Error("Missing first answer");
          }

          expect(first.status, JSON.stringify(first.json)).toBe(200);
          expect(next).toEqual(first);
          const id = readText(first.json?.id);
          s.created.push(["pages", id]);
          subjectRead.mockClear();
          await expect(send()).resolves.toEqual(first);
          expect(subjectRead).not.toHaveBeenCalledWith(
            expect.stringContaining("/rpc/"),
            expect.anything(),
          );
          await expect(versions(id)).resolves.toHaveLength(1);
        } finally {
          vi.unstubAllGlobals();
        }
      },
    );

    it("a create reopens the current page even after another edit, then reports deletion", async () => {
      const key = randomUUID();
      const data = { site, slug: randomUUID(), title: "First" };

      const create = () =>
        s.restAs(ana, "POST", "/web-studio/api/pages?draft=true", data, {
          headers: { [KEY]: key },
        });

      const first = await create();
      const id = docField(first, "id");
      s.created.push(["pages", id]);
      await s.service.serviceUpdate(s.payload, {
        collection: "pages",
        draft: true,
        id,
        data: { title: "Second" },
      });
      const repeated = await create();
      expect(docField(repeated, "title")).toBe("Second");
      expect(repeated.acknowledgedAt).toBe(docField(first, "updatedAt"));

      const followUp = await s.restAs(
        ana,
        "PATCH",
        `/web-studio/api/pages/${id}?draft=true`,
        { title: "Unconfirmed edit" },
        {
          headers: {
            [KEY]: randomUUID(),
            [LOADED]: readText(repeated.acknowledgedAt),
          },
        },
      );

      expect(followUp).toMatchObject({
        status: 409,
        json: { errors: [{ data: { code: "stale_document" } }] },
      });
      expect(docField(await create(), "title")).toBe("Second");
      await expect(versions(id)).resolves.toHaveLength(2);
      await s.service.serviceDelete(s.payload, { collection: "pages", id });
      await expect(create()).resolves.toMatchObject({ status: 410 });
    });

    it("recovers the original menu after the reply is lost and a different organization refuses the retry", async () => {
      const requests = createRequests();
      const data = menu();
      const path = "/web-studio/api/navigation";
      const otherTenant = randomUUID();
      const refusal = "x-asym-web-studio-refusal";
      const created = new Set<string>();
      let tenantHeader = tenant;

      const submit = () =>
        requests.send({
          request: new Request(`https://admin.example.org${path}`, {
            method: "POST",
            body: JSON.stringify(data),
            headers: { "content-type": "application/json" },
          }),
          scope: tenant,
          deliver: async (request) => {
            const reply = await s.restAs(
              ana,
              "POST",
              path,
              await request.json(),
              {
                headers: Object.fromEntries(request.headers),
                tenantHeader,
              },
            );

            if (reply.status === 201) {
              const id = docField(reply, "id");

              if (!created.has(id)) {
                s.created.push(["navigation", id]);
                created.add(id);

                if (created.size === 1) {
                  tenantHeader = otherTenant;
                  throw new Error("Lost the first reply");
                }
              }
            }

            return Response.json(reply.json, {
              status: reply.status,
              headers: reply.refusal ? { [refusal]: reply.refusal } : {},
            });
          },
        });

      const refused = await submit();
      expect(refused.status).toBe(409);
      expect(refused.headers.get(refusal)).toBe("scope_mismatch");
      tenantHeader = tenant;
      const recovered = await submit();
      expect(recovered.status).toBe(201);
      const id = readText(readColumn(await recovered.json(), "doc", "id"));
      expect([...created]).toEqual([id]);

      const menus = await s.admin.query(
        "select id from cms.navigation where site_id = $1 and label = $2",
        [site, data.label],
      );

      expect(menus.rows).toEqual([{ id }]);
    });

    it("a form whose new menu was deleted says so, keeps its text and saves it as a new menu", async () => {
      const requests = createRequests();
      const data = menu();
      let online = false;
      let deleted: string | null = null;

      const submit = (label: string) =>
        requests.send({
          request: new Request(
            "https://admin.example.org/web-studio/api/navigation",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ ...data, label }),
            },
          ),
          scope: tenant,
          isOpen: () => online,
          deliver: async (request) => {
            const { pathname } = new URL(request.url);
            const isCorrection = request.method === "PATCH";

            if (isCorrection && deleted === null) {
              deleted = readText(pathname.split("/").at(-1));
              await s.service.serviceDelete(s.payload, {
                collection: "navigation",
                id: deleted,
              });
            }

            const reply = await s.restAs(
              ana,
              isCorrection ? "PATCH" : "POST",
              pathname,
              await request.json(),
              { headers: Object.fromEntries(request.headers) },
            );

            if (!online) {
              throw new Error("The answer was lost.");
            }

            return Response.json(reply.json, {
              status: reply.status,
              headers: { [ACKNOWLEDGED]: reply.acknowledgedAt ?? "" },
            });
          },
        });

      expect((await submit("One")).status).toBe(503);
      online = true;
      const gone = await submit("Two");
      expect(gone.status).toBe(410);
      await expect(gone.json()).resolves.toEqual({
        message: "This was saved and has since been deleted.",
      });
      const again = await submit("Two");
      expect(again.status).toBe(201);
      const id = readText(readColumn(await again.json(), "doc", "id"));
      s.created.push(["navigation", id]);
      expect(id).not.toBe(deleted);

      const menus = await s.admin.query(
        "select id, label from cms.navigation where id = any($1)",
        [[id, deleted]],
      );

      expect(menus.rows).toEqual([{ id, label: "Two" }]);
    });

    it("a taken address, stale base or broken rule consumes no key", async () => {
      const key = randomUUID();
      const slug = randomUUID();
      const page = await s.page(tenant, site, { slug });

      const create = () =>
        s.restAs(
          ana,
          "POST",
          "/web-studio/api/pages?draft=true",
          { site, slug, title: "Ready" },
          { headers: { [KEY]: key } },
        );

      await expect(create()).resolves.toMatchObject({
        status: 400,
        receiptChecked: true,
      });
      await expect(receipts(key)).resolves.toHaveLength(0);

      const stale = await s.restAs(
        ana,
        "PATCH",
        `/web-studio/api/pages/${page.id}?draft=true`,
        { title: "Stale" },
        { headers: { [KEY]: key, [LOADED]: "2020-01-01T00:00:00.000Z" } },
      );

      expect(stale.status).toBe(409);
      await expect(receipts(key)).resolves.toHaveLength(0);
      await s.service.serviceDelete(s.payload, {
        collection: "pages",
        id: page.id,
      });
      const first = await create();
      expect(first.status).toBe(201);
      s.created.push(["pages", docField(first, "id")]);
      await expect(create()).resolves.toEqual(first);
    });

    it.each(["beforeChange", "afterChange"] as const)(
      "aborts the page when a hook catches a failed nested write in %s, and no later menu takes its key",
      async (stage) => {
        const key = randomUUID();
        const slug = randomUUID();
        const hooks = s.payload.collections.pages?.config.hooks[stage];

        if (!hooks) {
          throw new Error("Missing page hooks");
        }

        const caught = vi.fn();
        const data = menu();

        const create = () =>
          s.restAs(
            ana,
            "POST",
            "/web-studio/api/pages?draft=true",
            { site, slug, title: "Ready" },
            { headers: { [KEY]: key } },
          );

        const saved = async () => ({
          menus: (
            await s.admin.query(
              "select id from cms.navigation where label=$1",
              [data.label],
            )
          ).rows,
          pages: (
            await s.admin.query("select id from cms.pages where slug=$1", [
              slug,
            ])
          ).rows,
          receipts: await receipts(key),
        });

        hooks.unshift(async ({ req }) => {
          for (const target of [randomUUID(), site]) {
            const nested = await s.settle(
              s.actor.actorCreate(req, {
                collection: "navigation",
                data: { ...data, site: target },
              }),
            );

            caught(nested.ok);
          }
        });

        try {
          expect((await create()).status).toBe(500);
          expect(caught.mock.calls).toEqual([[false], [false]]);
          await expect(saved()).resolves.toEqual({
            menus: [],
            pages: [],
            receipts: [],
          });
        } finally {
          hooks.shift();
        }

        const retry = await create();
        expect(retry.status, JSON.stringify(retry.json)).toBe(201);
        s.created.push(["pages", docField(retry, "id")]);
      },
    );

    it("refuses to write a receipt in a replacement transaction", async () => {
      const { initTransaction, killTransaction } =
        await import("../../../../apps/admin/node_modules/payload/dist/index.js");

      const key = randomUUID();
      const page = await s.page(tenant, site);
      const hooks = s.payload.collections.pages?.config.hooks.afterChange;

      if (!hooks) {
        throw new Error("Missing page hooks");
      }

      const data = menu();

      hooks.unshift(async ({ req }) => {
        await killTransaction(req);

        const nested = await s.settle(
          s.actor.actorCreate(req, { collection: "navigation", data }),
        );

        expect(nested.ok).toBe(false);
        await initTransaction(req);
      });

      try {
        const reply = await s.restAs(
          ana,
          "PATCH",
          `/web-studio/api/pages/${page.id}?draft=true`,
          { title: "Lost edit" },
          { headers: { [KEY]: key } },
        );

        expect(reply.status).toBe(500);
        await expect(receipts(key)).resolves.toHaveLength(0);
        await expect(versions(page.id)).resolves.toHaveLength(1);

        const menus = await s.admin.query(
          "select id from cms.navigation where label=$1",
          [data.label],
        );

        expect(menus.rows).toHaveLength(0);
      } finally {
        hooks.shift();
      }
    });

    it("never saves a second time under one key after a failed save on the same request", async () => {
      const key = randomUUID();
      const data = menu();
      const req = await s.reqFor(ana, new Headers({ [KEY]: key }));

      await expect(
        s.actor.actorCreate(req, {
          collection: "navigation",
          data: { ...data, site: randomUUID() },
        }),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        s.actor.actorCreate(req, { collection: "navigation", data }),
      ).rejects.toThrow("The original save transaction ended.");

      await expect(receipts(key)).resolves.toHaveLength(0);

      const saved = await s.actor.actorCreate(
        await s.reqFor(ana, new Headers({ [KEY]: key })),
        { collection: "navigation", data },
      );

      s.created.push(["navigation", saved.id]);
      await expect(receipts(key)).resolves.toMatchObject([
        { document_id: saved.id },
      ]);
    });

    it("keeps the receipt with the page when a hook adds a library record", async () => {
      const key = randomUUID();
      const picture = randomUUID();
      const hooks = s.payload.collections.pages?.config.hooks.beforeChange;

      if (!hooks) {
        throw new Error("Missing page hooks");
      }

      hooks.unshift(async ({ req }) => {
        await s.payload.create({
          collection: "media",
          data: { id: picture, tenant, alt: "Harvest" },
          overrideAccess: true,
          req,
        });
      });

      try {
        const reply = await s.restAs(
          ana,
          "POST",
          "/web-studio/api/pages?draft=true",
          { site, slug: randomUUID(), title: "Ready" },
          { headers: { [KEY]: key } },
        );

        expect(reply.status, JSON.stringify(reply.json)).toBe(201);
        const id = docField(reply, "id");
        s.created.push(["pages", id], ["media", picture]);
        await expect(receipts(key)).resolves.toMatchObject([
          { document_id: id, collection: "pages" },
        ]);
      } finally {
        hooks.shift();
      }
    });

    it("keeps the receipt with the restore when its validation hook creates a menu", async () => {
      const key = randomUUID();
      const page = await s.page(tenant, site);
      const version = readText(readColumn((await versions(page.id))[0], "id"));
      const hooks = s.payload.collections.pages?.config.hooks.beforeChange;

      if (!hooks) {
        throw new Error("Missing page hooks");
      }

      hooks.unshift(async ({ req }) => {
        const nested = await s.actor.actorCreate(req, {
          collection: "navigation",
          data: menu(),
        });

        s.created.push(["navigation", nested.id]);
      });

      try {
        const restore = () =>
          s.restAs(
            ana,
            "POST",
            `/web-studio/api/pages/versions/${version}?draft=true&depth=0`,
            {},
            { headers: { [KEY]: key, [LOADED]: readText(page.updatedAt) } },
          );

        const first = await restore();
        expect(first.status, JSON.stringify(first.json)).toBe(200);
        await expect(receipts(key)).resolves.toMatchObject([
          { document_id: page.id, operation: "restore" },
        ]);
        await expect(restore()).resolves.toEqual(first);
        await expect(versions(page.id)).resolves.toHaveLength(2);
      } finally {
        hooks.shift();
      }
    });

    it("a nested write never claims the outer key and failure before commit rolls both back", async () => {
      const key = randomUUID();
      const slug = randomUUID();
      const data = menu();
      const hooks = s.payload.collections.pages?.config.hooks.afterChange;

      if (!hooks) {
        throw new Error("Missing page hooks");
      }

      const create = () =>
        s.restAs(
          ana,
          "POST",
          "/web-studio/api/pages?draft=true",
          { site, slug, title: "Ready" },
          { headers: { [KEY]: key } },
        );

      const nested = () =>
        s.admin.query("select id from cms.navigation where label=$1", [
          data.label,
        ]);

      hooks.unshift(async ({ req }) => {
        await s.actor.actorCreate(req, { collection: "navigation", data });
      });

      hooks.push(() => {
        throw new Error("Stop after the receipt was inserted");
      });

      try {
        expect((await create()).status).toBe(500);
        await expect(receipts(key)).resolves.toHaveLength(0);
        expect((await nested()).rows).toHaveLength(0);
        expect(
          (
            await s.admin.query("select id from cms.pages where slug=$1", [
              slug,
            ])
          ).rows,
        ).toHaveLength(0);
      } finally {
        hooks.pop();
      }

      try {
        const first = await create();
        expect(first.status, JSON.stringify(first.json)).toBe(201);
        const id = docField(first, "id");
        s.created.push(["pages", id]);
        await expect(create()).resolves.toEqual(first);
        const menus = await nested();
        expect(menus.rows).toHaveLength(1);
        s.created.push([
          "navigation",
          readText(readColumn(menus.rows[0], "id")),
        ]);
        expect(readColumn((await receipts(key))[0], "document_id")).toBe(id);
      } finally {
        hooks.shift();
      }
    });

    it.each(["anon", "authenticated", "service_role"])(
      "denies %s all receipt and cleanup rights",
      async (role) => {
        const result = await s.admin.query(
          `select has_table_privilege($1, 'cms.save_receipts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as access,
                has_function_privilege($1, 'cms.prune_save_receipts()', 'EXECUTE') as execute`,
          [role],
        );

        expect(result.rows).toEqual([{ access: false, execute: false }]);
      },
    );

    it("keeps only a digest, denies runtime updates and clears at most fifty expired receipts per save", async () => {
      const key = randomUUID();
      const data = menu();

      const save = (saveKey: string) =>
        s.restAs(ana, "POST", "/web-studio/api/navigation", data, {
          headers: { [KEY]: saveKey },
          selectedWebsite: data.site,
        });

      await s.admin.query("delete from cms.save_receipts where tenant=$1", [
        tenant,
      ]);

      const original = await save(key);
      const id = docField(original, "id");
      s.created.push(["navigation", id]);
      const records = await receipts(key);
      expect(JSON.stringify(records)).not.toContain(data.label);
      expect(readColumn(records[0], "content_digest")).toMatch(
        /^[0-9a-f]{64}$/,
      );
      await expect(
        s.payload.db.pool.query(
          "update cms.save_receipts set saved_at=now() where save_key=$1",
          [key],
        ),
      ).rejects.toMatchObject({ code: "42501" });

      const permissions = await s.admin.query(
        "select has_table_privilege('cms_runtime','cms.save_receipts','TRUNCATE') as truncate",
      );

      expect(permissions.rows).toEqual([{ truncate: false }]);
      await s.admin.query("analyze cms.save_receipts");
      data.site = (await s.site(tenant)).id;
      s.created.push(["navigation", docField(await save(randomUUID()), "id")]);

      await s.admin.query(
        `insert into cms.save_receipts (tenant,save_key,actor,operation,collection,document_id,content_digest,saved_at)
        select tenant,gen_random_uuid(),actor,case when n<=50 then 'update' when n<=52 then 'restore' else 'create' end,collection,document_id,content_digest,saved_at
        from cms.save_receipts cross join generate_series(1,53) as n where save_key=$1`,
        [key],
      );

      const recent = randomUUID();

      await s.admin.query(
        `insert into cms.save_receipts (tenant,save_key,actor,operation,collection,document_id,content_digest,saved_at,created_at)
         select tenant,$2,actor,'update',collection,document_id,content_digest,saved_at,now()-interval '47 hours'
         from cms.save_receipts where save_key=$1`,
        [key, recent],
      );

      await s.admin.query(
        "update cms.save_receipts set created_at=now()-interval '3 days' where document_id=$1 and save_key not in ($2, $3)",
        [id, key, recent],
      );
      await s.admin.query(
        "update cms.save_receipts set created_at=now()-interval '31 days' where save_key=$1",
        [key],
      );

      const counts = async () =>
        (
          await s.admin.query<{ n: number }>(
            "select count(*)::int as n from cms.save_receipts where document_id=$1",
            [id],
          )
        ).rows;

      data.site = (await s.site(tenant)).id;
      s.created.push(["navigation", docField(await save(randomUUID()), "id")]);
      await expect(counts()).resolves.toEqual([{ n: 5 }]);
      await expect(receipts(key)).resolves.toHaveLength(0);
      data.site = (await s.site(tenant)).id;
      s.created.push(["navigation", docField(await save(randomUUID()), "id")]);
      await expect(counts()).resolves.toEqual([{ n: 2 }]);
      await expect(receipts(recent)).resolves.toHaveLength(1);
    });
  });
});
