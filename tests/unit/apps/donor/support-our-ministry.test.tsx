/** @vitest-environment jsdom */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  funds: [] as unknown[],
  hosts: [] as string[],
  accepted: null as Set<string> | null,
  asked: [] as unknown[][],
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    prefetch?: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@asym/api/donate/public-organization-funds", () => ({
  listPublicOrganizationFundsForHost: async (host: string) => {
    state.hosts.push(host);
    return state.funds;
  },
}));

vi.mock("@asym/api/donate/guest/giving-accepted", () => ({
  acceptedGivingTargets: async (
    host: string,
    targets: Array<{ fund_id: string }>,
  ) => {
    state.asked.push([host, targets]);
    return state.accepted ?? new Set(targets.map((target) => target.fund_id));
  },
}));

const { SupportOurMinistry } =
  await import("../../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/support-our-ministry");

const HOST = "give.example.test";
const GENERAL = "aaaaaaaa-0000-4000-8000-000000000001";
const BUILDING = "aaaaaaaa-0000-4000-8000-000000000002";

beforeEach(() => {
  state.funds = [];
  state.hosts = [];
  state.accepted = null;
  state.asked = [];
});

afterEach(() => {
  cleanup();
});

async function renderSection(host = HOST) {
  const node = (await SupportOurMinistry({ host })) as ReactNode;
  if (node === null) return null;
  return render(<>{node}</>);
}

describe("AL-2681 PR 2: Support our ministry lists the organization's own listed funds (D-18, AL-2680 WP7 4e: on the home page, given the admitted name, each offered only where checkout takes the gift)", () => {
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
    expect(state.hosts).toEqual([HOST]);
    const section = screen.getByRole("region", {
      name: "Support our ministry",
    });
    expect(section.id).toBe("support-our-ministry");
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
    expect(view!.container.querySelectorAll("h1")).toHaveLength(0);
  });

  it("asks checkout's own rule about every fund at once, for the admitted name", async () => {
    state.funds = [
      { id: GENERAL, name: "General Fund", publicNote: null },
      { id: BUILDING, name: "Building Fund", publicNote: null },
    ];
    await renderSection();
    expect(state.asked).toEqual([
      [HOST, [{ fund_id: GENERAL }, { fund_id: BUILDING }]],
    ]);
  });

  it("leaves out a fund checkout would not take a gift to now", async () => {
    state.funds = [
      { id: GENERAL, name: "General Fund", publicNote: null },
      { id: BUILDING, name: "Building Fund", publicNote: null },
    ];
    state.accepted = new Set([BUILDING]);
    await renderSection();
    expect(screen.queryByText("General Fund")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Give to Building Fund" }),
    ).toBeTruthy();
  });

  it("is left out when checkout would take a gift to none of them: guest giving closed, or no payment account", async () => {
    state.funds = [{ id: GENERAL, name: "General Fund", publicNote: null }];
    state.accepted = new Set();
    expect(await SupportOurMinistry({ host: HOST })).toBeNull();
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

  it("is left out, asking checkout nothing, when the reader returns no fund: every fund hidden or closed, a host of no organization, or a failed read", async () => {
    state.funds = [];

    expect(await SupportOurMinistry({ host: HOST })).toBeNull();
    expect(state.hosts).toEqual([HOST]);
    expect(state.asked).toEqual([]);
  });

  it("is left out without asking for funds when there is no host", async () => {
    state.funds = [{ id: GENERAL, name: "General Fund", publicNote: null }];

    expect(await SupportOurMinistry({ host: "  " })).toBeNull();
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
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("AL-2681 PR 2, #2857 item 49 (D-18, AL-2680 WP7 4e: the frames and the home page's list carry the calls to give)", () => {
  it("every call to give the website's pages draw, outside checkout's own route, addresses checkout by an ID a read returned", () => {
    const files = PUBLIC_SOURCES.flatMap(sourceFiles).filter(
      (file) => !file.split(path.sep).includes("checkout"),
    );
    const calls = files.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/\/checkout\?[^`"'\s]*/g)].map(
        (match) => `${path.relative(".", file)}: ${match[0]}`,
      ),
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls)
      expect(call).toMatch(
        /: \/checkout\?(fund_id|missionary_id)=\$\{encodeURIComponent\([\w.]+\.(id|fundId|workerId)\)\}$/,
      );
  });

  it("no public call to give names a fund in its address", () => {
    const files = PUBLIC_SOURCES.flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(
        /[?&](fund|fund_id|missionary_id)=(?!\$\{encodeURIComponent\()/,
      );
      expect(source, file).not.toMatch(/fund=general/i);
    }
  });
});
