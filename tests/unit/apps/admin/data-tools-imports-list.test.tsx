// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { kindsKey } from "../../../../apps/admin/features/data-tools/import-page/import-api";
import { NewImport } from "../../../../apps/admin/features/data-tools/import-page/new-import";
import { ImportsList } from "../../../../apps/admin/features/data-tools/imports-list/imports-list";
import { QueryClientProvider } from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { ListAnswer } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const PERSON = "11111111-1111-4111-8111-111111111111";

const NAME = "People import, 4 Nov 2026, 10:42";

const ROW: ListAnswer["imports"][number] = {
  id: ID,
  name: NAME,
  kind: { code: "people_import", label: "People import" },
  status: { code: "needs_attention", label: "Needs attention" },
  startedBy: "Ana Reyes",
  when: "4 Nov 2026, 10:42 Indochina Time",
  rows: 1200,
  outcomes: [
    { code: "added", label: "Added", count: 1197 },
    { code: "not_added", label: "Not added", count: 3 },
  ],
  reversalDeadline: "4 December 2026, 10:42 AM Indochina Time",
  reversalHint: "in 30 days",
};

const LIST: ListAnswer = {
  any: true,
  total: 1,
  page: 1,
  pageSize: 20,
  imports: [ROW],
  filters: {
    kinds: [{ value: "people_import", label: "People import" }],
    statuses: [{ value: "needs_attention", label: "Needs attention" }],
    people: [{ value: PERSON, label: "Ana Reyes" }],
  },
  offered: [],
};

const EMPTY: ListAnswer = {
  ...LIST,
  any: false,
  total: 0,
  imports: [],
  filters: { kinds: [], statuses: [], people: [] },
};

type Reply = (address: URL) => Response | Promise<Response>;

const ROUTER = {
  bfcacheId: "",
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
};

let reply: Reply;
let asked: string[];
let addresses: string[];
let spoken: string[];
let observer: MutationObserver;

const pass = async (ms = 100) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (
  address = "",
  page: ReactNode = <ImportsList hidden={false} />,
) => {
  const contents = (child: ReactNode) => (
    <NuqsTestingAdapter
      searchParams={address}
      hasMemory
      onUrlUpdate={({ queryString }) => {
        addresses.push(queryString);
      }}
    >
      <QueryClientProvider client={getQueryClient()}>
        <AppRouterContext value={ROUTER}>{child}</AppRouterContext>
      </QueryClientProvider>
    </NuqsTestingAdapter>
  );

  const { rerender } = render(contents(page));
  await pass();

  return (next: ReactNode) => rerender(contents(next));
};

