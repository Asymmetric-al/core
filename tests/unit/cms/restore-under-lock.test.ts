import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import type { PayloadRequest } from "../../../apps/admin/node_modules/payload/dist/index.js";
import { isObjectValue, isString } from "../../../apps/admin/lib/value-guards";
import { assert, describe, expect, it, vi } from "vitest";

import { Pages } from "../../../apps/admin/src/cms/collections/pages";
import { loadWithLimits } from "../../fixtures/cms-capacity";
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
const PICTURE = "00000000-0000-4000-8000-00000000e001";

type Lock =
  | { user: { value: string | { id: string } }; updatedAt: string }
  | { user: string; updatedAt: boolean }
  | { unexpected: boolean };

async function pageRequest(
  user: { id: string; collection: string },
  lockDocuments?: { duration: number },
) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  const pages = payload.config.collections.find(({ slug }) => slug === "pages");

  if (!pages) {
    throw new Error("Missing pages collection");
  }

  payload.collections = { pages: { config: { ...pages, lockDocuments } } };

  const editor = {
    tenantId: TENANT,
    assignmentId: ASSIGNMENT,
    staffRole: "development",
    ...user,
  };

  return await createPayloadRequest({ payload, user: editor });
}

function pagesOf(req: PayloadRequest) {
  const pages = req.payload.collections.pages;

  if (!pages) {
    throw new Error("Missing pages collection");
  }

  return pages;
}

async function makeReq({
  locks = [],
  lockDocuments,
  versionMissing = false,
}: {
  locks?: Lock[];
  lockDocuments?: { duration: number };
  versionMissing?: boolean;
} = {}) {
  const req = await pageRequest(
    { id: ME, collection: "principal-links" },
    lockDocuments,
  );

  const docs = locks.map((lock, index) => ({ ...lock, id: String(index) }));

  const find = vi.spyOn(req.payload, "find").mockResolvedValue({
    docs,
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: docs.length,
    totalPages: 1,
  });

  const findVersionByID = vi
    .spyOn(req.payload, "findVersionByID")
    .mockImplementation(async () => {
      if (versionMissing) {
        throw Object.assign(new Error("Not Found"), { status: 404 });
      }

      return {
        id: VERSION,
        parent: PAGE,
        version: { id: PAGE, tenant: TENANT },
        createdAt: "2026-11-25T00:00:00Z",
        updatedAt: "2026-11-25T00:00:00Z",
      };
    });

  return { req, find, findVersionByID };
}

const secondsAgo = (seconds: number) =>
  new Date(Date.now() - seconds * 1000).toISOString();

type OperationInput = Parameters<typeof refuseRestoreUnderLock>[0];

function operationInput(
  req: PayloadRequest,
  operation: "restoreVersion" | "update",
  args: { id: string; draft: boolean; unpublishAllLocales?: boolean },
): OperationInput {
  const collection = pagesOf(req);
  const common = { req, context: req.context, collection: collection.config };
  const input = { ...args, collection, req };

  if (operation === "restoreVersion") {
    const restoreInput: Extract<
      OperationInput,
      { operation: "restoreVersion" }
    > = { ...common, operation, args: input };

    return restoreInput;
  }

  const updateInput: Extract<OperationInput, { operation: "update" }> = {
    ...common,
    operation,
    args: { ...input, where: { id: { equals: args.id } }, data: {} },
  };

  return updateInput;
}

async function restore(
  req: PayloadRequest,
  operation: "restoreVersion" | "update" = "restoreVersion",
) {
  return await refuseRestoreUnderLock(
    operationInput(req, operation, { id: VERSION, draft: true }),
  );
}

