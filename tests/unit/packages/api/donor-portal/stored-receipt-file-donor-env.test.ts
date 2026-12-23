import { afterAll, describe, expect, it, vi } from "vitest";

import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import { receiptFileRenderingOn } from "../../../../../packages/api/src/receipt-files/render-job";

import {
  EXPECTED_FILE_STATES,
  fileStateCases,
  fileStatesOf,
  portalWithFiles,
} from "./portal-admin-fake";

vi.hoisted(() => {
  vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", "true");
  vi.stubEnv("DOCRAPTOR_API_KEY", "docraptor-test-key");
  vi.stubEnv("PDF_STUDIO_DOCRAPTOR_MODE", "production");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("AL-2681 P4b what a donor sees does not follow the donor app's configuration (item 1)", () => {
  it("with the switch and a production renderer in the donor app, shows 'not ready' only for a file whose claim is live, and nothing new for a waiting, held, failed, lapsed or missing file", async () => {
    expect(receiptFileRenderingOn()).toBe(true);
    const { client } = portalWithFiles(fileStateCases());

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
      loginEmail: null,
    });

    expect(fileStatesOf(snapshot)).toEqual(EXPECTED_FILE_STATES);
  });
});
