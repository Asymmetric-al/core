// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import type { RelationshipEdge, RelationshipPage } from "@asym/database/types";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import Relationships from "../../../../../apps/admin/app/(app)/crm/relationships/page-client";

const tenant = "a0000000-0000-4000-8000-000000000000";
const first = "a0000000-0000-4000-8000-000000000001";
const second = "a0000000-0000-4000-8000-000000000002";
const donor = "a0000000-0000-4000-8000-000000000003";
const changed = vi.fn<() => void>();

const row: RelationshipEdge = {
  tenant_id: tenant,
  edge_key: "stored:1",
  from_party_id: first,
  to_party_id: second,
  from_name: "River",
  to_name: "Jordan",
  from_kind: "person",
  to_kind: "person",
  from_org_type: null,
  to_org_type: null,
  type_key: "reports_to",
  type_label: "Reports to",
  inverse_label: "Leads",
  relationship_role: "regional_leader",
  started_at: "2024-02-01T12:00:00Z",
  ended_at: null,
  provenance: "stored",
  policy_id: null,
  is_primary: false,
};

const support: RelationshipEdge = {
  ...row,
  type_key: "supports",
  type_label: "Supports",
  inverse_label: "Supported by",
  relationship_role: null,
  edge_key: `supports:${first}:${second}`,
  provenance: "derived_supports",
  policy_id: "supports_policy_v1",
  started_at: null,
};

function page(
  id: string | null,
  rows: RelationshipEdge[] = [row],
): RelationshipPage {
  return {
    party: id
      ? {
          id,
          displayName: id === first ? "River" : "Jordan",
          kind: "person",
          orgType: null,
          lifecycleStatus: "archived",
          workerId: id === first ? first : null,
          donorId: id === second ? donor : null,
          roles: [
            {
              party_id: id,
              tenant_id: tenant,
              role_key: id === first ? "missionary" : "board_member",
              provenance: id === first ? "record" : "edge",
              since: "2024-01-15T12:00:00Z",
              until: id === first ? null : "2026-06-04T12:00:00Z",
            },
          ],
        }
      : null,
    rows,
    donorLinks: { [second]: donor },
    supportsIncluded: !!id,
    nextCursor: null,
  };
}

function workspace(searchParams: string) {
  return (
    <QueryProvider>
      <NuqsTestingAdapter
        hasMemory
        searchParams={searchParams}
        onUrlUpdate={changed}
      >
        <Relationships />
      </NuqsTestingAdapter>
    </QueryProvider>
  );
}

function show(data: RelationshipPage, query = "") {
  const request = vi.fn(async (_path: string) => Response.json(data));
  vi.stubGlobal("fetch", request);
  render(
    workspace(
      new URLSearchParams([
        ...(data.party ? [["party", data.party.id]] : []),
        ...new URLSearchParams(query),
      ]).toString(),
    ),
  );

  return request;
}

beforeEach(() => {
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
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(6000);
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("opens the whole list with no giving or guessed summaries, and names link to their own records", async () => {
  const request = show(page(null));
  await expect(screen.findByText("Reports to")).resolves.toBeTruthy();
  expect(
    screen.getByText(/Giving support is shown for one record at a time/),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "River" }).getAttribute("href"),
  ).toContain(`/crm/relationships?party=${first}`);
  expect(
    screen.getByRole("link", { name: "Jordan" }).getAttribute("href"),
  ).toContain(`/crm?donor=${donor}`);
  expect(
    screen
      .getByRole("link", { name: "Show relationships for Jordan" })
      .getAttribute("href"),
  ).toContain(`?party=${second}`);
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]?.[0]).toMatch(
    /^\/api\/admin\/crm\/relationship-edges/u,
  );
  expect(screen.queryByText("Monthly commitments")).toBeNull();
});

test.each([
  [first, "River", "Reports to", "Jordan"],
  [second, "Jordan", "Leads", "River"],
] as const)(
  "reads an asymmetric relationship from %s with the selected record first",
  async (id, name, label, other) => {
    show(page(id));
    const table = await screen.findByRole("table");
    const line = within(table).getAllByRole("row").at(-1);
    expect(line?.textContent).toContain(label);
    expect(line?.textContent?.indexOf(name)).toBeLessThan(
      line?.textContent?.indexOf(other) ?? 0,
    );
    expect(within(table).getByText(/Regional leader/u)).toBeTruthy();
    expect(within(table).getByText("Recorded by staff")).toBeTruthy();
  },
);

