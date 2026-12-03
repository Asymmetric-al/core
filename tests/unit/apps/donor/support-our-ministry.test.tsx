/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";

import { cleanup, render, screen, within } from "@testing-library/react";
import {
  isValidElement,
  Suspense,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  host: "give.example.test" as string | null,
  funds: [] as unknown[],
  headerReads: 0,
  hosts: [] as string[],
}));

vi.mock("next/image", () => ({
  default: ({ alt }: { alt?: string }) => <img alt={alt} />,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next/headers", () => ({
  headers: async () => {
    state.headerReads += 1;
    return new Headers(state.host === null ? {} : { host: state.host });
  },
}));

vi.mock("@asym/api/donate/public-organization-funds", () => ({
  listPublicOrganizationFundsForHost: async (host: string) => {
    state.hosts.push(host);
    return state.funds;
  },
}));

const [
  { SupportOurMinistry },
  { default: WaysToGivePage },
  { WaysToGiveClient },
  { default: WorkersPage },
  { WorkersPageClient },
  { AboutBelief, AboutCTA },
] = await Promise.all([
  import("../../../../apps/donor/app/(public)/(hero)/support-our-ministry"),
  import("../../../../apps/donor/app/(public)/(hero)/ways-to-give/page"),
  import("../../../../apps/donor/app/(public)/(hero)/ways-to-give/ways-to-give-client"),
  import("../../../../apps/donor/app/(public)/(hero)/workers/page"),
  import("../../../../apps/donor/app/(public)/(hero)/workers/workers-client"),
  import("../../../../packages/ui/components/public/about-sections"),
]);

const GENERAL = "aaaaaaaa-0000-4000-8000-000000000001";
const BUILDING = "aaaaaaaa-0000-4000-8000-000000000002";

beforeEach(() => {
  state.host = "give.example.test";
  state.funds = [];
  state.headerReads = 0;
  state.hosts = [];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSection() {
  const node = (await SupportOurMinistry()) as ReactNode;
  if (node === null) return null;
  return render(<>{node}</>);
}

type AnyElement = ReactElement<Record<string, unknown>>;

function findElement(
  node: unknown,
  match: (element: AnyElement) => boolean,
): AnyElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as AnyElement;
  if (match(element)) return element;
  for (const value of Object.values(element.props)) {
    const found = findElement(value, match);
    if (found) return found;
  }
  return null;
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

describe("AL-2681 PR 2: Ways to Give and the missionary directory carry the list in a boundary of their own", () => {
  const pages = [
    { name: "Ways to Give", Page: WaysToGivePage, Client: WaysToGiveClient },
    {
      name: "the missionary directory",
      Page: WorkersPage,
      Client: WorkersPageClient,
    },
  ];

  it.each(pages)(
    "$name passes the section to its page as a Suspense boundary and reads nothing itself",
    ({ Page, Client }) => {
      const tree: unknown = Page();

      expect(tree).not.toBeInstanceOf(Promise);
      const client = findElement(tree, (element) => element.type === Client);
      expect(client).not.toBeNull();
      const boundary = client!.props.ministryFunds as AnyElement;
      expect(isValidElement(boundary)).toBe(true);
      expect(boundary.type).toBe(Suspense);
      const body = boundary.props.children as AnyElement;
      expect(body.type).toBe(SupportOurMinistry);
      expect(state.headerReads).toBe(0);
      expect(state.hosts).toEqual([]);
    },
  );

  it("Ways to Give shows the section after the ways to give and before the FAQ", () => {
    render(<WaysToGiveClient ministryFunds={<p>ministry funds slot</p>} />);

    const slot = screen.getByText("ministry funds slot");
    const giveOnline = screen.getByRole("heading", { name: "Give online" });
    const faq = screen.getByRole("heading", {
      name: "Have a question about giving?",
    });
    expect(
      giveOnline.compareDocumentPosition(slot) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      slot.compareDocumentPosition(faq) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("the missionary directory shows the section after its list of missionaries", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<WorkersPageClient ministryFunds={<p>ministry funds slot</p>} />);

    const slot = screen.getByText("ministry funds slot");
    const profiles = screen.getAllByRole("link", {
      name: /^View .*'s profile$/,
    });
    const last = profiles[profiles.length - 1]!;
    expect(
      last.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("AL-2681 PR 2, #2857 item 49: public calls to give lead to the lists that carry Support our ministry", () => {
  it("About's calls to action lead only to the missionary directory and Ways to Give", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <>
        <AboutBelief />
        <AboutCTA />
      </>,
    );
    const hrefs = [...container.querySelectorAll("a")].map((link) =>
      link.getAttribute("href"),
    );
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(["/workers", "/ways-to-give"]).toContain(href);
    }
  });

  it("no public call to give names a fund in its address", () => {
    const sources = [
      "apps/donor/app/(public)/(hero)/workers/workers-client.tsx",
      "packages/ui/components/public/about-sections.tsx",
      "apps/donor/app/(public)/(hero)/ways-to-give/ways-to-give-client.tsx",
    ].map((path) => readFileSync(path, "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(/[?&]fund(_id)?=/);
      expect(source).not.toMatch(/fund=general/i);
    }
  });
});
