import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { HistorySkeleton } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/history-skeleton";
import HistoryRoute from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page";

test("renders the history route's dynamic loading frame on the server", () => {
  const html = renderToStaticMarkup(<HistoryRoute />);
  expect(html).toBe(renderToStaticMarkup(<HistorySkeleton />));
});
