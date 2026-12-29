// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import type { RelationshipEdge, RelationshipPage } from "@asym/database/types";
import {
  act,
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
import RelationshipsLoading from "../../../../../apps/admin/app/(app)/crm/relationships/loading";

const tenant = "a0000000-0000-4000-8000-000000000000";
const first = "a0000000-0000-4000-8000-000000000001";
const second = "a0000000-0000-4000-8000-000000000002";
const third = "a0000000-0000-4000-8000-000000000004";
const donor = "a0000000-0000-4000-8000-000000000003";
const changed = vi.fn<(event: { searchParams: URLSearchParams }) => void>();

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

const householdEdge: RelationshipEdge = {
  ...row,
  type_key: "household_member",
  type_label: "Belongs to",
  inverse_label: "Has member",
  relationship_role: "member",
  edge_key: `household:${first}:${second}`,
  provenance: "derived_household",
  policy_id: null,
};

const contactEdge: RelationshipEdge = {
  ...row,
  type_key: "org_contact",
  type_label: "Contact for",
  inverse_label: "Has contact",
  relationship_role: null,
  edge_key: `org_contact:${first}:${second}`,
  provenance: "derived_org_contact",
  policy_id: null,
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
    supportsIncluded: Boolean(id),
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

  const table = screen.getByRole("table", { name: "Relationships" });
  expect(
    within(table).getByRole("columnheader", { name: "Record" }),
  ).toBeTruthy();
  expect(
    within(table)
      .getByRole("columnheader", { name: "Since" })
      .getAttribute("aria-sort"),
  ).toBe("ascending");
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
  expect(document.activeElement).toBe(document.body);
});

test.each([
  [first, "River", "Reports to", "Jordan"],
  [second, "Jordan", "Leads", "River"],
] as const)(
  "reads an asymmetric relationship from %s without repeating the selected record in column 1",
  async (id, name, label, other) => {
    show(page(id));

    const table = await screen.findByRole("table", {
      name: `Relationships of ${name}`,
    });

    expect(
      within(table).queryByRole("columnheader", { name: "Record" }),
    ).toBeNull();

    const line = within(table).getAllByRole("row").at(-1);
    expect(line?.textContent).toContain(label);
    expect(line?.textContent).toContain(other);
    expect(line?.textContent).not.toContain(name);
    expect(within(table).queryByRole("link", { name })).toBeNull();
    expect(within(table).getByText(/Regional leader/u)).toBeTruthy();
    expect(within(table).getByText("Recorded by staff")).toBeTruthy();
  },
);

