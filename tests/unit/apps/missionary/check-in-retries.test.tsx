// @vitest-environment jsdom

import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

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

describe("AL-2141: check-in reservations and save retries", () => {
  const {
    applySave,
    delayAnswer,
    getClient,
    loseReservationReply,
    openPage,
    page,
    refresh,
    server,
  } = setupCheckIn();

  it("retries a lost reservation only on its own operation and requires a choice after another device saves and clears", async () => {
    await openPage();
    const spoken = listenToStatus();
    server.before = loseReservationReply;
    write("Only on this device");
    await wait(3000);
    await says(/Not saved\./);
    expect(server.emptyRevision).toBe(revision(101));
    server.before = () => null;
    applySave({
      text: "Elsewhere",
      expectedRevision: revision(101),
      operationId: crypto.randomUUID(),
    });
    const other = crypto.randomUUID();
    applySave({
      text: "",
      expectedRevision: revision(102),
      operationId: other,
    });
    press("Try again");
    await wait(30_000);
    expect(server.saves).toHaveLength(2);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.operationId).toBe(other);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("Only on this device");
    expect(spoken).not.toContain("Draft saved.");
    await notice();
    press("Save my text");
    await wait(3000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Only on this device",
      expectedRevision: revision(103),
    });
    await says(/Draft saved/);
  });

  it("asks before writing on another device’s reservation without claiming a saved check-in was lost", async () => {
    await openPage();
    write("First local edit");
    const other = crypto.randomUUID();
    applySave({ text: "", expectedRevision: null, operationId: other });
    await wait(30_000);
    expect(server.operationId).toBe(other);
    expect(server.saves).toHaveLength(1);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("First local edit");
    expect((await notice()).textContent).not.toMatch(/is gone|was deleted/);
    press("Discard my text");
    expect(field().value).toBe("");
    write("Fresh choice");
    await wait(3000);
    await says(/Draft saved/);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Fresh choice",
      expectedRevision: revision(101),
    });
  });

  it("recovers the same reservation after losing only its acknowledgment", async () => {
    await openPage();
    server.before = loseReservationReply;
    write("No other edits");
    await wait(3000);
    await says(/Not saved\./);
    server.before = () => null;
    press("Try again");
    await says(/Draft saved/);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.saves[2]).toMatchObject({
      text: "No other edits",
      expectedRevision: revision(101),
    });
  });

  it.each(["pending reservation", "missing text"])(
    "keeps writing local on a mismatched acknowledgment (%s)",
    async (answer) => {
      server.before = (sent) => {
        if (answer === "pending reservation") {
          return Response.json(
            { state: "ready", revision: revision(1) },
            { status: 202 },
          );
        }

        return sent.expectedRevision === null
          ? null
          : Response.json({ keptDays: 90, draft: null });
      };

      await openPage();
      const spoken = listenToStatus();
      write("Still here");
      await wait(3000);
      expect(field().value).toBe("Still here");
      await says(/Not saved\./);
      expect(server.saves).toHaveLength(
        answer === "pending reservation" ? 1 : 2,
      );
      expect(spoken).not.toContain("Your check-in is deleted.");
      expect(spoken).not.toContain("Draft saved.");
    },
  );

  it.each([
    ["different text", "Mine", { draft: written("Unrelated", 2) }],
    [
      "both revisions",
      "Mine",
      { draft: written("Mine", 2), blankRevision: revision(3) },
    ],
    ["missing clear revision", "", { draft: null }],
    [
      "unchanged clear revision",
      "",
      { draft: null, blankRevision: revision(1) },
    ],
  ] as const)(
    "does not acknowledge a mismatched save receipt with %s",
    async (_case, text, receipt) => {
      server.stored = written("First", 1);
      server.before = () => Response.json({ keptDays: 90, ...receipt });
      await openPage();
      const spoken = listenToStatus();
      write(text);
      await wait(3000);
      expect(field().value).toBe(text);
      expect(screen.getByRole("main").textContent).toMatch(/couldn’t confirm/);
      expect(spoken).not.toContain("Draft saved.");
      expect(spoken).not.toContain("Your check-in is deleted.");
    },
  );

  it("says Not saved when Core can't be reached, keeps the text and tries again (AC28-C30-02, AC28-C30-04)", async () => {
    server.before = OFFLINE;
    const view = await openPage();
    write("Still here");
    await wait(3000);
    await says(/Not saved\. Keep this tab open/);
    expect(document.body.textContent).not.toMatch(/Draft saved/);
    expect(field().value).toBe("Still here");

    await wait(15_000);
    expect(server.saves).toHaveLength(2);
    server.before = () => null;
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("Still here");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    expect(server.stored).toBeNull();
    getClient().clear();
    view.rerender(
      page({ ...OWNER, tenantId: "00000000-0000-4000-8000-0000000000b2" }),
    );
    await says(/Nothing is saved\./);
  });

  it("never transmits cleared text when a reservation arrives late, even after leaving and returning", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    const view = await openPage();
    const spoken = listenToStatus();
    write("Delayed");
    await wait(3000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    write("");
    await says(/Nothing is saved\./);
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(30_000);
    view.rerender(page());
    await says(/Nothing is saved\./);
    expect(field().value).toBe("");
    expect(server.saves).toHaveLength(1);
    expect(spoken).toEqual([]);
    expect(server.stored).toBeNull();
  });

  it("retries exactly the same operation after a lost reply and accepts its receipt without writing twice", async () => {
    server.after = loseReply;
    await openPage();
    const spoken = listenToStatus();
    write("Sent once");
    await wait(3000);
    await says(/Not saved\./);
    const accepted = server.stored;
    expect(accepted?.text).toBe("Sent once");
    server.after = () => null;
    press("Try again");
    await says(/Draft saved/);
    await wait(30_000);
    expect(server.saves).toHaveLength(3);
    expect(server.saves[2]).toEqual(server.saves[1]);
    expect(server.stored).toEqual(accepted);
    expect(spoken.at(-1)).toBe("Draft saved.");
  });

  it("does not report success when Core rejects a reused operation ID", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    const spoken = listenToStatus();
    server.before = (sent) => {
      applySave({ ...sent, text: "Another draft" });

      return null;
    };

    write("Still local");
    await wait(3000);
    expect(field().value).toBe("Still local");
    expect((await notice()).textContent).toMatch(/Changed somewhere else/);
    expect(spoken).not.toContain("Draft saved.");
  });

  it.each(["Same", "Same, then more"])(
    "requires a choice before saving %s when another device wrote identical text after a lost reply",
    async (current) => {
      server.after = loseReply;
      await openPage();
      const spoken = listenToStatus();
      write("Same");
      await wait(3000);
      await says(/Not saved\./);
      server.after = () => null;
      const other = crypto.randomUUID();
      applySave({
        text: "Same",
        expectedRevision: revision(102),
        operationId: other,
      });
      write(current);
      press("Try again");
      await wait(30_000);
      expect(server.operationId).toBe(other);
      expect(server.saves).toHaveLength(3);
      expect((await notice()).textContent).toMatch(/Changed somewhere else/);
      expect(field().value).toBe(current);
      expect(spoken).not.toContain("Draft saved.");
      press("Use the other text");
      await waitFor(() => expect(field().value).toBe("Same"));
    },
  );

  it("knows its own operation again when only the answer was lost and newer writing is waiting", async () => {
    server.after = loseReply;

    await openPage();
    write("Sent once");
    await wait(3000);
    await says(/Not saved\./);
    server.after = () => null;
    write("Sent once, then more");
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("Sent once, then more");
    expect(server.saves.at(-1)?.expectedRevision).toBe(revision(102));
    expect(server.saves.at(-1)?.operationId).not.toBe(
      server.saves[1]?.operationId,
    );
    expect(document.body.textContent).not.toMatch(/somewhere else/);
  });

  it.each([
    ["Try saving again", "Still mine", /Draft saved/],
    ["Try deleting again", "", /Nothing is saved\./],
  ] as const)(
    "distinguishes retrying a read from %s when both fail",
    async (action, text, confirmation) => {
      server.stored = written("First", 1);
      await openPage();
      server.before = OFFLINE;
      write(text);
      await wait(3000);
      await says(/couldn’t confirm/);
      server.readFailure = new Response(null, { status: 503 });
      await refresh();
      expect(field().value).toBe(text);
      expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(
        1,
      );
      server.before = () => null;
      press(action);
      await says(confirmation);
      expect(server.stored?.text ?? "").toBe(text);
      noNotice();
    },
  );

  it.each(["before", "after"])(
    "saves only the replacement typed %s a cleared reservation returns",
    async (when) => {
      const release = delayAnswer();
      await openPage();
      const spoken = listenToStatus();
      write("Never send this");
      await wait(3000);
      expect(server.emptyRevision).toBe(revision(101));
      write("");
      await says(/Nothing is saved\./);

      if (when === "before") {
        write("Replacement");
        await wait(5000);
      }

      expect(server.saves).toHaveLength(1);
      await release();

      if (when === "after") {
        await wait(30_000);
        write("Replacement");
      }

      await wait(5000);
      expect(server.stored?.text).toBe("Replacement");
      expect(server.saves.filter((save) => save.text)).toMatchObject([
        { text: "Replacement", expectedRevision: revision(101) },
      ]);
      expect(spoken).toEqual(["Draft saved."]);
      noNotice();
    },
  );

  it("keeps the reservation identity after clearing a lost reply without retrying an empty edit", async () => {
    await openPage();
    server.before = loseReservationReply;
    write("Never send this");
    await wait(3000);
    await says(/Not saved\./);
    expect(server.emptyRevision).toBe(revision(101));
    write("");
    server.before = () => null;
    await wait(30_000);
    await says(/Nothing is saved\./);
    expect(server.saves).toHaveLength(1);
    write("Replacement");
    await wait(3000);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.saves[2]).toMatchObject({
      text: "Replacement",
      expectedRevision: revision(101),
    });
    expect(server.stored?.text).toBe("Replacement");
    await says(/Draft saved/);
    noNotice();
  });

  it("shows and clears a freshly read draft after abandoning a reservation with a lost reply", async () => {
    await openPage();
    server.before = loseReservationReply;
    write("Abandoned");
    await wait(3000);
    write("");
    server.before = () => null;
    applySave({
      text: "From elsewhere",
      expectedRevision: revision(101),
      operationId: crypto.randomUUID(),
    });
    await refresh();
    expect(field().value).toBe("From elsewhere");
    expect(server.saves).toHaveLength(1);
    write("");
    await wait(3000);
    expect(server.saves[1]).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    expect(server.stored).toBeNull();
    await says(/Nothing is saved\./);
  });
});