const narrow = (yes: boolean) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: yes && query.includes("max-width"),
    media: query,
    addEventListener: () => null,
    removeEventListener: () => null,
    addListener: () => null,
    removeListener: () => null,
    dispatchEvent: () => false,
    onchange: null,
  }));
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  narrow(false);
  asked = [];
  addresses = [];
  spoken = [];
  reply = () => Response.json(LIST);

  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const address = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );

      asked.push(`${address.pathname}${address.search}`);

      return await reply(address);
    }),
  );

  observer = new MutationObserver((changes) => {
    for (const { target, addedNodes } of changes) {
      const live =
        target instanceof Element ? target : (target.parentElement ?? null);

      if (live?.closest("[aria-live]") && addedNodes.length > 0) {
        spoken.push(live.textContent);
      }
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
});

afterEach(async () => {
  await pass(5000);
  observer.disconnect();
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the Imports list page", () => {
  it.each([false, true])(
    "#2589 puts Reversal prepared beside the status, only where one is prepared (phone: %s)",
    async (isPhone) => {
      narrow(isPhone);
      reply = () =>
        Response.json({
          ...LIST,
          total: 2,
          imports: [
            {
              ...ROW,
              reversalLabel: { code: "prepared", label: "Reversal prepared" },
            },
            { ...ROW, id: "11111111-1111-4111-8111-111111111111" },
          ],
        });
      await open();

      expect(document.querySelectorAll("[data-status]")).toHaveLength(2);
      expect(
        screen.getByText("Reversal prepared").previousElementSibling
          ?.textContent,
      ).toBe("Needs attention");
    },
  );

  it.each(
    [
      ["prepared", "Reversal prepared", "outline"],
      ["reversing", "Reversing", "info"],
      ["reversed", "Reversed", "success"],
      ["partly_reversed", "Partly reversed", "warning"],
    ].flatMap(([code = "", label = "", variant = ""]) =>
      [false, true].map((isPhone) => [code, label, variant, isPhone] as const),
    ),
  )(
    "#2607 shows the second label %s (%s) with its look %s beside the status (phone: %s)",
    async (code, label, variant, isPhone) => {
      narrow(isPhone);
      reply = () =>
        Response.json({
          ...LIST,
          imports: [{ ...ROW, reversalLabel: { code, label } }],
        });
      await open();

      const badge = document.querySelector(`[data-reversal="${code}"]`);

      expect(badge?.textContent).toBe(label);
      expect(badge?.getAttribute("data-variant")).toBe(variant);
      expect(badge?.querySelector("svg")).not.toBeNull();
      expect(badge?.previousElementSibling?.getAttribute("data-status")).toBe(
        "needs_attention",
      );
    },
  );

  it("shows every column of an import, with the way back to it", async () => {
    await open();

    const table = screen.getByRole("table", { name: "Imports" });

    expect(
      within(table)
        .getAllByRole("columnheader")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Name",
      "Kind",
      "Status",
      "Started by",
      "When",
      "Rows",
      "Outcome counts",
    ]);
    expect(
      within(table).getByRole("link", { name: NAME }).getAttribute("href"),
    ).toMatch(new RegExp(`/data-tools/imports/${ID}$`));

    for (const words of [
      "People import",
      "Needs attention",
      "Ana Reyes",
      ROW.when,
      "1,200",
      "Added: 1,197",
      "Not added: 3",
    ]) {
      expect(within(table).getByText(words)).toBeTruthy();
    }
  });

  it.each([
    ["wide", false],
    ["narrow", true],
  ])(
    "says nothing about taking an import back before that is possible, on a %s screen",
    async (_width, isNarrow) => {
      narrow(isNarrow);
      reply = () =>
        Response.json({
          ...LIST,
          total: 2,
          imports: [
            { ...ROW, finishedAt: "2026-11-04T03:42:00Z" },
            {
              ...ROW,
              id: PERSON,
              name: "Summer letter",
              finishedAt: null,
              reversalDeadline: null,
              reversalHint: null,
            },
          ],
        });
      await open();

      expect(screen.getByRole("link", { name: "Summer letter" })).toBeTruthy();
      expect(document.body.textContent).not.toMatch(
        /revers|4 December 2026|in 30 days|Not set yet|Does not apply/iu,
      );
    },
  );

  it.each([
    ["wide", false],
    ["narrow", true],
  ])(
    "#2601 shows until when each import can be reversed, once that is possible, on a %s screen",
    async (_width, isNarrow) => {
      narrow(isNarrow);

      const rows = [
        ["Open", { finishedAt: "2026-11-04T03:42:00Z" }],
        [
          "Over or confirmed",
          { finishedAt: "2026-11-04T03:42:00Z", reversalHint: null },
        ],
        [
          "Nothing saved",
          {
            finishedAt: "2026-11-04T03:42:00Z",
            reversalDeadline: null,
            reversalHint: null,
          },
        ],
        [
          "Discarded",
          {
            status: { code: "discarded", label: "Discarded" },
            reversalDeadline: null,
            reversalHint: null,
          },
        ],
        ["Not finished", { reversalDeadline: null, reversalHint: null }],
      ] as const;

      reply = () =>
        Response.json({
          ...LIST,
          reversal: true,
          total: rows.length,
          imports: rows.map(([name, changes], index) => ({
            ...ROW,
            id: `11111111-1111-4111-8111-11111111111${index}`,
            name,
            finishedAt: null,
            ...changes,
          })),
        });
      await open();

      const until = (name: string) => {
        const link = screen.getByRole("link", { name });
        const row = link.closest(isNarrow ? "article" : "tr");
        const cells = [...(row?.querySelectorAll("dd, td") ?? [])];

        return cells.at(-1)?.textContent;
      };

      expect(rows.map(([name]) => until(name))).toEqual([
        "4 December 2026, 10:42 AM Indochina Timein 30 days",
        "4 December 2026, 10:42 AM Indochina Time",
        "Does not apply",
        "Does not apply",
        "Not set yet",
      ]);
      expect(
        screen
          .getAllByRole(isNarrow ? "term" : "columnheader")
          .map(({ textContent }) => textContent),
      ).toContain("Import reversal deadline");
    },
  );

  it("shows every column on a narrow screen too", async () => {
    narrow(true);
    await open();

    expect(screen.queryByRole("table")).toBeNull();
    const card = screen.getByRole("article", { name: NAME });
    expect(within(card).getByRole("link", { name: NAME })).toBeTruthy();
    expect(
      screen.getAllByRole("term").map(({ textContent }) => textContent),
    ).toEqual([
      "Kind",
      "Status",
      "Started by",
      "When",
      "Rows",
      "Outcome counts",
    ]);
  });

  it.each([
    ["wide", false],
    ["narrow", true],
  ])(
    "says under the name who gave it and when, on a %s screen",
    async (_width, isNarrow) => {
      narrow(isNarrow);

      const renamed = {
        by: "Dana Reyes",
        when: "5 Nov 2026, 09:15 Indochina Time",
      };

      const plain = { ...ROW, id: PERSON, name: "Summer letter" };
      reply = () =>
        Response.json({
          ...LIST,
          total: 2,
          imports: [
            { ...ROW, renamed },
            { ...plain, renamed: null },
          ],
        });
      await open();

      const [said, ...others] = screen.getAllByText(/^Renamed by/u);
      expect(others).toEqual([]);
      expect(said?.textContent).toBe(
        "Renamed by Dana Reyes, 5 Nov 2026, 09:15 Indochina Time",
      );

      const place = isNarrow
        ? screen.getByRole("article", { name: NAME })
        : screen.getByRole("link", { name: NAME }).closest("td");

      expect(place?.contains(said ?? null)).toBe(true);
      expect(screen.getAllByText("Ana Reyes").length).toBeGreaterThan(1);
    },
  );

  it.each([false, true])(
    "says what a waiting import waits for, also on a narrow screen (%s)",
    async (isNarrow) => {
      const waiting = "Waiting to start, after an import reversal.";

      narrow(isNarrow);
      reply = () =>
        Response.json({
          ...LIST,
          total: 2,
          imports: [
            {
              ...ROW,
              status: { code: "waiting_to_start", label: "Waiting to start" },
              waiting,
            },
            { ...ROW, id: PERSON, waiting: null },
          ],
        });
      await open();

      expect(screen.getAllByText(waiting)).toHaveLength(1);
      expect(screen.getAllByText("Waiting to start")).toHaveLength(1);
    },
  );

  it("shows a status it doesn't know instead of failing", async () => {
    reply = () =>
      Response.json({
        ...LIST,
        imports: [
          { ...ROW, status: { code: "unheard_of", label: "Status not known" } },
        ],
      });
    await open();

    expect(screen.getByText("Status not known")).toBeTruthy();
  });

  it("leads a Switch run to the Switch", async () => {
    reply = () =>
      Response.json({
        ...LIST,
        imports: [
          { ...ROW, kind: { code: "switch_run", label: "Switch run" } },
        ],
      });
    await open();

    expect(
      screen.getByRole("link", { name: NAME }).getAttribute("href"),
    ).toMatch(/\/data-tools\/switch$/);
  });

  it("puts Needs attention first, and names every filter", async () => {
    await open();

    const filters = screen.getByRole("group", { name: "Filter imports" });

    expect(
      filters.querySelector("button, input, [role=combobox]")?.textContent,
    ).toBe("Needs attention");

    for (const name of ["Kind", "Status", "Started by"]) {
      expect(within(filters).getByRole("combobox", { name })).toBeTruthy();
    }

    for (const name of ["Started on or after", "Started on or before"]) {
      expect(within(filters).getByLabelText(name)).toBeTruthy();
    }
  });

  it("keeps a filter in the address, goes back to page 1 and asks the server", async () => {
    await open("?page=2&kind=people_import");
    expect(asked).toEqual([
      "/api/admin/data-tools/imports?kind=people_import&page=2",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    await pass();

    expect(addresses.at(-1)).toBe("?kind=people_import&attention=yes");
    expect(asked.at(-1)).toMatch(/attention=yes/);
    expect(asked.at(-1)).not.toMatch(/page=/);
    expect(
      screen
        .getByRole("button", { name: "Needs attention" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("asks for a date only when it is whole", async () => {
    await open();
    const from = screen.getByLabelText("Started on or after");

    fireEvent.change(from, { target: { value: "0002-11-04" } });
    await pass();
    expect(asked).toHaveLength(1);

    fireEvent.change(from, { target: { value: "20266-11-04" } });
    await pass();
    expect(asked).toHaveLength(1);
    expect(from.getAttribute("max")).toBe("9999-12-31");

    fireEvent.change(from, { target: { value: "2026-11-04" } });
    await pass();
    expect(asked.at(-1)).toMatch(/from=2026-11-04/);

    fireEvent.change(from, { target: { value: "" } });
    await pass();
    expect(addresses.at(-1)).toBe("");
  });

  it("says that no import matches, and clears the filters", async () => {
    reply = ({ search }) =>
      Response.json(
        search.includes("status") ? { ...LIST, total: 0, imports: [] } : LIST,
      );
    await open("?status=done");

    expect(
      screen.getByRole("heading", { name: "No import matches these filters." }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", {
        name: "Your ministry has no imports yet.",
      }),
    ).toBeNull();

    fireEvent.click(
      screen.getAllByRole("button", { name: "Clear filters" })[0] ??
        document.body,
    );
    await pass();

    expect(addresses.at(-1)).toBe("");
    expect(screen.getByRole("link", { name: NAME })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("1 import");
  });

  it("explains both kinds when there are no imports, without an action for a View holder", async () => {
    reply = () => Response.json(EMPTY);
    await open();

    expect(
      screen.getByRole("heading", {
        name: "Your ministry has no imports yet.",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/adds new people from a file/)).toBeTruthy();
    expect(
      screen.getByText(
        "A Gift file prepares gifts your ministry received outside Asym, such as checks and cash, for review.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", {
        name: "No import matches these filters.",
      }),
    ).toBeNull();
    expect(screen.queryByRole("group", { name: "Filter imports" })).toBeNull();
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("starts only a kind that was offered", async () => {
    reply = () =>
      Response.json({
        ...EMPTY,
        offered: [{ kind: "people_import", label: "People import" }],
      });
    await open();

    const links = screen.getAllByRole("link");

    expect(links.map(({ textContent }) => textContent)).toEqual([
      "Start a People import",
    ]);
    expect(links[0]?.getAttribute("href")).toMatch(
      /\/data-tools\/imports\/new\?kind=people_import$/,
    );
  });

  it("shows no rows of the last answer while another is on its way", async () => {
    const { promise: next, resolve: finish } =
      Promise.withResolvers<Response>();

    await open();
    reply = async () => await next;

    const attention = screen.getByRole("button", { name: "Needs attention" });
    attention.focus();
    fireEvent.click(attention);
    await pass();

    expect(screen.queryByText(NAME)).toBeNull();
    expect(screen.getByText("Loading your imports…")).toBeTruthy();
    expect(document.activeElement).toBe(attention);

    finish(Response.json(LIST));
    await pass();
    expect(screen.getByText(NAME)).toBeTruthy();
  });

  it("hides the selected starter immediately while the hidden list loads", async () => {
    const change = await open(`?person=${PERSON}`);
    const starter = () => screen.getByRole("combobox", { name: "Started by" });
    expect(starter().textContent).toContain("Ana Reyes");

    const { promise, resolve: finish } = Promise.withResolvers<Response>();
    reply = async () => await promise;
    change(<ImportsList hidden />);
    await pass();

    expect(screen.getByText("Loading your imports…")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Ana Reyes");
    expect(document.body.textContent).not.toContain(NAME);

    finish(
      Response.json({
        ...LIST,
        imports: [{ ...ROW, name: null, startedBy: "Name not available" }],
        filters: {
          ...LIST.filters,
          people: [{ value: PERSON, label: "Name not available" }],
        },
      }),
    );
    await pass();
    expect(starter().textContent).toContain("Name not available");
    expect(document.body.textContent).not.toContain("Ana Reyes");
  });

  it("keeps nothing on screen once access has ended", async () => {
    await open();

    const { reason, nextStep, status } = OUTCOMES.access_refused;
    reply = () =>
      Response.json(
        { error: reason, code: "access_refused", nextStep },
        { status },
      );

    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    await pass();

    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.queryByText(NAME)).toBeNull();
    expect(screen.queryByText("Ana Reyes")).toBeNull();
  });

  it("takes the rows away when the same list is refused on coming back", async () => {
    await open();
    expect(screen.getByText(NAME)).toBeTruthy();

    const { reason, nextStep, status } = OUTCOMES.access_refused;
    reply = () =>
      Response.json(
        { error: reason, code: "access_refused", nextStep },
        { status },
      );

    fireEvent(document, new Event("visibilitychange", { bubbles: true }));
    await pass();

    expect(asked).toHaveLength(2);
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.queryByText(NAME)).toBeNull();
  });

  it("keeps no earlier answer for a filter somebody comes back to", async () => {
    await open();
    const attention = screen.getByRole("button", { name: "Needs attention" });
    fireEvent.click(attention);
    await pass();
    expect(screen.getByText(NAME)).toBeTruthy();

    reply = async () => await Promise.withResolvers<Response>().promise;
    fireEvent.click(attention);
    await pass();

    expect(addresses.at(-1)).toBe("");
    expect(asked).toHaveLength(3);
    expect(screen.queryByText(NAME)).toBeNull();
  });

  it("shows a filter value it doesn't know as no filter", async () => {
    await open("?kind=bogus&status=bogus&person=bogus");

    for (const [name, every] of [
      ["Kind", "All kinds"],
      ["Status", "All statuses"],
      ["Started by", "Everyone"],
    ]) {
      expect(screen.getByRole("combobox", { name }).textContent).toContain(
        every,
      );
    }
  });

  it("brings nothing of an earlier answer back when somebody tries again after a refusal", async () => {
    await open();
    const { reason, nextStep, status } = OUTCOMES.access_refused;
    reply = () =>
      Response.json(
        { error: reason, code: "access_refused", nextStep },
        { status },
      );
    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    await pass();

    const { promise, resolve: finish } = Promise.withResolvers<Response>();
    reply = async () => await promise;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass();

    expect(screen.queryByRole("group", { name: "Filter imports" })).toBeNull();
    expect(document.activeElement?.textContent).toBe("Loading your imports…");

    finish(Response.json(LIST));
    await pass();
    expect(document.activeElement?.textContent).toBe("1 import");
    expect(screen.getByText(NAME)).toBeTruthy();

    reply = async () => await Promise.withResolvers<Response>().promise;
    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    await pass();
    expect(screen.getByRole("group", { name: "Filter imports" })).toBeTruthy();
  });

  it("offers to try again after a failure", async () => {
    reply = () => new Response("", { status: 500 });
    await open();
    await pass(8000);
    expect(screen.getByText("We couldn't load your imports.")).toBeTruthy();

    reply = () => Response.json(LIST);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass();

    expect(screen.getByText(NAME)).toBeTruthy();
  });

  it("says the number of imports once for each change, also when it stays the same", async () => {
    await open();
    await pass(2000);
    const before = spoken.filter((words) => words.includes("1 import"));
    expect(before).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    await pass(3000);

    expect(spoken.filter((words) => words.includes("1 import"))).toHaveLength(
      2,
    );
  });

  it("moves through the pages on the server", async () => {
    reply = ({ searchParams }) =>
      Response.json({
        ...LIST,
        total: 45,
        page: Number(searchParams.get("page") ?? 1),
        pageSize: Number(searchParams.get("size") ?? 20),
      });
    await open();
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    await pass();

    expect(addresses.at(-1)).toBe("?page=2");
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("45 imports");
  });

  it("goes back to page 1 when more rows are asked for", async () => {
    reply = ({ searchParams }) =>
      Response.json({
        ...LIST,
        total: 145,
        page: Number(searchParams.get("page") ?? 1),
        pageSize: Number(searchParams.get("size") ?? 20),
      });
    await open("?page=2");

    fireEvent.mouseDown(
      screen.getByRole("combobox", { name: "Rows per page" }),
    );
    await pass(500);
    const option = screen.getByRole("option", { name: "50" });
    fireEvent.mouseMove(option);
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    await pass();

    expect(addresses.at(-1)).toBe("?size=50");
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
  });
});

describe("New import, opened from the empty list", () => {
  beforeEach(() => {
    getQueryClient().setQueryDefaults(kindsKey, { retry: false });
    reply = () =>
      Response.json({
        kinds: [{ kind: "people_import", label: "People import" }],
      });
  });

  const refreshKinds = async () => {
    await act(() => getQueryClient().invalidateQueries({ queryKey: kindsKey }));
    await pass();
  };

  it("keeps a choice through a failed refresh, withdraws it on refusal and recovers only from a fresh list", async () => {
    await open("", <NewImport />);
    const option = screen.getByRole("radio", { name: "People import" });
    fireEvent.click(option);
    reply = () => new Response(null, { status: 500 });
    await refreshKinds();
    expect(screen.getByText(/may be out of date/)).toBeTruthy();
    expect(screen.getByRole("radio", { checked: true })).toBe(option);

    const { reason, nextStep, status } = OUTCOMES.access_refused;
    reply = () =>
      Response.json(
        { error: reason, code: "access_refused", nextStep },
        { status },
      );
    const before = asked.length;
    const retry = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    reply = () => new Response(null, { status: 500 });
    fireEvent.click(retry);
    await pass();
    expect(asked).toHaveLength(before + 1);
    expect(asked).not.toContain("/api/admin/data-tools/imports");
    const refusal = screen.getByText(reason, { exact: false });
    expect(refusal.closest('[role="alert"]')?.textContent).toContain(nextStep);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Start this import" }),
    ).toBeNull();

    reply = () => new Response(null, { status: 500 });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/may be out of date/)).toBeNull();

    reply = () =>
      Response.json({ kinds: [{ kind: "gift_file", label: "Gift file" }] });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass();
    expect(
      screen.getByRole("radio", { name: "Gift file", checked: false }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start this import" }));
    await pass();
    expect(asked).not.toContain("/api/admin/data-tools/imports");
    expect(screen.getByText("Choose what you want to import.")).toBeTruthy();
  });

  it("hands focus off when Try again unmounts on New import without stealing unrelated focus", async () => {
    reply = () => new Response(null, { status: 500 });
    await open("", <NewImport />);

    const tryAgain = screen.getByRole("button", { name: "Try again" });
    tryAgain.focus();
    expect(document.activeElement).toBe(tryAgain);

    reply = () =>
      Response.json({
        kinds: [{ kind: "people_import", label: "People import" }],
      });
    fireEvent.click(tryAgain);
    await pass();

    const radio = screen.getByRole("radio", { name: "People import" });
    expect(document.activeElement).toBe(radio);

    reply = () => new Response(null, { status: 500 });
    await refreshKinds();
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    expect(document.activeElement).toBe(retry);

    reply = () =>
      Response.json({
        kinds: [{ kind: "people_import", label: "People import" }],
      });
    fireEvent.click(retry);
    await pass();
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "People import" }),
    );

    reply = () => new Response(null, { status: 500 });
    await refreshKinds();

    const retryBeforeRefusal = screen.getByRole("button", {
      name: "Try again",
    });

    retryBeforeRefusal.focus();
    const { reason, nextStep, status } = OUTCOMES.access_refused;
    reply = () =>
      Response.json(
        { error: reason, code: "access_refused", nextStep },
        { status },
      );
    fireEvent.click(retryBeforeRefusal);
    await pass();

    const refusalAlert = screen
      .getByText(reason, { exact: false })
      .closest('[role="alert"]');

    expect(refusalAlert).toBeTruthy();
    expect(
      refusalAlert?.contains(document.activeElement) ||
        document.activeElement?.contains(refusalAlert ?? null),
    ).toBe(true);
    expect(document.activeElement).not.toBe(document.body);

    reply = () =>
      Response.json({
        kinds: [{ kind: "people_import", label: "People import" }],
      });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass();

    reply = () => new Response(null, { status: 500 });
    await refreshKinds();

    const startButton = screen.getByRole("button", {
      name: "Start this import",
    });

    startButton.focus();
    reply = () =>
      Response.json({
        kinds: [{ kind: "people_import", label: "People import" }],
      });
    await refreshKinds();
    expect(document.activeElement).toBe(startButton);
  });

  it("blocks an initial failure but keeps an empty answer when reopening offline", async () => {
    reply = () => new Response(null, { status: 500 });
    await open("", <NewImport />);
    expect(screen.getByText("We couldn't load this import.")).toBeTruthy();
    expect(screen.queryByText(/No kind of import/)).toBeNull();

    reply = () => Response.json({ kinds: [] });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass();
    expect(screen.getByText(/No kind of import/)).toBeTruthy();
    cleanup();
    await pass(61_000);
    reply = () => Promise.reject(new TypeError("Offline"));
    await open("", <NewImport />);
    expect(screen.getByText(/may be out of date/)).toBeTruthy();
    expect(screen.getByText(/No kind of import/)).toBeTruthy();
  });

  it("has the kind of the link already chosen", async () => {
    await open("?kind=people_import", <NewImport />);

    expect(
      screen
        .getByRole("radio", { name: "People import" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it.each(["", "?kind=gift_file"])(
    "chooses nothing for a kind that isn't offered (%s)",
    async (address) => {
      await open(address, <NewImport />);

      expect(
        screen
          .getByRole("radio", { name: "People import" })
          .getAttribute("aria-checked"),
      ).toBe("false");

      fireEvent.click(
        screen.getByRole("button", { name: "Start this import" }),
      );
      expect(screen.getByText("Choose what you want to import.")).toBeTruthy();
      expect(asked).toEqual(["/api/admin/data-tools/import-kinds"]);
    },
  );
});
