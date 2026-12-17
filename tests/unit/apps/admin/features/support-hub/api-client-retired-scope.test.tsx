// @vitest-environment jsdom
import { supportConversationWriteAnswer } from "@asym/api/admin/support-hub/answers";
import {
  DocumentScopeProvider,
  retireDocumentScope,
} from "@asym/database/document-scope";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { RefusedWrite } from "../../../../../../apps/admin/features/mission-control/route-answer";
import {
  supportApiWrite,
  supportApiWriteNoContent,
} from "../../../../../../apps/admin/features/support-hub/lib/api-client";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("refuses JSON and no-content writes before fetch when the document is retired", async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);

  const scope = {
    userId: "00000000-0000-4000-8000-000000000001",
    tenantId: "00000000-0000-4000-8000-000000000002",
    assignmentId: "00000000-0000-4000-8000-000000000003",
    addressPrefix: "/team",
  };

  window.history.replaceState(null, "", scope.addressPrefix);
  render(<DocumentScopeProvider scope={scope}>{null}</DocumentScopeProvider>);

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
