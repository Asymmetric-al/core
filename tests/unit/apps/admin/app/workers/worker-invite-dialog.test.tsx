// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { InviteDialog } from "../../../../../../apps/admin/features/mission-control/workers/worker-dialogs";
import type { Worker } from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const WORKER: Worker = {
  assignmentId: "00000000-0000-4000-8000-00000000c0c1",
  partyId: "00000000-0000-4000-8000-00000000d0d1",
  displayName: "Worker Kestrel",
  publicAlias: null,
  securityLevel: "standard",
  securityLevelSource: "manual",
  doNotPublish: false,
  hasLegalIdentity: true,
  hasLogin: false,
  createdAt: "2026-12-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
});

test("explains how the worker can access their workspace before creating the invitation", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <InviteDialog worker={WORKER} />
    </QueryClientProvider>,
  );

  fireEvent.click(
    screen.getByRole("button", { name: "Invite to sign in: Worker Kestrel" }),
  );

  const dialog = await screen.findByRole("dialog");

  expect(
    within(dialog).getByRole("heading", {
      name: "Invite Worker Kestrel to sign in",
    }),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(
      "The worker must sign in with this email address to accept the invitation and access their missionary workspace.",
    ),
  ).toBeTruthy();
  expect(dialog.textContent).not.toMatch(/claim/i);
  expect(dialog.textContent).not.toMatch(/own record/i);
  expect(dialog.textContent).not.toMatch(/emailed|sent/i);
  expect(
    within(dialog).getByRole("button", { name: "Create invitation" }),
  ).toBeTruthy();
});
