// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) Test the inbox with its actual query observers.
import { SupportInbox } from "../../../../../../../apps/admin/features/support-hub/components/SupportInbox";
// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) Use the inbox's React Query context.
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) Use the adapter from the inbox's copy of nuqs.
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

const ownApiFetch = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<Response>>(),
);

vi.mock("@asym/database/own-api", () => ({ ownApiFetch }));
vi.mock("@asym/lib/mission-control/context", () => ({
  useMC: () => ({ user: { id: "staff-user", email: "staff@example.test" } }),
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  ownApiFetch.mockReset();
  vi.unstubAllGlobals();
});

const access = { agentId: null, canManageAll: true };
const inboxResponses: Record<string, unknown> = {
  agents: { agents: [] },
  "saved-views": { savedViews: [], access },
  conversations: { conversations: [] },
  labels: { labels: [] },
  macros: { macros: [] },
  "canned-responses": { cannedResponses: [] },
  "notification-preferences": { preferences: [], access },
};

it.each(["agents", "saved-views"])(
  "keeps the inbox available when a failed %s read retries and recovers",
  async (failedRead) => {
    const response = Promise.withResolvers<Response>();
    let attempts = 0;
    ownApiFetch.mockImplementation(async (path) => {
      const read = path.split("/").at(-1) ?? "";
      if (read === failedRead) {
        attempts += 1;
        return attempts === 1
          ? Response.json({ error: "Unavailable" }, { status: 500 })
          : response.promise;
      }
      return Response.json(inboxResponses[read]);
    });

    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <NuqsTestingAdapter>
          <SupportInbox />
        </NuqsTestingAdapter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("status", { name: "Loading inbox" })).toBeTruthy();
    await waitFor(() => expect(attempts).toBe(2));
    const statusFilter = await screen.findByRole("combobox", {
      name: "Status filter",
    });
    expect(screen.queryByRole("status", { name: "Loading inbox" })).toBeNull();
    expect(screen.queryByText("Support agent setup")).toBeNull();
    act(() => statusFilter.focus());

    await act(async () => {
      response.resolve(Response.json(inboxResponses[failedRead]));
    });
    const notice = await screen.findByText("Support agent setup");
    expect(statusFilter.compareDocumentPosition(notice)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.getByRole("combobox", { name: "Status filter" })).toBe(
      statusFilter,
    );
    expect(document.activeElement).toBe(statusFilter);
    expect(
      screen
        .getByRole("link", { name: "Review agent settings" })
        .getAttribute("href"),
    ).toBe("/support/settings/collaborators");

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss support agent setup" }),
    );
    expect(screen.queryByText("Support agent setup")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Status filter" })).toBe(
      statusFilter,
    );
    client.clear();
  },
);
