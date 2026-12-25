// @vitest-environment jsdom
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { touchTargetSizes } from "../../../../helpers/coarse-touch-target";
import { WorkersDirectory } from "../../../../../../apps/admin/features/mission-control/workers/workers-directory";
import type {
  FundName,
  Worker,
} from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const KESTREL = "00000000-0000-4000-8000-00000000c0c1";
const FUNDS_PATH = "/api/admin/workers/fund-names";
const SAFETY = "safety.restrict_publication";
const MANAGE_FUNDS = "contributions.manage_settings";
const FAILED = "Fund names could not be checked.";
const NONE = "No fund shows a worker’s withheld name.";

const kestrel: Worker = {
  assignmentId: KESTREL,
  partyId: "00000000-0000-4000-8000-00000000d0d1",
  displayName: "The Radio Worker",
  publicAlias: "The Radio Worker",
  securityLevel: "restricted",
  securityLevelSource: "manual",
  doNotPublish: false,
  hasLegalIdentity: true,
  hasLogin: true,
  createdAt: "2026-11-26T00:00:00+00:00",
};

function fund(id: number, overrides: Partial<FundName> = {}): FundName {
  return {
    id: `00000000-0000-4000-8000-0000000000f${id}`,
    name: `Wells ${id}`,
    code: `WELLS-${id}`,
    visibility: "listed",
    isActive: true,
    inName: true,
    inPublicNote: false,
    assignmentIds: [KESTREL],
    ...overrides,
  };
}

const page = {
  capabilities: [SAFETY],
  search: "",
  funds: [fund(1)],
  status: 200,
};

let client: QueryClient;
let reads: string[] = [];

function answer(url: string): Response {
  if (url === "/api/auth/session") {
    return Response.json({ user: null });
  }

  reads.push(url);

  if (url === FUNDS_PATH) {
    return page.status === 200
      ? Response.json({ funds: page.funds })
      : Response.json({ error: "unavailable" }, { status: page.status });
  }

  return url.endsWith("/alias-warnings")
    ? Response.json({ warnings: [] })
    : Response.json({ workers: [kestrel] });
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  page.capabilities = [SAFETY];
  page.search = "";
  page.funds = [fund(1)];
  page.status = 200;
  reads = [];
  vi.stubGlobal("fetch", async (url: string) => answer(url));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={{
          role: "staff",
          user: null,
          tenant: null,
          capabilities: page.capabilities,
        }}
      >
        <SearchParamsContext value={new URLSearchParams(page.search)}>
          <WorkersDirectory />
        </SearchParamsContext>
      </MCProvider>
    </QueryClientProvider>,
  );
}

describe("AL-2671: staff see which funds show a worker's withheld name", () => {
  it("counts the open funds, links to them, and counts no closed one", async () => {
    const one = show();
    await expect(
      screen.findByText("1 fund shows a worker’s withheld name"),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Show this fund" }).getAttribute("href"),
    ).toContain("/workers?review=funds");
    one.unmount();
    client.clear();

    page.funds = [fund(1), fund(2), fund(3, { isActive: false })];
    const two = show();
    await expect(
      screen.findByText("2 funds show a worker’s withheld name"),
    ).resolves.toBeTruthy();
    expect(screen.getByRole("link", { name: "Show these funds" })).toBeTruthy();
    two.unmount();
    client.clear();

    page.funds = [fund(3, { isActive: false })];
    show();
    await expect(
      screen.findByRole("link", { name: "Funds to change" }),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/withheld name/)).toBeNull();
  });

  it("lists each fund with its code, where the name is, who can see it and its worker", async () => {
    page.search = "review=funds";
    page.capabilities = [SAFETY, MANAGE_FUNDS];
    page.funds = [
      fund(1),
      fund(2, {
        visibility: "direct_link_only",
        inName: false,
        inPublicNote: true,
      }),
      fund(3, { visibility: "hidden", isActive: false, inPublicNote: true }),
    ];
    show();

    const list = await screen.findByRole("list", {
      name: "Funds that show a worker’s withheld name",
    });

    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Wells 1Listed publiclyCode: WELLS-1In the nameThe Radio Worker",
      "Wells 2Direct link onlyCode: WELLS-2In the public noteThe Radio Worker",
      "Wells 3ClosedCode: WELLS-3In the name and the public noteThe Radio Worker",
    ]);
    expect(
      within(list)
        .getAllByRole("link", { name: "The Radio Worker" })[0]
        ?.getAttribute("href"),
    ).toContain(`/workers/${KESTREL}`);
    expect(
      screen.getByRole("link", { name: "Funds" }).getAttribute("href"),
    ).toContain("/settings/funds");
    expect(
      screen.getByText(/A purpose-restricted fund that has received a gift/),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Funds to change" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("says what is wrong before what to do", async () => {
    page.search = "review=funds";
    page.capabilities = [SAFETY, MANAGE_FUNDS];
    show();

    const text = await screen.findByText(
      /^These funds show the withheld name of a worker/,
    );

    expect(text.textContent).toBe(
      "These funds show the withheld name of a worker in the fund’s name or public note. Staff and donors see it. The public sees it too when the fund is listed or has a direct link. Change the name or the note in Funds. A purpose-restricted fund that has received a gift keeps its name. Close it and open another.",
    );
  });

  it("keeps the funds apart and gives each worker link a 44px touch target", async () => {
    page.search = "review=funds";
    page.funds = [fund(1), fund(2)];
    const { container } = show();

    const list = await screen.findByRole("list", {
      name: "Funds that show a worker’s withheld name",
    });

    expect(list.className).toMatch(/(^| )gap-[23]( |$)/);

    for (const link of within(list).getAllByRole("link")) {
      const sizes = await touchTargetSizes(link, container);
      expect(sizes.coarse.minHeight).toBeGreaterThanOrEqual(44);
      expect(sizes.coarse.minWidth).toBeGreaterThanOrEqual(44);
      expect(sizes.fine.minHeight).toBeGreaterThanOrEqual(24);
    }
  });

  it("names who can change a fund when the reader cannot", async () => {
    page.search = "review=funds";
    show();
    await expect(
      screen.findByText(
        /Ask someone who manages funds to change the name or the note\./,
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("link", { name: "Funds" })).toBeNull();
  });

  it("says when no fund is left, and that a check failed with Try again", async () => {
    page.search = "review=funds";
    page.status = 500;
    show();
    await expect(screen.findByText(FAILED)).resolves.toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();

    page.status = 200;
    page.funds = [];
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(screen.findByText(NONE)).resolves.toBeTruthy();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("asks for nothing and shows every worker without the safety capability", async () => {
    page.search = "review=funds";
    page.capabilities = [MANAGE_FUNDS];
    show();
    await screen.findByRole("link", { name: "The Radio Worker" });
    await waitFor(() => expect(reads).toContain("/api/admin/workers"));
    expect(reads).not.toContain(FUNDS_PATH);
    expect(screen.queryByRole("link", { name: "Funds to change" })).toBeNull();
  });
});
