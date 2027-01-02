import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { newPublicForm } from "@asym/lib/cms/public-form";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  initTransaction,
  killTransaction,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  LOCKED_DOCUMENTS_SLUG,
  withOrganizationLocks,
} from "../../../../apps/admin/src/cms/document-locks";
import { editingAnswer } from "../../../../apps/admin/src/cms/editor-calls";
import { SERVICE_COMMANDS } from "../../../../apps/admin/src/cms/ports/service-commands";
import { serviceContext } from "../../../../apps/admin/src/cms/ports/service-context";
import { ensureSitePresentation } from "../../../../apps/admin/src/cms/site-presentation-step";
import {
  clearLibrary,
  folderCommands,
  foldersStateSchema,
  placesOf,
} from "./library-folders-harness";

import type { CmsStack, Person } from "./cms-harness";

const tenant = randomUUID();
const site = randomUUID();
const elsewhere = randomUUID();
const away = randomUUID();
let s: CmsStack;
let menu: Awaited<ReturnType<CmsStack["navigation"]>>;
let editor: Person;
let outsider: Person;
let revoked: Person;

type Command = keyof typeof SERVICE_COMMANDS;

type Request = Awaited<ReturnType<CmsStack["reqFor"]>>;

type Actor = Person & { siteId?: string | null };

async function transaction(
  person: Actor,
  check: (req: Request) => Promise<void>,
) {
  const website = person.selectedWebsite;
  const actor = website === undefined ? person : { ...person, siteId: website };
  const req = await s.reqFor(actor);
  await initTransaction(req);

  try {
    await check(req);
  } finally {
    await killTransaction(req);
  }
}

async function interrupt(target: string, operation: () => Promise<void>) {
  const name = `stop_${randomUUID().replaceAll("-", "")}`;

  await s.admin.query(`
    create sequence cms.${name};
    create function cms.${name}() returns trigger language plpgsql security definer as $$
    begin
      perform nextval('cms.${name}');
      raise exception 'Interrupted CMS command';
    end;
    $$;
    create trigger ${name} after ${target} execute function cms.${name}();
  `);

  try {
    await operation();

    const signal = await s.admin.query(`select is_called from cms.${name}`);

    expect(signal.rows).toEqual([{ is_called: true }]);
  } finally {
    await s.admin.query(
      `drop function cms.${name}() cascade; drop sequence cms.${name}`,
    );
  }
}

const hidden = [401, 403, 404, 409];

async function rows(statement: string, id: string) {
  const result = await s.admin.query(statement, [id]);

  return z.array(z.record(z.string(), z.unknown())).parse(result.rows);
}

async function identity() {
  const userId = randomUUID();

  const link = () =>
    s.service.ensurePrincipalLink(s.payload, { userId, email: null });

  const records = () =>
    rows("select id from cms.principal_links where id=$1", userId);

  await interrupt(
    `insert on cms.principal_links for each row when (new.id='${userId}')`,
    async () => {
      await expect(link()).rejects.toThrow(Error);
    },
  );
  await expect(records()).resolves.toEqual([]);
  await expect(link()).resolves.toMatchObject({ id: userId });
  await expect(link()).resolves.toMatchObject({ id: userId });
  await expect(records()).resolves.toEqual([{ id: userId }]);

  const result = await s.payload.find({
    collection: "principal-links",
    user: outsider,
    overrideAccess: false,
    where: { id: { equals: userId } },
  });

  expect(result.docs).toEqual([]);
  await s.admin.query("delete from cms.principal_links where id=$1", [userId]);
}

async function presentation() {
  const id = randomUUID();

  const provision = (actingTenantId: string) =>
    ensureSitePresentation(s.payload, {
      siteId: id,
      actingTenantId,
      readSite: async () => ({ id, tenantId: tenant }),
    });

  const records = () =>
    rows("select id, tenant from cms.site_presentations where id=$1", id);

  await expect(provision(elsewhere)).rejects.toMatchObject({
    reason: "other-organization",
  });
  await interrupt(
    `insert on cms.site_presentations for each row when (new.id='${id}')`,
    async () => {
      await expect(provision(tenant)).rejects.toThrow(Error);
    },
  );
  await expect(records()).resolves.toEqual([]);
  const first = await provision(tenant);
  s.created.push(["site-presentations", id]);
  await expect(provision(tenant)).resolves.toEqual(first);
  await expect(provision(elsewhere)).rejects.toMatchObject({
    reason: "other-organization",
  });
  await expect(records()).resolves.toEqual([{ id, tenant }]);
}

