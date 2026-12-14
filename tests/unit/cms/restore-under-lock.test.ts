import { describe, expect, it, vi } from "vitest";

import { Pages } from "../../../apps/admin/src/cms/collections/pages";
import {
  coerceRestoreAsDraft,
  recordPageWriteMode,
  refuseLiveWrite,
  refusePublishedStatus,
  refuseRestoreUnderLock,
} from "../../../apps/admin/src/cms/tenancy/page-rules";

const ME = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const TENANT = "00000000-0000-4000-8000-000000000101";
const SITE = "00000000-0000-4000-8000-000000000301";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000201";
const PAGE = "5c4b3a29-1807-4f6e-9d5c-4b3a29180716";
const VERSION = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";

type Lock = { user: { value: unknown }; updatedAt: string };

function makeReq({
  locks = [] as Lock[],
  lockDocuments = undefined as unknown,
  versionMissing = false,
} = {}) {
  const find = vi.fn(async () => ({ docs: locks }));

  const findVersionByID = vi.fn(async () => {
    if (versionMissing) {
      throw Object.assign(new Error("Not Found"), { status: 404 });
    }

    return { id: VERSION, parent: PAGE };
  });

  const req = {
    user: { id: ME, collection: "principal-links" },
    context: {},
    payload: {
      collections: { pages: { config: { lockDocuments } } },
      find,
      findVersionByID,
    },
  };

  return { req, find, findVersionByID };
}

const secondsAgo = (seconds: number) =>
  new Date(Date.now() - seconds * 1000).toISOString();

async function restore(req: unknown, operation = "restoreVersion") {
  return await refuseRestoreUnderLock({
    args: { id: VERSION, draft: true },
    collection: { slug: "pages" },
    context: {},
    operation,
    req,
  } as never);
}

describe("a restore over another person's lock is refused (WP6 rest, pull request 2, invariant 7; #2809 F4)", () => {
  it("refuses while another person holds an unexpired lock on the page the version belongs to", async () => {
    const { req, find, findVersionByID } = makeReq({
      locks: [{ user: { value: OTHER }, updatedAt: secondsAgo(10) }],
    });

    await expect(restore(req)).rejects.toMatchObject({ status: 423 });
    expect(findVersionByID).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "pages",
        id: VERSION,
        overrideAccess: false,
        req,
      }),
    );
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "payload-locked-documents",
        overrideAccess: false,
        req,
        where: {
          and: [
            { "document.relationTo": { equals: "pages" } },
            { "document.value": { equals: PAGE } },
          ],
        },
      }),
    );
  });

  it("refuses a lock whose holder arrives populated", async () => {
    const { req } = makeReq({
      locks: [{ user: { value: { id: OTHER } }, updatedAt: secondsAgo(10) }],
    });

    await expect(restore(req)).rejects.toMatchObject({ status: 423 });
  });

  it("fails closed when a lock document fails schema parsing or has an unreadable timestamp", async () => {
    const { req: invalidSchemaReq } = makeReq({
      locks: [{ user: "x", updatedAt: true }],
    });

    await expect(restore(invalidSchemaReq)).rejects.toMatchObject({
      status: 423,
    });

    const { req: missingDateReq } = makeReq({
      locks: [{ unexpected: true }],
    });

    await expect(restore(missingDateReq)).rejects.toMatchObject({
      status: 423,
    });
  });

  it("lets the holder restore", async () => {
    const { req } = makeReq({
      locks: [{ user: { value: ME }, updatedAt: secondsAgo(10) }],
    });

    await expect(restore(req)).resolves.toMatchObject({ id: VERSION });
  });

  it("lets anyone restore once the lock has expired, at the collection's own duration", async () => {
    const stale = [{ user: { value: OTHER }, updatedAt: secondsAgo(360) }];
    await expect(restore(makeReq({ locks: stale }).req)).resolves.toMatchObject(
      { id: VERSION },
    );
    await expect(
      restore(makeReq({ locks: stale, lockDocuments: { duration: 900 } }).req),
    ).rejects.toMatchObject({ status: 423 });
  });

  it("passes with no lock, leaves a missing version to the restore's own answer, and reads nothing for another operation", async () => {
    await expect(restore(makeReq().req)).resolves.toMatchObject({
      id: VERSION,
    });
    await expect(
      restore(makeReq({ versionMissing: true }).req),
    ).resolves.toMatchObject({ id: VERSION });

    const { req, find, findVersionByID } = makeReq({
      locks: [{ user: { value: OTHER }, updatedAt: secondsAgo(10) }],
    });

    await expect(restore(req, "update")).resolves.toMatchObject({
      id: VERSION,
    });
    expect(find).not.toHaveBeenCalled();
    expect(findVersionByID).not.toHaveBeenCalled();
  });
});

