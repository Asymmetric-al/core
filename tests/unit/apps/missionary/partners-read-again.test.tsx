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
  const OUTDATED = "Couldn’t refresh your partners";

  const refused = (status: number) =>
    Response.json({ error: "Unavailable" }, { status });

  beforeEach(() => {
    const list = ["donors", "missionary", "missionary-1", "redacted"];
    getQueryClient().setQueryDefaults(list, { retry: false });
    onTestFinished(() =>
      getQueryClient().setQueryDefaults(list, { retry: undefined }),
    );
  });

  it.each([
    ["is refused with 401", () => refused(401)],
    ["is refused with 403", () => refused(403)],
    [
      "comes without the name",
      () => onePage([createPartner("other", "Olive Other", {})]),
    ],
  ])(
    "keeps a name after a 503, and takes it away, also from the open partner, once an answer %s",
    async (_what, last) => {
      const other = createPartner("other", "Olive Other", {});
      let answer = (): Answer => onePage([giver, other]);
      await openPartners(() => answer());
      press("Open giver");
      await screen.findByRole("link", { name: "Email" });

      answer = () => refused(503);
      later(STALE_AFTER);
      await comeBack();
      await screen.findByText(OUTDATED);
      expect(listed()).toBe("giver other");
      expect(
        screen.getByRole("link", { name: "Email" }).getAttribute("href"),
      ).toBe("mailto:giver@example.test");
      expect(document.body.textContent).toContain("Grace Giver");

      answer = last;
      press("Retry");
      await waitFor(() => expect(listed()?.split(" ")).not.toContain("giver"));
      await waitFor(() =>
        expect(document.body.textContent).not.toContain("Grace Giver"),
      );
      expect(document.body.innerHTML).not.toContain("giver@example.test");
      expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
      expect(screen.queryByText(OUTDATED)).toBeNull();
    },
  );

  it("keeps an open partner whom a changing list missed after a 503, and takes them away after a 403", async () => {
    let step: "calm" | "missed" | "unavailable" | "refused" = "calm";

    await openPartners(
      (offset) => {
        if (step === "missed" && offset === 50) {
          step = "unavailable";

          return pageOf(people.slice(1), "two", offset);
        }

        if (step === "unavailable") {
          return refused(503);
        }

        return step === "refused"
          ? refused(403)
          : pageOf(people, "one", offset);
      },
      { search: "partner=p50" },
    );

    await screen.findByLabelText("Activity note");

    step = "missed";
    later(STALE_AFTER);
    await comeBack();
    await screen.findByText(OUTDATED);
    expect(listed()?.split(" ")).not.toContain("p50");
    expect(document.body.textContent).toContain("Partner 50");

    step = "refused";
    press("Retry");
    await waitFor(() => expect(listed()).toBe(""));
    await waitFor(() =>
      expect(document.body.textContent).not.toContain("Partner 50"),
    );
    expect(document.body.innerHTML).not.toContain("p50@example.test");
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
