import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";

import { HistorySkeleton } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/history-skeleton";
import HistoryRoute from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page";

it("renders the history route's dynamic loading frame on the server", () => {
  const html = renderToString(<HistoryRoute />);
  expect(html).toBe(renderToString(<HistorySkeleton />));
});