test("identifies a primary staff assignment without losing its role", async () => {
  show(
    page(second, [
      {
        ...row,
        type_key: "staff_assignment",
        type_label: "Assigned to",
        inverse_label: "Assigned staff",
        relationship_role: "donor_rep",
        is_primary: true,
      },
    ]),
  );
  const table = await screen.findByRole("table");
  expect(within(table).getByText("Assigned staff")).toBeTruthy();
  expect(within(table).getByText("Donor rep")).toBeTruthy();
  expect(within(table).getByText("Primary")).toBeTruthy();
});

test("marks a merged record without guessing a survivor from an adjacent name", async () => {
  const data = page(first);

  if (!data.party) {
    throw new Error("Missing record");
  }

  show({ ...data, party: { ...data.party, lifecycleStatus: "merged" } });
  const header = await screen.findByRole("region", { name: "Selected record" });
  expect(within(header).getByText("Merged")).toBeTruthy();
  expect(within(header).getByText("River")).toBeTruthy();
  expect(within(header).queryByText("Jordan")).toBeNull();
});

test("marks ended lines and dates, with both sides still present", async () => {
  show(
    page(first, [{ ...row, ended_at: "2025-03-12T12:00:00Z" }]),
    "state=all",
  );
  await expect(screen.findByText("Ended")).resolves.toBeTruthy();
  expect(screen.getByText("Mar 12, 2025")).toBeTruthy();
  expect(
    screen
      .getByRole("switch", { name: "Show ended" })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

test("explains giving and the policy without claiming old pledges qualify", async () => {
  show(page(second, [support]));
  fireEvent.click(await screen.findByRole("button", { name: /From giving/u }));
  const explanation = await screen.findByRole("dialog");
  expect(explanation.textContent).toMatch(/365 days/u);
  expect(explanation.textContent).toMatch(/monthly gift/u);
  expect(explanation.textContent).toContain("supports_policy_v1");
  expect(explanation.textContent).not.toMatch(/pledge/iu);
});

test("never shows giving lines when the server excludes them", async () => {
  show({ ...page(first, [row, support]), supportsIncluded: false });
  await expect(
    screen.findByText(/Giving support is not shown/u),
  ).resolves.toBeTruthy();
  expect(screen.getByText("Reports to")).toBeTruthy();
  expect(screen.queryByText("Supports")).toBeNull();
  expect(screen.queryByText("From giving")).toBeNull();
});

test("shows the chosen alias and roles with no lines or donor link", async () => {
  show(page(first, []));
  await expect(
    screen.findByRole("heading", { name: "River" }),
  ).resolves.toBeTruthy();
  expect(screen.getByText("Archived")).toBeTruthy();
  expect(screen.getByText(/Missionary since Jan 15, 2024/u)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Worker page" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Donor record" })).toBeNull();
  expect(screen.getByText("No relationships yet")).toBeTruthy();
});

test("clears the search and type only for this record and resets paging", async () => {
  const request = show(
    page(second, []),
    "type=family&q=Bird&state=all&sort=type&dir=desc&after=abc",
  );

  await expect(
    screen.findByText("No relationships match"),
  ).resolves.toBeTruthy();
  expect(screen.getByText(/Board member.*until Jun 4, 2026/u)).toBeTruthy();
  expect(screen.getByRole("searchbox").getAttribute("value")).toBe("Bird");
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

  const params = new URL(request.mock.calls[1]?.[0] ?? "", "http://localhost")
    .searchParams;

  expect(params.get("party")).toBe(second);
  expect(params.get("sort")).toBe("type");
  expect(params.has("q") || params.has("type") || params.has("after")).toBe(
    false,
  );
});

test("withdraws one record's roles immediately during a fast change of record", async () => {
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      path.includes(second)
        ? await pending.promise
        : Response.json(page(first)),
    ),
  );
  const view = render(workspace(`party=${first}`));
  await expect(screen.findByText(/Missionary since/u)).resolves.toBeTruthy();
  view.rerender(workspace(`party=${second}`));
  await waitFor(() =>
    expect(screen.queryByText(/Missionary since/u)).toBeNull(),
  );
  pending.resolve(Response.json(page(second)));
  await expect(screen.findByText(/Board member.*until/u)).resolves.toBeTruthy();
  expect(screen.queryByText(/Missionary since/u)).toBeNull();
});

test("a missing record shows no names, with a way back", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
  render(workspace(`party=${first}`));
  await expect(screen.findByText("Record not found")).resolves.toBeTruthy();
  expect(screen.getByRole("link", { name: "All relationships" })).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});