describe("a restore over another person's lock is refused (WP6 rest, pull request 2, invariant 7; #2809 F4)", () => {
  it("refuses while another person holds an unexpired lock on the page the version belongs to", async () => {
    const { req, find, findVersionByID } = await makeReq({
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
    const { req } = await makeReq({
      locks: [{ user: { value: { id: OTHER } }, updatedAt: secondsAgo(10) }],
    });

    await expect(restore(req)).rejects.toMatchObject({ status: 423 });
  });

  it("fails closed when a lock document fails schema parsing or has an unreadable timestamp", async () => {
    const { req: invalidSchemaReq } = await makeReq({
      locks: [{ user: "x", updatedAt: true }],
    });

    await expect(restore(invalidSchemaReq)).rejects.toMatchObject({
      status: 423,
    });

    const { req: missingDateReq } = await makeReq({
      locks: [{ unexpected: true }],
    });

    await expect(restore(missingDateReq)).rejects.toMatchObject({
      status: 423,
    });
  });

  it("lets the holder restore", async () => {
    const { req } = await makeReq({
      locks: [{ user: { value: ME }, updatedAt: secondsAgo(10) }],
    });

    await expect(restore(req)).resolves.toMatchObject({ id: VERSION });
  });

  it("lets anyone restore once the lock has expired, at the collection's own duration", async () => {
    const stale = [{ user: { value: OTHER }, updatedAt: secondsAgo(360) }];
    await expect(
      restore((await makeReq({ locks: stale })).req),
    ).resolves.toMatchObject({ id: VERSION });
    await expect(
      restore(
        (await makeReq({ locks: stale, lockDocuments: { duration: 900 } })).req,
      ),
    ).rejects.toMatchObject({ status: 423 });
  });

  it("refuses while the time a lock lasts is broken, also for a lock that looks over", async () => {
    const { refuseRestoreUnderLock: refuse } = await loadWithLimits(
      [["save.editLockSeconds", 0]],
      () => import("../../../apps/admin/src/cms/tenancy/page-rules"),
    );

    const { req } = await makeReq({
      locks: [{ user: { value: OTHER }, updatedAt: secondsAgo(10) }],
    });

    await expect(
      refuse(
        operationInput(req, "restoreVersion", { id: VERSION, draft: true }),
      ),
    ).rejects.toThrow("save.editLockSeconds");
  });

  it("passes with no lock, leaves a missing version to the restore's own answer, and reads nothing for another operation", async () => {
    await expect(restore((await makeReq()).req)).resolves.toMatchObject({
      id: VERSION,
    });
    await expect(
      restore((await makeReq({ versionMissing: true })).req),
    ).resolves.toMatchObject({ id: VERSION });

    const { req, find, findVersionByID } = await makeReq({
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
    req: PayloadRequest,
    operation: "restoreVersion" | "update",
    args: { id: string; draft: boolean; unpublishAllLocales?: boolean },
  ) {
    return recordPageWriteMode(operationInput(req, operation, args));
  }

  function runBeforeValidate(
    req: PayloadRequest,
    operation: "create" | "update",
    data: { _status: string; title?: string },
  ) {
    const result: unknown = coerceRestoreAsDraft({
      collection: pagesOf(req).config,
      context: req.context,
      data,
      operation,
      originalDoc: undefined,
      req,
    });

    assert(isObjectValue(result));
    assert("_status" in result);
    assert(isString(result._status));

    return { ...result, _status: result._status };
  }

  function ruleCheck(
    req: PayloadRequest,
    operation: "create" | "update",
    data: { _status: string; title?: string },
  ) {
    const args = {
      req,
      operation,
      data,
      merged: data,
      originalDoc: undefined,
      tenant: TENANT,
      asActor: true,
    };

    const status = refusePublishedStatus(args);
    const live = refuseLiveWrite(args);

    assert(Array.isArray(status));
    assert(Array.isArray(live));

    return [...status, ...live];
  }

  it("coerces _status to draft on restoreVersion with draft: true and passes publish/live rules", async () => {
    const req = await pageRequest(actorUser);
    await runWriteMode(req, "restoreVersion", { id: VERSION, draft: true });

    const coerced = runBeforeValidate(req, "update", {
      _status: "published",
      title: "Restored",
    });

    expect(coerced._status).toBe("draft");
    expect(ruleCheck(req, "update", coerced)).toEqual([]);
  });

  it("tells an editor whose change was not a draft to use Publish", async () => {
    const req = await pageRequest(actorUser);

    expect(ruleCheck(req, "update", { _status: "draft" })).toEqual([
      {
        path: "_status",
        message:
          "Web Studio saves changes to a page as a draft. Use Publish to make them public.",
      },
    ]);
  });

  it("refuses restoreVersion with draft: false or unpublishAllLocales: true", async () => {
    for (const args of [
      { id: VERSION, draft: false },
      { id: VERSION, draft: true, unpublishAllLocales: true },
    ]) {
      const req = await pageRequest(actorUser);
      await runWriteMode(req, "restoreVersion", args);
      const result = runBeforeValidate(req, "update", { _status: "published" });
      expect(result._status).toBe("published");
      expect(ruleCheck(req, "update", result).length).toBeGreaterThan(0);
    }
  });

  it("still refuses actor create or update with _status: published, and clears restore mode on later update", async () => {
    const req = await pageRequest(actorUser);
    await runWriteMode(req, "restoreVersion", { id: VERSION, draft: true });
    await runWriteMode(req, "update", { id: PAGE, draft: true });
    const updated = runBeforeValidate(req, "update", { _status: "published" });
    expect(updated._status).toBe("published");
    expect(ruleCheck(req, "update", updated)).toEqual([
      expect.objectContaining({
        path: "_status",
        message:
          "Web Studio saves changes to a page as a draft. Use Publish to make them public.",
      }),
    ]);

    const createReq = await pageRequest(actorUser);

    const created = runBeforeValidate(createReq, "create", {
      _status: "published",
    });

    expect(created._status).toBe("published");
    expect(ruleCheck(createReq, "create", created)).toEqual([
      expect.objectContaining({
        path: "_status",
        message:
          "Web Studio saves changes to a page as a draft. Use Publish to make them public.",
      }),
    ]);
  });

  it("keeps draft write and restore-as-draft flags when Payload shallow-copies req.context on a nested find", async () => {
    const draftReq = await pageRequest(actorUser);
    await runWriteMode(draftReq, "update", { id: PAGE, draft: true });
    draftReq.context = {
      ...draftReq.context,
      _submittedAuthorshipFields: true,
    };

    expect(ruleCheck(draftReq, "update", { _status: "draft" })).toEqual([]);

    const restoreReq = await pageRequest(actorUser);
    await runWriteMode(restoreReq, "restoreVersion", {
      id: VERSION,
      draft: true,
    });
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

describe("a restored version brings back the page's own pictures, and publishing asks about them again", () => {
  async function savePicture(
    operation: "restoreVersion" | "update",
    pictures = [{ id: PICTURE, tenant: TENANT, alt: "Garden" }],
  ) {
    const guard = Pages.hooks?.beforeChange?.[0];
    assert.isDefined(guard);

    const req = await pageRequest({ id: ME, collection: "principal-links" });

    await recordPageWriteMode(
      operationInput(req, operation, {
        id: operation === "update" ? PAGE : VERSION,
        draft: true,
      }),
    );

    const docs = [{ id: SITE, tenant: TENANT }, ...pictures];

    vi.spyOn(req.payload, "find").mockResolvedValue({
      docs,
      hasNextPage: false,
      hasPrevPage: false,
      limit: 0,
      pagingCounter: 1,
      totalDocs: docs.length,
      totalPages: 1,
    });

    const page = {
      id: PAGE,
      tenant: TENANT,
      site: SITE,
      family: "standard",
      title: "Page",
      slug: "page",
      _status: "draft",
      layout: [],
    };

    const result: unknown = await guard({
      collection: pagesOf(req).config,
      context: req.context,
      data: {
        ...page,
        layout: [{ blockType: "media-feature", media: PICTURE }],
      },
      operation: "update",
      originalDoc: page,
      req,
    });

    return result;
  }

  it("asks about a picture that an ordinary save adds, and not about one that a restore brings back", async () => {
    await expect(savePicture("update")).rejects.toMatchObject({
      data: {
        errors: [
          expect.objectContaining({
            path: "layout.0.media",
            message: "We couldn’t check “Garden”. Try again.",
          }),
        ],
      },
    });

    await expect(savePicture("restoreVersion")).resolves.toMatchObject({
      layout: [{ media: PICTURE }],
    });
  });

  it("still refuses to bring back a picture that the organization no longer has", async () => {
    await expect(savePicture("restoreVersion", [])).rejects.toMatchObject({
      data: {
        errors: [
          expect.objectContaining({
            path: "layout.0.media",
            message: "Choose media of this organization.",
          }),
        ],
      },
    });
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
    assert.isDefined(beforeChange);

    const req = await pageRequest(actorUser);
    req.transactionID = PAGE;
    const execute = vi.fn().mockResolvedValue({ rows: [] });

    Object.assign(req.payload, {
      db: { sessions: { [PAGE]: { db: { execute } } } },
    });

    vi.spyOn(req.payload, "find").mockResolvedValue({
      docs: [{ id: SITE, tenant: TENANT }],
      hasNextPage: false,
      hasPrevPage: false,
      limit: 0,
      pagingCounter: 1,
      totalDocs: 1,
      totalPages: 1,
    });

    const data = {
      tenant: TENANT,
      site: SITE,
      family: "standard",
      title: "Page",
      slug,
      _status: "draft",
    };

    const result: unknown = await beforeChange({
      collection: pagesOf(req).config,
      context: req.context,
      data,
      operation: "create",
      originalDoc: undefined,
      req,
    });

    return result;
  }

  it("accepts bare 'home'", async () => {
    await expect(validateSlug("home")).resolves.toMatchObject({ slug: "home" });
  });

  it.each(["give", "missionaries", "donate"])(
    "accepts %j, a page name",
    async (slug) => {
      await expect(validateSlug(slug)).resolves.toMatchObject({ slug });
    },
  );

  it.each([
    "home/sub",
    "Home",
    "lang",
    "give/monthly",
    "admin",
    "workers",
    "missionaries/x",
  ])("refuses reserved slug %j", async (slug) => {
    await expect(validateSlug(slug)).rejects.toMatchObject({
      data: { errors: [expect.objectContaining({ path: "slug" })] },
    });
  });
});
