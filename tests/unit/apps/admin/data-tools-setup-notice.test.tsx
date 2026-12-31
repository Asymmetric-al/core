// @vitest-environment jsdom

import { inRequest } from "../../auth/in-request";
import type { AuthContext } from "@asym/auth/context";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { NextRequest } from "next/server";
import { isValidElement } from "react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Page from "../../../../apps/admin/app/(app)/granted/data-tools/imports/page";
import type { DataToolsPage } from "../../../../apps/admin/features/data-tools/components/data-tools-page";
import { isPermitted } from "../../../../apps/admin/features/data-tools/gate";
import { openDataTools } from "../../../../apps/admin/features/data-tools/open-data-tools";
import { QueryClientProvider } from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { DataToolsLevel } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { ListAnswer } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { PERSON, shellWorld } from "../../acceptance/issue-2556/shell-world";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const LIST: ListAnswer = {
  any: true,
  total: 1,
  page: 1,
  pageSize: 20,
  imports: [
    {
      id: "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11",
      name: "People import, 4 Nov 2026, 10:42",
      kind: { code: "people_import", label: "People import" },
      status: { code: "finished", label: "Finished" },
      startedBy: "Ana Reyes",
      when: "4 Nov 2026, 10:42 Indochina Time",
      rows: 2,
      outcomes: [{ code: "added", label: "Added", count: 2 }],
      reversalDeadline: null,
    },
  ],
  filters: { kinds: [], statuses: [], people: [] },
  offered: [],
};

const ROUTER = {
  bfcacheId: "",
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
};

const staffIn = (tenantId: string): AuthContext => ({
  userId: PERSON,
  email: null,
  tenantId,
  role: "admin",
  memberships: [],
  profileId: PERSON,
  isAuthenticated: true,
});

type ClearanceCheck = () => Promise<boolean>;

const contentsOf = async (level: DataToolsLevel, check?: ClearanceCheck) => {
  const world = shellWorld();
  await world.turnOn("people_import");
  world.permissions.grantLevel(PERSON, level, { tenantId: world.A });

  const opened = await openDataTools(
    staffIn(world.A),
    async () => await Promise.resolve(undefined),
    async () =>
      await Promise.resolve({ ...world.ports, hasClearedManageHolder: check }),
  );

  const page: ReactNode = Page();

  if (
    !isPermitted(opened) ||
    !isValidElement<ComponentProps<typeof DataToolsPage>>(page)
  ) {
    throw new TypeError("The page did not open.");
  }

  const { children } = page.props;

  return await inRequest(
    new NextRequest("http://localhost/data-tools/imports"),
    async () => await children(opened),
  );
};

const openPage = async (level: DataToolsLevel, check?: ClearanceCheck) => {
  const contents = await contentsOf(level, check);

  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={getQueryClient()}>
        <AppRouterContext value={ROUTER}>{contents}</AppRouterContext>
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
};

const heading = () => screen.getByRole("heading", { name: "Imports" });

const notices = () =>
  within(heading().closest("section") ?? document.body).queryAllByRole("alert");

const nobody: ClearanceCheck = async () => await Promise.resolve(false);

const somebody: ClearanceCheck = async () => await Promise.resolve(true);

const noAnswer: ClearanceCheck = async () =>
  await Promise.reject(new Error("The permission service is unavailable."));

describe("the notice that nobody who may review has clearance", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    vi.stubGlobal(
      "fetch",
      async () => await Promise.resolve(Response.json(LIST)),
    );
  });

  afterEach(() => {
    cleanup();
    getQueryClient().clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("stands once between the heading and the list for an Admin", async () => {
    await openPage("admin", nobody);

    expect(
      notices().map((notice) =>
        [...notice.querySelectorAll("p")].map(({ textContent }) => textContent),
      ),
    ).toEqual([
      [
        "Nobody with Data Tools Manage access has clearance.",
        "Rows held for review may have nobody who can review them. Give clearance to somebody with Data Tools Manage access.",
      ],
    ]);
    expect([
      ...document.querySelectorAll("h2, section [role=alert], table"),
    ]).toStrictEqual([
      heading(),
      ...notices(),
      screen.getByRole("table", { name: "Imports" }),
    ]);
  });

  it.each<[string, DataToolsLevel, ClearanceCheck | undefined]>([
    ["an Admin once somebody has clearance", "admin", somebody],
    ["an Admin while nothing can say who has clearance", "admin", undefined],
    ["an Admin when the question gets no answer", "admin", noAnswer],
    ["a holder of Manage", "manage", nobody],
    ["a holder of View", "view", nobody],
  ])("is not there for %s", async (_, level, check) => {
    await openPage(level, check);

    expect(screen.getByRole("table", { name: "Imports" })).toBeTruthy();
    expect(notices()).toEqual([]);
    expect(document.body.textContent).not.toContain("clearance");
  });
});
