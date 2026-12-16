// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { use } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StandardPageFromTemplateView } from "../../../../apps/admin/src/cms-ui/web-studio/flows/StandardPageFromTemplateView";
import { TemplateGalleryView } from "../../../../apps/admin/src/cms-ui/web-studio/flows/TemplateGalleryView";

const pendingSearch = new Promise<URLSearchParams>(() => {});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Force the search-parameter read inside each view to suspend. Next's ordinary client context supplies a value or null and cannot reproduce the pending route that exposes the loading status.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => use(pendingSearch),
}));

afterEach(cleanup);

describe("Web Studio route-state loading (D-18: WP6 part 2b folds the giving, project and update create views into New page)", () => {
  it.each([
    ["new page", StandardPageFromTemplateView],
    ["template gallery", TemplateGalleryView],
  ] as const)(
    "shows named visible loading feedback while %s awaits routing state",
    (_label, View) => {
      const view = render(<View />);
      expect(view.getByRole("status").textContent).toContain(
        "Loading Web Studio…",
      );
      expect(view.getByRole("status").closest('[aria-busy="true"]')).toBeNull();
    },
  );
});
