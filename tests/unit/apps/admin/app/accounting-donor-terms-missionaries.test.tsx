// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { assert, describe, expect, it } from "vitest";

import {
  RELIEF,
  DIGEST,
  TITLE,
  REASON,
  wordless,
  towardMissionaries,
  versionOne,
  PREPARATION,
  BOOKS,
  json,
  found,
  saved,
  answers,
  sent,
  resetTermsEachTest,
  show,
  section,
  pick,
  answerAll,
  focused,
  list,
  TOWARD,
  twoCards,
} from "./accounting-donor-terms-harness";

describe("AL-3702: the terms of the donors", () => {
  resetTermsEachTest();

  it("asks about the gifts toward missionaries apart from the fund's own gifts, suggests nothing and names nobody", async () => {
    const { cardOf } = await twoCards();
    const own = cardOf("Relief");
    const toward = cardOf(TOWARD);
    expect(own.getByText("No words saved")).toBeTruthy();
    expect(own.queryByText("Toward missionaries")).toBeNull();
    expect(toward.getByText("Toward missionaries")).toBeTruthy();
    expect(toward.getByText("3 gifts are waiting: $175.00")).toBeTruthy();
    expect(
      toward.getByText(/By itself, that restricts nothing/u).textContent,
    ).toContain("Asym has no record of any words shown with these gifts.");
    expect(document.body.textContent).not.toMatch(/checkout showed/iu);
    expect(toward.queryByText(/only the fund’s name/u)).toBeNull();
    expect(
      own.getByRole("button", {
        name: "Decide for Relief: gifts to the fund itself",
      }).textContent,
    ).toBe("Decide");

    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    await focused(
      "How should your books treat gifts toward missionaries that go into Relief?",
    );

    const form = within(
      toward.getByRole("form", {
        name: "How should your books treat gifts toward missionaries that go into Relief?",
      }),
    );

    const radios = form.getAllByRole("radio");
    expect(radios).toHaveLength(6);
    expect(
      radios.filter((radio) => radio.getAttribute("aria-checked") === "true"),
    ).toEqual([]);
  });

  it("shows Finance the statement donors read before they gave toward a missionary", async () => {
    const statement =
      "Your gift supports the ministry of the missionary you chose.\nExample Missions is responsible for how all gifts are used.";

    answers.terms = found([
      {
        ...towardMissionaries,
        termsKey: `missionary:${DIGEST}`,
        words: statement,
        wordsState: "shown",
      },
      towardMissionaries,
    ]);
    const view = await section();
    const shown = view.getByText("What donors were shown").closest("li");
    assert.isNotNull(shown);
    const card = within(shown);
    expect(card.getByText("Toward missionaries")).toBeTruthy();
    expect(shown.querySelector("blockquote")?.textContent).toBe(statement);
    expect(card.queryByText("No words recorded")).toBeNull();
    expect(view.getAllByText("No words recorded")).toHaveLength(1);

    fireEvent.click(card.getByRole("button", { name: `Decide for ${TOWARD}` }));
    expect(
      card.getByText(
        /gifts toward missionaries that go into Relief under exactly these terms/u,
      ),
    ).toBeTruthy();
    expect(
      card.queryByText(/for as long as no words are recorded/u),
    ).toBeNull();
  });

  it("says which gifts the decision covers while no words are recorded, and how the books then show them", async () => {
    const { cardOf } = await twoCards();
    const toward = cardOf(TOWARD);
    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    expect(
      toward.getByText(/toward any missionary whose gifts go into Relief/u)
        .textContent,
    ).toContain("for as long as no words are recorded with them");
    expect(
      toward.getByText(/doesn’t cover gifts to Relief itself/u).textContent,
    ).toContain("later gifts once words are recorded with them");
    expect(
      toward.getByText(/go by what your organization told its donors/u)
        .textContent,
    ).toContain("Asym has no record of any words shown to these donors");
    expect(toward.queryByText(/exactly these terms/u)).toBeNull();
    expect(toward.queryByText(/^Your books show/u)).toBeNull();

    pick(toward, "Yes, with donor restrictions");
    expect(
      toward.getByText(/^Your books show these gifts as income/u).textContent,
    ).toMatch(/only for what the donor .*called “with donor restrictions”/u);
    pick(toward, "No, without donor restrictions");
    expect(
      toward.getByText(/^Your books show these gifts as income/u).textContent,
    ).toMatch(/as it decides.*called “without donor restrictions”/u);

    pick(toward, "Yes, it’s conditional");
    expect(toward.queryByText(/called “without/u)).toBeNull();
    expect(toward.getByText(/^Your books show/u).textContent).toContain(
      "until the condition is met",
    );
    pick(toward, "No, it’s unconditional");
    pick(toward, "Someone else’s, and you hold it as an agent");
    expect(toward.queryByText(/called “without/u)).toBeNull();
  });

  it("says for the fund's own gifts that the decision covers those alone", async () => {
    const { cardOf } = await twoCards();
    const own = cardOf("Relief");
    fireEvent.click(own.getByRole("button", { name: /^Decide for Relief/u }));
    await focused("How should your books treat gifts to Relief?");
    expect(
      own.getByText(/gifts to Relief under exactly these terms/u),
    ).toBeTruthy();
    expect(own.queryByText(/any missionary/u)).toBeNull();
    expect(own.queryByText(/told its donors/u)).toBeNull();
  });

  it("goes back to the gifts toward missionaries when somebody cancels there", async () => {
    const { cardOf } = await twoCards();
    const toward = cardOf(TOWARD);
    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    fireEvent.click(toward.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement?.textContent).toBe(TOWARD);
    expect(toward.queryByRole("form")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends the decision on the gifts toward missionaries, and only those are decided then", async () => {
    const { view, cardOf } = await twoCards();
    const toward = cardOf(TOWARD);
    answers.write = saved(1, towardMissionaries);
    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    answerAll(toward);
    answers.terms = found([
      wordless,
      { ...towardMissionaries, decisions: [versionOne] },
    ]);
    fireEvent.click(toward.getByRole("button", { name: "Save decision" }));
    await view.findByText("Your decision is saved");
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        fundId: RELIEF,
        termsKey: "missionary:no_words_saved",
        expectedVersion: 0,
        donorRestriction: "with_donor_restrictions",
        supportCondition: "unconditional",
        heldAs: "own",
        endsBy: null,
        endsOn: null,
        reason: REASON,
      }),
    );
    await waitFor(() =>
      expect(list(view, "Decided").getByText(TOWARD)).toBeTruthy(),
    );
    expect(
      list(view, "To decide")
        .getAllByRole("heading", { level: 4 })
        .map(({ textContent }) => textContent),
    ).toEqual(["Relief"]);
  });

  it.each([
    ["Kept in Asym", { state: "native", kind: "core_ledger" }, true],
    [
      "Kept in QuickBooks Online",
      { state: "external", kind: "quickbooks_online" },
      false,
    ],
    ["Not managed in Asym", { preparations: [PREPARATION] }, false],
  ] as const)(
    "for books that are “%s” says that gifts toward missionaries are decided apart only if it is so",
    async (words, books, said) => {
      answers.books = json({ state: "found", books: { ...BOOKS, ...books } });
      const page = show();
      await page.findAllByText(new RegExp(words, "u"));
      const region = await page.findByRole("region", { name: TITLE });

      await waitFor(() => {
        expect(region.getAttribute("aria-busy")).toBe("false");
      });

      expect(
        region.textContent.includes(
          "Gifts toward your missionaries are decided apart",
        ),
      ).toBe(said);
    },
  );
});