test.each([
  [first, "child", "Child", "Jordan"],
  [second, "child", "Parent", "River"],
  [first, "parent", "Parent", "Jordan"],
  [second, "parent", "Child", "River"],
] as const)(
  "reads family role %s from %s side as %s",
  async (id, storedRole, shownRole, other) => {
    show(
      page(id, [
        {
          ...row,
          type_key: "family",
          type_label: "Family of",
          inverse_label: "Family of",
          relationship_role: storedRole,
        },
      ]),
    );

    const table = await screen.findByRole("table");
    expect(within(table).getByText("Family of")).toBeTruthy();
    expect(within(table).getByText(shownRole)).toBeTruthy();
    expect(within(table).getByText(other)).toBeTruthy();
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

test("formats ended roles with until only, never since and until together, and keys by role and provenance", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const data = page(second);

  if (!data.party) {
    throw new Error("Missing record");
  }

  data.party.roles.push(
    {
      party_id: second,
      tenant_id: tenant,
      role_key: "volunteer",
      provenance: "edge",
      since: "2023-03-10T12:00:00Z",
      until: null,
    },
    {
      party_id: second,
      tenant_id: tenant,
      role_key: "partner",
      provenance: "tag",
      since: null,
      until: null,
    },
  );
  show(data);

  const header = await screen.findByRole("region", { name: "Selected record" });
  expect(
    within(header).getByText("Board member until Jun 4, 2026"),
  ).toBeTruthy();
  expect(within(header).queryByText(/Board member since.*until/u)).toBeNull();
  expect(within(header).getByText("Volunteer since Mar 10, 2023")).toBeTruthy();
  expect(within(header).getByText("Partner")).toBeTruthy();
  expect(consoleError).not.toHaveBeenCalled();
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

test.each([
  [
    householdEdge,
    /Household/u,
    "The person is a current member of this household.",
    null,
  ],
  [
    contactEdge,
    /Contact/u,
    "The organization lists this person as a current contact.",
    null,
  ],
  [
    support,
    /From giving/u,
    "The giver made a gift in the last 365 days that still counts toward support, or has an active monthly gift with a scheduled next payment.",
    "Support policy, version 1",
  ],
] as const)(
  "explains derived source %s and policy line in its popover",
  async (edge, triggerPattern, expectedText, policyLine) => {
    show(page(second, [edge]));
    fireEvent.click(
      await screen.findByRole("button", { name: triggerPattern }),
    );

    const explanation = await screen.findByRole("dialog");
    expect(explanation.textContent).toContain(expectedText);
    expect(explanation.textContent).not.toMatch(/pledge/iu);
    expect(explanation.textContent).not.toContain("supports_policy_v1");
    expect(
      within(explanation).queryByText(/policy/iu)?.textContent ?? null,
    ).toBe(policyLine);
  },
);

test("omits mobile Since prefix when date is missing, uses CrmEmptyValue, and hides mobile Since from screen readers when present", async () => {
  show(page(second, [row, support]));

  const table = await screen.findByRole("table");
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(2);

  const datedRow = rows[0];
  const undatedRow = rows[1];

  const sincePrefix = datedRow?.querySelector('span[aria-hidden="true"]');
  expect(sincePrefix?.textContent?.trim()).toBe("Since");

  expect(undatedRow?.textContent).not.toContain("Since");
  expect(undatedRow?.textContent).toContain("Not set");
  expect(table.closest("div.rounded-xl")?.className).toContain(
    "dark:bg-background",
  );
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

test("shows all five empty states accurately and Clear filters clears search and type only", async () => {
  const filteredReq = show(
    page(second, []),
    "type=family&q=Bird&state=all&sort=type&dir=desc&after=abc",
  );

  await expect(
    screen.findByText("Try another name or relationship type."),
  ).resolves.toBeTruthy();
  expect(screen.getAllByText("No relationships match")).toHaveLength(2);
  expect(screen.getByRole("status").textContent).toBe("No relationships match");
  expect(screen.getByText("Board member until Jun 4, 2026")).toBeTruthy();
  expect(screen.getByRole("searchbox").getAttribute("value")).toBe("Bird");

  const region = screen.getByRole("region", {
    name: "Relationships of Jordan",
  });

  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(document.activeElement).toBe(region);
  await waitFor(() => expect(filteredReq).toHaveBeenCalledTimes(2));

  const params = new URL(
    filteredReq.mock.calls[1]?.[0] ?? "",
    "http://localhost",
  ).searchParams;

  expect(params.get("party")).toBe(second);
  expect(params.get("state")).toBe("all");
  expect(params.get("sort")).toBe("type");
  expect(params.get("dir")).toBe("desc");
  expect(params.has("q") || params.has("type") || params.has("after")).toBe(
    false,
  );
  cleanup();
  getQueryClient().clear();

  show(page(null, []), "after=cursor-end");
  await expect(
    screen.findByText("This page of the list is empty now."),
  ).resolves.toBeTruthy();
  expect(screen.getAllByText("No more relationships")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "First page" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("No more relationships");
  cleanup();
  getQueryClient().clear();

  show(page(first, []));
  await expect(
    screen.findByText('Turn on "Show ended" to include past relationships.'),
  ).resolves.toBeTruthy();
  expect(screen.getAllByText("No current relationships")).toHaveLength(2);
  expect(screen.getByRole("status").textContent).toBe(
    "No current relationships",
  );
  expect(screen.getByRole("heading", { name: "River" })).toBeTruthy();
  expect(screen.getByText("Archived")).toBeTruthy();
  expect(screen.getByText("Missionary since Jan 15, 2024")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Worker page" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Donor record" })).toBeNull();
  cleanup();
  getQueryClient().clear();

  show(page(null, []));
  await expect(
    screen.findByText(
      "Relationships come from staff records, household memberships and organization contacts.",
    ),
  ).resolves.toBeTruthy();
  expect(screen.getAllByText("No current relationships")).toHaveLength(2);
  expect(screen.getByRole("status").textContent).toBe(
    "No current relationships",
  );
  cleanup();
  getQueryClient().clear();

  show({ ...page(first, []), supportsIncluded: false }, "state=all");
  await expect(
    screen.findByText(
      "Relationships come from staff records, household memberships and organization contacts.",
    ),
  ).resolves.toBeTruthy();
  expect(screen.getAllByText("No relationships yet")).toHaveLength(2);
  expect(screen.getByRole("status").textContent).toBe("No relationships yet");
  cleanup();
  getQueryClient().clear();

  show({ ...page(first, []), supportsIncluded: true }, "state=all");
  await expect(
    screen.findByText(
      "Relationships come from staff records, household memberships, organization contacts and giving.",
    ),
  ).resolves.toBeTruthy();
  expect(screen.getAllByText("No relationships yet")).toHaveLength(2);
  expect(screen.getByRole("status").textContent).toBe("No relationships yet");
});

test("uses one status region across loading, counts, paging and choosing a record, and moves focus without losing it to body", async () => {
  const firstGate = Promise.withResolvers<undefined>();
  const secondGate = Promise.withResolvers<undefined>();
  const scrollIntoView = vi.fn<HTMLElement["scrollIntoView"]>();

  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.includes("after=next-1")) {
        return Response.json({
          ...page(null, [row, { ...row, edge_key: "stored:2" }]),
          nextCursor: null,
        });
      }

      if (path.includes(`party=${first}`)) {
        await secondGate.promise;

        return Response.json(page(first, [row]));
      }

      await firstGate.promise;

      return Response.json({
        ...page(null, [row, { ...row, edge_key: "stored:2" }]),
        nextCursor: "next-1",
      });
    }),
  );

  const view = render(workspace(""));

  const region = screen.getByRole("region", { name: "Relationships" });
  region.scrollIntoView = scrollIntoView;
  expect(region.getAttribute("aria-busy")).toBe("true");
  expect(screen.getAllByRole("status")).toHaveLength(1);
  const status = screen.getByRole("status");
  expect(status.closest("[aria-busy]")).toBeNull();
  expect(status.textContent).toBe("Loading relationships…");

  firstGate.resolve(undefined);

  await expect(screen.findByRole("table")).resolves.toBeTruthy();
  expect(region.getAttribute("aria-busy")).toBeNull();
  expect(screen.getByRole("status")).toBe(status);
  expect(status.closest("[aria-busy]")).toBeNull();
  expect(region.contains(status)).toBe(false);
  expect(status.textContent).toBe("2 relationships on this page");

  const nextPage = screen.getByRole("button", { name: "Next page" });
  nextPage.focus();
  fireEvent.click(nextPage);
  expect(document.activeElement).toBe(region);
  expect(region.classList).toContain("scroll-mt-12");
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  const firstPage = await screen.findByRole("button", { name: "First page" });
  expect(screen.getByRole("status").textContent).toBe(
    "2 relationships on this page",
  );

  firstPage.focus();
  expect(document.activeElement).toBe(firstPage);
  fireEvent.click(firstPage);
  expect(document.activeElement).toBe(region);
  expect(scrollIntoView).toHaveBeenCalledTimes(2);
  await screen.findByRole("button", { name: "Next page" });

  const search = screen.getByRole("searchbox");
  search.focus();
  expect(document.activeElement).toBe(search);
  view.rerender(workspace(`party=${first}`));
  await waitFor(() => expect(document.activeElement).toBe(region));
  expect(screen.getByRole("status").textContent).toBe("Loading relationships…");

  secondGate.resolve(undefined);
  await expect(
    screen.findByRole("table", { name: "Relationships of River" }),
  ).resolves.toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("1 relationship");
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
  await expect(
    screen.findByText("Missionary since Jan 15, 2024"),
  ).resolves.toBeTruthy();
  view.rerender(workspace(`party=${second}`));
  await waitFor(() =>
    expect(screen.queryByText("Missionary since Jan 15, 2024")).toBeNull(),
  );
  pending.resolve(Response.json(page(second)));
  await expect(
    screen.findByText("Board member until Jun 4, 2026"),
  ).resolves.toBeTruthy();
  expect(screen.queryByText("Missionary since Jan 15, 2024")).toBeNull();
});

