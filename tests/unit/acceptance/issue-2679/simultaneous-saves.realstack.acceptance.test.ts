import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { ADMIN_URL, bootCmsStack, IN_MIGRATE_JOB } from "./cms-harness";

import type { CmsStack, Doc, Person } from "./cms-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 saves at the same moment on one server with the hosted pool of two connections (real stack; R68, FR-43)",
  () => {
    let cms: CmsStack;
    let editor: Person;
    let pages: Doc[];

    beforeAll(async () => {
      vi.stubEnv("PAYLOAD_DATABASE_POOL_MAX", "2");
      cms = await bootCmsStack();

      const tenant = randomUUID();
      const site = await cms.site(tenant);
      editor = { ...(await cms.person(tenant)), selectedWebsite: site.id };
      pages = [];

      for (let made = 0; made < 10; made += 1) {
        pages.push(await cms.page(tenant, site.id));
      }
    }, 120_000);

    afterAll(async () => {
      await cms?.cleanup();
    }, 60_000);

    const save = async (page: Doc, data: { slug?: string; title?: string }) => {
      const { status } = await cms.restAs(
        editor,
        "PATCH",
        `/web-studio/api/pages/${page.id}?draft=true&depth=0`,
        data,
      );

      return status;
    };

    const storedTitle = async (page: Doc) => {
      const [stored] = await cms.service.serviceFind(cms.payload, {
        collection: "pages",
        where: { id: { equals: page.id } },
        draft: true,
      });

      return stored?.title;
    };

    it.each([2, 10])(
      "stores every one of %i saves that arrive together",
      async (count) => {
        const saves = pages
          .slice(0, count)
          .map((page) => ({ page, title: `Saved ${randomUUID()}` }));

        const statuses = await Promise.all(
          saves.map(({ page, title }) => save(page, { title })),
        );

        expect(statuses).toEqual(saves.map(() => 200));

        for (const { page, title } of saves) {
          await expect(storedTitle(page)).resolves.toBe(title);
        }
      },
      60_000,
    );

    it("goes on saving after saves that were refused", async () => {
      const together = pages.slice(0, 3);
      const title = `Saved ${randomUUID()}`;

      const refused = await Promise.all(
        together.map((page) => save(page, { slug: "api" })),
      );

      const stored = await Promise.all(
        together.map((page) => save(page, { title })),
      );

      expect(refused).toEqual([400, 400, 400]);
      expect(stored).toEqual([200, 200, 200]);
    }, 60_000);
  },
);
