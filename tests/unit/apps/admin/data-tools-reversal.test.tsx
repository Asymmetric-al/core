// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PAGE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type {
  ReversalAnswer,
  ReversalItem,
} from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import {
  CLOSED_CODES,
  closedWords,
  REVERSAL_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/reversal-words";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  button,
  importWith,
  openReview,
  pass,
  press,
  readAgain,
  refuse,
  reviewServer,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";
import {
  comeBack,
  countsOf,
  EXPIRES,
  finished,
  itemOf,
  itemsPage,
  mountPage,
  offering,
  onPhone,
  part,
  prepared,
  preparing,
  region,
  REVERSAL,
  shownText,
  summary,
  UNTIL,
} from "./reversal-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const remembered = () =>
  JSON.stringify(
    getQueryClient()
      .getQueryCache()
      .getAll()
      .map(({ state }) => state.data),
  );

const choose = async (label: string, option: string) => {
  const trigger = screen.getByRole("combobox", { name: label });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await pass(500);
  const wanted = screen.getByRole("option", { name: option });
  fireEvent.pointerDown(wanted, { pointerType: "mouse" });
  fireEvent.mouseMove(wanted);
  fireEvent.click(wanted);
  await pass(500);
};

let server: ReviewServer;

const shows = (reversal: ReversalAnswer) => {
  server.on("GET reversal", () => answer(reversal));
};

beforeEach(() => {
  vi.useFakeTimers();
  onPhone(false);
  server = reviewServer();
  server.shows(finished());
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  server.observer.disconnect();
  getQueryClient().clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("#2589 the page of an Import reversal", () => {
  it("isn't there, and isn't asked for, while the import has none", async () => {
    server.shows(
      importWith({ new: 4 }, { ...finished(), reversal: undefined }),
    );
    await openReview(server);

    expect(
      screen.queryByRole("region", { name: "Import reversal" }),
    ).toBeNull();
    expect(server.askedFor("GET reversal")).toEqual([]);
  });

  it("says nothing when nobody prepared one and this person can't", async () => {
    shows(summary({ offers: offering() }));
    await openReview(server);

    expect(
      screen.queryByRole("region", { name: "Import reversal" }),
    ).toBeNull();
  });

  it("shows three groups that add up, what becomes empty, and when the page expires", async () => {
    shows(prepared());
    await openReview(server);

    expect(part("Can be reversed now").textContent).toContain("1,200 items");
    expect(part("Can be reversed now").textContent).toContain(
      "12 values will become empty again.",
    );
    expect(part("Needs its owner's correction").textContent).toContain(
      "2 items",
    );
    expect(part("Stays as it is").textContent).toContain("30 items");
    expect(part("Stays as it is").textContent).toContain(
      "To correct these people, import a corrected file.",
    );
    expect(
      within(part("Stays as it is")).getAllByText("Included in this count"),
    ).toHaveLength(2);
    expect(shownText()).toContain(`This page expires on ${EXPIRES}.`);
    expect(shownText()).toContain("A colleague: Started to prepare");
    expect(
      within(part("Can be reversed now")).getByRole("table"),
    ).toBeDefined();
  });

  it("puts Reversal prepared beside the status of the import", async () => {
    shows(prepared());
    await openReview(server);

    const status = document.querySelector('[data-status="done"]');
    expect(status?.nextElementSibling?.textContent).toBe("Reversal prepared");
  });

  it("offers nothing that confirms, stops or continues a reversal", async () => {
    shows(prepared());
    await openReview(server);

    const names = within(region("Import reversal"))
      .getAllByRole("button")
      .map(({ textContent }) => textContent);

    expect(names).toEqual(["Show each item"]);
  });

  it("says when there is nothing to reverse", async () => {
    shows(prepared({ counts: countsOf(0, 0, 5) }));
    await openReview(server);

    expect(screen.getByText("There is nothing to reverse.")).toBeDefined();
    expect(part("Stays as it is").textContent).toContain("5 items");
  });

  it.each(
    CLOSED_CODES.flatMap((code) =>
      [true, false].map((prepare) => [code, prepare] as const),
    ),
  )(
    "says what happened and one next step after %s (may prepare: %s)",
    async (code, prepare) => {
      const problem = closedWords(code, {
        mayPrepare: prepare,
        deadline: UNTIL,
      });

      shows(
        summary({
          state: "closed",
          problem,
          offers: prepare ? offering("prepare") : offering(),
        }),
      );
      await openReview(server);

      const shown = region("Import reversal");
      expect(within(shown).getByText(problem.happened)).toBeDefined();
      expect(within(shown).getByText(problem.nextStep)).toBeDefined();
      expect(
        within(shown).queryAllByRole("button", { name: "Prepare reversal" }),
      ).toHaveLength(prepare ? 1 : 0);
    },
  );
});

describe("#2589 preparing", () => {
  it("prepares once, says so, follows it and tells the result, without losing the place", async () => {
    let current = summary();
    server.on("GET reversal", () => answer(current));
    server.on("POST reversal/prepare", () => {
      current = preparing();

      return answer({ reversalId: REVERSAL, version: 1, state: "preparing" });
    });
    await openReview(server);
    await press(button("Prepare reversal"));

    const [sent, ...others] = server.askedFor("POST reversal/prepare");
    expect(others).toEqual([]);
    expect(sent?.sent).toMatchObject({ expectedRevision: 7 });
    expect(region("Import reversal").textContent).toContain(
      "Preparing the import reversal… You can leave this page.",
    );
    expect(document.activeElement?.textContent).toBe("Import reversal");

    current = prepared();
    await pass(6000);
    expect(part("Can be reversed now")).toBeDefined();
    expect(server.spoken.join(" ")).toContain(
      "Preparing the import reversal… You can leave this page.",
    );
    expect(server.spoken.join(" ")).toContain(
      "Reversal prepared. Can be reversed now: 1,200 items.",
    );

    const before = server.askedFor("GET reversal").length;
    await pass(20_000);
    expect(server.askedFor("GET reversal")).toHaveLength(before);
  });

  it.each([
    "changed_elsewhere",
    "import_reversal_off",
    "reversal_window_closed",
    "access_refused",
  ] as const)("names one next step after %s and reads again", async (code) => {
    shows(summary());
    server.on("POST reversal/prepare", () => refuse(code));
    await openReview(server);
    const before = server.askedFor("GET reversal").length;
    await press(button("Prepare reversal"));

    expect(screen.getByText(OUTCOMES[code].reason)).toBeDefined();
    expect(screen.getByText(OUTCOMES[code].nextStep)).toBeDefined();
    expect(server.askedFor("GET reversal").length).toBeGreaterThan(before);
  });
});

describe("#2589 losing the right or the connection", () => {
  it("takes the numbers off the screen after the right is lost", async () => {
    shows(prepared());
    await openReview(server);
    server.on("GET reversal", () => refuse("access_refused"));
    await comeBack();

    expect(shownText()).not.toContain("1,200");
    expect(screen.queryByText("Reversal prepared")).toBeNull();
    expect(screen.getByText(OUTCOMES.access_refused.reason)).toBeDefined();
  });

  it("keeps the numbers through an outage and offers to try again", async () => {
    shows(prepared());
    await openReview(server);
    server.on("GET reversal", () => refuse("temporarily_unavailable"));
    await comeBack();

    expect(part("Can be reversed now").textContent).toContain("1,200 items");
    expect(
      screen.getByText(OUTCOMES.temporarily_unavailable.reason),
    ).toBeDefined();
    shows(prepared());
    await press(button(PAGE_WORDS.tryAgain));
    expect(
      screen.queryByText(OUTCOMES.temporarily_unavailable.reason),
    ).toBeNull();
  });
});

describe("#2589 the itemised results", () => {
  const open = async () => {
    await openReview(server);
    await press(button("Show each item"));
  };

  it("reads items only when somebody asks for them", async () => {
    shows(prepared());
    server.on("GET reversal/items", () => answer(itemsPage([itemOf("Ana")])));
    await openReview(server);
    expect(server.askedFor("GET reversal/items")).toEqual([]);

    await press(button("Show each item"));
    expect(server.askedFor("GET reversal/items")[0]?.query).toEqual({
      reversalId: REVERSAL,
      version: "2",
    });

    const table = within(part("Itemised results")).getByRole("table");
    expect(within(table).getByText("Ana")).toBeDefined();
    expect(within(table).getByText("First name")).toBeDefined();
    expect(within(table).getByText("Can be reversed now")).toBeDefined();
    expect(
      within(table).getByText("Nobody changed this after the import."),
    ).toBeDefined();
    expect(shownText()).toContain(REVERSAL_WORDS.itemsNote);
  });

  it("leads to the owner's tool, and tries again while its owner doesn't answer", async () => {
    const owned = {
      bucket: "owner" as const,
      group: "Needs its owner's correction",
      change: "Gifts",
      happens: "Needs its owner's correction",
      reason: "These gifts are corrected in Contributions.",
    };

    let link: ReversalItem["link"] = null;
    shows(prepared());
    server.on("GET reversal/items", () =>
      answer(itemsPage([itemOf(null, { ...owned, link, tryAgain: !link })])),
    );
    await open();
    expect(
      screen.queryByRole("link", { name: "Open in Contributions" }),
    ).toBeNull();

    link = { label: "Open in Contributions", path: "/contributions/batches/1" };
    await press(button("Try again"));
    expect(
      screen
        .getByRole("link", { name: "Open in Contributions" })
        .getAttribute("href"),
    ).toContain("/contributions/batches/1");
  });

  it("filters on the server and drops a filter that no longer fits", async () => {
    shows(prepared());
    server.on("GET reversal/items", ({ query }) =>
      answer(itemsPage(query.bucket === "owner" ? [] : [itemOf("Ana")])),
    );
    await open();
    await choose("Reason", "Erased since.");
    expect(server.askedFor("GET reversal/items").at(-1)?.query).toMatchObject({
      reason: "erased",
    });

    await choose("Group", "Needs its owner's correction");
    expect(server.askedFor("GET reversal/items").at(-1)?.query).toEqual({
      reversalId: REVERSAL,
      version: "2",
      bucket: "owner",
    });
    expect(screen.getByText("There is nothing to show here.")).toBeDefined();
    await pass(3000);
    expect(server.spoken).toContain("No items shown.");
  });

  it("goes on after the last item, says how many are shown, and moves to the first new one", async () => {
    shows(prepared());
    server.on("GET reversal/items", ({ query }) =>
      answer(
        query.after === "next"
          ? itemsPage([itemOf("Ben")])
          : itemsPage([itemOf("Ana")], { nextAfterRow: "next" }),
      ),
    );
    await open();
    await pass(3000);
    await press(button("Show more items"));

    expect(document.activeElement?.textContent).toBe("Ben");
    expect(screen.getByText("Ana")).toBeDefined();
    await pass(4000);
    expect(server.spoken).toContain("1 item shown. More items are below.");
    expect(server.spoken).toContain("2 items shown.");
  });

  it("starts the list again when the page was prepared again", async () => {
    let current = prepared();
    server.on("GET reversal", () => answer(current));
    server.on("GET reversal/items", ({ query }) =>
      query.version === `${current.version}`
        ? answer(
            itemsPage([itemOf(query.version === "2" ? "Ana" : "Cleo")], {
              nextAfterRow: "next",
            }),
          )
        : refuse("changed_elsewhere"),
    );
    await open();
    current = prepared({ version: 3 });
    await press(button("Show more items"));
    await pass(3000);

    expect(shownText()).not.toContain("Ana");
    expect(screen.getByText("Cleo")).toBeDefined();
    expect(screen.getByText(REVERSAL_WORDS.itemsChanged)).toBeDefined();
    expect(server.spoken).toContain(REVERSAL_WORDS.itemsChanged);

    const read = server.askedFor("GET reversal/items").length;
    await pass(20_000);
    expect(server.askedFor("GET reversal/items")).toHaveLength(read);
  });
});

describe("#2589 the itemised results while values are hidden", () => {
  it("shows, asks for and remembers no item while Hide values is on", async () => {
    server.shows(finished({ hidden: true }));
    shows(prepared({ valuesHidden: true }));
    await openReview(server, "", true);
    await press(button("Show each item"));

    expect(screen.getByText(REVERSAL_WORDS.itemsHidden)).toBeDefined();
    expect(server.askedFor("GET reversal/items")).toEqual([]);
    expect(part("Can be reversed now").textContent).toContain("1,200 items");
  });

  it.each(["the list", "the summary"] as const)(
    "forgets every item once %s says that values are hidden, and shows them after that",
    async (source) => {
      let hidden = false;
      const flag = () => (hidden ? { valuesHidden: true as const } : {});

      server.on("GET", () => answer(finished({ hidden })));
      server.on("GET reversal", () => answer({ ...prepared(), ...flag() }));
      server.on("GET reversal/items", ({ query }) =>
        answer({
          ...itemsPage(
            hidden ? [] : [itemOf(query.after === "next" ? "Ben" : "Ana")],
            { nextAfterRow: hidden || query.after === "next" ? null : "next" },
          ),
          ...flag(),
        }),
      );
      await openReview(server);
      await press(button("Show each item"));
      expect(screen.getByText("Ana")).toBeDefined();

      hidden = true;
      await (source === "the list"
        ? press(button("Show more items"))
        : comeBack());
      await pass(500);
      expect(shownText()).not.toMatch(/Ana|Ben/);
      expect(remembered()).not.toMatch(/Ana|Ben/);
      expect(screen.getByText(REVERSAL_WORDS.itemsHidden)).toBeDefined();

      hidden = false;
      await readAgain();
      await pass(500);

      expect(screen.getByText("Ana")).toBeDefined();
      expect(screen.queryByText(REVERSAL_WORDS.itemsHidden)).toBeNull();
    },
  );
});

describe("#2589 a person who can only reverse", () => {
  beforeEach(() => {
    server.on("GET", () => refuse("access_refused"));
  });

  it("gets the name and the summary, and nothing else of the import", async () => {
    shows(prepared());
    await mountPage();

    expect(screen.getByText("Spring letters")).toBeDefined();
    expect(part("Can be reversed now")).toBeDefined();
    expect(screen.queryByText(OUTCOMES.access_refused.reason)).toBeNull();
    expect(new Set(server.asked.map(({ address }) => address))).toEqual(
      new Set(["GET", "GET reversal"]),
    );
  });

  it("learns that nobody prepared one", async () => {
    shows(summary({ offers: offering() }));
    await mountPage();

    expect(screen.getByText(REVERSAL_WORDS.notPrepared)).toBeDefined();
  });

  it("loses the name too when values become hidden in another tab", async () => {
    shows(prepared());
    await mountPage();
    shows(prepared({ valuesHidden: true }));
    await comeBack();

    expect(shownText()).not.toContain("Spring letters");
    expect(screen.getByText(PAGE_WORDS.hiddenName)).toBeDefined();
  });

  it("sees the refusal of the import when the summary is refused as well", async () => {
    server.on("GET reversal", () => refuse("access_refused"));
    await mountPage();

    expect(screen.getByText(OUTCOMES.access_refused.reason)).toBeDefined();
    expect(
      screen.queryByRole("region", { name: "Import reversal" }),
    ).toBeNull();
  });
});

describe("#2589 on a phone", () => {
  it("shows cards in place of tables, with everything that the tables say", async () => {
    onPhone(true);
    shows(prepared());
    server.on("GET reversal/items", () => answer(itemsPage([itemOf("Ana")])));
    await openReview(server);
    await press(button("Show each item"));

    const items = part("Itemised results");
    expect(within(region("Import reversal")).queryByRole("table")).toBeNull();
    const card = within(items).getByRole("article", { name: "Ana" });
    expect(card.textContent).toContain("First name");
    expect(card.textContent).toContain("Can be reversed now");
    expect(card.textContent).toContain("Nobody changed this after the import.");
  });
});
