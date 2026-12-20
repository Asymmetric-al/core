import { templateRow as storedTemplate } from "./pdf-template-row";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import {
  observeSessionMethods,
  userId,
  callerTransport,
  checkTransport,
  tenant,
} from "./file-route-fixture";
import type { PdfTemplateRowAnswer } from "../../../../packages/api/src/pdf-templates/answers";

export const templateId = "6ff7cd0e-ad92-455f-9bfc-6da56ce7ff6d";

export function templateRow(
  row: Pick<PdfTemplateRowAnswer, "name"> & Partial<PdfTemplateRowAnswer>,
): PdfTemplateRowAnswer {
  return storedTemplate({
    id: templateId,
    tenant_id: tenant,
    html: null,
    category: "custom",
    created_by: userId,
    created_at: null,
    updated_at: null,
    ...row,
  });
}

export function pdfRequests() {
  const database = vi.fn<(request: Request) => Promise<Response>>(
    async (req) => {
      throw new Error(`Unexpected PDF request ${req.method} ${req.url}`);
    },
  );

  const transport = callerTransport(
    {
      token: "fixture",
      userId,
      profileId: "profile_1",
      role: "staff",
      administrator: true,
    },
    async (input, init) => await database(new Request(input, init)),
  );

  const { reads, commands } = observeSessionMethods();
  beforeEach(() => {
    database.mockReset();
    vi.stubGlobal("fetch", transport);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    checkTransport(transport);
  });
  afterAll(() => {
    reads.mockRestore();
    commands.mockRestore();
  });

  return { database, reads, commands };
}
