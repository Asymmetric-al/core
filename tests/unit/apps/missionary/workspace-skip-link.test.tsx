// @vitest-environment jsdom

import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { AppShell } from "../../../../apps/missionary/components/app-shell";

const TABBABLE =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]";

function tabStops(root: ParentNode) {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) => element.tabIndex >= 0 && !element.closest("[hidden],[inert]"),
  );
}

function Workspace({ narrow }: { narrow: boolean }) {
  vi.stubGlobal("innerWidth", narrow ? 390 : 1280);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: narrow && media.includes("max-width"),
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return (
    <QueryClientProvider client={client}>
      <PathnameContext value="/tasks">
        <AppShell role="missionary" title="Tasks" tenantName="Give Hope">
          <h2>Tasks due this week</h2>
          <button type="button">Add task</button>
        </AppShell>
      </PathnameContext>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (route: string) => {
    if (route === "/api/follower-requests?status=pending") {
      return Response.json({ requests: [] });
    }

    if (route === "/api/missionary/portal") {
      return Response.json({ error: "Portal unavailable" }, { status: 503 });
    }

    if (route === "/api/auth/session?profile=1") {
      return Response.json({ user: null, profile: null });
    }

    throw new Error(`Unexpected path ${route}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  ["wide", false],
  ["narrow", true],
])("the missionary workspace on a %s screen", (_label, narrow) => {
  it("offers one skip link as its first stop, ahead of the sidebar and header", () => {
    const view = render(<Workspace narrow={narrow} />);

    const skip = view.getByRole("link", { name: "Skip to main content" });
    expect(tabStops(document.body)[0]).toBe(skip);
    expect(
      view
        .getAllByRole("link")
        .filter((link) => /^skip to/i.test(link.textContent ?? "")),
    ).toEqual([skip]);
  });

  it("lands the skip link on the route content after the header's controls", () => {
    const view = render(<Workspace narrow={narrow} />);

    const skip = view.getByRole("link", { name: "Skip to main content" });
    const targetId = skip.getAttribute("href")?.slice(1) ?? "";
    expect(targetId).not.toBe("");
    const target = document.querySelector<HTMLElement>(`[id="${targetId}"]`);

    if (!target) {
      throw new Error(`Missing skip target #${targetId}`);
    }

    expect(target.tabIndex).toBe(-1);
    expect(
      within(target).getByRole("heading", { name: "Tasks due this week" }),
    ).toBeTruthy();
    expect(tabStops(target)[0]).toBe(
      within(target).getByRole("button", { name: "Add task" }),
    );

    expect(
      within(target).queryAllByRole("button", { name: "Toggle Sidebar" }),
    ).toEqual([]);

    const header = document.querySelector("header");

    if (!header) {
      throw new Error("Missing workspace header");
    }

    expect(
      within(header).getByRole("button", { name: "Toggle Sidebar" }),
    ).toBeTruthy();
    expect(
      header.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