async function media() {
  const id = randomUUID();

  const register = (tenantId: string) =>
    s.service.registerMediaRecord(s.payload, {
      id,
      tenantId,
      alt: "Water pump",
    });

  const remove = (tenantId: string) =>
    s.service.deleteMediaRecord(s.payload, id, tenantId);

  const records = () => rows("select id,tenant from cms.media where id=$1", id);

  const denied = async (action: string) => {
    const reply = await s.restAs(
      revoked,
      "POST",
      `/web-studio/api/web-studio/media/${action}`,
      action === "register"
        ? { assetId: id, alt: "Water pump" }
        : { assetId: id },
    );

    expect([401, 403]).toContain(reply.status);
  };

  await denied("register");
  await interrupt(
    `insert on cms.media for each row when (new.id='${id}')`,
    async () => {
      await expect(register(tenant)).rejects.toThrow(Error);
    },
  );
  await expect(records()).resolves.toEqual([]);
  const first = await register(tenant);
  await expect(register(tenant)).resolves.toEqual(first);
  await expect(register(elsewhere)).rejects.toThrow(/another organization/);
  await expect(remove(elsewhere)).rejects.toThrow(/another organization/);
  await denied("remove");
  await interrupt(
    `delete on cms.media for each row when (old.id='${id}')`,
    async () => {
      await expect(remove(tenant)).rejects.toThrow(Error);
    },
  );
  await expect(records()).resolves.toEqual([{ id, tenant }]);
  await remove(tenant);
  await remove(tenant);
  await expect(records()).resolves.toEqual([]);
}

async function departures() {
  const page = await s.page(tenant, site);
  const tab = randomUUID();

  const notes = () =>
    rows(
      "select (data->>'order')::integer as n from cms.payload_kv where key like $1",
      `%:${tab}`,
    );

  const check = withOrganizationLocks(async () => null);

  const enter = async (user: Person) => {
    await check({
      req: await s.reqFor(
        user,
        new Headers({ "x-asym-web-studio-editor-call": `${tab}:1` }),
      ),
      collectionSlug: "pages",
      id: page.id,
      returnLockStatus: true,
      updateLastEdited: false,
    });

    const held = await rows(
      "select parent_id from cms.payload_locked_documents_rels where pages_id=$1",
      page.id,
    );

    return held.length === 1;
  };

  const leave = async (user: Person) =>
    await s.payload.delete({
      collection: LOCKED_DOCUMENTS_SLUG,
      req: await s.reqFor(
        user,
        new Headers({ "x-asym-web-studio-editor-left": `${tab}:2` }),
      ),
      overrideAccess: false,
      where: {
        "document.relationTo": { equals: "pages" },
        "document.value": { equals: page.id },
        "user.value": { equals: user.id },
      },
    });

  for (const person of [outsider, revoked]) {
    await s.settle(enter(person));
    await s.settle(leave(person));
    await expect(notes()).resolves.toEqual([]);
  }

  const stop = `insert or update on cms.payload_kv for each row when (new.key like '%:${tab}')`;
  await interrupt(stop, async () => {
    await expect(enter(editor)).rejects.toThrow(Error);
  });
  await expect(notes()).resolves.toEqual([]);
  await expect(enter(editor)).resolves.toBe(true);
  await expect(enter(editor)).resolves.toBe(true);
  await interrupt(stop, async () => {
    await expect(leave(editor)).rejects.toThrow(Error);
  });
  await expect(notes()).resolves.toEqual([{ n: 1 }]);
  await leave(editor);
  await leave(editor);
  await expect(enter(editor)).resolves.toBe(false);
  await expect(notes()).resolves.toEqual([{ n: 2 }]);
  await s.admin.query("delete from cms.payload_kv where key like $1", [
    `%:${tab}`,
  ]);
}

