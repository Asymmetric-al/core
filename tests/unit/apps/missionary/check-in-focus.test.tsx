// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { CHECK_IN_KEY } from "../../../../apps/missionary/components/check-in-data";
import { sessionEndsAndThePersonReturns } from "../../helpers/session-return";
import {
  FIELD,
  OFFLINE,
  OWNER,
  delayEntryRefresh,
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

function holdNextAnswer(which: "draft" | "menu") {
  const original = globalThis.fetch;
  const pending = Promise.withResolvers<null>();
  const captured = Promise.withResolvers<null>();
  let hold = true;

  vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
    const response = await original(route, init);

    if (
      hold &&
      init?.method === "GET" &&
      route.endsWith("/entry") === (which === "menu")
    ) {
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

const holdNextDraftAnswer = () => holdNextAnswer("draft");

async function holdDraftRead(
  start: () => void = () => fireEvent(window, new Event("visibilitychange")),
) {
  const held = holdNextDraftAnswer();
  start();
  await held.captured;

  return held.release;
}

describe("AL-2141: overlapping check-in reads and save replies", () => {
  const { applySave, delayAnswer, getClient, openPage, page, refresh, server } =
    setupCheckIn();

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

  async function startClear() {
    server.stored = written("Deleted", 1);
    await openPage();
    const releaseClear = delayAnswer();
    write("");
    await wait(3000);
    expect(server.stored).toBeNull();

    return releaseClear;
  }

  async function holdWithdrawal() {
    server.offered = false;
    const menu = holdNextAnswer("menu");
    write("");
    await wait(3100);
    await menu.captured;
    expect(server.emptyRevision).toBe(revision(101));

    return menu.release;
  }

  async function clearWithWithdrawalHeld() {
    server.stored = written("Original", 1);
    await openPage();

    return await holdWithdrawal();
  }

  it("accepts a fresh edit on a reopened blank after leaving and returning before the old menu replies", async () => {
    server.stored = written("Original", 1);
    const view = await openPage();
    const releaseMenu = await holdWithdrawal();
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(100);
    server.offered = true;
    view.rerender(page());
    await screen.findByLabelText(FIELD);
    write("Edited on return");
    await releaseMenu();
    await wait(3100);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Edited on return",
      expectedRevision: revision(101),
    });
    expect(server.stored?.text).toBe("Edited on return");
    await says(/Draft saved/);
  });

  it.each([true, false])(
    "keeps an unsent edit on a failed save’s base local after withdrawal, with writing restored %s",
    async (restore) => {
      const releaseMenu = await clearWithWithdrawalHeld();
      server.before = OFFLINE;
      write("First replacement");
      await wait(3100);
      await says(/couldn’t confirm the save/);
      write("New local version");
      server.before = () => null;
      await releaseMenu();
      await says(/Writing is closed/);
      expect(field().readOnly).toBe(true);
      expect(field().value).toBe("New local version");
      server.offered = restore;
      await wait(16_000);
      expect(server.saves.map((save) => save.text)).toEqual([
        "",
        "First replacement",
      ]);
      expect(server.stored).toBeNull();
      expect(field().readOnly).toBe(true);
      expect(field().value).toBe("New local version");
    },
  );

  it("keeps the later edit private when the first replacement fails after the menu closes writing", async () => {
    const releaseMenu = await clearWithWithdrawalHeld();
    const first = Promise.withResolvers<Response>();
    server.before = () => first.promise;
    write("First replacement");
    await wait(3100);
    write("Only here");
    await releaseMenu();
    await says(/Writing is closed/);
    server.before = () => null;
    await act(async () => first.resolve(new Response(null, { status: 503 })));
    server.offered = true;
    await wait(32_000);
    expect(server.saves.map((save) => save.text)).toEqual([
      "",
      "First replacement",
    ]);
    expect(field().value).toBe("Only here");
    expect(field().readOnly).toBe(true);
    expect(server.stored).toBeNull();
  });

  it.each(["read-only", "not offered"])(
    "does not flush a private edit when a %s read is followed by restored writing",
    async (state) => {
      server.stored = written("Original", 1);
      await openPage();
      write("Only here");
      server.offered = false;

      if (state === "not offered") {
        server.stored = null;
      }

      await refresh();
      expect(field().readOnly).toBe(true);
      server.offered = true;
      await refresh();
      await wait(16_000);
      expect(server.saves).toEqual([]);
      expect(field().value).toBe("Only here");
      press("Discard my text");
      expect(field().value).toBe(state === "read-only" ? "Original" : "");
    },
  );

  function saveElsewhere(text: string, base: number) {
    const saved = applySave({
      text,
      expectedRevision: revision(base),
      operationId: crypto.randomUUID(),
    });

    expect(saved.status).toBe(200);
  }

  function reopen(origin: string) {
    server.offered = true;

    if (origin === "draft" || origin === "another clear") {
      saveElsewhere("Other device", 101);
    }

    if (origin === "another clear") {
      saveElsewhere("", 102);
    } else if (origin === "expiry") {
      server.emptyRevision = null;
      server.operationId = null;
      server.acceptedBase = null;
    }

    fireEvent(window, new Event("visibilitychange"));
  }

  async function eraseReplacementBeforeClearReply() {
    server.stored = written("Deleted", 1);
    const view = await openPage();
    const releaseClear = delayAnswer();
    write("");
    await wait(3000);
    write("Temporary");
    write("");
    await releaseClear();
    await says(/Nothing is saved/);
    expect(server.saves).toHaveLength(1);

    return view;
  }

  it.each(["focus", "reopen"])(
    "reserves again when a %s read finds an expired clear after the replacement was erased",
    async (when) => {
      const view = await eraseReplacementBeforeClearReply();

      if (when === "reopen") {
        view.rerender(page(OWNER, <p>Elsewhere</p>));
        await wait(100);
      }

      reopen("expiry");

      if (when === "reopen") {
        view.rerender(page());
        await screen.findByLabelText(FIELD);
      } else {
        await wait(100);
      }

      expect(server.reads).toBe(2);
      write("New check-in");
      await wait(3100);
      expect(server.saves.slice(1)).toMatchObject([
        { text: "", expectedRevision: null },
        { text: "New check-in", expectedRevision: revision(102) },
      ]);
      expect(server.stored?.text).toBe("New check-in");
      await says(/Draft saved/);
      noNotice();
    },
  );

  it("keeps the acknowledged clear revision when only the cached answer becomes empty", async () => {
    await eraseReplacementBeforeClearReply();
    getClient().setQueryData(CHECK_IN_KEY, {
      state: "offered",
      keptDays: server.keptDays,
      draft: null,
    });
    await wait(100);
    expect(server.reads).toBe(1);
    write("New check-in");
    await wait(3100);
    expect(server.saves.slice(1)).toMatchObject([
      { text: "New check-in", expectedRevision: revision(101) },
    ]);
    await says(/Draft saved/);
    noNotice();
  });

  it("keeps a pending reservation identity across a fresh empty read after erasing the text", async () => {
    await openPage();
    server.before = OFFLINE;
    write("Temporary");
    await wait(3100);
    await says(/Not saved/);
    write("");
    server.before = () => null;
    await refresh();
    expect(server.saves).toHaveLength(1);
    write("New check-in");
    await wait(3100);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.stored?.text).toBe("New check-in");
    await says(/Draft saved/);
    noNotice();
  });

  it("preserves an edit started on a fresh draft after an older verification has finished", async () => {
    const releaseClear = await startClear();
    const releaseRead = await holdDraftRead();
    const verification = holdNextDraftAnswer();
    const releaseMenu = delayEntryRefresh();
    await releaseClear();
    await verification.captured;
    await verification.release();
    await releaseRead();
    await says(/Nothing is saved/);
    reopen("draft");
    await wait(100);
    expect(field().value).toBe("Other device");
    write("New edit");
    await releaseMenu("not_offered");
    expect(field().readOnly).toBe(false);
    expect(getClient().isFetching()).toBe(0);
    await wait(3100);
    expect(server.saves.at(-1)).toMatchObject({
      text: "New edit",
      expectedRevision: revision(102),
    });
    await says(/Draft saved/);
  });

  it.each(["another clear", "the same revision reopened"])(
    "keeps an older unsent replacement private across %s and a stalled recheck",
    async (origin) => {
      const releaseMenu = await clearWithWithdrawalHeld();
      server.before = OFFLINE;
      write("First replacement");
      await wait(3100);
      await says(/couldn’t confirm the save/);
      write("Only on the earlier version");
      server.before = () => null;
      reopen(origin);
      await wait(100);
      const verification = holdNextDraftAnswer();
      await releaseMenu();
      await wait(16_000);
      expect(server.saves.map((save) => save.text)).toEqual([
        "",
        "First replacement",
      ]);
      expect(field().value).toBe("Only on the earlier version");
      expect(field().readOnly).toBe(true);
      await verification.release();
      await wait(16_000);
      expect(server.saves).toHaveLength(2);
      press("Discard my text");
      await says(/Nothing is saved/);
    },
  );

  it.each([
    ["another clear", 103],
    ["expiry", 102],
    ["the same revision reopened", 101],
    ["draft", 102],
  ] as const)(
    "does not close an edit started after %s when the earlier menu reply arrives",
    async (origin, expected) => {
      const releaseMenu = await clearWithWithdrawalHeld();
      reopen(origin);
      await wait(100);
      expect(field().value).toBe(origin === "draft" ? "Other device" : "");
      write("Edited on the new version");
      const verification = holdNextDraftAnswer();
      await releaseMenu();
      await wait(3100);
      expect(server.saves.at(-1)).toMatchObject({
        text: "Edited on the new version",
        expectedRevision: revision(expected),
      });
      await verification.release();
      await says(/Draft saved/);
      expect(field().value).toBe("Edited on the new version");
      expect(server.stored?.text).toBe("Edited on the new version");
    },
  );

  it.each([
    ["another clear", 103],
    ["expiry", 102],
    ["the same revision reopened", 101],
  ] as const)(
    "delivers a queued clear when a stale menu predates the blank from %s",
    async (origin, expected) => {
      const releaseMenu = await clearWithWithdrawalHeld();
      reopen(origin);
      await wait(100);
      expect(server.reads).toBe(2);
      expect(field().readOnly).toBe(false);
      const delayed = Promise.withResolvers<null>();

      server.before = async (sent) => {
        const response = applySave(sent);

        if (sent.expectedRevision) {
          await delayed.promise;
        }

        return response;
      };

      write("Save then delete");
      await wait(3100);
      expect(server.stored?.text).toBe("Save then delete");
      const replacement = server.stored?.revision;
      expect(server.saves.at(-1)?.expectedRevision).toBe(revision(expected));
      write("");
      await releaseMenu();
      await wait(100);
      server.before = () => null;
      await act(async () => delayed.resolve(null));
      await wait(32_000);
      expect(server.saves.at(-1)).toMatchObject({
        text: "",
        expectedRevision: replacement,
      });
      expect(server.stored).toBeNull();
      await says(/Nothing is saved/);
      noNotice();
    },
  );

  it("delivers a queued clear after withdrawal races its save without a newer focus read", async () => {
    const releaseMenu = await clearWithWithdrawalHeld();
    server.offered = true;
    const releaseSave = delayAnswer();
    write("Save then delete");
    await wait(3100);
    expect(server.stored?.text).toBe("Save then delete");
    write("");
    await releaseMenu();
    await releaseSave();
    await wait(32_000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    expect(server.stored).toBeNull();
    await says(/Nothing is saved/);
    noNotice();
  });

  it.each([
    ["before", "before"],
    ["before", "after"],
    ["after", "before"],
    ["after", "after"],
  ])(
    "stays blank when a replacement is erased %s the clear reply and the menu answers %s verification",
    async (erase, order) => {
      const releaseClear = await startClear();
      write("Temporary");

      if (erase === "before") {
        write("");
      }

      const releaseMenu = delayEntryRefresh();
      const releaseRead = await holdDraftRead();
      const verification = holdNextDraftAnswer();
      await releaseClear();
      await verification.captured;

      if (order === "before") {
        await releaseMenu();
      }

      if (erase === "after") {
        write("");
      }

      await wait(3500);
      expect(field().value).toBe("");
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      expect(server.saves).toHaveLength(1);
      await verification.release();
      await releaseRead();

      if (order === "after") {
        await releaseMenu();
      }

      await says(/Nothing is saved/);
      expect(field().value).toBe("");
      noNotice();
    },
  );

  it("forgets the deleted draft when writing closes before the clear reaches the server", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const delivery = Promise.withResolvers<null>();
    server.before = () => delivery.promise;
    write("");
    await wait(3100);
    expect(server.saves.map((save) => save.text)).toEqual([""]);
    write("Only here");
    server.offered = false;
    await refresh();
    expect(field().readOnly).toBe(true);
    expect(field().value).toBe("Only here");
    await act(async () => delivery.resolve(null));
    expect(server.stored).toBeNull();
    expect(field().value).toBe("Only here");
    press("Discard my text");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
    await screen.findByText("Check-ins aren’t available");
    expect(server.saves).toHaveLength(1);
  });

  it("keeps the other device’s later revision when a withdrawn writer discards a replacement", async () => {
    const releaseClear = await startClear();
    write("Only here");
    server.stored = written("After deletion", 102);
    server.emptyRevision = null;
    server.offered = false;
    await refresh();
    expect(field().readOnly).toBe(true);
    await releaseClear();
    await wait(50);
    expect(field().value).toBe("Only here");
    press("Discard my text");
    expect(field().value).toBe("After deletion");
    expect(field().readOnly).toBe(true);
    expect(server.saves).toHaveLength(1);
  });

  it("does not reveal the pre-clear draft when withdrawal lets the writer discard a replacement during verification", async () => {
    const releaseClear = await startClear();
    write("Only here");
    const releaseRead = await holdDraftRead();
    server.offered = false;
    const verification = holdNextDraftAnswer();
    await releaseClear();
    await verification.captured;
    await says(/Check-ins aren’t available any more/);
    expect(field().value).toBe("Only here");
    expect(field().readOnly).toBe(true);
    press("Discard my text");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
    await releaseRead();
    await verification.release();
    await screen.findByText("Check-ins aren’t available");
    expect(server.saves).toHaveLength(1);
  });

  it("asks before deleting a different revision verified after a clear and an erased replacement", async () => {
    const releaseClear = await startClear();
    write("Temporary");
    write("");
    server.stored = written("Newer writing", 102);
    server.emptyRevision = null;
    await refresh();
    const verification = holdNextDraftAnswer();
    await releaseClear();
    await verification.captured;
    await wait(3500);
    expect(field().value).toBe("");
    expect(server.saves).toHaveLength(1);
    noNotice();
    await verification.release();
    await says(/Choose whether to keep or delete/);
    press("Keep saved check-in");
    expect(field().value).toBe("Newer writing");
    expect(server.saves).toHaveLength(1);
  });

  it.each(["before", "after"])(
    "rejects stale verification delivered %s the menu reports withdrawal",
    async (order) => {
      const releaseClear = await startClear();
      write("Only here");
      const releaseMenu = delayEntryRefresh();
      const releaseRead = await holdDraftRead();
      server.stored = written("Deleted on another device", 102);
      server.emptyRevision = null;
      const verification = holdNextDraftAnswer();
      await releaseClear();
      await verification.captured;
      server.stored = null;
      server.emptyRevision = revision(103);
      server.offered = false;

      if (order === "before") {
        await verification.release();
      }

      await releaseMenu("not_offered");
      await says(/Check-ins aren’t available any more/);
      expect(field().value).toBe("Only here");
      press("Discard my text");

      if (order === "after") {
        await verification.release();
      }

      await releaseRead();
      await wait(100);
      expect(screen.queryByLabelText(FIELD)).toBeNull();
      await screen.findByText("Check-ins aren’t available");
      expect(server.saves).toHaveLength(1);
    },
  );

  it("accepts a new read-only draft verified after a delayed refusal to clear an expired draft", async () => {
    server.stored = written("Expired", 1);
    await openPage();
    server.stored = null;
    server.offered = false;
    const releaseRefusal = delayAnswer();
    write("");
    await wait(3000);
    server.stored = written("Newer retained copy", 2);
    const verification = holdNextDraftAnswer();
    await releaseRefusal();
    await verification.captured;
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    await verification.release();
    await screen.findByLabelText(FIELD);
    expect(field().value).toBe("Newer retained copy");
    expect(field().readOnly).toBe(true);
    expect(server.saves).toHaveLength(1);
  });

  it.each(["before", "after", "on return"])(
    "hides an intermediate draft across a refused clear with GET delivery %s",
    async (order) => {
      server.stored = written("Original", 1);
      const view = await openPage();
      const delivery = Promise.withResolvers<null>();
      server.before = () => delivery.promise;
      write("");
      await wait(3000);
      expect(server.saves).toMatchObject([{ expectedRevision: revision(1) }]);
      server.stored = written("Expired elsewhere", 2);

      if (order === "on return") {
        view.rerender(page(OWNER, <p>Elsewhere</p>));
        await wait(50);
      }

      const releaseRead = await holdDraftRead(
        order === "on return" ? () => view.rerender(page()) : undefined,
      );

      if (order === "before") {
        await releaseRead();
      }

      expect(getClient().isFetching()).toBe(order === "before" ? 0 : 1);
      server.stored = null;
      server.emptyRevision = revision(3);
      server.offered = false;
      const verification = holdNextDraftAnswer();
      await act(async () => delivery.resolve(null));

      if (order !== "before") {
        await releaseRead();
      }

      await wait(100);
      expect(
        screen.queryByLabelText<HTMLTextAreaElement>(FIELD)?.value,
      ).toBeUndefined();
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      await verification.captured;
      await verification.release();
      await screen.findByText("Check-ins aren’t available");
      expect(server.saves).toHaveLength(1);
    },
  );

  it.each([
    ["stalled", ""],
    ["finished", ""],
    ["idle", ""],
    ["stalled", "Replacement"],
    ["idle", "Replacement"],
  ])(
    "delivers the queued edit after a failed focus read with the retry %s and text “%s”",
    async (retry, next) => {
      const { releaseSave, spoken } = await startDraftSave();
      write(next);
      server.readFailure = new Response(null, { status: 503 });
      fireEvent(window, new Event("visibilitychange"));
      await screen.findByText("We couldn’t load this");
      server.readFailure = null;

      const releaseRetry =
        retry === "idle"
          ? null
          : await holdDraftRead(() => {
              press("Try again");
            });

      if (retry === "finished") {
        await releaseRetry?.();
      }

      const verification = retry === "stalled" ? holdNextDraftAnswer() : null;
      await releaseSave();
      await verification?.captured;
      await wait(3500);
      expect(server.saves).toMatchObject([
        { text: "Still sending", expectedRevision: revision(1) },
        { text: next, expectedRevision: revision(101) },
      ]);
      expect(server.stored).toEqual(next ? written(next, 102) : null);
      await verification?.release();

      if (retry === "stalled") {
        await releaseRetry?.();
      }

      await says(next ? /Draft saved/ : /Nothing is saved/);
      expect(field().value).toBe(next);
      expect(spoken).toEqual([
        next ? "Draft saved." : "Your check-in is deleted.",
      ]);
      noNotice();
    },
  );

  it.each(["before", "after"])(
    "withholds an intermediate draft when its GET finishes %s the blank conflict",
    async (order) => {
      server.stored = written("Original", 1);
      await openPage();
      const spoken = listenToStatus();
      server.stored = written("Deleted elsewhere", 2);
      const releaseRead = await holdDraftRead();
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

      const releaseRead = await holdDraftRead();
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
    const releaseRead = await holdDraftRead();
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
    const releaseRead = await holdDraftRead();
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
      const releaseRead = await holdDraftRead();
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
      const releaseRead = await holdDraftRead();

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
    const releaseRead = await holdDraftRead();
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
    const releaseRead = await holdDraftRead();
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
    const releaseRead = await holdDraftRead();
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
    const releaseRead = await holdDraftRead();
    write("Current");
    await wait(3000);
    await releaseRead();
    await says(/Draft saved/);
    expect(field().value).toBe("Current");
    expect(server.saves).toHaveLength(1);
  });
});
