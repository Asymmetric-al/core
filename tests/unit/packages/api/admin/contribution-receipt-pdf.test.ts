import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertReceiptSnapshotPdfCapability,
  holdsReceiptSnapshotPdfCapability,
  resolveTenantReceiptDeliveryPolicy,
} from "../../../../../packages/api/src/admin/contribution-operations/receipt-delivery";
import { assertProductionReceiptRenderMode } from "../../../../../packages/api/src/receipt-files/render-job";

const ROOT = path.resolve(__dirname, "../../../../..");

describe("assertReceiptSnapshotPdfCapability", () => {
  it("enforces the tenant-configured PDF capability", () => {
    const policy = resolveTenantReceiptDeliveryPolicy(null);

    expect(
      holdsReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.manage_receipts"],
      }),
    ).toBe(true);

    expect(() =>
      assertReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.manage_receipts"],
      }),
    ).not.toThrow();

    expect(
      holdsReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.view_detail"],
      }),
    ).toBe(false);

    expect(() =>
      assertReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.view_detail"],
      }),
    ).toThrowError(/manage_receipts/);
  });
});

describe("assertProductionReceiptRenderMode", () => {
  it("refuses vendor test mode for compliance receipts", () => {
    expect(() => assertProductionReceiptRenderMode("test")).toThrowError(
      /production mode/i,
    );
    expect(() => assertProductionReceiptRenderMode(null)).toThrowError(
      /production mode/i,
    );
    expect(() => assertProductionReceiptRenderMode("production")).not.toThrow();
  });
});

describe("retired snapshot PDF renderer and route", () => {
  it("keeps the legacy snapshot PDF renderer and route removed", () => {
    expect(
      existsSync(
        path.join(
          ROOT,
          "packages/api/src/admin/contribution-operations/receipt-pdf.ts",
        ),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(
          ROOT,
          "apps/admin/app/api/admin/contribution-operations/receipt-snapshots/[snapshotId]/pdf/route.ts",
        ),
      ),
    ).toBe(false);
  });
});