test("accepts an uppercase party ID in the address", async () => {
  const upper = first.toUpperCase();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(page(first))),
  );
  render(workspace(`party=${upper}`));
  await expect(
    screen.findByRole("heading", { name: "River" }),
  ).resolves.toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Relationships of River" }),
  ).toBeTruthy();
});

test.each([
  [
    "another record",
    () => {
      const data = page(second, [row]);

      if (!data.party) {
        throw new Error("Missing party");
      }

      data.party.roles = [];

      return data;
    },
  ],
  [
    "a role of somebody else",
    () => {
      const data = page(first, [row]);

      if (!data.party) {
        throw new Error("Missing party");
      }

      const [firstRole] = data.party.roles;

      if (!firstRole) {
        throw new Error("Missing role");
      }

      data.party.roles = [{ ...firstRole, party_id: second }];

      return data;
    },
  ],
  [
    "a line of somebody else",
    () => page(first, [{ ...row, from_party_id: second, to_party_id: third }]),
  ],
] as const)(
  "refuses an answer with %s instead of showing it",
  async (_label, buildBadPayload) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(buildBadPayload())),
    );
    render(workspace(`party=${first}`));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load relationships");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Jordan")).toBeNull();
    expect(screen.queryByText("River")).toBeNull();
  },
);

