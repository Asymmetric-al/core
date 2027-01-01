// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StatsStrip } from "../../../../../../../apps/admin/features/support-hub/components/stats/StatsStrip";
import { ViewTabs } from "../../../../../../../apps/admin/features/support-hub/components/tabs/ViewTabs";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

afterEach(cleanup);

describe("unknown inbox counts", () => {
  it.each([false, true])(
    "does not display fabricated zeros while loading=%s",
    async (isLoading) => {
      const { client, staffWrapper, fetchSupport } = supportQueries();
      client.setQueryData(keys.agents, []);
      const request = pendingSupportResponse();
      fetchSupport.mockImplementation(async () =>
        (await request.promise).clone(),
      );

      const view = render(
        <>
          <StatsStrip />
          <ViewTabs
            baseFilter={null}
            value="all"
            onValueChange={vi.fn<() => void>()}
          />
        </>,
        { wrapper: staffWrapper },
      );

      if (!isLoading) {
        request.resolve(
          Response.json({ error: "Unavailable" }, { status: 500 }),
        );
        await screen.findAllByText("Not available");
      }

      expect(view.container.textContent).not.toContain("(0)");
      expect(view.container.textContent).not.toContain("0 resolved today");
      expect(screen.queryAllByText("0")).toHaveLength(0);
      expect(
        screen.getAllByText(isLoading ? "Loading" : "Not available").length,
      ).toBeGreaterThan(0);
    },
  );
});
