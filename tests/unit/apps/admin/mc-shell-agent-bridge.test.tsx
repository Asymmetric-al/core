// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  onTestFinished,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { MCShell } from "../../../../apps/admin/app/mc-shell";
import { WEB_STUDIO_AGENT_PERMISSIONS } from "../../../../apps/admin/src/cms-ui/web-studio/agent-permissions";

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "admin-test",
};

const unexpected: string[] = [];

function bridgeGrants() {
  const key = Symbol.for("asym.ui.agent-bridge");

  if (!(key in document)) {
    return [];
  }

  const state = document[key];

  if (
    !(state instanceof Object) ||
    !("grants" in state) ||
    !(state.grants instanceof Set)
  ) {
    throw new Error("Invalid agent bridge registration");
  }

  const grants: Set<unknown> = state.grants;

  return [...grants];
}

function Shell({
  children,
  pathname,
}: {
  children: React.ReactNode;
  pathname: string;
}) {
  return (
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={pathname}>
        {children}
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

beforeEach(() => {
  onTestFinished(() => {
    if (unexpected.length > 0) {
      throw new Error(
        `Unexpected network requests: ${unexpected.splice(0).join(", ")}`,
      );
    }
  });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url !== "/api/auth/session" || (init?.method ?? "GET") !== "GET") {
      unexpected.push(url);
      throw new Error(`Unexpected request ${url}`);
    }

    return Response.json({ user: null });
  });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Mission Control agent bridge", () => {
  it("mounts one bridge that lets an agent reorder only the macro actions list", () => {
    render(
      <Shell pathname="/feed">
        <MCShell
          initialState={{
            user: null,
            role: "admin",
            tenant: { id: "t1", name: "Give Hope", slug: "give-hope" },
            capabilities: [],
          }}
        >
          <h1>Content</h1>
        </MCShell>
      </Shell>,
    );

    expect(bridgeGrants()).toHaveLength(1);
    // No `confirm`: Mission Control has no approval prompt yet, so a step
    // marked `data-agent-confirm` stays with the person. Any other list, and
    // any other action, stays with the person too.
    expect(bridgeGrants()).toStrictEqual([
      {
        confirm: undefined,
        allow: [
          {
            component: "sortable-list",
            label: "Macro actions",
            actions: ["move"],
          },
        ],
      },
    ]);
  });

  it("leaves Web Studio's bridge to the Payload layout, which serves those routes outside this shell", () => {
    const view = render(
      <Shell pathname="/web-studio/collections/pages">
        <MCShell
          initialState={{
            user: null,
            role: "admin",
            tenant: { id: "t1", name: "Give Hope", slug: "give-hope" },
            capabilities: [],
          }}
        >
          <h1>Content</h1>
        </MCShell>
      </Shell>,
    );

    expect(view.getByRole("heading", { name: "Content" })).toBeTruthy();
    expect(bridgeGrants()).toHaveLength(0);
  });

  it("grants Web Studio's bridge only a move in the View menu's column order", () => {
    expect(WEB_STUDIO_AGENT_PERMISSIONS).toStrictEqual([
      { component: "sortable-list", label: "Column order", actions: ["move"] },
    ]);
  });
});