describe("item zero #2839 #2: restoring a published page version writes a draft while other actor published writes stay refused", () => {
  const actorUser = {
    id: ME,
    collection: "principal-links",
    tenantId: TENANT,
    assignmentId: ASSIGNMENT,
    staffRole: "development",
    isTenantAdmin: false,
  };

  function runWriteMode(
    req: Record<string, unknown>,
    operation: string,
    args: Record<string, unknown>,
  ) {
    return recordPageWriteMode({
      args,
      collection: { slug: "pages" },
      context: req.context,
      operation,
      req,
    } as never);
  }

  function runBeforeValidate(
    req: Record<string, unknown>,
    operation: "create" | "update",
    data: Record<string, unknown>,
  ) {
    return coerceRestoreAsDraft({
      collection: { slug: "pages" },
      context: req.context,
      data,
      operation,
      originalDoc: undefined,
      req,
    } as never) as Record<string, unknown>;
  }

  function ruleCheck(
    req: Record<string, unknown>,
    operation: "create" | "update",
    data: Record<string, unknown>,
  ) {
    const args = {
      req,
      operation,
      data,
      merged: data,
      originalDoc: undefined,
      tenant: TENANT,
      asActor: true,
    } as never;

    return [
      ...(refusePublishedStatus(args) as { path: string }[]),
      ...(refuseLiveWrite(args) as { path: string }[]),
    ];
  }

  it("coerces _status to draft on restoreVersion with draft: true and passes publish/live rules", () => {
    const req = { user: actorUser, context: {} };
    runWriteMode(req, "restoreVersion", { id: VERSION, draft: true });

    const coerced = runBeforeValidate(req, "update", {
      _status: "published",
      title: "Restored",
    });

    expect(coerced._status).toBe("draft");
    expect(ruleCheck(req, "update", coerced)).toEqual([]);
  });

  it("refuses restoreVersion with draft: false or unpublishAllLocales: true", () => {
    for (const args of [
      { id: VERSION, draft: false },
      { id: VERSION, draft: true, unpublishAllLocales: true },
    ]) {
      const req = { user: actorUser, context: {} };
      runWriteMode(req, "restoreVersion", args);
      const result = runBeforeValidate(req, "update", { _status: "published" });
      expect(result._status).toBe("published");
      expect(ruleCheck(req, "update", result).length).toBeGreaterThan(0);
    }
  });

  it("still refuses actor create or update with _status: published, and clears restore mode on later update", () => {
    const req = { user: actorUser, context: {} };
    runWriteMode(req, "restoreVersion", { id: VERSION, draft: true });
    runWriteMode(req, "update", { id: PAGE, draft: true });
    const updated = runBeforeValidate(req, "update", { _status: "published" });
    expect(updated._status).toBe("published");
    expect(ruleCheck(req, "update", updated)).toEqual([
      expect.objectContaining({ path: "_status" }),
    ]);

    const createReq = { user: actorUser, context: {} };

    const created = runBeforeValidate(createReq, "create", {
      _status: "published",
    });

    expect(created._status).toBe("published");
    expect(ruleCheck(createReq, "create", created)).toEqual([
      expect.objectContaining({ path: "_status" }),
    ]);
  });

  it("keeps draft write and restore-as-draft flags when Payload shallow-copies req.context on a nested find", () => {
    const draftReq = { user: actorUser, context: {} };
    runWriteMode(draftReq, "update", { id: PAGE, draft: true });
    draftReq.context = {
      ...draftReq.context,
      _submittedAuthorshipFields: true,
    };

    expect(ruleCheck(draftReq, "update", { _status: "draft" })).toEqual([]);

    const restoreReq = { user: actorUser, context: {} };
    runWriteMode(restoreReq, "restoreVersion", { id: VERSION, draft: true });
    restoreReq.context = {
      ...restoreReq.context,
      _submittedAuthorshipFields: true,
    };

    const coerced = runBeforeValidate(restoreReq, "update", {
      _status: "published",
      title: "Restored",
    });

    expect(coerced._status).toBe("draft");
    expect(ruleCheck(restoreReq, "update", coerced)).toEqual([]);
  });

  it("wires coerceRestoreAsDraft onto Pages.hooks.beforeValidate", () => {
    expect(Pages.hooks?.beforeValidate).toContain(coerceRestoreAsDraft);
  });
});

describe("WP7 PR 3 invariant 4: Pages admits bare 'home' while keeping home/* and reserved slugs refused", () => {
  const actorUser = {
    id: ME,
    collection: "principal-links",
    tenantId: TENANT,
    assignmentId: ASSIGNMENT,
    staffRole: "development",
    isTenantAdmin: false,
  };

  async function validateSlug(slug: string) {
    const beforeChange = Pages.hooks?.beforeChange?.[0];
    expect(beforeChange).toBeTypeOf("function");

    const req = {
      user: actorUser,
      context: {},
      t: (key: string) => key,
      payload: {
        config: { blocks: [] },
        find: vi.fn(async () => ({ docs: [{ id: SITE, tenant: TENANT }] })),
      },
    };

    const data = {
      tenant: TENANT,
      site: SITE,
      family: "standard",
      title: "Page",
      slug,
      _status: "draft",
    };

    return beforeChange!({
      collection: Pages,
      context: req.context,
      data,
      operation: "create",
      originalDoc: undefined,
      req,
    } as never);
  }

  it("accepts bare 'home'", async () => {
    await expect(validateSlug("home")).resolves.toMatchObject({ slug: "home" });
  });

  it.each(["give", "donate"])("accepts %j, a page name", async (slug) => {
    await expect(validateSlug(slug)).resolves.toMatchObject({ slug });
  });

  it.each([
    "home/sub",
    "Home",
    "lang",
    "give/monthly",
    "admin",
    "workers",
    "missionaries",
  ])("refuses reserved slug %j", async (slug) => {
    await expect(validateSlug(slug)).rejects.toMatchObject({
      data: { errors: [expect.objectContaining({ path: "slug" })] },
    });
  });
});
