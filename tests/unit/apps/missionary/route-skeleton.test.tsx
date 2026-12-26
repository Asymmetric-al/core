// @vitest-environment jsdom

import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test } from "vitest";

import AnalyticsLoading from "../../../../apps/missionary/app/analytics/loading";
import TasksLoading from "../../../../apps/missionary/app/tasks/loading";

/**
 * Council round 2, AR11. The workspace's request-time boundary (the role
 * gate and the document scope, `app/layout.tsx`) streams every workspace
 * page, so each route's prerendered shell is that boundary's fallback. The
 * fallback reads the route path, as the layout shell above it does, and
 * shows the route's own skeleton, its `loading.tsx`, inside the workspace's
 * chrome; a route with none shows the generic one. It holds no tenant: the
 * route path is the same in the prerendered shell and in the browser under
 * any tenant prefix.
 */

const TA = "00000000-0000-0000-0000-000000000001";

const { RouteSkeleton } =
  await import("../../../../apps/missionary/app/_providers/route-skeleton");

function skeletonAt(pathname: string) {
  return (
    <PathnameContext value={pathname}>
      <RouteSkeleton />
    </PathnameContext>
  );
}

afterEach(() => {
  cleanup();
});

/** The markup of a route's own skeleton, to find inside the fallback. */
function markupOf(Skeleton: () => React.ReactNode) {
  return renderToString(<Skeleton />);
}

test.each([
  ["/tasks", TasksLoading],
  [`/${TA}/tasks`, TasksLoading],
  ["/analytics", AnalyticsLoading],
  [`/${TA}/analytics`, AnalyticsLoading],
])("shows the route's own skeleton at %s", (pathname, Own) => {
  const html = renderToString(skeletonAt(pathname));
  expect(html).toContain(markupOf(Own));
  expect(html).toContain(
    `data-route-skeleton="${pathname.replace(`/${TA}`, "")}"`,
  );
});

test.each(["/", "/donors", "/feed", "/settings", "/tasks/archive"])(
  "shows the generic skeleton at %s, which has none of its own",
  (pathname) => {
    const html = renderToString(skeletonAt(pathname));
    expect(html).not.toContain(markupOf(TasksLoading));
    expect(html).not.toContain(markupOf(AnalyticsLoading));
    expect(html).not.toContain("data-route-skeleton");
  },
);

test("keeps the workspace chrome and one loading status around any route's skeleton", () => {
  for (const pathname of ["/tasks", "/donors", "/analytics"]) {
    const view = render(skeletonAt(pathname));
    expect(view.getAllByRole("status")).toHaveLength(1);
    expect(view.getByRole("status").textContent).toBe("Loading…");
    cleanup();
  }
});

test("holds no tenant", () => {
  const pathname = `/${TA}/tasks`;
  expect(renderToString(skeletonAt(pathname))).not.toContain(TA);
});
