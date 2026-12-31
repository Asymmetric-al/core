// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  TERMS_CHANGED,
  TERMS_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/terms-answer";
import {
  ENTITY,
  WATER,
  DIGEST,
  TITLE,
  REASON,
  water,
  wordless,
  versionOne,
  versionTwo,
  decided,
  found,
  lost,
  saved,
  refused,
  answers,
  sent,
  client,
  resetTermsEachTest,
  section,
  click,
  pick,
  openFirst,
  answerAll,
  deciding,
  save,
  focused,
  reread,
  list,
} from "./accounting-donor-terms-harness";

describe("AL-3702: the terms of the donors", () => {
  resetTermsEachTest();

  it("shows the words as they were shown, as text, with how many gifts wait", async () => {
    const view = await section();
    expect(view.getByText("2 to decide")).toBeTruthy();
    const words = view.getByRole("blockquote");
    expect(words.textContent).toBe("Clean water\n<b>Wells</b> in the north");
    expect(words.querySelector("b")).toBeNull();
    expect(view.getByText("4 gifts are waiting: $1,200.50")).toBeTruthy();
    expect(view.getByText("1 gift is waiting: $25.00")).toBeTruthy();
    expect(view.getByText("No words saved")).toBeTruthy();
  });

  it("puts what is undecided first, apart from what is decided", async () => {
    answers.terms = found([decided, wordless]);
    const view = await section();
    expect(
      view
        .getAllByRole("list")
        .map((one) => one.getAttribute("aria-labelledby")),
    ).toHaveLength(2);
    expect(
      view.getAllByRole("heading", { level: 3 }).map((one) => one.textContent),
    ).toEqual(["To decide", "Decided"]);
    expect(list(view, "To decide").getByText("Relief")).toBeTruthy();
    expect(list(view, "Decided").getByText("Clean water")).toBeTruthy();
    expect(
      list(view, "Decided").getByText(
        "4 gifts aren’t in your books yet: $1,200.50",
      ),
    ).toBeTruthy();
  });

  it("answers nothing beforehand, for a new decision and for a change", async () => {
    answers.terms = found([decided]);
    const view = await section();
    openFirst(view, /^Change decision for /u);
    const radios = view.getAllByRole("radio");
    expect(radios).toHaveLength(6);
    expect(
      radios.filter((radio) => radio.getAttribute("aria-checked") === "true"),
    ).toEqual([]);
    expect(view.queryByText(/recommend|suggest/iu)).toBeNull();
    await focused("How should your books treat gifts to Clean water?");
  });

  it("says that a conditional gift and money held for others are owed, and never both at once", async () => {
    const view = await section();
    openFirst(view);
    expect(view.queryByText(/money you owe/u)).toBeNull();
    pick(view, "Yes, it’s conditional");
    expect(
      view.getByText(/not as income, until the condition is met/u),
    ).toBeTruthy();
    pick(view, "Someone else’s, and you hold it as an agent");
    expect(
      view.getByText(/money you owe to someone else, never as income/u),
    ).toBeTruthy();
    expect(view.queryByText(/until the condition is met/u)).toBeNull();
  });

  it("asks for every answer and a reason before it sends anything", async () => {
    const view = await section();
    openFirst(view);
    save(view);
    await focused("Your decision isn’t saved yet");
    expect(view.getAllByRole("alert")).toHaveLength(1);
    expect(
      view.getAllByText("Say whether the donor restricted this money."),
    ).toHaveLength(2);
    expect(
      view.getAllByText("Say whether the gift was made with a condition."),
    ).toHaveLength(2);
    expect(view.getAllByText("Say whose money it is.")).toHaveLength(2);
    expect(view.getAllByText(TERMS_REFUSED.reason_missing)).toHaveLength(2);
    answerAll(view);
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "a".repeat(501) },
    });
    save(view);
    expect(view.getAllByText(TERMS_REFUSED.reason_too_long)).toHaveLength(2);
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends the decision on exactly the words shown, and then shows it as decided", async () => {
    const view = await deciding();
    answers.terms = found([decided, wordless]);
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision is saved")).toBeTruthy();
    });
    expect(sent).toHaveBeenCalledOnce();
    const { commandId, ...body } = sent.mock.calls[0]?.[0] ?? {};
    expect(commandId).toBeTruthy();
    expect(body).toEqual({
      legalEntityId: ENTITY,
      fundId: WATER,
      termsKey: DIGEST,
      expectedVersion: 0,
      donorRestriction: "with_donor_restrictions",
      supportCondition: "unconditional",
      heldAs: "own",
      reason: REASON,
    });
    await focused(TITLE);
    const now = list(view, "Decided");
    expect(now.getByText("Yes, with donor restrictions")).toBeTruthy();
    expect(now.getByText(/by Cy Finance/u)).toBeTruthy();
    expect(now.getByText(`Why: ${REASON}`)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Save decision" })).toBeNull();
    expect(view.queryByText(/what you see below is older/u)).toBeNull();
  });

  it("does not offer the same step again when only the reload failed", async () => {
    const view = await deciding();
    answers.terms = lost;
    save(view);
    await waitFor(() => {
      expect(view.getByText(/what you see below is older/u)).toBeTruthy();
    });
    expect(view.getAllByRole("button", { name: /^Decide for /u })).toHaveLength(
      1,
    );
    expect(
      list(view, "To decide")
        .getByRole("button", { name: /^Decide for /u })
        .closest("li")?.textContent,
    ).toContain("Relief");
  });

  it("says that a decided gift may still wait for another reason, and not who decided first", async () => {
    const view = await deciding();
    expect(
      view.getByText(/Some of these gifts may still wait for another reason/u),
    ).toBeTruthy();
    expect(TERMS_CHANGED).toBe(
      "These terms were already decided, so this decision wasn’t saved. Check what it says now.",
    );
  });

  it("does not save the same answers again", async () => {
    answers.terms = found([decided]);
    const view = await section();
    openFirst(view, /^Change decision for /u);
    answerAll(view);
    save(view);
    expect(view.getAllByText(TERMS_REFUSED.nothing_changed)).toHaveLength(2);
    expect(sent).not.toHaveBeenCalled();
    pick(view, "No, without donor restrictions");
    answers.write = saved(2);
    save(view);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({ expectedVersion: 1 });
  });

  it("keeps the answers when a decision is refused, and says why", async () => {
    const view = await deciding();
    answers.write = refused(
      "reason_not_plain",
      TERMS_REFUSED.reason_not_plain,
      422,
    );
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision wasn’t saved")).toBeTruthy();
    });
    expect(view.getByText(TERMS_REFUSED.reason_not_plain)).toBeTruthy();
    expect(
      view
        .getByRole("radio", { name: "Yes, with donor restrictions" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("tries a lost answer again with the same key, and only once more", async () => {
    const view = await deciding();
    answers.write = lost;
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision isn’t confirmed")).toBeTruthy();
    });
    answers.write = saved(1);
    answers.terms = found([decided, wordless]);
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision is saved")).toBeTruthy();
    });
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]);
  });

  it("finds a decision whose answer was lost", async () => {
    const view = await deciding();
    answers.write = lost;
    answers.terms = found([decided, wordless]);
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision is saved")).toBeTruthy();
    });
    expect(view.queryByText("Your decision isn’t confirmed")).toBeNull();
    await focused(TITLE);
  });

  it("closes the form and says so when somebody else decided first", async () => {
    const view = await deciding();
    answers.write = refused("stale", TERMS_CHANGED, 409);
    answers.terms = found([
      { ...decided, decisions: [{ ...versionOne, reason: "Another" }] },
      wordless,
    ]);
    save(view);
    await focused(TERMS_CHANGED);
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByText("Your decision is saved")).toBeNull();
    expect(view.getByText("Why: Another")).toBeTruthy();
  });

  it("says that somebody else came first when the answer was lost too", async () => {
    const view = await deciding();
    answers.write = lost;
    answers.terms = found([
      { ...decided, decisions: [{ ...versionOne, reason: "Another" }] },
      wordless,
    ]);
    save(view);
    await focused(TERMS_CHANGED);
    expect(view.queryByRole("radio")).toBeNull();
  });

  it("closes the form the moment the terms under it change", async () => {
    const view = await deciding();
    answers.terms = found([
      { ...water, words: null, wordsState: "removed" },
      wordless,
    ]);
    await reread();
    await focused("These terms changed");
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.getByText("Words removed")).toBeTruthy();
    expect(view.getAllByRole("button", { name: /^Decide for /u })).toHaveLength(
      1,
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("goes back to the fund when somebody cancels", async () => {
    const view = await deciding();
    click(view, "Cancel");
    await focused("Clean water");
    expect(view.queryByRole("radio")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps every earlier decision", async () => {
    answers.terms = found([{ ...water, decisions: [versionTwo, versionOne] }]);
    const view = await section();
    expect(view.getByText("All decided")).toBeTruthy();
    const earlier = view.getByText("Earlier decisions (1)").closest("details");
    expect(earlier?.textContent).toContain("Yes, with donor restrictions");
    expect(earlier?.textContent).toContain(REASON);
    expect(earlier?.textContent).not.toContain("read it again");
  });

  it("names no fund of a missionary and takes no decision on it", async () => {
    answers.terms = found([
      {
        ...decided,
        fundName: null,
        fundState: "missionary",
        words: null,
        wordsState: "removed",
        waiting: [],
        decisions: [{ ...versionOne, reason: null }],
      },
    ]);
    const view = await section();
    expect(view.getByText("A missionary’s fund")).toBeTruthy();
    expect(view.queryByText(/gift is waiting|books yet/u)).toBeNull();
    expect(view.queryByText(/Why:/u)).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says since when gifts count, and which gifts nobody can decide here", async () => {
    answers.terms = found([water], {
      waitingSince: "2027-01-01",
      otherWaiting: [
        { currency: "eur", gifts: 1, amount: 1000 },
        { currency: "usd", gifts: 2, amount: 2000 },
      ],
    });
    const view = await section();
    expect(view.getByText(/or later are counted/u).textContent).toContain(
      "January 1, 2027",
    );
    expect(
      view.getByText("3 gifts can’t be decided here: €10.00 and $20.00"),
    ).toBeTruthy();
  });

  it("lets somebody who may only look read everything and decide nothing", async () => {
    answers.capabilities = ["accounting.view"];
    const view = await section();
    expect(view.getByRole("blockquote")).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Decide for /u })).toBeNull();
    expect(view.getByText(/can decide these terms/u)).toBeTruthy();
  });

  it("says so when there is nothing to decide, and when the terms can't load", async () => {
    answers.terms = found([]);
    const view = await section();
    expect(
      view.getByText("There are no donor terms to decide yet."),
    ).toBeTruthy();
    expect(view.queryByText("All decided")).toBeNull();
    cleanup();
    client.clear();
    answers.terms = refused("unavailable", "no", 503);
    const failed = await section();
    expect(failed.getByText("These terms couldn’t load")).toBeTruthy();
    answers.terms = found([water]);
    click(failed, "Try again");
    await waitFor(() => {
      expect(failed.getByText("1 to decide")).toBeTruthy();
    });
  });

  it("tells two funds of one name apart", async () => {
    answers.terms = found([water, { ...wordless, fundName: "Clean water" }]);
    const view = await section();
    expect(view.getByText("Clean water (f0000000)")).toBeTruthy();
    expect(view.getByText("Clean water (f1000000)")).toBeTruthy();
  });
});
