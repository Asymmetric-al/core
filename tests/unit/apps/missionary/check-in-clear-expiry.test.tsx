// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CHECK_IN_KEY } from "@asym/database/hooks/check-in";
import {
  FIELD,
  OFFLINE,
  OWNER,
  noNotice,
  revision,
  says,
  setupCheckIn,
  wait,
  write,
  written,
} from "./check-in-harness";

describe("AL-2141: check-in reservations after clearing a draft", () => {
  const { delayAnswer, getClient, openPage, page, refresh, server } =
    setupCheckIn();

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

      server.offered = true;
      server.emptyRevision = null;
      server.operationId = null;
      server.acceptedBase = null;
      fireEvent(window, new Event("visibilitychange"));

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
});