test("drops the old page mark when type, search, order or Show ended change", async () => {
  const req = show(page(null), "after=page-2");
  await expect(screen.findByRole("table")).resolves.toBeTruthy();

  fireEvent.click(screen.getByRole("combobox", { name: "Relationship type" }));

  const typeOption = await screen.findByRole("option", {
    name: "Reporting line",
  });

  fireEvent.pointerDown(typeOption);
  fireEvent.click(typeOption);
  await waitFor(() => {
    const params = new URL(req.mock.calls.at(-1)?.[0] ?? "", "http://localhost")
      .searchParams;

    expect(params.get("type")).toBe("reports_to");
    expect(params.has("after")).toBe(false);
  });
  cleanup();
  getQueryClient().clear();

  const sortReq = show(page(null), "after=page-2");
  await expect(screen.findByRole("table")).resolves.toBeTruthy();
  fireEvent.click(screen.getByRole("combobox", { name: "Sort relationships" }));

  const sortOption = await screen.findByRole("option", {
    name: "By type, reversed",
  });

  fireEvent.pointerDown(sortOption);
  fireEvent.click(sortOption);
  await waitFor(() => {
    const params = new URL(
      sortReq.mock.calls.at(-1)?.[0] ?? "",
      "http://localhost",
    ).searchParams;

    expect(params.get("sort")).toBe("type");
    expect(params.get("dir")).toBe("desc");
    expect(params.has("after")).toBe(false);
  });
  expect(
    (
      await screen.findByRole("columnheader", { name: "Relationship" })
    ).getAttribute("aria-sort"),
  ).toBe("other");
  expect(
    screen
      .getByRole("columnheader", { name: "Since" })
      .getAttribute("aria-sort"),
  ).toBeNull();
  cleanup();
  getQueryClient().clear();

  const endedReq = show(page(null), "after=page-2");
  await expect(screen.findByRole("table")).resolves.toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "Show ended" }));
  await waitFor(() => {
    const params = new URL(
      endedReq.mock.calls.at(-1)?.[0] ?? "",
      "http://localhost",
    ).searchParams;

    expect(params.get("state")).toBe("all");
    expect(params.has("after")).toBe(false);
  });
  cleanup();
  getQueryClient().clear();

  vi.useFakeTimers();

  try {
    const searchReq = show(page(null), "after=page-2");
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "River" },
    });
    act(() => {
      vi.advanceTimersByTime(260);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const params = new URL(
      searchReq.mock.calls.at(-1)?.[0] ?? "",
      "http://localhost",
    ).searchParams;

    expect(params.get("q")).toBe("River");
    expect(params.has("after")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("drops record, search, type and paging from the address when switching to Commitments", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      path.includes("/relationship-edges")
        ? Response.json(page(first))
        : Response.json({
            configured: true,
            missing: [],
            mode: "local",
            rows: [],
            totalCount: 0,
            report: null,
          }),
    ),
  );
  render(
    workspace(
      `party=${first}&q=River&type=reports_to&state=all&sort=type&dir=desc&after=abc`,
    ),
  );
  await expect(screen.findByRole("table")).resolves.toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Commitments" }));
  await expect(
    screen.findByRole("searchbox", { name: "Search commitments" }),
  ).resolves.toBeTruthy();

  const lastUpdate = changed.mock.calls.at(-1)?.[0];

  expect(lastUpdate?.searchParams.get("tab")).toBe("commitments");

  for (const dropped of [
    "party",
    "q",
    "type",
    "state",
    "sort",
    "dir",
    "after",
  ]) {
    expect(lastUpdate?.searchParams.has(dropped)).toBe(false);
  }
});

