import { randomUUID } from "node:crypto";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { actorPreviewPage } from "../../../apps/admin/src/cms/ports/actor-port";

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const pageId = randomUUID();
const otherPageId = randomUUID();

const editor = {
  id: randomUUID(),
  collection: "principal-links",
  tenantId,
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

const payload = new BasePayload();

beforeAll(async () => {
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
});

beforeEach(() => {
  vi.restoreAllMocks();
});

async function asEditor() {
  return await createPayloadRequest({ payload, user: editor });
}

function orphanedVersion(title: string) {
  const row = { id: "", tenant: tenantId, title };
  Reflect.set(row, "id", null);

  return row;
}

describe("actorPreviewPage", () => {
  it("returns null without querying Payload for a non-UUID id", async () => {
    const findByID = vi
      .spyOn(payload, "findByID")
      .mockResolvedValue(orphanedVersion("Orphaned version"));

    const req = await asEditor();
    const doc = await actorPreviewPage(req, "not-a-real-id");

    expect(doc).toBeNull();
    expect(findByID).not.toHaveBeenCalled();
  });

  it("returns null when Payload returns an orphaned draft row without a matching id", async () => {
    vi.spyOn(payload, "findByID").mockResolvedValue(
      orphanedVersion("Deleted page version"),
    );

    const req = await asEditor();

    await expect(actorPreviewPage(req, pageId)).resolves.toBeNull();
  });

  it("returns null when Payload returns a different page id", async () => {
    vi.spyOn(payload, "findByID").mockResolvedValue({
      id: otherPageId,
      tenant: tenantId,
      title: "Another page",
    });

    const req = await asEditor();

    await expect(actorPreviewPage(req, pageId)).resolves.toBeNull();
  });

  it("returns null when the page belongs to another tenant", async () => {
    vi.spyOn(payload, "findByID").mockResolvedValue({
      id: pageId,
      tenant: otherTenantId,
      title: "Foreign page",
    });

    const req = await asEditor();

    await expect(actorPreviewPage(req, pageId)).resolves.toBeNull();
  });

  it("returns the page when id and tenant match", async () => {
    const page = {
      id: pageId,
      tenant: tenantId,
      title: "Mission page",
    };

    vi.spyOn(payload, "findByID").mockResolvedValue(page);

    const req = await asEditor();

    await expect(
      actorPreviewPage(req, pageId.toUpperCase()),
    ).resolves.toStrictEqual(page);
  });
});
