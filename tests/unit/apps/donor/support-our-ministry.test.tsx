/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  host: "give.example.test" as string | null,
  funds: [] as unknown[],
  hosts: [] as string[],
}));
const loadDocument = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers(state.host === null ? {} : { host: state.host }),
}));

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
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, loadDocument };
  },
);

vi.mock("@asym/api/donate/public-organization-funds", () => ({
  listPublicOrganizationFundsForHost: async (host: string) => {
    state.hosts.push(host);
    return state.funds;
  },
}));

const { POLICY_PAGE_PATHS } =
  await import("../../../../packages/auth/policy-pages.mjs");
const { DocumentPolicyBoundary } =
  await import("../../../../packages/auth/tenant-navigation");
const { SupportOurMinistry } =
  await import("../../../../apps/donor/app/(public)/(hero)/support-our-ministry");

const GENERAL = "aaaaaaaa-0000-4000-8000-000000000001";
const BUILDING = "aaaaaaaa-0000-4000-8000-000000000002";

beforeEach(() => {
  state.host = "give.example.test";
  state.funds = [];
  state.hosts = [];
  loadDocument.mockReset();
  window.history.replaceState(null, "", "/");
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([
    { name: "http://localhost:3000/", type: "navigate" },
  ] as unknown as PerformanceEntryList);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderSection() {
  const node = (await SupportOurMinistry()) as ReactNode;
  if (node === null) return null;
  return render(
    <DocumentPolicyBoundary pages={POLICY_PAGE_PATHS.donor}>
      {node}
    </DocumentPolicyBoundary>,
  );
}

describe("AL-2681 PR 2: Support our ministry lists the organization's own listed funds", () => {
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

    expect(view).not.toBeNull();
    expect(state.hosts).toEqual(["give.example.test"]);
    const section = screen.getByRole("region", {
      name: "Support our ministry",
    });
    const list = within(section).getByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(
      within(items[0]!).getByRole("heading", { name: "General Fund" }),
    ).toBeTruthy();
    expect(
      within(items[0]!).getByText("Where help is needed most."),
    ).toBeTruthy();
    expect(
      within(items[1]!).getByRole("heading", { name: "Building Fund" }),
    ).toBeTruthy();
    expect(
      within(items[0]!)
        .getByRole("link", { name: "Give to General Fund" })
        .getAttribute("href"),
    ).toBe(`/checkout?fund_id=${GENERAL}`);
    expect(
      within(items[1]!)
        .getByRole("link", { name: "Give to Building Fund" })
        .getAttribute("href"),
    ).toBe(`/checkout?fund_id=${BUILDING}`);
    expect(within(section).getAllByRole("link")).toHaveLength(2);
    expect(within(section).queryAllByRole("button")).toEqual([]);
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

    const text = view!.container.textContent ?? "";
    expect(text).toContain("General Fund");
    expect(text).not.toContain("Internal care notes");
    expect(text).not.toContain("purpose_restricted");
  });

  it("is left out when the reader returns no fund: every fund hidden or closed, a host of no organization, or a failed read", async () => {
    state.funds = [];

    expect(await SupportOurMinistry()).toBeNull();
    expect(state.hosts).toEqual(["give.example.test"]);
  });

  it("is left out without asking for funds when the request carries no host", async () => {
    state.host = null;
    state.funds = [{ id: GENERAL, name: "General Fund", publicNote: null }];

    expect(await SupportOurMinistry()).toBeNull();
    expect(state.hosts).toEqual([]);
  });
});
