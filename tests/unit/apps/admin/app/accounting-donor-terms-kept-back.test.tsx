// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { assert, describe, expect, it } from "vitest";

import { TERMS_CHANGED } from "../../../../../packages/api/src/admin/accounting/terms-answer";
import {
  DIGEST,
  TITLE,
  REASON,
  water,
  wordless,
  keptBack,
  KEPT_BACK,
  versionOne,
  REASON_KEPT_BACK,
  versionTwo,
  decidedOutOfSight,
  ASKING,
  termsOf,
  json,
  found,
  lost,
  saved,
  refused,
  inTurn,
  answers,
  sent,
  resetTermsEachTest,
  section,
  answerAll,
  deciding,
  save,
  focused,
  list,
} from "./accounting-donor-terms-harness";
import type { Answer } from "./accounting-donor-terms-harness";

describe("AL-3702: the terms of the donors", () => {
  resetTermsEachTest();

  it.each([
    ["a fund’s note", keptBack, "Clean water: gifts to the fund itself"],
    [
      "the statement about missionaries",
      {
        ...keptBack,
        towardMissionaries: true,
        termsKey: `missionary:${DIGEST}`,
      },
      "Clean water: gifts toward missionaries",
    ],
  ])(
    "says once why %s isn’t shown, and still takes a decision",
    async (_what, set, scope) => {
      answers.terms = found([set]);
      answers.write = saved(1, set);
      const view = await section();
      const item = view.getByRole("listitem");
      expect(within(item).getAllByText(KEPT_BACK)).toHaveLength(1);
      expect(view.queryByText("Words removed")).toBeNull();
      expect(view.queryByText(/nobody can decide/u)).toBeNull();
      expect(view.queryByRole("blockquote")).toBeNull();

      const button = view.getByRole("button", { name: `Decide for ${scope}` });
      const described = button.getAttribute("aria-describedby") ?? "";
      expect(
        document.querySelector(`#${CSS.escape(described)}`)?.textContent,
      ).toContain(KEPT_BACK);

      fireEvent.click(button);
      answerAll(view);
      expect(view.getAllByText(KEPT_BACK)).toHaveLength(1);
      answers.terms = found([{ ...set, decisions: [versionOne] }]);
      save(view);
      await view.findByText("All terms decided");
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          fundId: set.fundId,
          termsKey: set.termsKey,
          expectedVersion: 0,
          reason: REASON,
        }),
      );
      expect(
        view.getByRole("button", { name: `Change decision for ${scope}` }),
      ).toBeTruthy();
      expect(view.getAllByText(KEPT_BACK)).toHaveLength(1);
    },
  );

  it("takes an answer from the release before, which can’t say that words are kept back", async () => {
    const { wordsKeptBack: _unsaid, ...older } = keptBack;
    answers.terms = json({
      state: "found",
      terms: { ...termsOf([]), sets: [older] },
    });
    const view = await section();
    expect(view.getByText("Words removed")).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says once for each reason that it isn’t shown, the newest and an earlier one, and still takes a change", async () => {
    const hidden = { reason: null, reasonKeptBack: true };
    answers.terms = found([
      {
        ...keptBack,
        decisions: [
          { ...versionTwo, ...hidden, version: 3 },
          versionTwo,
          { ...versionOne, ...hidden },
        ],
      },
    ]);
    const view = await section();
    const earlier = view.getByText("Earlier decisions (2)").closest("details");
    assert.isNotNull(earlier);
    expect(view.getAllByText(REASON_KEPT_BACK)).toHaveLength(2);
    expect(within(earlier).getAllByText(REASON_KEPT_BACK)).toHaveLength(1);
    expect(view.getAllByText(/^Why: /u)).toHaveLength(1);
    expect(
      view.getByRole("button", { name: /^Change decision for /u }),
    ).toBeTruthy();
  });

  it("asks once more with the same key when the reason isn’t shown, and only then says that the decision is saved", async () => {
    const view = await deciding();
    const second = Promise.withResolvers<Response>();
    answers.write = inTurn(lost, () => second.promise);
    answers.terms = found([decidedOutOfSight, wordless]);
    save(view);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]);
    await view.findByText(ASKING);
    expect(view.getByText(REASON_KEPT_BACK)).toBeTruthy();
    expect(view.queryByText("Your decision is saved")).toBeNull();
    expect(view.queryByRole("radio")).toBeNull();
    expect(
      view.queryByRole("button", { name: /^(?:Decide|Change decision) for /u }),
    ).toBeNull();
    second.resolve(await saved(1, water, "exact_replay")());
    await view.findByText("Your decision is saved");
    await focused(TITLE);
    expect(view.queryByText(ASKING)).toBeNull();
    expect(view.queryByText(TERMS_CHANGED)).toBeNull();
    expect(view.queryByText(/what you see below is older/u)).toBeNull();
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["stale", TERMS_CHANGED],
    ["semantic_conflict", "This request was already used for something else."],
  ])(
    "says that somebody else came first when the reason isn’t shown and the second answer is %s",
    async (code, error) => {
      const view = await deciding();
      answers.write = inTurn(lost, refused(code, error, 409));
      answers.terms = found([decidedOutOfSight, wordless]);
      save(view);
      await focused(TERMS_CHANGED);
      expect(view.getByText("Your decision wasn’t saved")).toBeTruthy();
      expect(view.queryByText("Your decision is saved")).toBeNull();
      expect(view.queryByRole("radio")).toBeNull();
      const now = list(view, "Decided");
      expect(now.getByText(/by Ada Finance/u)).toBeTruthy();
      expect(now.getByText(REASON_KEPT_BACK)).toBeTruthy();
      expect(sent).toHaveBeenCalledTimes(2);
      expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]);
    },
  );

  it.each<[string, Answer]>([
    ["is lost too", lost],
    [
      "asks for a fresh proof",
      refused(
        "FRESH_PROOF_REQUIRED",
        "Confirm your identity to continue.",
        403,
      ),
    ],
    [
      "says only that the second try saved nothing",
      refused("not_saved", "This try couldn’t be finished.", 409),
    ],
  ])(
    "doesn’t say whose decision it is when the reason isn’t shown and the second answer %s",
    async (_what, second) => {
      const view = await deciding();
      answers.write = inTurn(lost, second);
      answers.terms = found([decidedOutOfSight, wordless]);
      save(view);
      await focused("Your decision isn’t confirmed");
      expect(view.getByText(/couldn’t tell whether it’s yours/u)).toBeTruthy();
      expect(view.queryByText("Your decision is saved")).toBeNull();
      expect(view.queryByText("Your decision wasn’t saved")).toBeNull();
      expect(view.queryByText(/You can try again/u)).toBeNull();
      expect(view.queryByRole("radio")).toBeNull();
      const now = list(view, "Decided");
      expect(now.getByText(/by Ada Finance/u)).toBeTruthy();
      expect(now.getByText(REASON_KEPT_BACK)).toBeTruthy();
      expect(sent).toHaveBeenCalledTimes(2);
      expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]);
    },
  );

  it("takes a decision from the release before, which can’t say that a reason is kept back", async () => {
    const { reasonKeptBack: _unsaid, ...older } = versionOne;
    answers.terms = json({
      state: "found",
      terms: { ...termsOf([]), sets: [{ ...water, decisions: [older] }] },
    });
    const view = await section();
    expect(view.getByText(`Why: ${REASON}`)).toBeTruthy();
    expect(view.queryByText(REASON_KEPT_BACK)).toBeNull();
  });
});
