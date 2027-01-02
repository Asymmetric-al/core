import { randomUUID } from "node:crypto";

import { MISSING_FORM, newPublicForm } from "@asym/lib/cms/public-form";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { ADMIN_URL, bootCmsStack } from "./cms-harness";
import type { CmsStack, Person } from "./cms-harness";

const tenant = randomUUID();
const otherTenant = randomUUID();
const site = randomUUID();
const sister = randomUUID();
const foreign = randomUUID();
const path = "/web-studio/api/forms";

const docSchema = z.object({
  doc: z.object({ id: z.guid(), updatedAt: z.string() }),
});

const definition = newPublicForm("general_inquiry");
const placement = (form: string) => ({ blockType: "form", form });

const loaded = (updatedAt: string) => ({
  headers: { "x-asym-web-studio-loaded-at": updatedAt },
});

describe.skipIf(!ADMIN_URL)("Private website forms", () => {
  let s: CmsStack;
  let ana: Person;
  let ben: Person;
  let other: Person;

  beforeAll(async () => {
    s = await bootCmsStack();
    ana = { ...(await s.person(tenant)), selectedWebsite: site };
    ben = { ...(await s.person(tenant)), selectedWebsite: site };
    other = { ...(await s.person(otherTenant)), selectedWebsite: foreign };
    await s.site(tenant, site);
    await s.site(tenant, sister);
    await s.site(otherTenant, foreign);
  }, 120_000);

  afterAll(async () => {
    await s?.cleanup();
  });

  async function create(person = ana, website = site, key = randomUUID()) {
    const response = await s.restAs(
      person,
      "POST",
      path,
      { title: "Ask us", site: website, definition },
      {
        selectedWebsite: website,
        headers: { "x-asym-web-studio-save-key": key },
      },
    );

    expect(response.status, JSON.stringify(response.json)).toBe(201);
    const { doc } = docSchema.parse(response.json);
    s.created.push(["forms", doc.id]);

    return doc;
  }

  it("replays a create, keeps the site fixed, and accepts only one of two edits to the same saved form", async () => {
    const key = randomUUID();
    const form = await create(ana, site, key);
    expect((await create(ana, site, key)).id).toBe(form.id);
    const address = `${path}/${form.id}`;
    const own = await s.providerRestAs(ana, "GET", address);
    expect(own.status).toBe(200);
    expect(own.json?.id).toBe(form.id);
    const foreignRead = await s.providerRestAs(other, "GET", address);
    expect([403, 404]).toContain(foreignRead.status);
    expect(
      (
        await s.restAs(
          ana,
          "PATCH",
          address,
          { site: sister },
          loaded(form.updatedAt),
        )
      ).status,
    ).toBe(400);

    const calls = await Promise.all(
      [ana, ben].map((person) =>
        s.restAs(
          person,
          "PATCH",
          address,
          { title: person.id },
          loaded(form.updatedAt),
        ),
      ),
    );

    expect(calls.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
  });

  it("refuses a viewer, unknown purpose, extra delivery instructions and a confirmation on another site", async () => {
    const viewer = { ...(await s.person(tenant, null)), selectedWebsite: site };
    const page = await s.page(tenant, sister);
    const data = { title: "Contact", site, definition };
    expect((await s.restAs(viewer, "POST", path, data)).status).not.toBe(201);

    for (const change of [
      { definition: { ...definition, purpose: "gift" } },
      { definition: { ...definition, to: "inbox" } },
      { confirmationPage: page.id },
    ]) {
      expect(
        (await s.restAs(ana, "POST", path, { ...data, ...change })).status,
      ).toBe(400);
    }
  });

  it("refuses missing, repeated, other-site and other-organization forms on create, save and autosave", async () => {
    const own = await create();
    const second = await create(ana, sister);
    const outside = await create(other, foreign);
    const page = await s.page(tenant, site);
    const root = "/web-studio/api/pages";
    const address = `${root}/${page.id}?draft=true`;

    for (const ids of [
      [own.id, own.id],
      [second.id],
      [outside.id],
      [randomUUID()],
    ]) {
      const layout = ids.map(placement);
      expect(
        (
          await s.restAs(ana, "POST", `${root}?draft=true`, {
            site,
            title: "Invalid",
            slug: "invalid",
            layout,
          })
        ).status,
      ).toBe(400);

      for (const suffix of ["", "&autosave=true"]) {
        const answer = await s.restAs(
          ana,
          "PATCH",
          `${address}${suffix}`,
          { layout },
          loaded(z.string().parse(page.updatedAt)),
        );

        expect(answer.status).toBe(400);
      }
    }
  }, 60_000);

  it("checks the website when autosaving a form into a page", async () => {
    const own = await create();
    const away = await create(ana, sister);
    const page = await s.page(tenant, site);
    const address = `/web-studio/api/pages/${page.id}?draft=true&autosave=true`;

    const denied = await s.restAs(
      ana,
      "PATCH",
      address,
      { layout: [placement(away.id)] },
      loaded(z.string().parse(page.updatedAt)),
    );

    expect(denied.status).toBe(400);

    const allowed = await s.restAs(
      ana,
      "PATCH",
      address,
      { layout: [placement(own.id)] },
      loaded(z.string().parse(page.updatedAt)),
    );

    expect(allowed.status).toBe(200);
  });

  it("rechecks a restored page and never accepts a form smuggled in through a starter", async () => {
    const away = await create(ana, sister);
    const layout = [placement(away.id)];
    const page = await s.page(tenant, site);

    const version = await s.admin.query<{ id: string }>(
      "update cms._pages_v set version_layout=$1 where parent_id=$2 and latest returning id",
      [JSON.stringify(layout), page.id],
    );

    await s.service.serviceUpdate(s.payload, {
      collection: "pages",
      id: page.id,
      data: { layout: [] },
      draft: true,
    });

    const result = await s.restAs(
      ana,
      "POST",
      `/web-studio/api/pages/versions/${version.rows[0]?.id}?draft=true`,
    );

    expect(result.status).toBe(400);

    const starter = await s.restAs(
      ana,
      "POST",
      "/web-studio/api/web-studio/create-from-template",
      {
        starterKey: "standard",
        site,
        title: "New",
        slug: "new-starter",
        layout,
      },
    );

    expect(starter.status).toBe(400);
  });

  it("names the page before deletion, locks purpose after use, and allows removal followed by deletion", async () => {
    const form = await create();
    const address = `${path}/${form.id}`;

    const page = await s.page(tenant, site, {
      title: "Contact",
      layout: [placement(form.id)],
    });

    const previous = await s.admin.query<{ id: string }>(
      "select id from cms._pages_v where parent_id=$1 and latest",
      [page.id],
    );

    const placements = `${address}/placements`;

    for (const asked of [
      placements,
      `${path}/${form.id.toUpperCase()}/placements`,
    ]) {
      expect((await s.restAs(ana, "GET", asked)).json?.docs).toEqual([
        { id: page.id, title: "Contact" },
      ]);
    }

    expect((await s.restAs(other, "GET", placements)).status).not.toBe(200);

    const response = await s.restAs(ana, "DELETE", address);
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.json)).toContain(
      "This form is on the page “Contact”. Remove it there first.",
    );
    expect(
      (
        await s.restAs(
          ana,
          "PATCH",
          address,
          { definition: newPublicForm("resource_request") },
          loaded(form.updatedAt),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await s.restAs(
          ana,
          "PATCH",
          `/web-studio/api/pages/${page.id}?draft=true`,
          { layout: [] },
        )
      ).status,
    ).toBe(200);
    expect((await s.restAs(ana, "GET", placements)).json?.docs).toEqual([]);

    const edit = await s.restAs(
      ana,
      "PATCH",
      address,
      {
        purposeLocked: false,
        title: "Contact our team",
        confirmationPage: page.id,
      },
      loaded(form.updatedAt),
    );

    expect(edit.status).toBe(200);
    expect(edit.json).toMatchObject({ doc: { purposeLocked: true } });
    const { doc } = docSchema.parse(edit.json);

    const changePurpose = await s.restAs(
      ana,
      "PATCH",
      address,
      { definition: newPublicForm("resource_request") },
      loaded(doc.updatedAt),
    );

    expect(changePurpose.status).toBe(400);
    expect((await s.restAs(ana, "DELETE", address)).status).toBe(200);

    const restore = await s.restAs(
      ana,
      "POST",
      `/web-studio/api/pages/versions/${previous.rows[0]?.id}?draft=true`,
    );

    expect(restore.status).toBe(400);
    expect(JSON.stringify(restore.json)).toContain(MISSING_FORM);

    const attempts = await s.admin.query(
      "select id from cms.page_checkpoints where page_id=$1 and cause in ('before_restore','restored')",
      [page.id],
    );

    expect(attempts.rows).toEqual([]);
  });
});