async function queries() {
  const { id } = await s.page(tenant, site);
  const req = await s.reqFor(outsider);
  expect(s.service.isServicePortRequest(req)).toBe(false);
  await expect(
    s.service.readReferenceTargets(req, tenant, "pages", [id]),
  ).rejects.toThrow(Error);
  await expect(
    s.service.readPagesToPlace(req, { id: { equals: id } }, true),
  ).rejects.toThrow(Error);
  await expect(
    s.service.readMenuForPurpose(req, { tenant, site, purpose: "primary" }),
  ).rejects.toThrow(Error);
  const internal = await s.reqFor(null);
  internal.context = serviceContext();
  expect(s.service.isServicePortRequest(internal)).toBe(true);

  const match = (org: string) =>
    s.service.readPagesToPlace(
      internal,
      { and: [{ id: { equals: id } }, { tenant: { equals: org } }] },
      true,
    );

  await expect(match(tenant)).resolves.toMatchObject([{ id }]);
  await expect(match(elsewhere)).resolves.toEqual([]);
  await expect(
    s.service.readReferenceTargets(internal, tenant, "pages", [id]),
  ).resolves.toMatchObject([{ id }]);
  await expect(
    s.service.readReferenceTargets(internal, elsewhere, "pages", [id]),
  ).resolves.toEqual([]);
  await expect(
    s.service.readMenuForPurpose(internal, {
      tenant,
      site,
      purpose: "primary",
    }),
  ).resolves.toMatchObject([{ id: menu.id }]);
  await expect(
    s.service.readMenuForPurpose(internal, {
      tenant,
      site: away,
      purpose: "primary",
    }),
  ).resolves.toEqual([]);
  await expect(s.service.readStarterContracts(s.payload)).resolves.toEqual({
    missionary: true,
    project: true,
  });

  await transaction(editor, async (request) => {
    await expect(
      s.service.lockNewestSave(request, "pages", id),
    ).resolves.toBeTypeOf("number");
    await expect(
      s.service.lockNewestPageSave(request, id),
    ).resolves.toMatchObject({ parentPage: null });
    await expect(
      s.service.lockPageTree(request, { tenant, page: id }),
    ).resolves.toContainEqual(expect.objectContaining({ id }));
    await expect(
      s.service.lockMenuCreation(request, tenant, site, "primary"),
    ).resolves.toBeUndefined();
    await expect(
      s.service.lockFolderTree(request, { tenant, site }),
    ).resolves.toBe(site);
  });

  const { id: second } = await s.site(tenant);
  const picture = await s.media(tenant);

  const savesLockedBy = async (person: Actor) => {
    const locked: string[] = [];

    await transaction(person, async (request) => {
      for (const [collection, document] of [
        ["pages", id],
        ["navigation", menu.id],
        ["media", picture.id],
      ] as const) {
        const saved = await s.service.lockNewestSave(
          request,
          collection,
          document,
        );

        if (saved !== null) {
          locked.push(collection);
        }
      }

      if ((await s.service.lockNewestPageSave(request, id)) !== null) {
        locked.push("page address");
      }
    });

    return locked;
  };

  const everything = ["pages", "navigation", "media", "page address"];
  const colleague = await s.person(tenant);
  const stranger = await s.person(elsewhere);

  await expect(savesLockedBy(editor)).resolves.toEqual(everything);
  await expect(savesLockedBy(colleague)).resolves.toEqual(everything);

  for (const siteId of [second, null]) {
    await expect(savesLockedBy({ ...colleague, siteId })).resolves.toEqual([
      "media",
    ]);
  }

  await expect(savesLockedBy(stranger)).resolves.toEqual([]);

  for (const siteId of [away, site, null]) {
    await expect(savesLockedBy({ ...stranger, siteId })).resolves.toEqual([]);
  }

  await transaction(outsider, async (request) => {
    await expect(
      s.service.lockMenuCreation(request, elsewhere, away, "primary"),
    ).resolves.toBeUndefined();
    await expect(
      s.service.lockFolderTree(request, { tenant: elsewhere, site: away }),
    ).resolves.toBe(away);
    await expect(
      s.service.lockPageTree(request, { tenant: elsewhere, page: id }),
    ).resolves.toEqual([]);
  });
}

async function order() {
  const { id: siteId } = await s.site(tenant);
  const first = await s.page(tenant, siteId);
  const second = await s.page(tenant, siteId);
  const author = { ...editor, selectedWebsite: siteId };

  const send = (who: Person) =>
    s.restAs(who, "POST", "/web-studio/api/web-studio/page-order", {
      siteId,
      parentPage: null,
      pages: [
        { id: second.id, position: null },
        { id: first.id, position: null },
      ],
    });

  await expect(send(author)).resolves.toMatchObject({ status: 200 });
  await expect(send(author)).resolves.toMatchObject({ status: 200 });
  expect(hidden).toContain((await send(outsider)).status);
  expect([401, 403]).toContain(
    (await send({ ...revoked, selectedWebsite: siteId })).status,
  );
  await expect(
    rows(
      "select page_id as id, position::int as n from cms.page_orders where site_id=$1 order by position",
      siteId,
    ),
  ).resolves.toEqual([
    { id: second.id, n: 0 },
    { id: first.id, n: 1 },
  ]);
}

async function rollingDraft() {
  const { id } = await s.page(tenant, site);
  const author = { ...(await s.person(tenant)), selectedWebsite: site };
  const url = `/web-studio/api/pages/${id}?depth=0&draft=true`;

  const latest = async () => {
    const versions = await rows(
      "select id,version_updated_at as saved,autosave from cms._pages_v where parent_id=$1 and latest",
      id,
    );

    return z
      .tuple([
        z.object({
          id: z.guid(),
          saved: z.date(),
          autosave: z.boolean().nullable(),
        }),
      ])
      .parse(versions)[0];
  };

  const previous = await latest();

  const saved = await s.restAs(
    author,
    "PATCH",
    `${url}&autosave=true`,
    { title: "First draft" },
    {
      headers: {
        "x-asym-web-studio-loaded-at": previous.saved.toISOString(),
        "x-asym-web-studio-save-key": randomUUID(),
      },
    },
  );

  expect(saved.status).toBe(200);
  const current = await latest();
  expect(current.autosave).toBe(true);

  return { id, url, latest, current, previous };
}

const stopReceipt = (key: string) =>
  `insert on cms.save_receipts for each row when (new.save_key='${key}')`;