const mentorship = { ...row, type_key: "mentors", type_label: "Mentorship" };

function typeFilter() {
  return screen.getByRole("combobox", { name: "Relationship type" });
}

test.each([
  ["Giving support", support],
  ["Mentorship", mentorship],
] as const)(
  "keeps the picked type %s while its list loads",
  async (label, edge) => {
    const pending = Promise.withResolvers<Response>();
    const back = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.includes("type=unlisted")) {
        return await back.promise;
      }

      return path.includes("type=")
        ? await pending.promise
        : Response.json(page(first, [edge]));
    });
    const view = render(workspace(`party=${first}`));
    await screen.findByRole("table");
    fireEvent.click(typeFilter());
    const option = await screen.findByRole("option", { name: label });
    fireEvent.pointerDown(option);
    fireEvent.click(option);

    await screen.findByText("Loading relationships…");
    expect(typeFilter().textContent).toContain(label);
    pending.resolve(Response.json(page(first, [edge])));
    await screen.findByRole("table");
    expect(typeFilter().textContent).toContain(label);

    view.rerender(workspace(`party=${first}&type=unlisted`));
    await screen.findByText("Loading relationships…");
    expect(
      changed.mock.calls.map(([event]) => event.searchParams.get("type")),
    ).toEqual([edge.type_key]);
    expect(typeFilter().textContent).toContain("Loading type…");
    back.resolve(Response.json(page(first, [])));
    await screen.findByText("Try another name or relationship type.");
    expect(typeFilter().textContent).toContain("Unknown type");
  },
);

test("waits for a type label from a link and never echoes the address on Back", async () => {
  const linked = Promise.withResolvers<Response>();
  const back = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", (path: string) =>
    path.includes("type=mentors") ? linked.promise : back.promise,
  );
  const view = render(workspace("type=mentors"));
  expect(typeFilter().textContent).toContain("Loading type…");
  linked.resolve(Response.json(page(null, [mentorship])));
  await screen.findByRole("table");
  expect(typeFilter().textContent).toContain("Mentorship");

  view.rerender(workspace("type=Account+locked:+call+555+0100"));
  await screen.findByText("Loading relationships…");
  expect(typeFilter().textContent).toContain("Loading type…");
  expect(document.body.textContent).not.toContain("Account locked");
  back.resolve(Response.json(page(null, [])));
  await screen.findByText("Try another name or relationship type.");
  expect(typeFilter().textContent).toContain("Unknown type");
  expect(document.body.textContent).not.toContain("Account locked");
  expect(document.body.textContent).not.toContain("555 0100");
});

test.each([
  ["supports", "Giving support", "Giving support"],
  ["unlisted", "Loading type…", "Unknown type"],
])(
  "labels %s while loading and after an error",
  async (key, loading, failed) => {
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => pending.promise);
    render(workspace(`type=${key}`));
    expect(typeFilter().textContent).toContain(loading);
    pending.resolve(new Response("", { status: 400 }));
    await screen.findByRole("alert");
    expect(typeFilter().textContent).toContain(failed);
  },
);

