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
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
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
import { OpenPartnerFromLink } from "../../../../apps/missionary/app/donors/open-partner-from-link";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { DonorsPageActivityDialogs } from "../../../../apps/missionary/app/donors/donors-page-dialogs";
import { onlineManager } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";
import { serveWorkspace } from "./layout-shell";
import { createPartner } from "./partner-rows";
import { answerTaskRead } from "./task-server";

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

type Answer = Page | Response;

const giver = createPartner("giver", "Grace Giver", {
  own_partner: false,
  can_edit: false,
  contact_wish: null,
  is_anonymous: false,
  updates_removed: false,
});

const shownLists: Donor[][] = [];

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "partners",
};

function Probe() {
  const { donors } = useDonorsPageViewFields();
  const ids = donors.all.map((row) => row.id);
  shownLists.push(donors.all);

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

async function openPartners(
  answer: (offset: number) => Answer | Promise<Answer>,
  {
    search = "",
    saveNote,
  }: { search?: string; saveNote?: (key: string | null) => Response } = {},
) {
  const read = vi.fn(answer);
  onTestFinished(() => getQueryClient().clear());
  serveWorkspace("missionary-1", (path, init) => {
    if (path.startsWith("/api/missionary/recurring")) {
      return Response.json({ support: [], truncated: false });
    }

    if (path.startsWith("/api/missionary/tasks")) {
      return answerTaskRead(path, init.method, []);
    }

    if (path.includes("view=task-picker")) {
      return Response.json(onePage([]));
    }

    if (saveNote && init.method === "POST" && path.endsWith("/activities")) {
      return saveNote(new Headers(init.headers).get("idempotency-key"));
    }

    const offset = /^\/api\/missionary\/donors\?limit=50&offset=(\d+)$/.exec(
      path,
    )?.[1];

    return offset === undefined
      ? undefined
      : Promise.resolve(read(Number(offset))).then((page) =>
          page instanceof Response ? page : Response.json(page),
        );
  });

  render(
    <AppRouterContext value={router}>
      <PathnameContext value="/donors">
        <SearchParamsContext value={new URLSearchParams(search)}>
          <QueryProvider>
            <DonorsPageViewProvider>
              <Probe />
              <DonorsPageRoster />
              <DonorsPageDetail />
              <DonorsPageActivityDialogs />
              <OpenPartnerFromLink />
            </DonorsPageViewProvider>
          </QueryProvider>
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>,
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

const partners = (length: number) =>
  Array.from({ length }, (_, index) =>
    createPartner(`p${index}`, `Partner ${index}`, {}),
  );

const people = partners(100);

const pageOf = (list: Donor[], listMark: string, offset: number): Page => ({
  donors: list.slice(offset, offset + 50),
  hasMore: list.length > offset + 50,
  nextOffset: list.length > offset + 50 ? offset + 50 : null,
  listMark,
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function comeBack() {
  await act(async () => {
    globalThis.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  shownLists.length = 0;
  router.replace.mockClear();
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

describe("Partners when reading its list again fails", () => {
  const NOT_READ = "Couldn’t load partners";
  const NAME = "Partner 0";
  const EMAIL = "p0@example.test";
  const SEARCHED = "0@example";

  const refused = (status: number) =>
    Response.json({ error: "Unavailable" }, { status });

  const loseConnection = () => {
    onlineManager.setOnline(false);

    return refused(503);
  };

  const search = () =>
    screen.getByLabelText<HTMLInputElement>("Search partners");

  const typeInto = (field: HTMLElement, value: string) =>
    fireEvent.change(field, { target: { value } });

  function expectNobodyShown() {
    expect(listed()).toBe("");
    expect(document.body.textContent).not.toContain(NAME);
    expect(document.body.innerHTML).not.toContain(EMAIL);
    expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Post" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Load more/ })).toBeNull();
  }

  async function readAgain() {
    later(STALE_AFTER);
    await comeBack();
  }

  beforeEach(() => {
    const list = ["donors", "missionary", "missionary-1", "redacted"];
    getQueryClient().setQueryDefaults(list, { retryDelay: 0 });
    onTestFinished(() => {
      getQueryClient().setQueryDefaults(list, { retryDelay: undefined });
      onlineManager.setOnline(true);
    });
  });

  it.each([
    ["answers 503 four times", 5, () => refused(503)],
    ["loses the connection", 2, loseConnection],
  ])(
    "shows nobody once page one hid a name and page two %s, and brings the place back with the next good list",
    async (_what, calls, fail) => {
      let list = people;
      let second: (() => Answer | Promise<Answer>) | null = null;

      const read = await openPartners(
        (offset) =>
          offset === 50 && second ? second() : pageOf(list, "same", offset),
        { search: "partner=p0" },
      );

      press("More");
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      await screen.findByRole("link", { name: "Email" });
      typeInto(search(), SEARCHED);
      typeInto(screen.getByLabelText("Activity note"), "Called");
      read.mockClear();

      list = people.map((row) =>
        row.id === "p0" ? { ...row, is_anonymous: true, email: "" } : row,
      );
      second = fail;
      await readAgain();
      await screen.findByText(NOT_READ);
      expect(read).toHaveBeenCalledTimes(calls);
      expectNobodyShown();
      expect(search().value).toBe(SEARCHED);

      second = null;
      const again = screen.getByRole("button", { name: "Try again" });
      again.focus();
      act(() => onlineManager.setOnline(true));
      fireEvent.click(again);
      await waitFor(() => expect(shownLists.at(-1)).toHaveLength(100));
      expect(screen.queryByText(NOT_READ)).toBeNull();
      expect(search().value).toBe(SEARCHED);
      await waitFor(() =>
        expect(document.body.textContent).toContain("Anonymous partner"),
      );
      expect(document.body.textContent).not.toContain(NAME);
      expect(document.body.innerHTML).not.toContain(`mailto:${EMAIL}`);
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: /All partners/ }),
      );
    },
  );

  it("keeps the page as it is while the automatic retries still run", async () => {
    const last = Promise.withResolvers<Answer>();
    let reads = 0;
    await openPartners(() => {
      reads += 1;

      if (reads === 1) {
        return onePage([giver]);
      }

      return reads === 5 ? last.promise : refused(503);
    });
    press("Open giver");
    await screen.findByRole("link", { name: "Email" });

    await readAgain();
    await waitFor(() => expect(reads).toBe(5));
    expect(listed()).toBe("giver");
    expect(screen.getByRole("link", { name: "Email" })).toBeDefined();
    expect(screen.queryByText(NOT_READ)).toBeNull();

    last.resolve(refused(503));
    await screen.findByText(NOT_READ);
    expect(listed()).toBe("");
    expect(document.body.textContent).not.toContain("Grace Giver");
  });

  it.each([
    ["is refused with 401", () => refused(401)],
    ["is refused with 403", () => refused(403)],
    [
      "comes without the name",
      () => onePage([createPartner("other", "Olive Other", {})]),
    ],
  ])(
    "shows no name after a 503, and drops the note once an answer %s",
    async (_what, last) => {
      const all = [giver, createPartner("other", "Olive Other", {})];
      const assigned = [{ ...giver, own_partner: true }, ...all.slice(1)];
      let answer = (): Answer => onePage(assigned);
      await openPartners(() => answer());
      press("Open giver");
      typeInto(await screen.findByLabelText("Activity note"), "Called");

      answer = () => refused(503);
      await readAgain();
      await screen.findByText(NOT_READ);
      expect(listed()).toBe("");
      expect(document.body.textContent).not.toContain("Grace Giver");
      expect(document.body.innerHTML).not.toContain("giver@example.test");

      answer = last;
      press("Try again");
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      expect(document.body.textContent).not.toContain("Grace Giver");

      answer = () => onePage(assigned);
      await readAgain();

      const note =
        await screen.findByLabelText<HTMLTextAreaElement>("Activity note");

      expect(note.value).toBe("");
    },
  );

  it("keeps a partner whom a changing list missed out of sight after a 503, and their note until a good list", async () => {
    let step: "calm" | "missed" | "unavailable" = "calm";

    await openPartners(
      (offset) => {
        if (step === "missed" && offset === 50) {
          step = "unavailable";

          return pageOf(people.slice(1), "two", offset);
        }

        return step === "unavailable"
          ? refused(503)
          : pageOf(people, "one", offset);
      },
      { search: "partner=p50" },
    );

    typeInto(await screen.findByLabelText("Activity note"), "Called");

    step = "missed";
    await readAgain();
    await screen.findByText(NOT_READ);
    expect(listed()).toBe("");
    expect(document.body.textContent).not.toContain("Partner 50");

    step = "calm";
    press("Try again");
    await waitFor(() => expect(shownLists.at(-1)).toHaveLength(100));
    expect(document.body.textContent).toContain("Partner 50");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("Activity note").value,
    ).toBe("Called");
  });

  it("keeps what was typed for the open partner, with its tab, through a failure and a good retry", async () => {
    const row = { ...giver, own_partner: true, can_edit: true };
    let failing = false;
    await openPartners(() => (failing ? refused(503) : onePage([row])));
    press("Open giver");
    typeInto(await screen.findByLabelText("Activity note"), "Called");

    fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
    const addTask = await screen.findByRole("button", { name: "Add task" });
    await waitFor(() =>
      expect(addTask.getAttribute("aria-disabled")).not.toBe("true"),
    );
    fireEvent.click(addTask);
    typeInto(await screen.findByLabelText(/^Title/), "Send a card");

    failing = true;
    await readAgain();
    await screen.findByText(NOT_READ);
    expect(document.body.textContent).not.toContain("Grace Giver");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("tab", { name: "Tasks" })).toBeNull();

    failing = false;
    press("Try again");
    await screen.findByRole("dialog");
    expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe(
      "Send a card",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("tab", { name: "Tasks" }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));

    const note =
      await screen.findByLabelText<HTMLTextAreaElement>("Activity note");

    expect(note.value).toBe("Called");
  });

  it("keeps the changes typed under Edit partner through a failure and a good retry", async () => {
    const row = { ...giver, own_partner: true, can_edit: true };
    let failing = false;
    await openPartners(() => (failing ? refused(503) : onePage([row])));
    press("Open giver");
    fireEvent.click(
      await screen.findByRole("button", { name: "Partner actions" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Edit partner" }),
    );
    typeInto(
      await screen.findByLabelText("Display Location (e.g. Denver, CO)"),
      "Denver, CO",
    );

    failing = true;
    await readAgain();
    await screen.findByText(NOT_READ);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain("Grace Giver");

    failing = false;
    press("Try again");
    await screen.findByRole("dialog");
    expect(
      screen.getByLabelText<HTMLInputElement>(
        "Display Location (e.g. Denver, CO)",
      ).value,
    ).toBe("Denver, CO");
  });

  it("keeps the pages that were read when the next one fails, until a refresh fails too", async () => {
    let refreshing: Promise<Answer> | null = null;

    const read = await openPartners((offset) => {
      if (offset === 50) {
        return refused(503);
      }

      return refreshing ?? pageOf(people, "same", offset);
    });

    const shown = listed();
    press("More");
    await screen.findByText("Couldn’t load more partners");
    expect(listed()).toBe(shown);
    expect(read).toHaveBeenCalledTimes(5);

    const refresh = Promise.withResolvers<Answer>();
    refreshing = refresh.promise;
    await readAgain();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(6));
    expect(listed()).toBe(shown);
    expect(screen.queryByText(NOT_READ)).toBeNull();

    refreshing = Promise.resolve(refused(503));
    refresh.resolve(refused(503));
    await screen.findByText(NOT_READ);
    expect(listed()).toBe("");
    expect(document.body.textContent).not.toContain(NAME);
  });

  it("shows nobody from a lost connection until a read succeeds, also when another read takes its place", async () => {
    const pending: PromiseWithResolvers<Answer>[] = [];
    let loaded = false;

    const read = await openPartners(() => {
      if (!loaded) {
        loaded = true;

        return onePage([giver]);
      }

      const answer = Promise.withResolvers<Answer>();
      pending.push(answer);

      return answer.promise;
    });

    act(() => onlineManager.setOnline(false));
    await readAgain();
    await screen.findByText(NOT_READ);
    expect(listed()).toBe("");
    expect(read).toHaveBeenCalledOnce();

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(listed()).toBe("");
    await act(async () => {
      getQueryClient()
        .invalidateQueries({ queryKey: ["donors"] })
        .catch(() => undefined);
    });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(listed()).toBe("");
    expect(document.body.textContent).not.toContain("Grace Giver");

    await act(async () => pending[1]?.resolve(onePage([giver])));
    await waitFor(() => expect(listed()).toBe("giver"));
    expect(screen.queryByText(NOT_READ)).toBeNull();
  });

  describe("and then a changing list misses the open partner", () => {
    const row = createPartner("p50", "Partner 50", {
      own_partner: true,
      can_edit: true,
    });

    const calmList = people.map((person) =>
      person.id === row.id ? row : person,
    );

    const withoutThem = calmList.filter((person) => person.id !== row.id);

    const calm = (offset: number) => pageOf(calmList, "calm", offset);

    const note = () =>
      screen.queryByLabelText<HTMLTextAreaElement>("Activity note")?.value;

    function expectHeld() {
      expect(shownLists.at(-1)).toHaveLength(50);
      expect(document.body.textContent).not.toContain("Partner 50");
      expect(document.body.innerHTML).not.toContain("p50@example.test");
      expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Call" })).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(note()).toBeUndefined();
      expect(screen.getByText("Choose a partner")).toBeDefined();
    }

    async function openThem() {
      const restart = Promise.withResolvers<null>();
      let answer: (offset: number) => Answer | Promise<Answer> = calm;
      let missed = false;
      let reads = 0;

      await openPartners((offset) => answer(offset), {
        search: "partner=p50",
        saveNote: () =>
          Response.json(
            { error: "Not set up", code: "WORKER_RECORD_NOT_SET_UP" },
            { status: 409 },
          ),
      });

      typeInto(await screen.findByLabelText("Activity note"), "Called");

      const missThem = async (offset: number) => {
        if (missed) {
          await restart.promise;
        }

        reads += 1;
        missed ||= offset === 50;

        return offset === 0
          ? pageOf(calmList, `one ${reads}`, offset)
          : pageOf(calmList.slice(1), `two ${reads}`, offset);
      };

      return {
        missThem,
        answerWith(next: typeof answer) {
          answer = next;
        },
        async untilMissed() {
          await waitFor(() => expect(missed).toBe(true));
          await waitFor(() => expect(shownLists.at(-1)).toHaveLength(50));
          await act(async () => {});
        },
        async untilStopped() {
          restart.resolve(null);
          await screen.findByText(CHANGED);
          await act(async () => {});
        },
      };
    }

    async function failThenMiss(
      roster: Awaited<ReturnType<typeof openThem>>,
      fail: () => Answer,
    ) {
      roster.answerWith((offset) => (offset === 50 ? fail() : calm(offset)));
      await readAgain();
      await screen.findByText(NOT_READ);
      roster.answerWith(roster.missThem);
      act(() => onlineManager.setOnline(true));

      const again = screen.queryByRole("button", { name: "Try again" });

      if (again) {
        fireEvent.click(again);
      }
    }

    it.each([
      ["four 503s", "the list is read again", () => refused(503)],
      ["a lost connection", "the list is read again", loseConnection],
      ["four 503s", "the list has stopped", () => refused(503)],
      ["a lost connection", "the list has stopped", loseConnection],
    ])(
      "keeps them out of sight after %s while %s",
      async (_what, moment, fail) => {
        const roster = await openThem();
        await failThenMiss(roster, fail);
        await roster.untilMissed();

        const stopped = moment === "the list has stopped";

        if (stopped) {
          await roster.untilStopped();
        }

        expect(
          screen.queryAllByRole("button", { name: "Load the list again" }),
        ).toHaveLength(stopped ? 1 : 0);

        expectHeld();
      },
    );

    it.each([
      ["a settled list", calm],
      [
        "a list that still changes",
        (offset: number) => pageOf(calmList, `part ${offset}`, offset),
      ],
    ])(
      "brings them back with the note and the edits once %s holds them",
      async (_what, holdsThem) => {
        const roster = await openThem();
        fireEvent.click(
          screen.getByRole("button", { name: "Partner actions" }),
        );
        fireEvent.click(
          await screen.findByRole("menuitem", { name: "Edit partner" }),
        );
        typeInto(
          await screen.findByLabelText("Display Location (e.g. Denver, CO)"),
          "Denver, CO",
        );

        await failThenMiss(roster, () => refused(503));
        await roster.untilMissed();
        await roster.untilStopped();
        expectHeld();

        roster.answerWith(holdsThem);
        press("Load the list again");
        await screen.findByRole("dialog");
        expect(
          screen.getByLabelText<HTMLInputElement>(
            "Display Location (e.g. Denver, CO)",
          ).value,
        ).toBe("Denver, CO");
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(note()).toBe("Called");
        expect(document.body.textContent).toContain("Partner 50");
      },
    );

    it.each([
      [
        "a settled list does not hold them",
        (offset: number) => pageOf(withoutThem, "gone", offset),
      ],
      ["a read is refused", () => refused(403)],
    ])("drops the note once %s", async (_what, last) => {
      const roster = await openThem();
      await failThenMiss(roster, () => refused(503));
      await roster.untilMissed();
      await roster.untilStopped();
      expectHeld();

      roster.answerWith(last);
      press("Load the list again");
      await waitFor(() => expect(screen.queryByText(CHANGED)).toBeNull());
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      expect(document.body.textContent).not.toContain("Partner 50");

      roster.answerWith(calm);
      await readAgain();
      await waitFor(() => expect(listed()).toContain("p49"));
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));

      if (!listed()?.includes("p50")) {
        press("Load more partners");
      }

      await waitFor(() => expect(note()).toBe(""));
    });

    it("keeps them out of sight when the read failed while a refused list came back", async () => {
      const roster = await openThem();
      const reads: number[] = [];
      roster.answerWith((offset) => {
        reads.push(offset);

        return offset === 50 ? refused(503) : calm(offset);
      });
      press("Post");
      await waitFor(() => expect(reads).toEqual([0]));
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
      await readAgain();
      await waitFor(() => expect(reads).toEqual([0, 0, 50, 50, 50, 50]));
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));

      const firstPage = vi.fn(() => refused(503));
      roster.answerWith(firstPage);
      await readAgain();
      await waitFor(() => expect(firstPage).toHaveBeenCalledTimes(4));
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));

      roster.answerWith(roster.missThem);
      await readAgain();
      await roster.untilMissed();
      expectHeld();

      await roster.untilStopped();
      expectHeld();
    });

    it("keeps them open, as before, when no read failed first", async () => {
      const roster = await openThem();
      roster.answerWith(roster.missThem);
      await readAgain();
      await roster.untilMissed();
      expect(note()).toBe("Called");

      await roster.untilStopped();
      expect(note()).toBe("Called");
      expect(document.body.textContent).toContain("Partner 50");
      expect(screen.getByRole("link", { name: "Email" })).toBeDefined();
    });
  });
});