async function save() {
  const { id, url, current } = await rollingDraft();
  const key = randomUUID();

  const form = await s.service.serviceCreate(s.payload, {
    collection: "forms",
    data: {
      site,
      tenant,
      title: "Contact",
      definition: newPublicForm("general_inquiry"),
    },
  });

  s.created.push(["forms", form.id]);

  const write = (who: Person) =>
    s.restAs(
      who,
      "PATCH",
      url,
      { title: "Revised", layout: [{ blockType: "form", form: form.id }] },
      {
        headers: {
          "x-asym-web-studio-loaded-at": current.saved.toISOString(),
          "x-asym-web-studio-save-key": key,
        },
      },
    );

  const state = async () => ({
    versions: await rows(
      "select id,autosave from cms._pages_v where parent_id=$1 order by id",
      id,
    ),
    events: await rows(
      "select cause from cms.page_checkpoints where page_id=$1 order by cause",
      id,
    ),
    form: await rows(
      "select purpose_locked from cms.forms where id=$1",
      form.id,
    ),
    receipts: await rows(
      "select document_id from cms.save_receipts where save_key=$1",
      key,
    ),
  });

  const before = await state();
  expect(before.form).toEqual([{ purpose_locked: false }]);
  await interrupt(stopReceipt(key), async () => {
    expect((await write(editor)).status).toBeGreaterThanOrEqual(500);
  });
  await expect(state()).resolves.toEqual(before);
  expect(hidden).toContain((await write(outsider)).status);
  expect([401, 403]).toContain((await write(revoked)).status);
  await expect(state()).resolves.toEqual(before);
  await expect(write(editor)).resolves.toMatchObject({ status: 200 });
  const after = await state();
  expect(after.versions).toContainEqual({ id: current.id, autosave: false });
  expect(after.events).toEqual([
    { cause: "autosave" },
    { cause: "saved" },
    { cause: "taken_over" },
  ]);
  expect(after.form).toEqual([{ purpose_locked: true }]);
  expect(after.receipts).toEqual([{ document_id: id }]);
  await expect(write(editor)).resolves.toMatchObject({ status: 200 });
  expect([401, 403]).toContain((await write(revoked)).status);
  await expect(state()).resolves.toEqual(after);
  await transaction(outsider, async (req) => {
    await expect(
      s.service.lockSaveReceipt(req, {
        key,
        tenant: elsewhere,
        actor: outsider.id,
        collection: "pages",
        operation: "update",
        digest: "a".repeat(64),
      }),
    ).resolves.toBeNull();
    await expect(
      s.service.lockWebsiteForm(req, form.id, elsewhere, away, true),
    ).resolves.toBeNull();
  });
}

async function takeover() {
  const { id } = await s.page(tenant, site);
  const holder = await s.person(tenant);
  const key = `studio-lease:pages:${id}`;
  const address = "/web-studio/api/web-studio/editing";
  const headers = { "x-asym-web-studio-editor-call": `${randomUUID()}:1` };

  await s.payload.db.create({
    collection: LOCKED_DOCUMENTS_SLUG,
    data: {
      document: { relationTo: "pages", value: id },
      user: { relationTo: "principal-links", value: holder.id },
    },
    req: await s.reqFor(holder),
  });

  const ask = async (who: Person) =>
    await s.restAs(
      who,
      "GET",
      `${address}?collection=pages&id=${id}`,
      undefined,
      { headers },
    );

  const shown = editingAnswer.parse((await ask(editor)).json);
  expect(shown).toMatchObject({ holder: holder.id, state: "another" });

  const take = async (who: Person) =>
    await s.restAs(
      who,
      "POST",
      address,
      {
        collection: "pages",
        id,
        generation: shown.generation,
        holder: shown.holder,
        savedAt: shown.savedAt,
      },
      { headers },
    );

  const state = async () => ({
    drafts: await rows(
      "select id, autosave from cms._pages_v where parent_id=$1 order by id",
      id,
    ),
    events: await rows(
      "select cause from cms.page_checkpoints where page_id=$1 order by cause",
      id,
    ),
    leases: await rows(
      "select data->>'actor' as actor from cms.payload_kv where key=$1",
      key,
    ),
    locks: await rows(
      `select u.principal_links_id as holder from cms.payload_locked_documents_rels d
       join cms.payload_locked_documents_rels u on u.parent_id=d.parent_id and u.path='user'
       where d.pages_id=$1`,
      id,
    ),
  });

  const before = await state();
  expect(before.locks).toEqual([{ holder: holder.id }]);

  for (const person of [outsider, revoked]) {
    expect(hidden).toContain((await ask(person)).status);
    expect(hidden).toContain((await take(person)).status);
  }

  await interrupt(
    `insert on cms.payload_kv for each row when (new.key='${key}')`,
    async () => {
      expect((await take(editor)).status).toBeGreaterThanOrEqual(500);
    },
  );
  await expect(state()).resolves.toEqual(before);
  await expect(take(editor)).resolves.toMatchObject({ status: 200 });
  const after = await state();
  expect(after).toMatchObject({
    events: [{ cause: "taken_over" }],
    leases: [{ actor: editor.id }],
    locks: [{ holder: editor.id }],
  });
  await expect(take(editor)).resolves.toMatchObject({ status: 409 });

  const startDelete = async (who: Person) => {
    await transaction({ ...who, selectedWebsite: site }, (req) =>
      s.service.lockDeletedDocument(req, { collection: "pages", id }),
    );
  };

  await expect(startDelete(holder)).rejects.toMatchObject({ status: 423 });
  await expect(startDelete(editor)).resolves.toBeUndefined();
  await expect(state()).resolves.toEqual(after);
  await s.admin.query("delete from cms.payload_kv where key=$1", [key]);
}

