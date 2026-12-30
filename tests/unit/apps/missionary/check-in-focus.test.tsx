// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { sessionEndsAndThePersonReturns } from "../../helpers/session-return";
import {
  FIELD,
  OFFLINE,
  OWNER,
  denied,
  field,
  listenToStatus,
  noNotice,
  press,
  revision,
  says,
  setupCheckIn,
  wait,
  write,
  written,
} from "./check-in-harness";

function holdNextDraftAnswer() {
  const original = globalThis.fetch;
  const pending = Promise.withResolvers<null>();
  const captured = Promise.withResolvers<null>();
  let hold = true;

  vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
    const response = await original(route, init);

    if (hold && init?.method === "GET" && !route.endsWith("/entry")) {
      hold = false;
      captured.resolve(null);
      await pending.promise;
    }

    return response;
  });

  return {
    captured: captured.promise,
    release: async () => await act(async () => pending.resolve(null)),
  };
}

async function holdFocusAnswer() {
  const held = holdNextDraftAnswer();
  fireEvent(window, new Event("visibilitychange"));
  await held.captured;

  return held.release;
}

describe("AL-2141: overlapping check-in reads and save replies", () => {
  const { delayAnswer, getClient, openPage, page, server } = setupCheckIn();

  async function startDraftSave() {
    server.stored = written("Original", 1);
    const view = await openPage();
    const spoken = listenToStatus();
    const releaseSave = delayAnswer();
    write("Still sending");
    await wait(3000);
    expect(server.stored.text).toBe("Still sending");

    return { releaseSave, spoken, view };
  }

  it.each(["before", "after"])(
    "withholds an intermediate draft when its GET finishes %s the blank conflict",
    async (order) => {
      server.stored = written("Original", 1);
      await openPage();
      const spoken = listenToStatus();
      server.stored = written("Deleted elsewhere", 2);
      const releaseRead = await holdFocusAnswer();
      server.stored = null;
      server.emptyRevision = revision(3);
      const releaseConflict = delayAnswer();
      write("Keep this edit");
      await wait(3000);
      expect(server.saves).toMatchObject([{ expectedRevision: revision(1) }]);

      if (order === "before") {
        await releaseRead();
      }

      expect(getClient().isFetching()).toBe(order === "before" ? 0 : 1);
      const verification = holdNextDraftAnswer();
      await releaseConflict();

      if (order === "after") {
        await releaseRead();
      }

      expect(document.body.textContent).not.toContain("Deleted elsewhere");
      expect(getClient().isFetching()).toBe(1);
      expect(field().value).toBe("Keep this edit");
      noNotice();
      await verification.release();
      await says(/There’s no saved check-in/);
      expect(document.body.textContent).not.toContain("Deleted elsewhere");
      expect(spoken).toEqual([]);
      press("Save my text");
      await says(/Draft saved/);
      expect(server.saves.at(-1)).toMatchObject({
        text: "Keep this edit",
        expectedRevision: revision(3),
      });
    },
  );

  it.each([
    ["visible", "before"],
    ["hidden", "before"],
    ["visible", "after"],
    ["hidden", "after"],
  ])(
    "sends a deletion in a %s tab when cleared %s the save reply despite a stalled replacement GET",
    async (visibility, when) => {
      const { releaseSave, spoken } = await startDraftSave();

      if (when === "before") {
        write("");
      }

      const releaseRead = await holdFocusAnswer();
      const verification = holdNextDraftAnswer();

      if (when === "after") {
        await releaseSave();
        await verification.captured;
        write("");
      }

      if (visibility === "hidden") {
        const hidden = vi
          .spyOn(document, "visibilityState", "get")
          .mockReturnValue("hidden");

        onTestFinished(() => hidden.mockRestore());
        fireEvent(document, new Event("visibilitychange"));
      }

      if (when === "before") {
        await releaseSave();
        await verification.captured;
      }

      if (visibility === "visible") {
        await wait(3000);
      }

      expect(server.saves).toMatchObject([
        { text: "Still sending", expectedRevision: revision(1) },
        { text: "", expectedRevision: revision(101) },
      ]);
      await waitFor(() => expect(server.stored).toBeNull());
      await verification.release();
      await releaseRead();
      await says(/Nothing is saved/);
      expect(field().value).toBe("");
      await waitFor(() =>
        expect(spoken).toEqual(["Your check-in is deleted."]),
      );
      noNotice();
    },
  );

  it("requires a choice when another device replaces the acknowledged draft before the queued clear", async () => {
    const { releaseSave, spoken } = await startDraftSave();
    write("");
    const releaseRead = await holdFocusAnswer();
    const verification = holdNextDraftAnswer();
    await releaseSave();
    await verification.captured;
    server.stored = written("Another device", 102);
    await wait(3000);
    await verification.release();
    await releaseRead();
    await says(/Choose whether to keep or delete/);
    expect(field().value).toBe("");
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(101),
    });
    expect(document.body.textContent).not.toContain("Still sending");
    expect(spoken).toEqual([]);
    press("Keep saved check-in");
    expect(field().value).toBe("Another device");
    expect(server.saves).toHaveLength(2);
  });

  it("keeps the queued deletion retryable when verification and the first delete fail", async () => {
    const { releaseSave, spoken } = await startDraftSave();
    write("");
    const releaseRead = await holdFocusAnswer();
    server.readFailure = new Response(null, { status: 503 });
    await releaseSave();
    server.before = OFFLINE;
    await releaseRead();
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    expect(server.saves[1]).toMatchObject({
      text: "",
      expectedRevision: revision(101),
    });
    expect(field().value).toBe("");
    expect(spoken).not.toContain("Draft saved.");
    expect(spoken).not.toContain("Your check-in is deleted.");
    server.readFailure = null;
    server.before = () => null;
    press("Try deleting again");
    await says(/Nothing is saved/);
    expect(server.saves[2]).toEqual(server.saves[1]);
    expect(server.stored).toBeNull();
    noNotice();
  });

  it.each(["saved", "conflict"])(
    "keeps the edit private until a failed verification of a %s reply is retried",
    async (result) => {
      server.stored = written("Original", 1);
      await openPage();
      const spoken = listenToStatus();
      const releaseSave = delayAnswer();
      write("Local writing");

      if (result === "conflict") {
        server.stored = written("Obsolete conflict", 2);
      }

      await wait(3000);
      const releaseRead = await holdFocusAnswer();
      server.readFailure = new Response(null, { status: 503 });
      await releaseSave();
      await releaseRead();
      await screen.findByText("We couldn’t load this");
      await wait(15_000);
      expect(field().value).toBe("Local writing");
      expect(document.body.textContent).not.toMatch(
        /Obsolete conflict|Draft saved/,
      );
      expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
      expect(spoken).toEqual([]);
      server.readFailure = null;

      if (result === "conflict") {
        server.stored = written("Fresh on retry", 3);
      }

      press("Try again");
      await says(result === "saved" ? /Draft saved/ : /Fresh on retry/);
      expect(field().value).toBe("Local writing");
      expect(server.saves).toHaveLength(1);
    },
  );

  it.each(["refusal", "tenant change"])(
    "does not send a queued clear after a %s during verification",
    async (change) => {
      const { releaseSave, spoken, view } = await startDraftSave();
      write("");
      const releaseRead = await holdFocusAnswer();

      if (change === "refusal") {
        server.readFailure = denied();
      }

      const verification = holdNextDraftAnswer();
      await releaseSave();
      await verification.captured;

      if (change === "tenant change") {
        getClient().clear();
        server.stored = null;
        view.rerender(page({ ...OWNER, tenantId: revision(4) }));
        await says(/Nothing is saved/);
      }

      await verification.release();
      await releaseRead();
      await wait(30_000);
      expect(screen.queryByLabelText<HTMLTextAreaElement>(FIELD)?.value).toBe(
        change === "refusal" ? undefined : "",
      );
      expect(document.body.innerHTML).not.toContain("Still sending");
      expect(server.saves).toHaveLength(1);
      expect(spoken).toEqual([]);
    },
  );

  it("does not acknowledge a delayed verification across a session interruption", async () => {
    const { releaseSave, spoken } = await startDraftSave();
    const releaseRead = await holdFocusAnswer();
    const verification = holdNextDraftAnswer();
    await releaseSave();
    await verification.captured;
    sessionEndsAndThePersonReturns();
    await verification.release();
    await releaseRead();
    await wait(30_000);
    expect(spoken).toEqual([]);
    expect(field().value).toBe("Still sending");
    expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
    expect(server.saves).toHaveLength(1);
  });

  it("does not offer a draft captured before another device deleted it", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseRead = await holdFocusAnswer();
    const releaseConflict = delayAnswer();
    server.stored = null;
    server.emptyRevision = revision(2);
    write("Keep this edit");
    await wait(3000);
    expect(server.saves).toHaveLength(1);
    expect(getClient().isFetching()).toBe(1);

    await releaseConflict();
    await releaseRead();
    await wait(100);
    expect(field().value).toBe("Keep this edit");
    expect(document.body.textContent).not.toContain("Original");
    expect(
      screen.queryByRole("button", { name: "Use the other text" }),
    ).toBeNull();
    press("Discard my text");
    await waitFor(() => expect(field().value).toBe(""));
    expect(server.saves).toHaveLength(1);
  });

  it("does not announce a delayed save when another device has already cleared it", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const spoken = listenToStatus();
    const releaseSave = delayAnswer();
    write("Keep this edit");
    await wait(3000);
    expect(server.stored.text).toBe("Keep this edit");
    server.stored = null;
    server.emptyRevision = revision(102);
    const releaseRead = await holdFocusAnswer();
    expect(getClient().isFetching()).toBe(1);

    await releaseSave();
    await releaseRead();
    await wait(100);
    expect(spoken).not.toContain("Draft saved.");
    expect(screen.getByRole("main").textContent).not.toContain("Draft saved");
    expect(field().value).toBe("Keep this edit");
    press("Discard my text");
    await waitFor(() => expect(field().value).toBe(""));
    expect(server.saves).toHaveLength(1);
  });

  it("confirms an unchanged save even if a focus read captured the previous revision", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseRead = await holdFocusAnswer();
    write("Current");
    await wait(3000);
    await releaseRead();
    await says(/Draft saved/);
    expect(field().value).toBe("Current");
    expect(server.saves).toHaveLength(1);
  });
});
