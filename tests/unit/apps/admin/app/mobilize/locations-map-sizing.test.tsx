import { readFileSync } from "node:fs";
import path from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import LocationsLoading from "../../../../../../apps/admin/app/(app)/mobilize/locations/loading";
import { LocationsWorkspace } from "../../../../../../apps/admin/app/(app)/mobilize/locations/page-client";
import type { LocationEditorProps } from "../../../../../../apps/admin/features/mission-control/locations/components/LocationEditor";

function NoopEditor(_props: LocationEditorProps) {
  return <div />;
}

describe("Locations map viewport-capped sizing (UI-104)", () => {
  it("caps both the map workspace and route loading skeleton with max-h-locations-map", () => {
    const workspaceMarkup = renderToStaticMarkup(
      <LocationsWorkspace
        list={{
          data: [],
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }}
        removal={{
          mutateAsync: vi.fn(),
          isPending: false,
        }}
        Editor={NoopEditor}
      />,
    );

    const loadingMarkup = renderToStaticMarkup(<LocationsLoading />);

    for (const markup of [workspaceMarkup, loadingMarkup]) {
      expect(markup).toContain("aspect-square max-h-locations-map w-full");
      expect(markup).not.toContain("max-h-150");
    }
  });

  it("defines the max-h-locations-map utility reserving header, tabs, and legend", () => {
    const css = readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../../../apps/admin/app/globals.css",
      ),
      "utf-8",
    );

    expect(css).toMatch(
      /@utility\s+max-h-locations-map\s*\{\s*max-height:\s*clamp\(--spacing\(72\),\s*100svh\s*-\s*--spacing\(80\),\s*--spacing\(150\)\);\s*\}/,
    );
  });
});