async function conflict() {
  const { id, url, current } = await rollingDraft();

  const stale = (who: Person) =>
    s.restAs(
      who,
      "PATCH",
      url,
      { title: "Stale" },
      {
        headers: { "x-asym-web-studio-loaded-at": "2020-01-01T00:00:00.000Z" },
      },
    );

  const marks = () =>
    rows(
      "select version_id from cms.page_checkpoints where page_id=$1 and cause='conflict'",
      id,
    );

  expect(hidden).toContain((await stale(outsider)).status);
  expect([401, 403]).toContain((await stale(revoked)).status);
  await interrupt(
    `insert on cms.page_checkpoints for each row when (new.page_id='${id}' and new.cause='conflict')`,
    async () => {
      await expect(stale(editor)).resolves.toMatchObject({ status: 409 });
    },
  );
  await expect(marks()).resolves.toEqual([]);
  await expect(stale(editor)).resolves.toMatchObject({ status: 409 });
  await expect(stale(editor)).resolves.toMatchObject({ status: 409 });
  await expect(marks()).resolves.toEqual([{ version_id: current.id }]);
}

async function source() {
  const { id, current, latest } = await rollingDraft();

  const page = {
    docId: id,
    versionId: current.id,
    versionUpdatedAt: current.saved.toISOString(),
  };

  const read = (siteId: string) =>
    s.service.readPublishDocuments(s.payload, {
      tenantId: tenant,
      siteId,
      page,
    });

  await expect(read(away)).resolves.toEqual({
    ok: false,
    reason: "page_not_found",
  });

  const denied = await s.restAs(
    revoked,
    "POST",
    "/web-studio/api/web-studio/publish",
    { siteId: site, page, reach: "listed" },
  );

  expect([401, 403]).toContain(denied.status);
  await interrupt(
    `update on cms._pages_v for each row when (new.id='${current.id}')`,
    async () => {
      await expect(read(site)).rejects.toThrow(Error);
    },
  );
  await expect(latest()).resolves.toEqual(current);

  const menuTime = z.string().parse(menu.updatedAt);
  const earlier = new Date(0).toISOString();

  const readPair = (versionUpdatedAt: string, updatedAt: string) =>
    s.service.readPublishDocuments(s.payload, {
      tenantId: tenant,
      siteId: site,
      page: { ...page, versionUpdatedAt },
      navigation: { docId: menu.id, updatedAt },
    });

  const menuRow = () =>
    rows(
      "select id, label, updated_at from cms.navigation where id=$1",
      menu.id,
    );

  const before = await menuRow();
  expect(before).toHaveLength(1);

  await expect(readPair(earlier, menuTime)).resolves.toEqual({
    ok: false,
    reason: "page_version_moved",
  });

  await expect(menuRow()).resolves.toEqual(before);
  await expect(latest()).resolves.toEqual(current);

  await expect(readPair(page.versionUpdatedAt, earlier)).resolves.toEqual({
    ok: false,
    reason: "navigation_moved",
  });

  await expect(menuRow()).resolves.toEqual(before);
  await expect(latest()).resolves.toEqual(current);

  await expect(
    readPair(page.versionUpdatedAt, menuTime),
  ).resolves.toMatchObject({
    ok: true,
    pageVersion: { id: current.id },
    navigationDoc: { id: menu.id },
  });

  await expect(latest()).resolves.toEqual({ ...current, autosave: false });

  for (let i = 0; i < 2; i += 1) {
    await expect(read(site)).resolves.toMatchObject({
      ok: true,
      pageVersion: { id: current.id },
    });
    await expect(latest()).resolves.toEqual({ ...current, autosave: false });
  }
}

