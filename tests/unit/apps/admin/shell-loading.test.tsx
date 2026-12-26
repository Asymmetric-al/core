// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import PageLoading from "../../../../apps/admin/app/(app)/loading";
import Home from "../../../../apps/admin/app/(app)/page";
import {
  PageShellSkeleton,
  ShellSkeleton,
} from "../../../../apps/admin/features/mission-control/components/patterns/skeletons";

afterEach(cleanup);

describe("shell loading frames", () => {
  it("reserves Home's three figures and giving trend while the dashboard is pending", () => {
    const markup = renderToStaticMarkup(
      <Suspense fallback={<PageLoading />}>
        <Home />
      </Suspense>,
    );

    const container = document.createElement("div");
    container.innerHTML = markup;

    const page = within(container);

    const actions = page.getByRole("region", {
      name: "Quick actions",
      busy: true,
    });

    const overview = page.getByRole("region", { name: "Tenant overview" });

    expect(
      actions.compareDocumentPosition(overview) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(actions.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(5);
    expect(overview.getAttribute("aria-busy")).toBe("true");
    expect(within(overview).getAllByText("Loading")).toHaveLength(3);
    expect(within(overview).queryByText(/^\$|^\d+$/)).toBeNull();
    expect(
      page.getByRole("region", { name: "Net giving by month" }),
    ).toBeTruthy();
    expect(page.getAllByRole("status")).toHaveLength(1);
    expect(page.queryByRole("link")).toBeNull();
    expect(page.queryByRole("button")).toBeNull();
    expect(page.queryByRole("alert")).toBeNull();
  });

  it("announces once and exposes no private navigation while access is checked", () => {
    render(<ShellSkeleton />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(
      "Loading Mission Control…",
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders a page loading frame, not a records table", () => {
    render(<PageShellSkeleton label="Loading Administration…" />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(
      "Loading Administration…",
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("keeps protected content behind the streaming authorization gate", () => {
    const source = readFileSync(
      path.join(process.cwd(), "apps/admin/app/(app)/layout.tsx"),
      "utf-8",
    );

    expect(source).toContain("fallback={<ShellSkeleton />}");
    expect(source).toContain("<ProtectedShell>{children}</ProtectedShell>");
  });
});