describe("Partners reads its list from the start when it changed between two pages", () => {
  const everybody = people
    .map((row) => row.id)
    .toSorted()
    .join(" ");

  function expectNobodyTwice() {
    for (const rows of shownLists) {
      const ids = rows.map((row) => row.id);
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

    const again = screen.getByRole("button", {
      name: "Load the list again",
      description: CHANGED,
    });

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

  it("and never shows people of two versions together, nor opens a link to one who is left out, while it is read again", async () => {
    const version = (name: string) =>
      people.map((row) => ({ ...row, location: name }));

    const restart = Promise.withResolvers<null>();
    let reads = 0;

    const read = await openPartners(
      async (offset) => {
        reads += 1;

        if (reads > 2) {
          await restart.promise;
        }

        const name = reads === 1 ? "before" : "after";

        return pageOf(version(name), name, offset);
      },
      { search: "partner=p60" },
    );

    const expectOneVersion = () => {
      for (const rows of shownLists) {
        expect(new Set(rows.map((row) => row.location)).size).toBeLessThan(2);
      }
    };

    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    await act(async () => {});
    expect(shownLists.at(-1)).toHaveLength(50);
    expectOneVersion();
    expect(router.replace).not.toHaveBeenCalled();

    restart.resolve(null);
    await waitFor(() => expect(listed()).toBe(everybody));
    await waitFor(() => expect(router.replace).toHaveBeenCalledOnce());
    await screen.findByLabelText("Activity note");
    expectOneVersion();
  });

  it.each([
    [
      "the list is loaded again",
      async () => {
        press("Load the list again");
      },
    ],
    [
      "the person comes back to the tab",
      async () => {
        later(STALE_AFTER);
        await comeBack();
      },
    ],
  ])(
    "and a link to somebody on a later page asks for nothing once it stopped, until %s",
    async (_when, goOn) => {
      const many = partners(200);
      let calm = false;
      let round = -1;

      const read = await openPartners(
        (offset) => {
          round += offset === 0 ? 1 : 0;

          if (calm || round > 12) {
            return pageOf(many, "calm", offset);
          }

          const sameUpTo = round === 0 || round % 6 === 5 ? 100 : 50;

          return pageOf(
            many,
            `${offset < sameUpTo ? "early" : "late"} ${round}`,
            offset,
          );
        },
        { search: "partner=p180" },
      );

      await screen.findByText(CHANGED);
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 300);
        });
      });
      expect(read).toHaveBeenCalledTimes(9);
      expect(screen.getByText(CHANGED)).toBeDefined();
      expect(router.replace).not.toHaveBeenCalled();

      calm = true;
      await goOn();
      await screen.findByLabelText("Activity note");
      expect(router.replace).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledTimes(13);
    },
  );
});