async function history() {
  const { id } = await s.page(tenant, site);
  const scope = { tenantId: tenant, siteId: site, pageId: id };
  const other = { ...scope, siteId: away };

  const historyRows = () =>
    rows(
      "select id, latest from cms._pages_v where parent_id=$1 order by id",
      id,
    );

  await s.admin.query(
    `insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_title,updated_at)
    select $1,$2,$3,'Old', now()-i*interval '1 minute' from generate_series(1,350) i`,
    [id, tenant, site],
  );
  const before = await historyRows();

  const prune = (target: typeof scope) =>
    s.service.prunePageVersions(s.payload, target, new Set(), editor.id);

  const cleanups = (document: string) =>
    rows(
      `select tenant, site_id, page_id, navigation_id, actor, phase, app_profile, database_profile, build
         from cms.publish_capacity_audit where $1 in (page_id, navigation_id)`,
      document,
    );

  const cleanup = {
    tenant,
    site_id: site,
    page_id: id,
    navigation_id: null,
    actor: editor.id,
    phase: "history_cleaned",
    app_profile: CAPACITY_PROFILE.version,
    database_profile: null,
    build: null,
  };

  await expect(s.service.pageNeedsPruning(s.payload, other)).resolves.toBe(
    false,
  );
  await expect(s.service.readPageHistory(s.payload, other)).resolves.toEqual(
    [],
  );
  await expect(s.service.pageNeedsPruning(s.payload, scope)).resolves.toBe(
    true,
  );
  expect(before).toHaveLength(351);
  const first = await s.service.readPageHistory(s.payload, scope);
  expect(first).toHaveLength(20);
  await expect(
    s.service.readPageHistoryKeys(s.payload, other),
  ).resolves.toEqual([]);
  await expect(
    s.service.readPageHistoryKeys(s.payload, scope),
  ).resolves.toEqual(first?.map((row) => row.id));
  const end = first?.at(-1);

  if (!end) {
    throw new Error("Expected the first window of page history");
  }

  const next = await s.service.readPageHistory(s.payload, scope, undefined, {
    before: [end.updated_at.toISOString(), end.id],
  });

  expect(next).toHaveLength(20);
  expect(next?.[0]?.id).toBe(end.previous);
  await expect(
    s.service.readPageHistoryKeys(s.payload, scope, {
      before: [end.updated_at.toISOString(), end.id],
    }),
  ).resolves.toEqual(next?.map((row) => row.id));
  await expect(
    s.service.readPageHistoryKeys(s.payload, scope, { version: end.id }),
  ).resolves.toEqual([end.id]);
  expect(
    new Set([...(first ?? []), ...(next ?? [])].map((row) => row.id)).size,
  ).toBe(40);
  await prune(other);

  const denied = await s.restAs(
    revoked,
    "PATCH",
    `/web-studio/api/pages/${id}?draft=true`,
    { title: "Do not save" },
  );

  expect([401, 403]).toContain(denied.status);
  await interrupt(
    `delete on cms._pages_v for each row when (old.parent_id='${id}')`,
    async () => {
      await expect(prune(scope)).rejects.toThrow(Error);
    },
  );
  await expect(historyRows()).resolves.toEqual(before);
  await expect(cleanups(id)).resolves.toEqual([]);
  await prune(scope);
  await expect(historyRows()).resolves.toHaveLength(151);
  await prune(scope);
  const kept = await historyRows();
  expect(kept).toHaveLength(101);
  expect(kept).toContainEqual(before.find((row) => row.latest === true));
  await prune(scope);
  await expect(historyRows()).resolves.toEqual(kept);
  await expect(cleanups(id)).resolves.toEqual([cleanup, cleanup]);
  const menuSite = randomUUID();
  await s.site(tenant, menuSite);
  const stored = await s.navigation(tenant, menuSite);
  const menuScope = { tenantId: tenant, siteId: menuSite, menuId: stored.id };
  await s.admin.query(
    `insert into cms.menu_checkpoints(tenant,site_id,menu_id,saved_at,cause,snapshot,created_at)
    select n.tenant,n.site_id,n.id,n.updated_at-i*interval '1 minute',event,
      jsonb_build_object('label',i::text),case when i=350 then now() else now()-interval '45 days' end
    from cms.navigation n cross join generate_series(0,350) i
    cross join unnest(array['saved','before_restore','taken_over']) event
    where n.id=$1`,
    [stored.id],
  );

  const menuRows = () =>
    rows(
      `select id,cause,saved_at,snapshot->>'label' as title from cms.menu_checkpoints
     where menu_id=$1 order by saved_at desc,cause`,
      stored.id,
    );

  const initial = await menuRows();
  expect(initial).toHaveLength(1053);
  const published = z.date().parse(initial.at(-6)?.saved_at).toISOString();
  const protect = new Set([published]);

  const pruneMenu = () =>
    s.service.pruneMenuVersions(s.payload, menuScope, protect, editor.id);

  await s.service.pruneMenuVersions(
    s.payload,
    { ...menuScope, siteId: away },
    protect,
    editor.id,
  );
  await expect(menuRows()).resolves.toEqual(initial);
  await interrupt(
    `delete on cms.menu_checkpoints for each row when (old.menu_id='${stored.id}')`,
    async () => {
      await expect(pruneMenu()).rejects.toThrow(Error);
    },
  );
  await expect(menuRows()).resolves.toEqual(initial);
  await expect(cleanups(stored.id)).resolves.toEqual([]);

  for (const count of [855, 657, 459, 309, 309]) {
    await pruneMenu();
    const remaining = await menuRows();
    expect(remaining).toHaveLength(count);
    expect(remaining).toEqual([
      ...initial.slice(0, 303),
      ...initial.slice(303 - count),
    ]);
  }

  await expect(cleanups(stored.id)).resolves.toEqual(
    Array.from({ length: 4 }, () => ({
      ...cleanup,
      site_id: menuSite,
      page_id: null,
      navigation_id: stored.id,
    })),
  );

  await expect(
    s.service.readMenuHistory(s.payload, menuScope),
  ).resolves.toMatchObject(
    Array.from({ length: 20 }, (_, index) => ({
      title: String(index),
    })),
  );
}

