// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  FIELD,
  OFFLINE,
  field,
  listenToStatus,
  press,
  revision,
  says,
  setupCheckIn,
  wait,
  write,
  written,
} from "./check-in-harness";

describe("AL-2141: a missionary's private check-in", () => {
  const { getClient, openPage, page, server } = setupCheckIn();

  it("hydrates the loading page without replacing it when the session has ended", () => {
    const errors: unknown[] = [];
    const container = document.createElement("div");
    container.innerHTML = renderToString(page());
    document.body.append(container);

    const loading = screen.getByRole("status", {
      name: "Loading your check-in",
    });

    render(page(null), {
      container,
      hydrate: true,
      onRecoverableError(error) {
        errors.push(error);
      },
    });

    expect(errors).toEqual([]);
    expect(loading.isConnected).toBe(false);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.reads).toBe(0);
  });

  it("opens without a write, reserves on the first edit and announces only acknowledged text (AC28-C30-01, AC28-C30-02)", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    const spoken = listenToStatus();
    expect(field().value).toBe("");
    await says(/Nothing is saved\./);
    await wait(5000);
    expect(server.saves).toEqual([]);

    write("Tired.\nBut glad.");
    await says(/Saving…/);
    expect(server.saves).toEqual([]);
    await wait(3000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    expect(server.saves[0]?.operationId).toBeTypeOf("string");
    expect(document.body.textContent).toMatch(/Saving…/);
    expect(document.body.textContent).not.toMatch(/Draft saved/);

    const saved = Promise.withResolvers<null>();
    server.before = () => saved.promise;
    await act(async () => reply.resolve(null));
    await wait(1500);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Tired.\nBut glad.",
      expectedRevision: revision(101),
    });
    expect(server.saves[1]?.operationId).not.toBe(server.saves[0]?.operationId);
    expect(spoken).toEqual([]);
    await says(/Saving…/);
    await act(async () => saved.resolve(null));
    await says(/Draft saved Dec 27, 2026/);
    await says(/your access ends on Mar 27, 2027.*\d:\d\d/);
    await says(/Core deletes it during a later cleanup/);
    expect(field().value).toBe("Tired.\nBut glad.");
    await wait(20_000);
    expect(server.saves).toHaveLength(2);
    expect(spoken).toEqual(["Draft saved."]);
  });

  it("shows the stored text, saves changes on its revision, and deletes it once it is cleared", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    expect(field().value).toBe("Earlier");
    write("Earlier and later");
    fireEvent.blur(field());
    await waitFor(() => expect(server.stored?.text).toBe("Earlier and later"));
    expect(server.saves).toMatchObject([
      { text: "Earlier and later", expectedRevision: revision(1) },
    ]);
    await says(/Draft saved/);

    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    expect(server.stored).toBeNull();
  });

  it("uses the blank revision from a read and then from an acknowledged clear without reserving again", async () => {
    server.emptyRevision = revision(1);
    await openPage();
    write("New writing");
    await wait(3000);
    expect(server.saves).toMatchObject([
      { text: "New writing", expectedRevision: revision(1) },
    ]);
    await says(/Draft saved/);
    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    write("After clearing");
    await wait(3000);
    expect(server.saves).toMatchObject([
      { text: "New writing", expectedRevision: revision(1) },
      { text: "", expectedRevision: revision(101) },
      { text: "After clearing", expectedRevision: revision(102) },
    ]);
    await says(/Draft saved/);
  });

  it("keeps one save under way, and then sends what was written meanwhile on the new revision", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = (sent) => (sent.expectedRevision ? reply.promise : null);
    await openPage();
    write("One");
    await wait(3000);
    write("One two");
    fireEvent.blur(field());
    await wait(6000);
    expect(server.saves).toHaveLength(2);

    server.before = () => null;
    await act(async () => reply.resolve(null));
    await says(/Saving…/);
    expect(field().value).toBe("One two");
    await wait(3000);
    await says(/Draft saved/);
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: null },
      { text: "One", expectedRevision: revision(101) },
      { text: "One two", expectedRevision: revision(102) },
    ]);
    expect(new Set(server.saves.map((save) => save.operationId)).size).toBe(3);
  });

  it("counts like Core, never cuts the text and says how much is too much (AC28-C33-03)", async () => {
    await openPage();
    expect(
      screen.getByRole("textbox", {
        name: "Your check-in",
        description: /Write up to 4,000 characters/,
      }),
    ).toBe(field());
    expect(field().hasAttribute("maxlength")).toBe(false);
    write("🙂".repeat(3599));
    expect(document.body.textContent).not.toMatch(/of 4,000 characters/);
    write("🙂".repeat(3600));
    await says(/3,600 of 4,000 characters/);

    const long = "🙂".repeat(4002);
    write(long);
    await says(/Not saved\. This is 2 characters over the limit of 4,000/);
    expect(field().value).toBe(long);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByRole("textbox", {
        name: "Your check-in",
        description: /2 characters over the limit of 4,000/,
      }),
    ).toBe(field());
    await wait(20_000);
    fireEvent.blur(field());
    expect(server.saves).toEqual([]);

    write("🙂".repeat(4000));
    await wait(3000);
    await says(/Draft saved/);
    expect(field().getAttribute("aria-invalid")).toBeNull();
  });

  it("saves while an input method is composing, and says so (AC28-C30-02, AC28-C33-03)", async () => {
    await openPage();
    fireEvent.compositionStart(field());
    write("日本");
    await wait(3000);
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: null },
      { text: "日本", expectedRevision: revision(101) },
    ]);
    await says(/Draft saved/);

    for (const text of [
      "日本ご",
      "日本語",
      "日本語を",
      "日本語をか",
      "日本語を書",
    ]) {
      fireEvent.compositionStart(field());
      write(text);
      await wait(1000);
      fireEvent.compositionEnd(field());
    }

    expect(server.saves).toHaveLength(3);
    await wait(3000);
    expect(server.stored?.text).toBe("日本語を書");
    await says(/Draft saved/);
  });

  it("speaks the first save, a failure and the recovery, and stays quiet in between (AC28-C33-06)", async () => {
    await openPage();
    const spoken = listenToStatus();

    for (const text of ["One", "One two", "One two three"]) {
      write(text);
      await wait(5000);
    }

    expect(spoken).toEqual(["Draft saved."]);
    server.before = OFFLINE;
    write("One two three four");
    await wait(40_000);
    server.before = () => null;
    await wait(20_000);
    write("x".repeat(3601));
    write("x".repeat(3602));
    fireEvent.compositionStart(field());
    write("x".repeat(4001));
    fireEvent.compositionEnd(field());
    await wait(5000);
    expect(spoken).toEqual([
      "Draft saved.",
      "Not saved. Keep this tab open. We couldn’t confirm the save.",
      "Draft saved.",
      "400 or fewer characters left.",
      "Not saved. This is over the limit of 4,000 characters.",
    ]);
  });

  it.each([
    [90, "90 days"],
    [1, "1 day"],
  ])(
    "explains privacy and that a check-in is kept for %i days before anything is written (AC28-C30-05, AC28-C33-05)",
    async (days, spoken) => {
      server.keptDays = days;
      await openPage();
      const guidance = screen.getByRole("region", { name: "Before you write" });

      for (const text of [
        /Only you can open your check-in in Core/,
        /Private doesn’t mean secret/,
        /Leave out medical and counseling matters/,
        /Core doesn’t check your text for these/,
        new RegExp(
          `You lose access to your check-in ${spoken} after you last change it`,
        ),
        /Core deletes it during a later cleanup/,
      ]) {
        expect(guidance.textContent).toMatch(text);
      }
    },
  );

  it("offers no field while check-ins are off, and a retry when they can't be read (AC28-C33-05, AC28-C33-06)", async () => {
    server.offered = false;
    const view = render(page());
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    view.unmount();
    getClient().clear();

    server.offered = true;
    server.readFailure = new Response(null, { status: 503 });
    render(page());
    await screen.findByText("We couldn’t load this");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    server.readFailure = null;
    press("Try again");
    await screen.findByLabelText(FIELD);
  });
});
