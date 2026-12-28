// @vitest-environment jsdom

import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { getQueryClient } from "@asym/database/providers";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";
import { serveWorkspace } from "./layout-shell";
import { createPartner } from "./partner-rows";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

configure({ asyncUtilTimeout: 10_000 });

const STALE_AFTER = 30_000;

const CHANGED =
  "Your list changed while it was loading, so some partners are missing here.";

type Page = {
  donors: Donor[];
  hasMore: boolean;
  nextOffset: number | null;
  listMark?: string | null;
};

const giver = createPartner("giver", "Grace Giver", {
  own_partner: false,
  can_edit: false,
  contact_wish: null,
  is_anonymous: false,
  updates_removed: false,
});

const shownLists: string[][] = [];

function Probe() {
  const { donors } = useDonorsPageViewFields();
  const ids = donors.all.map((row) => row.id);
  shownLists.push(ids);

  return (
    <>
      <output aria-label="Listed">{ids.toSorted().join(" ")}</output>
      <button type="button" onClick={() => donors.selectById("giver")}>
        Open giver
      </button>
      <button type="button" onClick={donors.clearSelection}>
        Close details
      </button>
      <button
        type="button"
        onClick={() => {
          donors.loadMore().catch(() => undefined);
        }}
      >
        More
      </button>
    </>
  );
}

function listed() {
  return screen.getByRole("status", { name: "Listed" }).textContent;
}

