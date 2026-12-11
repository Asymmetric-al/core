// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type * as SupportWorkspace from "@asym/database/collections/support-workspace";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  loadSupportTicketList: vi.fn(),
  queues: [
    {
      id: "donor_care",
      label: "Giving questions",
      description: "Gifts and receipts",
    },
    {
      id: "missionary_support",
      label: "Worker help",
      description: "Help for current workers",
    },
  ],
}));

vi.mock("@asym/api/admin/support/loaders", () => ({
  loadSupportTicketList: mocks.loadSupportTicketList,
}));

vi.mock("@asym/database/collections/support-workspace", async (original) => {
  const actual = await original<typeof SupportWorkspace>();
  return {
    ...actual,
    supportHubReadModel: {
      ...actual.supportHubReadModel,
      queues: mocks.queues,
    },
  };
});

vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantLink: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRoutePathname: () => "/support/tickets",
  useTenantRouter: () => ({ refresh: vi.fn() }),
}));

// eslint-disable-next-line no-restricted-imports -- AL-2671: Support Hub page regression at route boundary.
import SupportTicketsPage from "../../../../../../apps/admin/app/(app)/support/tickets/page";
import { ApiHttpError } from "../../../../../../packages/api/src/shared/http-errors";

afterEach(cleanup);

describe("the tickets page's track list after a refused filter", () => {
  it("lists the tracks once, from the support collection that owns them", async () => {
    mocks.loadSupportTicketList.mockRejectedValue(
      new ApiHttpError(400, "Invalid support ticket query."),
    );

    render(
      await SupportTicketsPage({
        searchParams: Promise.resolve({ queueId: "missionary_support" }),
      }),
    );

    expect(screen.getByRole("alert").textContent).toMatch(
      /invalid ticket filters/i,
    );
    fireEvent.click(screen.getByRole("combobox", { name: /support track/i }));
    const tracks = (await screen.findAllByRole("option")).map((option) =>
      option.textContent?.trim(),
    );
    expect(tracks).toEqual(["All tracks", "Giving questions", "Worker help"]);
  });
});
