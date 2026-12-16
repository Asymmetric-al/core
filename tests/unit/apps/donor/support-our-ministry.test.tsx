// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const state = vi.hoisted(() => ({
  funds: [] as unknown[],
  hosts: [] as string[],
}));

const loadDocument = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    replace: _replace,
    ...props
  }: {
    href: string;
    children: ReactNode;
    prefetch?: boolean | null;
    replace?: boolean;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock(
  "../../../../packages/database/document-reload",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../packages/database/document-reload")
      >();

    return { ...actual, loadDocument };
  },
);

vi.mock("@asym/api/donate/guest/giving-accepted", () => ({
  givableOrganizationFunds: async (host: string) => {
    state.hosts.push(host);

    return state.funds;
  },
}));

const { POLICY_PAGE_PATHS } =
  await import("../../../../packages/auth/policy-pages.mjs");

const { DocumentPolicyBoundary } =
  await import("../../../../packages/auth/tenant-navigation");

const { SupportOurMinistry } =
  await import("../../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/support-our-ministry");

const HOST = "give.example.test";
const GENERAL = "aaaaaaaa-0000-4000-8000-000000000001";
const BUILDING = "aaaaaaaa-0000-4000-8000-000000000002";

beforeEach(() => {
  state.funds = [];
  state.hosts = [];
  loadDocument.mockReset();
  window.history.replaceState(null, "", "/");

  const navigation = {
    name: "http://localhost:3000/",
    type: "navigate",
    entryType: "navigation",
    duration: 0,
    startTime: 0,
    toJSON() {
      return { ...this };
    },
  };

  vi.spyOn(performance, "getEntriesByType").mockReturnValue([navigation]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderSection(host = HOST) {
  const node = (await SupportOurMinistry({ host })) as ReactNode;

  if (node === null) {
    return null;
  }

  return render(
    <DocumentPolicyBoundary pages={POLICY_PAGE_PATHS.donor}>
      {node}
    </DocumentPolicyBoundary>,
  );
}

describe("AL-2681 PR 2: Support our ministry lists the organization's own listed funds (D-18, AL-2680 WP7 4e: on the home page, given the admitted name, each offered only where checkout takes the gift; D-18, AL-2680 fix round: through givableOrganizationFunds, which reads no list with giving closed, asks about twelve funds at most and bounds every read by the public read deadline, as tests/unit/packages/api/donate/giving-accepted.test.ts holds; the anchor is the page's)", () => {
  it("shows each fund the host's reader returns, in its order, with its name, its public note and a link to give to it by id", async () => {
    state.funds = [
      {
        id: GENERAL,
        name: "General Fund",
        publicNote: "Where help is needed most.",
      },
      { id: BUILDING, name: "Building Fund", publicNote: null },
    ];

    const view = await renderSection();
    assert.isNotNull(view);

    expect(view).not.toBeNull();
    expect(state.hosts).toEqual([HOST]);

    const section = screen.getByRole("region", {
      name: "Support our ministry",
    });

    expect(section.id).toBe("");
    const list = within(section).getByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const item = items[0];
    assert.isDefined(item);
    expect(
      within(item).getByRole("heading", { name: "General Fund" }),
    ).toBeTruthy();
    const item1 = items[0];
    assert.isDefined(item1);
    expect(within(item1).getByText("Where help is needed most.")).toBeTruthy();
    const item2 = items[1];
    assert.isDefined(item2);
    expect(
      within(item2).getByRole("heading", { name: "Building Fund" }),
    ).toBeTruthy();
    const item3 = items[0];
    assert.isDefined(item3);
    expect(
      within(item3)
        .getByRole("link", { name: "Give to General Fund" })
        .getAttribute("href"),
    ).toBe(`/checkout?fund_id=${GENERAL}`);
    const item4 = items[1];
    assert.isDefined(item4);
    expect(
      within(item4)
        .getByRole("link", { name: "Give to Building Fund" })
        .getAttribute("href"),
    ).toBe(`/checkout?fund_id=${BUILDING}`);
    expect(within(section).getAllByRole("link")).toHaveLength(2);
    expect(within(section).queryAllByRole("button")).toEqual([]);
    expect(view.container.querySelectorAll("h1")).toHaveLength(0);
  });

  it("asks once, for the admitted name, which funds checkout takes a gift to now, and draws exactly those", async () => {
    state.funds = [{ id: BUILDING, name: "Building Fund", publicNote: null }];
    await renderSection();
    expect(state.hosts).toEqual([HOST]);
    expect(screen.queryByText("General Fund")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Give to Building Fund" }),
    ).toBeTruthy();
  });

  it("links each fund into checkout through the real TenantLink and loads checkout as its own document (AL-2671 N6 part 3d)", async () => {
    state.funds = [{ id: GENERAL, name: "General Fund", publicNote: null }];

    await renderSection();

    act(() =>
      screen.getByRole("link", { name: "Give to General Fund" }).click(),
    );
    expect(loadDocument).toHaveBeenCalledWith(`/checkout?fund_id=${GENERAL}`, {
      replace: false,
    });
  });

  it("renders only the safe fields: a description or any other field on a row never reaches the page", async () => {
    state.funds = [
      {
        id: GENERAL,
        name: "General Fund",
        publicNote: null,
        description: "Internal care notes about this fund",
        restriction_class: "purpose_restricted",
      },
    ];

    const view = await renderSection();
    assert.isNotNull(view);

    const text = view.container.textContent ?? "";
    expect(text).toContain("General Fund");
    expect(text).not.toContain("Internal care notes");
    expect(text).not.toContain("purpose_restricted");
  });

  it("is left out when no fund can be given to now: guest giving closed, no payment account, every fund hidden or closed, a host of no organization, or a failed or late read", async () => {
    state.funds = [];

    await expect(SupportOurMinistry({ host: HOST })).resolves.toBeNull();
    expect(state.hosts).toEqual([HOST]);
  });

  it("is left out without asking for funds when there is no host", async () => {
    state.funds = [{ id: GENERAL, name: "General Fund", publicNote: null }];

    await expect(SupportOurMinistry({ host: "  " })).resolves.toBeNull();
    expect(state.hosts).toEqual([]);
  });
});

const PUBLIC_SOURCES = [
  "apps/donor/app/(public)",
  "packages/ui/components/public",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);

    if (statSync(full).isDirectory()) {
      return sourceFiles(full);
    }

    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("AL-2681 PR 2, #2857 item 49 (D-18, AL-2680 WP7 4e: the frames and the home page's list carry the calls to give)", () => {
  it("every call to give the website's pages draw, outside checkout's own route, addresses checkout by an ID a read returned", () => {
    const files = PUBLIC_SOURCES.flatMap(sourceFiles).filter(
      (file) => !file.split(path.sep).includes("checkout"),
    );

    const calls = files.flatMap((file) =>
      [...readFileSync(file, "utf-8").matchAll(/\/checkout\?[^`"'\s]*/g)].map(
        (match) => `${path.relative(".", file)}: ${match[0]}`,
      ),
    );

    expect(calls.length).toBeGreaterThan(0);

    for (const call of calls) {
      expect(call).toMatch(
        /: \/checkout\?(fund_id|missionary_id)=\$\{encodeURIComponent\([\w.]+\.(id|fundId|workerId)\)\}$/,
      );
    }
  });

  it("no public call to give names a fund in its address", () => {
    const files = PUBLIC_SOURCES.flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(file, "utf-8");
      expect(source, file).not.toMatch(
        /[?&](fund|fund_id|missionary_id)=(?!\$\{encodeURIComponent\()/,
      );
      expect(source, file).not.toMatch(/fund=general/i);
    }
  });
});