describe("An open partner on the second page of Partners", () => {
  const note = () =>
    screen.queryByLabelText<HTMLTextAreaElement>("Activity note")?.value;

  const write = (value: string) =>
    fireEvent.change(screen.getByLabelText("Activity note"), {
      target: { value },
    });

  async function readAgain() {
    later(STALE_AFTER);
    await comeBack();
  }

  it("keeps the note and its key while the list keeps changing, when it stops, and once it is calm", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    const keys: (string | null)[] = [];
    let changing = false;
    let reads = 0;

    const read = await openPartners(
      (offset) => {
        reads += 1;

        return pageOf(people, changing ? `mark ${reads}` : "calm", offset);
      },
      {
        search: "partner=p60",
        saveNote: (key) => {
          keys.push(key);

          return Response.json({ error: "Unavailable" }, { status: 503 });
        },
      },
    );

    const post = async () => {
      const sent = keys.length;
      const before = read.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: /Post/ }));
      await waitFor(() => expect(keys).toHaveLength(sent + 1));
      await waitFor(() =>
        expect(read.mock.calls.length).toBeGreaterThan(before),
      );
      await act(async () => {});
    };

    await screen.findByLabelText("Activity note");
    write("Called");
    await post();

    changing = true;
    await readAgain();
    await screen.findByText(CHANGED);
    expect(note()).toBe("Called");

    await post();
    await screen.findByText(CHANGED);
    expect(note()).toBe("Called");

    changing = false;
    press("Load the list again");
    await waitFor(() => expect(screen.queryByText(CHANGED)).toBeNull());
    expect(shownLists.at(-1)).toHaveLength(100);
    expect(note()).toBe("Called");

    await post();
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys).toEqual([keys[0], keys[0], keys[0]]);
  });

  it("stays while a read misses them, and is gone with the note once a settled list does not hold them", async () => {
    let list = people;
    let mark = "one";
    let restart = Promise.resolve(null);
    let shifting = false;
    let release: (value: null) => void = () => undefined;

    const read = await openPartners(
      async (offset) => {
        if (shifting && offset === 50) {
          shifting = false;
          list = people.slice(1);
          mark = "two";
          const held = Promise.withResolvers<null>();
          release = held.resolve;
          restart = held.promise;

          return pageOf(list, mark, offset);
        }

        await restart;

        return pageOf(list, mark, offset);
      },
      { search: "partner=p50" },
    );

    await screen.findByLabelText("Activity note");
    write("Called");

    shifting = true;
    await readAgain();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(5));
    await act(async () => {});
    expect(note()).toBe("Called");

    release(null);
    await waitFor(() => expect(shownLists.at(-1)).toHaveLength(99));
    expect(note()).toBe("Called");

    list = people.filter((row) => row.id !== "p50");
    mark = "three";
    await readAgain();
    await waitFor(() => expect(note()).toBeUndefined());

    list = people;
    mark = "four";
    await readAgain();
    await waitFor(() => expect(note()).toBe(""));
  });

  it("follows the newest answer about them, also from a page the list leaves out", async () => {
    let list = people;
    let mark = "one";
    let restart = Promise.resolve(null);
    const held = Promise.withResolvers<null>();
    let changing = false;

    const read = await openPartners(
      async (offset) => {
        if (changing && offset === 50) {
          changing = false;
          list = people.map((row) =>
            row.id === "p60" ? { ...row, is_anonymous: true } : row,
          );
          mark = "two";
          restart = held.promise;

          return pageOf(list, mark, offset);
        }

        await restart;

        return pageOf(list, mark, offset);
      },
      { search: "partner=p60" },
    );

    await screen.findByLabelText("Activity note");
    expect(document.body.textContent).toContain("Partner 60");

    changing = true;
    await readAgain();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(5));
    await act(async () => {});
    expect(document.body.textContent).not.toContain("Partner 60");
    expect(document.body.textContent).toContain("Anonymous partner");
    held.resolve(null);
  });

  const becameAnonymous = {
    change: { is_anonymous: true },
    shown: "Anonymous partner",
    gone: "Partner 49",
  };

  const wantsNoContact = {
    change: { contact_wish: "no_contact" as const },
    shown: "Asked not to be contacted",
    gone: "mailto:p49@example.test",
  };

  it.each([
    ["became anonymous", "the restart is held", becameAnonymous, 3],
    ["became anonymous", "the list has stopped", becameAnonymous, 6],
    ["wants no contact", "the restart is held", wantsNoContact, 3],
    ["wants no contact", "the list has stopped", wantsNoContact, 6],
  ])(
    "believes the newest answer when they come twice and the later one %s, while %s",
    async (_what, _moment, { change, shown, gone }, calls) => {
      const held = Promise.withResolvers<null>();

      const after = [
        createPartner("new", "New Partner", {}),
        ...people.map((row) =>
          row.id === "p49" ? { ...row, ...change } : row,
        ),
      ];

      let calm = false;
      let reads = 0;

      const read = await openPartners(
        async (offset) => {
          reads += 1;
          const older = !calm && reads % 2 === 1;

          if (calls === 3 && reads > 2) {
            await held.promise;
          }

          return older
            ? pageOf(people, "older", offset)
            : pageOf(after, "newer", offset);
        },
        { search: "partner=p49" },
      );

      await screen.findByRole("link", { name: "Email" });
      expect(screen.getByRole("link", { name: "Call" })).toBeDefined();
      expect(document.body.innerHTML).toContain(gone);

      press("More");
      await waitFor(() => expect(read).toHaveBeenCalledTimes(calls));

      const stopped = calls === 6;

      if (stopped) {
        await screen.findByText(CHANGED);
      }

      await act(async () => {});

      const expectNewest = () => {
        expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
        expect(screen.queryByRole("link", { name: "Call" })).toBeNull();
        expect(document.body.innerHTML).not.toContain(gone);
        expect(document.body.textContent).toContain(shown);
      };

      expectNewest();
      expect(shownLists.at(-1)).toHaveLength(49);
      expect(listed()?.split(" ")).not.toContain("p49");

      calm = true;
      held.resolve(null);

      if (stopped) {
        press("Load the list again");
      }

      await waitFor(() => expect(shownLists.at(-1)).toHaveLength(100));
      expectNewest();
      expect(listed()?.split(" ")).toContain("p49");
    },
  );
});