async function openPartners(answer: (offset: number) => Page | Promise<Page>) {
  const read = vi.fn(answer);
  onTestFinished(() => getQueryClient().clear());
  serveWorkspace("missionary-1", (path) => {
    if (path.startsWith("/api/missionary/recurring")) {
      return Response.json({ support: [], truncated: false });
    }

    const offset = /^\/api\/missionary\/donors\?limit=50&offset=(\d+)$/.exec(
      path,
    )?.[1];

    return offset === undefined
      ? undefined
      : Promise.resolve(read(Number(offset))).then((page) =>
          Response.json(page),
        );
  });

  render(
    <QueryProvider>
      <DonorsPageViewProvider>
        <Probe />
        <DonorsPageRoster />
        <DonorsPageDetail />
      </DonorsPageViewProvider>
    </QueryProvider>,
  );

  await waitFor(() => expect(listed()).not.toBe(""));

  return read;
}

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const onePage = (donors: Donor[]): Page => ({
  donors,
  hasMore: false,
  nextOffset: null,
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function comeBack() {
  await act(async () => {
    globalThis.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  shownLists.length = 0;
  vi.useFakeTimers({
    now: new Date("2026-12-28T12:00:00Z"),
    toFake: ["Date"],
  });
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Partners reads its list again", () => {
  it("on coming back to the tab, shows that a giver no longer wants to be contacted", async () => {
    let row = giver;
    const read = await openPartners(() => onePage([row]));
    press("Open giver");
    await screen.findByRole("link", { name: "Email" });

    row = { ...giver, contact_wish: "no_contact" };
    later(STALE_AFTER - 1);
    await comeBack();
    expect(read).toHaveBeenCalledOnce();

    later(1);
    await comeBack();
    await screen.findByText("Asked not to be contacted");
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Call" })).toBeNull();
  });

  it.each([
    ["a giver who is on nobody's list", []],
    [
      "an assigned partner",
      [
        {
          ...giver,
          name: "Anonymous partner",
          email: "",
          phone: "",
          own_partner: true,
          is_anonymous: true,
        },
      ],
    ],
  ])(
    "on coming back to the tab, takes the name of %s away once their gift is anonymous",
    async (_who, after) => {
      let rows = [giver, createPartner("other", "Olive Other", {})];
      await openPartners(() => onePage(rows));
      press("Open giver");
      await screen.findByText("Grace Giver");

      rows = [...after, createPartner("other", "Olive Other", {})];
      later(STALE_AFTER);
      await comeBack();
      await waitFor(() => expect(screen.queryByText("Grace Giver")).toBeNull());
      expect(document.body.textContent).not.toContain("giver@example.test");
      expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
    },
  );

  it("on opening a partner's details, but not while the list is fresh", async () => {
    let row = giver;
    const read = await openPartners(() => onePage([row]));
    press("Open giver");
    await screen.findByRole("link", { name: "Email" });
    press("Close details");
    expect(read).toHaveBeenCalledOnce();

    row = { ...giver, contact_wish: "no_contact" };
    later(STALE_AFTER);
    press("Open giver");
    await screen.findByText("Asked not to be contacted");
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
  });
});

describe("Partners reads its list from the start when it changed between two pages", () => {
  const people = Array.from({ length: 100 }, (_, index) =>
    createPartner(`p${index}`, `Partner ${index}`, {}),
  );

  const pageOf = (list: Donor[], listMark: string, offset: number): Page => ({
    donors: list.slice(offset, offset + 50),
    hasMore: list.length > offset + 50,
    nextOffset: list.length > offset + 50 ? offset + 50 : null,
    listMark,
  });

  const everybody = people
    .map((row) => row.id)
    .toSorted()
    .join(" ");

  function expectNobodyTwice() {
    for (const ids of shownLists) {
      expect(new Set(ids).size).toBe(ids.length);
    }
  }

  it("so a giver who moved to the first page is there, and nobody is there twice", async () => {
    let list = people;
    let mark = "before";
    const read = await openPartners((offset) => pageOf(list, mark, offset));

    const moved = people.slice(99);
    list = [...moved, ...people.slice(0, 99)];
    mark = "after";
    press("More");

    await waitFor(() => expect(listed()).toBe(everybody));
    expect(read.mock.calls).toEqual([[0], [50], [0], [50]]);
    expectNobodyTwice();
  });

  it("also when it changes while the pages are being read again", async () => {
    let list = people;
    let mark = "one";
    let reads = 0;

    const read = await openPartners((offset) => {
      reads += 1;

      if (reads === 4) {
        list = [...people.slice(99), ...people.slice(0, 99)];
        mark = "two";
      }

      return pageOf(list, mark, offset);
    });

    press("More");
    await waitFor(() => expect(listed()).toBe(everybody));
    expect(read).toHaveBeenCalledTimes(2);

    later(STALE_AFTER);
    await comeBack();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(6));
    await waitFor(() => expect(listed()).toBe(everybody));
    expectNobodyTwice();
  });

  it("also when it ends on the same two marks twice, so a new giver is there with everybody else", async () => {
    const before = people.slice(0, 99);
    const after = [...people.slice(99), ...before];
    let reads = 0;

    const read = await openPartners((offset) => {
      reads += 1;

      return reads === 1 || reads === 3
        ? pageOf(before, "before", offset)
        : pageOf(after, "after", offset);
    });

    press("More");
    await waitFor(() => expect(listed()).toBe(everybody));
    expect(read.mock.calls).toEqual([[0], [50], [0], [50], [0], [50]]);
    expectNobodyTwice();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("and stops after two tries while it keeps changing, says so, and reads it again when asked", async () => {
    let changing = true;
    let answering = Promise.resolve(null);
    let reads = 0;

    const read = await openPartners(async (offset) => {
      reads += 1;
      await answering;

      return pageOf(people, changing ? `mark ${reads}` : "calm", offset);
    });

    press("Load more partners");
    await screen.findByText(CHANGED);
    await act(async () => {});
    expect(read.mock.calls).toEqual([[0], [50], [0], [50], [0], [50]]);
    expect(listed()).toBe(
      people
        .slice(0, 50)
        .map((row) => row.id)
        .toSorted()
        .join(" "),
    );
    expect(
      screen.queryByRole("button", { name: "Load more partners" }),
    ).toBeNull();

    later(STALE_AFTER);
    await comeBack();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(12));
    await screen.findByText(CHANGED);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(12);

    changing = false;
    const network = Promise.withResolvers<null>();
    answering = network.promise;
    const again = screen.getByRole("button", { name: "Load the list again" });
    again.focus();
    fireEvent.click(again);
    await screen.findByRole("button", { name: /Loading partners/ });
    network.resolve(null);
    await waitFor(() => expect(listed()).toBe(everybody));
    expect(read).toHaveBeenCalledTimes(14);
    expect(screen.queryByText(CHANGED)).toBeNull();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expectNobodyTwice();
  });

  it("and not while the list stays the same", async () => {
    const read = await openPartners((offset) => pageOf(people, "same", offset));
    press("More");
    await waitFor(() => expect(listed()).toBe(everybody));
    await act(async () => {});
    expect(read.mock.calls).toEqual([[0], [50]]);
  });
});