test("shows neighbour error copy, hides toolbar on 404 and 403, and Retry and Reset list work", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
  render(workspace(`party=${first}`));
  await expect(screen.findByText("Record not found")).resolves.toBeTruthy();
  expect(
    screen.getByText("This record doesn't exist or isn't available to you."),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "All relationships" })).toBeTruthy();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  cleanup();
  getQueryClient().clear();

  vi.stubGlobal("fetch", async () => new Response("", { status: 403 }));
  render(workspace(`party=${first}`));
  await expect(screen.findByText("Access required")).resolves.toBeTruthy();
  expect(
    screen.getByText(
      "Your account doesn't have staff access to this organization's CRM. Ask an administrator for access.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.getByRole("link", { name: "All relationships" })).toBeTruthy();
  cleanup();
  getQueryClient().clear();

  let attempt = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      attempt += 1;

      if (attempt === 1) {
        return new Response("", { status: 500 });
      }

      return Response.json(page(null));
    }),
  );
  getQueryClient().setDefaultOptions({ queries: { retry: false } });
  render(workspace(""));

  const retryButton = await screen.findByRole("button", { name: "Retry" });
  expect
    .soft(retryButton.closest('[data-slot="alert-description"]'))
    .toBeNull();
  expect(
    screen.getByText(
      "Something went wrong while loading. Retry, or try again in a few minutes.",
    ),
  ).toBeTruthy();

  const retryRegion = screen.getByRole("region", { name: "Relationships" });
  fireEvent.click(retryButton);
  expect(document.activeElement).toBe(retryRegion);
  await expect(screen.findByRole("table")).resolves.toBeTruthy();
  expect(attempt).toBe(2);
  cleanup();
  getQueryClient().clear();

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  render(workspace(""));
  await expect(
    screen.findByText("Check your connection, then retry."),
  ).resolves.toBeTruthy();
  cleanup();
  getQueryClient().clear();

  const resetFetch = vi.fn(async (path: string) => {
    if (path.includes("after=bad")) {
      return new Response("", { status: 400 });
    }

    return Response.json(page(first));
  });

  vi.stubGlobal("fetch", resetFetch);
  render(
    workspace(
      `party=${first}&q=Bird&type=family&state=all&sort=type&dir=desc&after=bad`,
    ),
  );

  const resetButton = await screen.findByRole("button", { name: "Reset list" });
  expect
    .soft(resetButton.closest('[data-slot="alert-description"]'))
    .toBeNull();
  expect(
    screen.getByText("The link to this list is out of date or incomplete."),
  ).toBeTruthy();

  const resetRegion = screen.getByRole("region", { name: "Relationships" });
  fireEvent.click(resetButton);
  expect(document.activeElement).toBe(resetRegion);
  await expect(
    screen.findByRole("table", { name: "Relationships of River" }),
  ).resolves.toBeTruthy();

  const resetParams = new URL(
    resetFetch.mock.calls.at(-1)?.[0] ?? "",
    "http://localhost",
  ).searchParams;

  expect(resetParams.get("party")).toBe(first);
  expect(resetParams.get("state")).toBe("current");
  expect(resetParams.get("sort")).toBe("startedAt");
  expect(resetParams.get("dir")).toBe("asc");
  expect(
    resetParams.has("q") || resetParams.has("type") || resetParams.has("after"),
  ).toBe(false);
  cleanup();
  getQueryClient().clear();

  const badPartyFetch = vi.fn(async (path: string) => {
    if (path.includes("party=not-an-id")) {
      return new Response("", { status: 400 });
    }

    return Response.json(page(null));
  });

  vi.stubGlobal("fetch", badPartyFetch);
  render(workspace("party=not-an-id&q=Bird"));
  fireEvent.click(await screen.findByRole("button", { name: "Reset list" }));
  await expect(screen.findByRole("table")).resolves.toBeTruthy();
  expect(
    new URL(
      badPartyFetch.mock.calls.at(-1)?.[0] ?? "",
      "http://localhost",
    ).searchParams.has("party"),
  ).toBe(false);
});

test("route loading fallback matches page shell and RelationshipsSkeleton", () => {
  const { container } = render(<RelationshipsLoading />);
  expect(
    screen.getByRole("status", { name: "Loading relationships" }),
  ).toBeTruthy();
  expect(
    container.querySelector('[data-slot="page-shell-header"]')?.className,
  ).toContain("max-sm:sr-only");
  expect(container.querySelector("table")).toBeNull();
});
