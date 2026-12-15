/** @vitest-environment jsdom */
import { supportConversationWriteAnswer } from "@asym/api/admin/support-hub/answers";
import { retireDocumentScope } from "@asym/database/document-scope";
import { act, cleanup } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { renderDocumentScope } from "../../../../packages/database/scope-fixture";
import { RefusedWrite } from "../../../../../../apps/admin/features/mission-control/route-answer";
import {
  supportApiWrite,
  supportApiWriteNoContent,
} from "../../../../../../apps/admin/features/support-hub/lib/api-client";

vi.mock("@asym/database/document-reload", async (original) => ({
  ...(await original<typeof import("@asym/database/document-reload")>()),
  reloadDocument: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("refuses JSON and no-content writes before fetch when the document is retired", async () => {
  await renderDocumentScope({
    userId: "00000000-0000-4000-8000-000000000001",
    tenantId: "00000000-0000-4000-8000-000000000002",
    assignmentId: "00000000-0000-4000-8000-000000000003",
    addressPrefix: "/team",
  });
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  act(() => retireDocumentScope());
  await expect(
    supportApiWrite(
      "/api/admin/support/conversations/1/assign",
      "PATCH",
      { assigneeAgentId: "agent-1" },
      supportConversationWriteAnswer,
    ),
  ).rejects.toBeInstanceOf(RefusedWrite);
  await expect(
    supportApiWriteNoContent("/api/admin/support/labels/1", "DELETE"),
  ).rejects.toBeInstanceOf(RefusedWrite);
  expect(fetcher).not.toHaveBeenCalled();
});