async function folders() {
  const commands = folderCommands(() => s);
  const from = await commands.create(editor, site, "Campaign");
  const child = await commands.create(editor, site, "News", from.id);
  const { id } = await s.page(tenant, site);
  const moveKey = randomUUID();
  const removeKey = randomUUID();

  const expectedGeneration = foldersStateSchema.parse(
    (await commands.read(editor, `siteId=${site}`)).json,
  ).generation;

  const move = (who: Person) =>
    commands.move(who, site, {
      ids: [id],
      from: null,
      to: from.id,
      requestKey: moveKey,
      expectedGeneration,
    });

  const snapshot = async () => ({
    placements: await placesOf(s, [id]),
    folders: await rows(
      "select id,parent_id,revision::int as revision from cms.library_folders where site_id=$1 order by id",
      site,
    ),
    audits: await rows(
      "select command_key from cms.library_folder_audit where site_id=$1 order by command_key",
      site,
    ),
    receipts: await rows(
      "select save_key from cms.save_receipts where tenant=$1 order by save_key",
      tenant,
    ),
  });

  const exercise = async (write: typeof move, key: string) => {
    const before = await snapshot();
    expect(hidden).toContain((await write(outsider)).status);
    expect([401, 403]).toContain((await write(revoked)).status);
    await interrupt(stopReceipt(key), async () => {
      expect((await write(editor)).status).toBeGreaterThanOrEqual(500);
    });
    await expect(snapshot()).resolves.toEqual(before);
    const first = await write(editor);
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const after = await snapshot();
    expect(after.audits).toHaveLength(before.audits.length + 1);
    expect(after.receipts).toHaveLength(before.receipts.length + 1);
    await expect(write(editor)).resolves.toMatchObject({
      status: first.status,
      json: first.json,
    });
    expect([401, 403]).toContain((await write(revoked)).status);
    await expect(snapshot()).resolves.toEqual(after);

    return after;
  };

  const moved = await exercise(move, moveKey);
  expect(moved.placements).toEqual([{ folder: from.id, n: 1 }]);
  await transaction(editor, async (req) => {
    await expect(
      s.service.readFolderPlacementPageIds(req, {
        tenant,
        site,
        folderId: from.id,
      }),
    ).resolves.toEqual({ kind: "folder", siteId: site, pageIds: [id] });
  });
  await transaction(outsider, async (req) => {
    await expect(
      s.service.lockFolderReceipt(req, { tenant: elsewhere, key: moveKey }),
    ).resolves.toBeNull();
    await expect(
      s.service.readFolderPlacementPageIds(req, {
        tenant: elsewhere,
        site: away,
        folderId: from.id,
      }),
    ).resolves.toEqual({ kind: "missing" });
  });

  const preview = await commands.preview(editor, site, from.id);

  const removed = await exercise(
    (who) => commands.remove(who, preview, removeKey),
    removeKey,
  );

  expect(removed.placements).toEqual([{ folder: null, n: 1 }]);
  expect(removed.folders).toEqual([
    { id: child.id, parent_id: null, revision: child.revision + 1 },
  ]);
}

type Proof = {
  name: string;
  reads: Command[];
  writes: Command[];
  exercise: () => Promise<void>;
  evidence?: { file: string; title: string; proves: string }[];
};

