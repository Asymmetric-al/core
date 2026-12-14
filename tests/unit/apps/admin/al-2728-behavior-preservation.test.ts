import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runDetached } from "../../../../apps/admin/lib/detached";
import {
  hasRpcCallable,
  isBoolean,
  isFiniteNumber,
  isJsonBodyArray,
  isJsonBodyRecord,
  isJsonObject,
  isJsonValue,
  isNonZeroNumber,
  isNumber,
  isPlainObject,
  isString,
} from "../../../../apps/admin/lib/value-guards";
import { parsePayloadJsonBody } from "../../../../apps/admin/src/cms/payload-request-json";
import { toPublishReadClient } from "../../../../apps/admin/src/cms/tenancy/publish-read-client";
import {
  WebStudioServerFunctionRefusal,
  WebStudioServerFunctionRefusalError,
  WebStudioServerFunctionUnavailable,
  WebStudioServerFunctionUnavailableError,
} from "../../../../apps/admin/src/cms/web-studio-server-function";
import {
  describeUnpublishedVersions,
  documentHeading,
  isLockedByAnotherEditor,
} from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/editor-state";
import {
  countWhereConditions,
  defaultSortLabel,
  gridColumnSize,
  resolveDocumentThumbnail,
} from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/payload-list-grid";
import {
  canCreateCollection,
  canReadCollection,
  canUpdateCollection,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/admin-collections";

import type { PublishReadClientSource } from "../../../../apps/admin/src/cms/tenancy/publish-read-client";

describe("AL-2728 behavior preservation guards", () => {
  describe("value-guards and detached execution", () => {
    it("preserves exact JavaScript numeric truthiness in isNonZeroNumber", () => {
      expect(isNonZeroNumber(1)).toBe(true);
      expect(isNonZeroNumber(-1)).toBe(true);
      expect(isNonZeroNumber(0.5)).toBe(true);
      expect(isNonZeroNumber(0)).toBe(false);
      expect(isNonZeroNumber(-0)).toBe(false);
      expect(isNonZeroNumber(Number.NaN)).toBe(false);
      expect(isNonZeroNumber(null)).toBe(false);
      expect(isNonZeroNumber(undefined)).toBe(false);
    });

    it("distinguishes primitives, arrays, records, JSON values, and callable rpc hosts", () => {
      expect(isString("ok")).toBe(true);
      expect(isString(42)).toBe(false);
      expect(isNumber(Number.NaN)).toBe(true);
      expect(isFiniteNumber(Number.NaN)).toBe(false);
      expect(isFiniteNumber(Number.POSITIVE_INFINITY)).toBe(false);
      expect(isFiniteNumber(-12.5)).toBe(true);
      expect(isBoolean(false)).toBe(true);
      expect(isBoolean(0)).toBe(false);

      expect(isPlainObject({ a: 1 })).toBe(true);
      expect(isPlainObject([])).toBe(false);
      expect(isPlainObject(null)).toBe(false);

      expect(isJsonBodyRecord({ id: "1" })).toBe(true);
      expect(isJsonBodyRecord(["1"])).toBe(false);
      expect(isJsonBodyRecord(null)).toBe(false);

      expect(isJsonBodyArray(["a", 1])).toBe(true);
      expect(isJsonBodyArray({ length: 1 })).toBe(false);

      expect(isJsonValue({ nested: [true, null, "x", 3] })).toBe(true);
      expect(isJsonValue({ bad: undefined })).toBe(false);
      expect(isJsonObject({ ok: 1 })).toBe(true);
      expect(isJsonObject([1, 2])).toBe(false);

      expect(hasRpcCallable({ rpc: vi.fn() })).toBe(true);
      expect(hasRpcCallable({ rpc: "not-a-fn" })).toBe(false);
      expect(hasRpcCallable(null)).toBe(false);
    });

    it("runs resolved promises and surfaces detached rejections instead of swallowing them", async () => {
      let ran = false;

      runDetached(
        (async () => {
          await Promise.resolve();
          ran = true;
        })(),
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(ran).toBe(true);

      const scheduled: (() => void)[] = [];

      const spy = vi
        .spyOn(globalThis, "queueMicrotask")
        .mockImplementation((task) => {
          scheduled.push(task);
        });

      try {
        const failure = new Error("expected detached failure");

        runDetached(Promise.reject(failure));
        await Promise.resolve();
        await Promise.resolve();

        expect(scheduled).toHaveLength(1);
        expect(() => scheduled[0]?.()).toThrow(failure);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("parsePayloadJsonBody", () => {
    const bodySchema = z.object({ siteId: z.string() });

    it("parses a standard Request body and validates with the schema", async () => {
      const req = new Request("https://admin.test/api/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteId: "site-1" }),
      });

      const parsed = await parsePayloadJsonBody(req, bodySchema);

      expect(parsed).toEqual({ siteId: "site-1" });
    });

    it("reads plain request objects exposing text() without losing headers", async () => {
      const parsed = await parsePayloadJsonBody(
        {
          method: "POST",
          url: "https://admin.test/api/test",
          headers: new Headers({ "content-type": "application/json" }),
          text: () => Promise.resolve(JSON.stringify({ siteId: "site-2" })),
        },
        bodySchema,
      );

      expect(parsed).toEqual({ siteId: "site-2" });
    });
  });

  describe("toPublishReadClient", () => {
    it("omits rpc when the underlying client has no rpc method", () => {
      const client: PublishReadClientSource = {
        from: vi.fn(),
      };

      const adapted = toPublishReadClient(client);

      expect("rpc" in adapted).toBe(false);
      expect(adapted.rpc).toBeUndefined();
    });

    it("rejects unsupported tables and RPCs and survives empty mock RPC responses", async () => {
      const rpcMock = vi.fn().mockResolvedValueOnce(undefined);

      const client: PublishReadClientSource = {
        from: vi.fn(),
        rpc: rpcMock,
      };

      const adapted = toPublishReadClient(client);

      const unsupportedTable = await adapted
        .from("other_table")
        .select("id")
        .maybeSingle();

      expect(unsupportedTable.data).toBeNull();
      expect(unsupportedTable.error?.message).toContain("Unsupported");

      const emptyRpcResult = await adapted.rpc?.("web_studio_site_live_host", {
        p_tenant_id: "tenant-1",
        p_site_id: "site-1",
      });

      expect(emptyRpcResult).toEqual({ data: null, error: null });

      const unsupportedRpcResult = await adapted.rpc?.("unknown_rpc", {});

      expect(unsupportedRpcResult?.data).toBeNull();
      expect(unsupportedRpcResult?.error?.message).toContain("Unsupported");
    });
  });

  describe("Web Studio server function error class aliases", () => {
    it("preserves constructor identity for both canonical and legacy aliases", () => {
      expect(WebStudioServerFunctionRefusal).toBe(
        WebStudioServerFunctionRefusalError,
      );
      expect(WebStudioServerFunctionUnavailable).toBe(
        WebStudioServerFunctionUnavailableError,
      );

      const refusal = new WebStudioServerFunctionRefusal("tenant_mismatch");
      const outage = new WebStudioServerFunctionUnavailable();

      expect(refusal).toBeInstanceOf(WebStudioServerFunctionRefusalError);
      expect(refusal.name).toBe("WebStudioServerFunctionRefusalError");
      expect(outage).toBeInstanceOf(WebStudioServerFunctionUnavailableError);
      expect(outage.name).toBe("WebStudioServerFunctionUnavailableError");
    });
  });

  describe("editor-state, admin-collections, and payload-list-grid preservation", () => {
    it("preserves editor lock ownership, unpublished version counts, and headings", () => {
      expect(
        isLockedByAnotherEditor({
          documentIsLocked: false,
          currentEditor: { id: "u-2" },
          userId: "u-1",
        }),
      ).toBe(false);

      expect(
        isLockedByAnotherEditor({
          documentIsLocked: true,
          currentEditor: { id: 42 },
          userId: "42",
        }),
      ).toBe(false);

      expect(
        isLockedByAnotherEditor({
          documentIsLocked: true,
          currentEditor: { id: "u-2" },
          userId: "u-1",
        }),
      ).toBe(true);

      expect(
        isLockedByAnotherEditor({
          documentIsLocked: true,
          currentEditor: {},
          userId: "u-1",
        }),
      ).toBe(true);

      expect(describeUnpublishedVersions(undefined)).toBe("None");
      expect(describeUnpublishedVersions(0)).toBe("None");
      expect(describeUnpublishedVersions(Number.NaN)).toBe("None");
      expect(describeUnpublishedVersions(1)).toBe("1 saved version");
      expect(describeUnpublishedVersions(3)).toBe("3 saved versions");

      expect(
        documentHeading({
          title: "doc-1",
          documentId: "doc-1",
          singular: "Page",
        }),
      ).toBe("Untitled (doc-1)");

      expect(
        documentHeading({
          title: undefined,
          documentId: null,
          singular: "Page",
        }),
      ).toBe("Untitled page");
    });

    it("evaluates tenant-scoped object permissions and boolean permissions identically", () => {
      const permissions = {
        collections: {
          pages: {
            read: { permission: true, where: {} },
            create: true,
            update: { permission: false },
          },
          media: {
            read: { permission: false },
            update: { permission: true },
          },
        },
      };

      expect(canReadCollection(permissions, "pages")).toBe(true);
      expect(canCreateCollection(permissions, "pages")).toBe(true);
      expect(canUpdateCollection(permissions, "pages")).toBe(false);
      expect(canReadCollection(permissions, "media")).toBe(false);
      expect(canUpdateCollection(permissions, "media")).toBe(true);
      expect(canReadCollection(permissions, "missing")).toBe(false);
    });

    it("resolves thumbnails, column sizes, default sort labels, and where counts", () => {
      expect(
        resolveDocumentThumbnail({
          thumbnailURL: "https://cdn.test/thumb.webp",
        }),
      ).toBe("https://cdn.test/thumb.webp");

      expect(
        resolveDocumentThumbnail({
          sizes: { thumbnail: { url: "https://cdn.test/sized.webp" } },
        }),
      ).toBe("https://cdn.test/sized.webp");

      expect(
        resolveDocumentThumbnail({
          url: "https://cdn.test/photo.jpg",
          mimeType: "image/jpeg",
        }),
      ).toBe("https://cdn.test/photo.jpg");

      expect(
        resolveDocumentThumbnail({
          url: "https://cdn.test/doc.pdf",
          mimeType: "application/pdf",
        }),
      ).toBeNull();

      expect(gridColumnSize({ type: "date" }, "updatedAt")).toBe(172);
      expect(gridColumnSize({ type: "text" }, "missionaryId")).toBe(144);
      expect(gridColumnSize({ type: "unknown" }, "other")).toBe(152);
      expect(gridColumnSize(undefined, "other")).toBe(152);

      expect(defaultSortLabel("-createdAt")).toBe("Default (newest first)");
      expect(defaultSortLabel("updatedAt")).toBe(
        "Default (least recently updated)",
      );
      expect(defaultSortLabel("title")).toBe("Default order");

      expect(
        countWhereConditions({
          or: [
            { and: [{ slug: { equals: "home" } }, { title: { like: "A" } }] },
            { and: [{ _status: { equals: "draft" } }] },
          ],
        }),
      ).toBe(3);
      expect(countWhereConditions({ and: [{ id: { equals: "1" } }] })).toBe(1);
      expect(countWhereConditions({ slug: { equals: "a" } })).toBe(1);
      expect(countWhereConditions(null)).toBe(0);
    });
  });
});
