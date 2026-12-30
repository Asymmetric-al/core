// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { checkInSaveSchema } from "../../../../packages/api/src/check-in/answer";
import {
  OFFLINE,
  OWNER,
  field,
  listenToStatus,
  loseReply,
  noNotice,
  notice,
  press,
  revision,
  says,
  setupCheckIn,
  wait,
  write,
  written,
} from "./check-in-harness";

describe("AL-2141: clearing a check-in with pending saves", () => {
  const { applySave, getClient, openPage, page, read, server } = setupCheckIn();

  it("asks before deleting an unacknowledged draft and only deletes the revision the writer chose", async () => {
    server.after = loseReply;

    const view = await openPage();
    write("Delayed");
    await wait(3000);
    await says(/Not saved\./);
    server.after = () => null;
    write("");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(30_000);
    expect(server.stored?.text).toBe("Delayed");
    expect(server.saves).toHaveLength(3);

    view.rerender(page());
    await notice();
    expect(field().value).toBe("");
    await says(/Choose whether to keep or delete the saved check-in/);
    expect(
      screen.getByRole("region", { name: /The other text/ }).textContent,
    ).toContain("Delayed");
    applySave({
      text: "Newer",
      expectedRevision: revision(102),
      operationId: crypto.randomUUID(),
    });
    press("Delete saved check-in");
    await wait(30_000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    expect(server.stored?.text).toBe("Newer");
    await notice();
    press("Keep saved check-in");
    await waitFor(() => expect(field().value).toBe("Newer"));
    expect(server.saves).toHaveLength(4);
  });

  it("waits for an in-flight first save before clearing on its revision and only announces the clear", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = (sent) => (sent.expectedRevision ? reply.promise : null);
    await openPage();
    const spoken = listenToStatus();
    write("Still sending");
    await wait(3000);
    write("");
    await wait(3000);
    expect(server.saves).toHaveLength(2);
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(5000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    expect(server.stored).toBeNull();
    expect(spoken).toEqual(["Your check-in is deleted."]);
    await says(/Nothing is saved\./);
  });

  it.each(["before", "after"])(
    "does not restore cached text when a second edit is cleared %s the original clear reply",
    async (when) => {
      server.stored = written("Earlier", 1);
      const reply = Promise.withResolvers<null>();
      server.before = () => reply.promise;
      await openPage();
      write("");
      await wait(3000);
      write("Temporary");

      if (when === "before") {
        write("");
      }

      server.before = () => null;
      await act(async () => reply.resolve(null));

      if (when === "after") {
        write("");
      }

      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      expect(server.stored).toBeNull();
      expect(field().value).toBe("");
      await says(/Nothing is saved\./);
    },
  );

  it("fences delayed first text with a clear on the reserved revision, even after a lost reply and navigation", async () => {
    server.before = (sent) => (sent.expectedRevision ? OFFLINE() : null);
    const view = await openPage();
    const spoken = listenToStatus();
    write("Delayed");
    await wait(3000);
    await says(/Not saved\./);
    const delayed = checkInSaveSchema.parse(server.saves[1]);
    expect(delayed).toMatchObject({
      text: "Delayed",
      expectedRevision: revision(101),
    });
    write("");
    await wait(15_000);
    await says(/We couldn’t confirm deletion/);
    expect(server.saves[2]).toMatchObject({
      text: "",
      expectedRevision: revision(101),
    });
    expect(server.saves[2]?.operationId).not.toBe(delayed.operationId);
    server.before = () => null;
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(30_000);
    expect(server.saves).toHaveLength(4);
    expect(server.saves[3]).toEqual(server.saves[2]);
    expect(applySave(delayed).status).toBe(409);
    expect(server.stored).toBeNull();
    view.rerender(page());
    await says(/Nothing is saved\./);
    expect(field().value).toBe("");
    expect(spoken).not.toContain("Draft saved.");
  });

  it("knows its own deletion again when only the answer was lost", async () => {
    server.stored = written("Earlier", 1);
    server.after = loseReply;

    await openPage();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    expect(server.stored).toBeNull();
    server.after = () => null;
    write("New");
    await wait(15_000);
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("New");
    expect(document.body.textContent).not.toMatch(/somewhere else/);
  });

  it("does not restore the old copy when new writing on a recovered clear revision is then cleared too", async () => {
    server.stored = written("Removed", 1);
    server.after = loseReply;
    await openPage();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    const reply = Promise.withResolvers<null>();
    server.after = () => null;
    server.before = (sent) =>
      sent.expectedRevision === revision(101) ? reply.promise : null;
    write("Temporary");
    press("Try again");
    await wait(1000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Temporary",
      expectedRevision: revision(101),
    });
    write("");
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(field().value).toBe("");
    expect(server.stored).toBeNull();
    expect(server.saves).toHaveLength(4);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    await says(/Nothing is saved\./);
  });

  it("never reserves an empty edit after the first of two clears loses its reply", async () => {
    server.stored = written("Removed", 1);
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    server.after = loseReply;
    await openPage();
    write("");
    await wait(3000);
    write("Temporary");
    write("");
    await act(async () => reply.resolve(null));
    await says(/We couldn’t confirm deletion/);
    server.after = () => null;
    press("Try again");
    await wait(30_000);
    expect(server.saves).toHaveLength(2);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("");
    await says(/Nothing is saved\./);
  });

  it("reports another device’s clear without claiming it or offering a new save of empty text", async () => {
    server.stored = written("Earlier", 1);
    server.after = loseReply;
    await openPage();
    const spoken = listenToStatus();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    server.after = () => null;
    const other = crypto.randomUUID();
    applySave({
      text: "",
      expectedRevision: revision(101),
      operationId: other,
    });
    press("Try again");
    await wait(30_000);
    expect(server.operationId).toBe(other);
    expect((await notice()).textContent).toMatch(/nothing left to delete/i);
    expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
    expect(spoken).not.toContain("Your check-in is deleted.");
    press("Dismiss");
    await says(/Nothing is saved\./);
    expect(server.saves).toHaveLength(2);
  });

  it("keeps new writing local if someone else also cleared a draft after this device lost its clear reply", async () => {
    server.stored = written("Earlier", 1);
    server.after = loseReply;
    await openPage();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    server.after = () => null;
    applySave({
      text: "",
      expectedRevision: null,
      operationId: crypto.randomUUID(),
    });
    applySave({
      text: "Other",
      expectedRevision: revision(101),
      operationId: crypto.randomUUID(),
    });
    const other = crypto.randomUUID();
    applySave({
      text: "",
      expectedRevision: revision(102),
      operationId: other,
    });
    write("New");
    press("Try again");
    await wait(30_000);
    expect(server.operationId).toBe(other);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("New");
    expect((await notice()).textContent).toMatch(/There’s no saved check-in/);
    press("Save my text");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("New");
  });

  it.each(["first attempt", "exact retry"])(
    "clears the acknowledged draft when a slow focus read is canceled during the %s",
    async (attempt) => {
      const reply = Promise.withResolvers<null>();
      await openPage();
      const spoken = listenToStatus();
      write("Still sending");

      if (attempt === "exact retry") {
        server.after = loseReply;
        await wait(3000);
        await says(/Not saved\./);
        server.after = () => null;
      }

      server.before = (sent) => (sent.expectedRevision ? reply.promise : null);

      if (attempt === "exact retry") {
        press("Try again");
        await wait(50);
      } else {
        await wait(3000);
      }

      const first = checkInSaveSchema.parse(server.saves[1]);
      expect(first.text).toBe("Still sending");
      expect(server.saves.slice(1)).toEqual(
        attempt === "exact retry" ? [first, first] : [first],
      );
      write("");
      const pending = Promise.withResolvers<Response>();
      const original = globalThis.fetch;
      vi.stubGlobal("fetch", () => pending.promise);
      fireEvent(window, new Event("visibilitychange"));
      await wait(50);
      expect(getClient().isFetching()).toBe(1);
      vi.stubGlobal("fetch", original);
      server.before = () => null;
      await act(async () => reply.resolve(null));
      expect(getClient().isFetching()).toBe(0);
      await act(async () => pending.resolve(read()));
      await wait(5000);
      expect(server.saves.at(-1)).toMatchObject({
        text: "",
        expectedRevision: revision(102),
      });
      expect(server.stored).toBeNull();
      expect(field().value).toBe("");
      expect(spoken.at(-1)).toBe("Your check-in is deleted.");
      expect(spoken).not.toContain("Draft saved.");
      noNotice();
      await says(/Nothing is saved\./);
    },
  );
});