const matrix: Proof[] = [
  {
    name: "Verified identity is global. Only its owner reads it",
    reads: [],
    writes: ["ensurePrincipalLink"],
    exercise: identity,
  },
  {
    name: "Core provisions one mapping per verified Site",
    reads: ["readSitePresentation"],
    writes: ["createSitePresentation"],
    exercise: presentation,
    evidence: [
      {
        file: "site-presentations",
        title:
          "refuses a random UUID, and a Site of B while acting for A, and writes nothing",
        proves: "foreign Site",
      },
    ],
  },
  {
    name: "Core owns image registration and retirement",
    reads: [],
    writes: ["registerMediaRecord", "deleteMediaRecord"],
    exercise: media,
  },
  {
    name: "Only the editor's tab records entry and departure",
    reads: [],
    writes: ["lockEditorDeparture", "hasEditorLeftSince"],
    exercise: departures,
  },
  {
    name: "Requests, catalog checks, scoped matches and locks disclose no other tenant's documents",
    reads: [
      "isServicePortRequest",
      "readStarterContracts",
      "readReferenceTargets",
      "readPagesToPlace",
      "readMenuForPurpose",
      "lockMenuCreation",
      "lockPageTree",
      "lockNewestSave",
      "lockNewestPageSave",
      "lockFolderTree",
    ],
    writes: [],
    exercise: queries,
  },
  {
    name: "Only an editor on this website orders its pages",
    reads: [],
    writes: ["writeSitePageOrders"],
    exercise: order,
    evidence: [
      {
        file: "page-orders",
        title:
          "serializes concurrent level reorders without half-orders and rolls back cleanly on a mid-write fault",
        proves: "interruption",
      },
    ],
  },
  {
    name: "A form placement, checkpoint and save receipt commit together",
    reads: ["lockSaveReceipt"],
    writes: [
      "checkEditorLease",
      "lockWebsiteForm",
      "insertSaveReceipt",
      "protectPageDraft",
      "recordPageCheckpoint",
      "recordMenuCheckpoint",
    ],
    exercise: save,
    evidence: [
      {
        file: "cms-save-receipts",
        title:
          "hides a used key from another person, another command and revoked access, and scopes it to an organization",
        proves: "receipt scope and revoked access",
      },
    ],
  },
  {
    name: "A takeover keeps the draft and moves the lock and the turn together",
    reads: ["readEditing"],
    writes: ["takeOverEditing", "lockDeletedDocument"],
    exercise: takeover,
    evidence: [
      {
        file: "cms-editing",
        title: "answers only for a document on the editor's website",
        proves: "foreign website and organization",
      },
    ],
  },
  {
    name: "A refused save preserves exactly one conflict",
    reads: [],
    writes: ["markPageConflict", "markMenuConflict"],
    evidence: [
      {
        file: "cms-page-history",
        title:
          "keeps menu versions private and appends a restored draft only once",
        proves: "menu conflict, transfer and restore receipt replay",
      },
    ],
    exercise: conflict,
  },
  {
    name: "The publisher seals only the chosen autosave",
    reads: [],
    writes: ["readPublishDocuments", "recordPublishCapacity"],
    exercise: source,
    evidence: [
      {
        file: "../issue-2680/publish-endpoint",
        title:
          "keeps the serving build and budget for every interrupted, completed and repeated publication",
        proves:
          "attempts, retries, interruptions and replays keep their own profile",
      },
      {
        file: "../issue-2680/registered-command",
        title:
          "keeps the last live page on wrong scope, expiry and revocation before delivery",
        proves: "Core rechecks authority before publication",
      },
    ],
  },
  {
    name: "Each cleanup pass respects current protection and the deletion ceiling",
    reads: [
      "pageNeedsPruning",
      "readPageHistoryKeys",
      "readPageHistory",
      "readMenuHistory",
    ],
    writes: ["prunePageVersions", "pruneMenuVersions"],
    exercise: history,
    evidence: [
      {
        file: "cms-page-history",
        title:
          "counts ordinary history separately from protected saves and recent work",
        proves: "protection on repeat",
      },
    ],
  },
  {
    name: "Filing and removal commit placements, children, audit and receipt together",
    reads: ["lockFolderReceipt", "readFolderPlacementPageIds"],
    writes: [
      "insertFolderReceipt",
      "insertFolderAudit",
      "placePages",
      "moveFolderPages",
      "releaseFolderName",
      "liftSubfolders",
    ],
    exercise: folders,
    evidence: [
      {
        file: "library-folder-bulk-writes",
        title:
          "changes no row outside the organization and the website that it is given",
        proves: "scope of each bulk write",
      },
      {
        file: "library-folders",
        title:
          "rolls back completely when an error is planted after each write, detects mid-preview moves and serializes two removers",
        proves: "interruption after each write",
      },
    ],
  },
];

test("every registered command has exactly one proof for its actual effect", () => {
  for (const effect of ["read", "write"] as const) {
    const registered = Object.entries(SERVICE_COMMANDS)
      .filter(([, command]) => command.effect === effect)
      .map(([name]) => name);

    expect(
      matrix
        .flatMap((row) => (effect === "read" ? row.reads : row.writes))
        .toSorted(),
    ).toEqual(registered.toSorted());
  }
});

test.each(matrix.flatMap((row) => row.evidence ?? []))(
  "$file still proves $proves",
  ({ file, title }) => {
    const suite = readFileSync(
      new URL(`${file}.realstack.acceptance.test.ts`, import.meta.url),
      "utf-8",
    );

    expect(suite).toContain(`it("${title}",`);
  },
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "CMS command scope, replay, lost access and interrupted writes",
  () => {
    beforeAll(async () => {
      s = await bootCmsStack();
      editor = { ...(await s.person(tenant)), selectedWebsite: site };
      outsider = { ...(await s.person(elsewhere)), selectedWebsite: away };
      revoked = { ...editor, staffRole: null };
      await s.site(tenant, site);
      menu = await s.navigation(tenant, site);
      await s.site(elsewhere, away);
    }, 120_000);

    afterAll(async () => {
      await clearLibrary(s, [tenant, elsewhere]);
      await s.cleanup();
    }, 60_000);

    it.each(matrix)(
      "$name",
      async ({ exercise }) => {
        expect.hasAssertions();
        await exercise();
      },
      60_000,
    );
  },
);
