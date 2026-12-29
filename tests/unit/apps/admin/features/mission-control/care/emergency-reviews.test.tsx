// @vitest-environment jsdom
import { getQueryClient } from "@asym/database/providers";
import { invalidateAdminSurfaceQuery } from "@asym/database/query-keys";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { assert, describe, expect, it } from "vitest";
import { EmergencyReviews } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/emergency-access";
import {
  CASE,
  OTHER,
  REASON,
  answers,
  sent,
  answer,
  show,
  comeBack,
  kept,
  write,
  press,
  retryTwiceOnRefusal,
  read,
  send,
  review,
  participant,
  takenOver,
  setupSealedCare,
} from "./sealed-care-fixture";

setupSealedCare();

describe("emergency access to review (AL-2899)", () => {
  const CHANGED = {
    error: "This changed. Read it again.",
    code: "SEALED_CARE_REVIEW_CHANGED",
  };

  async function openReviewBeforeConflict() {
    answer(read, { reviews: [participant] });
    answer(send, CHANGED, 409);
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    const dialog = await screen.findByRole("dialog");
    write("What did you find or do?", "I spoke with Ode.");

    return dialog;
  }

  it("shows who, when and why, and goes away after a review", async () => {
    answer(read, { reviews: [review] });
    answer(send, { changed: true });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    expect(screen.queryByRole("link")).toBeNull();
    press("Review access by Ode Outsider");
    await screen.findByRole("dialog");
    write("What did you find or do?", "I spoke with Ode.");
    answer(read, { reviews: [] });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByText(REASON)).toBeNull());
    expect(sent).toHaveBeenCalledWith(send, { note: "I spoke with Ode." });
    await waitFor(() => expect(kept()).not.toContain("I spoke with Ode."));
  });

  it("keeps a new draft when a previous review finishes saving after refocus", async () => {
    const save = Promise.withResolvers<Response>();
    const next = { ...review, id: OTHER, person_name: "Sam Second" };
    answer(read, { reviews: [review, next] });
    answers.set(send, () => save.promise);
    show(<EmergencyReviews />);
    await screen.findByText("Ode Outsider");
    press("Review access by Ode Outsider");
    write("What did you find or do?", "I spoke with Ode.");
    press("Mark as reviewed");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());

    answer(read, { reviews: [next] });
    comeBack();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    press("Review access by Sam Second");
    write("What did you find or do?", "I spoke with Sam.");
    save.resolve(Response.json({ changed: true }));
    await waitFor(() => expect(kept()).not.toContain("I spoke with Ode."));
    expect(screen.queryByDisplayValue("I spoke with Sam.")).toBeTruthy();
  });

  it("keeps an open review draft through a failed refresh, but withdraws on refusal even when Retry is pressed twice", async () => {
    answer(read, { reviews: [takenOver] });
    answer(send, { changed: true });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    const draft = "I spoke with Ode.";
    write("What did you find or do?", draft);

    answer(read, { error: "x" }, 500);
    comeBack();
    const retry = await screen.findByRole("button", { name: "Retry" });
    const dialog = screen.getByRole("dialog");

    expect(dialog.contains(retry)).toBe(true);
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("What did you find or do?")
        .value,
    ).toBe(draft);
    expect(document.body.textContent).not.toContain(REASON);
    expect(document.body.textContent).not.toMatch(
      /Ode Outsider|Loss|took over/,
    );

    const submit = screen.getByRole<HTMLButtonElement>("button", {
      name: "Mark as reviewed",
    });

    expect(submit.disabled).toBe(true);
    assert.isNotNull(submit.form);
    fireEvent.submit(submit.form);
    expect(sent).not.toHaveBeenCalled();
    expect(kept()).not.toContain(draft);

    await retryTwiceOnRefusal(read, retry);
    expect(kept()).not.toContain(REASON);
    await screen.findByText("Couldn’t load the reviews");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps the review draft but withholds details after an unreadable 200 refresh", async () => {
    answer(read, { reviews: [takenOver] });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    write("What did you find or do?", "My review draft.");
    answers.set(read, () => new Response("{", { status: 200 }));
    comeBack();

    const retry = await screen.findByRole("button", {
      name: /Retry|Try again/,
    });

    expect(retry.textContent).toBe("Retry");
    expect(screen.getByRole("dialog").contains(retry)).toBe(true);
    expect(document.body.textContent).not.toContain(REASON);
    expect(document.body.textContent).not.toMatch(
      /Ode Outsider|Loss|took over/,
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Mark as reviewed",
      }).disabled,
    ).toBe(true);
    answer(read, { reviews: [takenOver] });
    fireEvent.click(retry);
    await screen.findByText(REASON);
    expect(screen.getByDisplayValue("My review draft.")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("drops a participant's draft when the same review returns without case access", async () => {
    answer(read, { reviews: [takenOver] });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    write("What did you find or do?", "My participant note.");
    answer(read, { reviews: [review] });
    comeBack();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toMatch(/Loss|took over/);
    expect(kept()).not.toContain("Loss");
    press("Review access by Ode Outsider");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("What did you find or do?")
        .value,
    ).toBe("");
    expect(sent).not.toHaveBeenCalled();
  });

  it("returns focus to the same Review button after Retry succeeds and the reviewer cancels", async () => {
    const other = { ...review, id: OTHER, person_name: "Sam Second" };
    answer(read, { reviews: [other, takenOver] });
    show(<EmergencyReviews />);
    const name = "Review access by Ode Outsider";
    const trigger = await screen.findByRole("button", { name });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");

    answer(read, { error: "x" }, 500);
    comeBack();
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    expect(document.body.textContent).not.toContain(REASON);
    expect(document.body.textContent).not.toMatch(
      /Ode Outsider|Sam Second|Loss|took over/,
    );
    expect(document.body.innerHTML).not.toContain(CASE);

    const reread = Promise.withResolvers<Response>();
    answers.set(read, () => reread.promise);
    retry.focus();
    fireEvent.click(retry);
    await within(dialog).findByText("Checking for updated reviews…");
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText("What did you find or do?"),
    );
    expect(document.body.innerHTML).not.toContain(CASE);
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    cancel.focus();
    reread.resolve(Response.json({ reviews: [takenOver, other] }));
    await within(dialog).findByText(/They also took over this case/);
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    const recovered = await screen.findByRole("button", { name });
    await waitFor(() => expect(document.activeElement).toBe(recovered));
  });

  it.each(["case link", "elsewhere", "Review button"] as const)(
    "restores the focused case link after refresh unless the reviewer moved focus (destination: %s)",
    async (destination) => {
      const reread = Promise.withResolvers<Response>();
      answer(read, { reviews: [takenOver] });
      show(
        <>
          <EmergencyReviews />
          <button type="button">Elsewhere</button>
        </>,
      );
      const link = await screen.findByRole("link", { name: "Loss" });
      link.focus();
      answers.set(read, () => reread.promise);
      comeBack();
      await screen.findByText("Checking for updated reviews…");
      expect(screen.queryByRole("link")).toBeNull();
      expect(document.body.innerHTML).not.toContain(CASE);
      expect(document.body.textContent).not.toContain(REASON);
      expect(document.body.textContent).not.toMatch(
        /Ode Outsider|Loss|took over/,
      );

      const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
      const trigger = screen.getByRole("button", { name: "Review" });
      expect(document.activeElement).toBe(trigger);

      if (destination !== "case link") {
        elsewhere.focus();
      }

      if (destination === "Review button") {
        trigger.focus();
      }

      reread.resolve(Response.json({ reviews: [takenOver] }));
      const restored = await screen.findByRole("link", { name: "Loss" });

      const expected = {
        "case link": restored,
        elsewhere,
        "Review button": trigger,
      };

      expect(document.activeElement).toBe(expected[destination]);
    },
  );

  it.each(["Review button", "dialog"])(
    "preserves focus and the return to Review across a successful refocus from the %s",
    async (target) => {
      const reread = Promise.withResolvers<Response>();
      answer(read, { reviews: [review] });
      show(<EmergencyReviews />);

      const trigger = await screen.findByRole("button", {
        name: "Review access by Ode Outsider",
      });

      const open = target === "dialog";
      trigger.focus();

      if (open) {
        fireEvent.click(trigger);
      }

      const focused = open
        ? await screen.findByLabelText("What did you find or do?")
        : trigger;

      focused.focus();
      answers.set(read, () => reread.promise);
      comeBack();
      await screen.findByText("Checking for updated reviews…");
      expect(document.body.textContent).not.toContain(REASON);
      expect(document.body.textContent).not.toContain("Ode Outsider");

      if (!open) {
        fireEvent.click(trigger);
      }

      expect(screen.queryByRole("dialog") !== null).toBe(open);
      reread.resolve(Response.json({ reviews: [review] }));
      await screen.findByText(REASON);
      expect(document.activeElement).toBe(focused);

      if (open) {
        press("Cancel");
      }

      await waitFor(() => expect(document.activeElement).toBe(trigger));
    },
  );

  it.each(["refocus", "invalidation"])(
    "blocks submit while %s rereads, then keeps confirming only the version the dialog showed",
    async (trigger) => {
      answer(read, { reviews: [participant] });
      answer(send, CHANGED, 409);
      show(<EmergencyReviews caseId={CASE} />);
      await screen.findByText(REASON);
      press("Review access by Ode Outsider");
      const dialog = await screen.findByRole("dialog");
      write("What did you find or do?", "I spoke with Ode.");

      const reread = Promise.withResolvers<Response>();
      answers.set(read, () => reread.promise);

      const submit = screen.getByRole<HTMLButtonElement>("button", {
        name: "Mark as reviewed",
      });

      const { form } = submit;
      assert.isNotNull(form);

      let refresh = Promise.resolve();

      if (trigger === "invalidation") {
        act(() => {
          refresh = invalidateAdminSurfaceQuery(getQueryClient(), "sealedCare");
        });
      } else {
        comeBack();
        await within(dialog).findByText("Checking for updated reviews…");
      }

      expect.soft(submit.disabled).toBe(true);
      expect.soft(document.body.textContent).not.toContain(REASON);
      expect.soft(document.body.textContent).not.toMatch(/Ode Outsider|Loss/);
      await act(async () => {
        fireEvent.submit(form);
      });
      expect(sent).not.toHaveBeenCalled();

      await act(async () => {
        reread.resolve(Response.json({ reviews: [takenOver] }));
        await refresh;
      });
      await screen.findByText(/They also took over this case/);
      expect(dialog.textContent).not.toContain("took over this case");
      expect(submit.disabled).toBe(false);

      answer(read, { reviews: [takenOver] });
      press("Mark as reviewed");
      await within(dialog).findByText("This changed. Read it again.");
      expect(dialog.textContent).toContain("They also took over this case");
      answer(send, { changed: true });
      answer(read, { reviews: [] });
      press("Mark as reviewed");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(sent.mock.calls).toEqual([
        [send, { note: "I spoke with Ode.", sawTakeOver: false }],
        [send, { note: "I spoke with Ode.", sawTakeOver: true }],
      ]);
    },
  );

  it("keeps the note and shows the take-over when the use changed since a participant read it", async () => {
    const dialog = await openReviewBeforeConflict();
    expect(dialog.textContent).not.toContain("took over this case");
    answer(read, { reviews: [takenOver] });
    press("Mark as reviewed");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This changed. Read it again.",
    );
    expect(dialog.textContent).toContain("They also took over this case");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("What did you find or do?")
        .value,
    ).toBe("I spoke with Ode.");
    answer(send, { changed: true });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.mock.calls.map(([, body]) => body)).toEqual([
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: true },
    ]);
  });

  it("confirms what the dialog showed, not what came while the review was open", async () => {
    const mine = { ...review, case_id: CASE, case_purpose: "Loss" };
    answer(read, { reviews: [{ ...mine, taken_over: false }] });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    const dialog = await screen.findByRole("dialog");
    write("What did you find or do?", "I spoke with Ode.");
    answer(read, { reviews: [{ ...mine, taken_over: true }] });
    comeBack();
    await screen.findByText(/took over this case/u);
    answer(send, { error: "x" }, 500);
    press("Mark as reviewed");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Your review may not be saved. Your note is kept; try again.",
    );
    expect(dialog.textContent).not.toContain("took over this case");
    answer(send, CHANGED, 409);
    press("Mark as reviewed");
    await screen.findByText("This changed. Read it again.");
    expect(dialog.textContent).toContain("They also took over this case");
    answer(send, { changed: true });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.mock.calls.map(([, body]) => body)).toEqual([
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: true },
    ]);
  });

  it("asks a participant to read again when the change arrives only after the refusal", async () => {
    const dialog = await openReviewBeforeConflict();
    answer(read, { error: "x" }, 500);
    press("Mark as reviewed");
    await within(dialog).findByText("This changed. Read it again.");
    answer(read, { reviews: [takenOver] });
    comeBack();
    await screen.findByText(/took over this case/u);
    expect(dialog.textContent).not.toContain("took over this case");
    press("Mark as reviewed");
    await waitFor(() =>
      expect(dialog.textContent).toContain("They also took over this case"),
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "This changed. Read it again.",
    );
    answer(send, { changed: true });
    answer(read, { reviews: [] });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.mock.calls.map(([, body]) => body)).toEqual([
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: true },
    ]);
  });

  it("shows a new use when somebody comes back, and takes the list away on a refusal", async () => {
    show(
      <main>
        <EmergencyReviews />
      </main>,
    );
    await waitFor(() => expect(kept()).toContain('"reviews":[]'));
    const wrapper = document.querySelector("main > div");
    expect(wrapper?.childNodes.length).toBe(0);
    expect(wrapper?.className).toContain("flex");
    expect(wrapper?.className).toContain("flex-col");
    expect(wrapper?.className).toContain("gap-6");
    expect(wrapper?.className).toContain("empty:hidden");
    answer(read, { reviews: [review] });
    comeBack();
    await screen.findByText(REASON);
    answer(read, { error: "x" }, 403);
    comeBack();
    await screen.findByText("Couldn’t load the reviews");
    expect(kept()).not.toContain(REASON);
  });

  it("links a participant to the case", async () => {
    answer(read, { reviews: [takenOver] });
    show(<EmergencyReviews />);
    const link = await screen.findByRole("link", { name: "Loss" });
    expect(link.getAttribute("href")).toBe(`/care/cases/${CASE}`);
    expect(screen.getByText(/They also took over this case/)).toBeTruthy();
  });

  it("moves focus to Retry when a failed refresh hides a focused Review trigger, or when Cancel or Escape closes an open review dialog during a refresh error", async () => {
    answer(read, { reviews: [review] });
    show(
      <main>
        <h1>Care</h1>
        <EmergencyReviews />
      </main>,
    );

    const trigger = await screen.findByRole("button", {
      name: "Review access by Ode Outsider",
    });

    trigger.focus();
    answer(read, { error: "x" }, 500);
    comeBack();
    const pageRetry = await screen.findByRole("button", { name: "Retry" });
    await waitFor(() => expect(document.activeElement).toBe(pageRetry));

    const pendingPageRetry = Promise.withResolvers<Response>();
    answers.set(read, () => pendingPageRetry.promise);
    fireEvent.click(pageRetry);
    await waitFor(() =>
      expect(pageRetry.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement).toBe(pageRetry);

    pendingPageRetry.resolve(Response.json({ error: "x" }, { status: 500 }));
    await waitFor(() =>
      expect(pageRetry.getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(document.activeElement).toBe(pageRetry);

    const pendingRefocusRetry = Promise.withResolvers<Response>();
    answers.set(read, () => pendingRefocusRetry.promise);
    comeBack();
    await waitFor(() =>
      expect(pageRetry.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement).toBe(pageRetry);

    pendingRefocusRetry.resolve(Response.json({ reviews: [review] }));

    const restored = await screen.findByRole("button", {
      name: "Review access by Ode Outsider",
    });

    await waitFor(() => expect(document.activeElement).toBe(restored));

    fireEvent.click(restored);
    const dialog = await screen.findByRole("dialog");
    answer(read, { error: "x" }, 500);
    comeBack();
    await within(dialog).findByRole("button", { name: "Retry" });

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const afterCancelRetry = await screen.findByRole("button", {
      name: "Retry",
    });

    await waitFor(() => expect(document.activeElement).toBe(afterCancelRetry));

    answer(read, { reviews: [review] });
    fireEvent.click(afterCancelRetry);

    const reopen = await screen.findByRole("button", {
      name: "Review access by Ode Outsider",
    });

    fireEvent.click(reopen);
    const secondDialog = await screen.findByRole("dialog");
    answer(read, { error: "x" }, 500);
    comeBack();

    const dialogRetry = await within(secondDialog).findByRole("button", {
      name: "Retry",
    });

    dialogRetry.focus();
    fireEvent.keyDown(dialogRetry, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const afterEscapeRetry = await screen.findByRole("button", {
      name: "Retry",
    });

    await waitFor(() => expect(document.activeElement).toBe(afterEscapeRetry));
  });

  it("keeps blocking Try again mounted during a no-data retry and lands focus on Try again when a refusal closes an open review dialog", async () => {
    answer(read, { error: "x" }, 500);
    show(
      <main>
        <h1>Care</h1>
        <EmergencyReviews />
      </main>,
    );

    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    tryAgain.focus();
    const pending = Promise.withResolvers<Response>();
    answers.set(read, () => pending.promise);
    fireEvent.click(tryAgain);

    await waitFor(() =>
      expect(tryAgain.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement).toBe(tryAgain);

    pending.resolve(Response.json({ reviews: [review] }));

    const trigger = await screen.findByRole("button", {
      name: "Review access by Ode Outsider",
    });

    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.click(trigger);
    await screen.findByRole("dialog");
    answer(read, { error: "x" }, 403);
    comeBack();

    const refusedTryAgain = await screen.findByRole("button", {
      name: "Try again",
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(refusedTryAgain));
  });

  it("hides earlier reviews immediately when sealed care is invalidated until the refresh finishes", async () => {
    answer(read, { reviews: [takenOver] });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);

    const reread = Promise.withResolvers<Response>();
    answers.set(read, () => reread.promise);
    let refresh = Promise.resolve();
    act(() => {
      refresh = invalidateAdminSurfaceQuery(getQueryClient(), "sealedCare");
    });

    expect(screen.queryByText(REASON)).toBeNull();
    expect(screen.queryByRole("link", { name: "Loss" })).toBeNull();
    expect(screen.getByText("Checking for updated reviews…")).toBeTruthy();

    await act(async () => {
      const updated = { ...review, reason: "New reason" };
      reread.resolve(Response.json({ reviews: [updated] }));
      await refresh;
    });
    await screen.findByText("New reason");
    expect(screen.queryByText(REASON)).toBeNull();
    expect(screen.queryByText("Checking for updated reviews…")).toBeNull();
  });
});
