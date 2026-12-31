// @vitest-environment jsdom

import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  FIELD,
  field,
  listenToStatus,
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

describe("AL-2141: check-in conflicts and competing reads", () => {
  const { applySave, delayAnswer, openPage, refresh, server } = setupCheckIn();

  it("shows both texts on a conflict, as plain text, and replaces the other only when told to (AC28-C30-03, AC28-C33-04)", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("Mine");
    server.stored = written("<b>Theirs</b>\nhttps://example.org", 2);
    await wait(3000);
    const alert = await notice();
    expect(alert.textContent).toMatch(/Changed somewhere else/);
    expect(alert.textContent).not.toMatch(/Theirs/);
    const other = screen.getByRole("region", { name: /The other text/ });
    expect(within(other).getByText(/<b>Theirs<\/b>/).tagName).toBe("P");
    expect(within(other).queryByRole("link")).toBeNull();
    expect(field().value).toBe("Mine");
    await says(/Not saved\./);

    write("Mine, still");
    await wait(60_000);
    expect(server.saves).toHaveLength(1);
    expect(server.stored.text).toMatch(/Theirs/);

    press("Save my text");
    await says(/Draft saved/);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Mine, still",
      expectedRevision: revision(2),
    });
    noNotice();
  });

  it.each([
    ["save", "Mine", "", "Discard my text"],
    ["save", "Mine", "Latest", "Use the other text"],
    ["clear", "", "Latest", "Keep saved check-in"],
    ["conflict", "Mine", "", "Discard my text"],
  ])(
    "keeps local input when a late %s response disagrees with a newer read (%s → %s)",
    async (outcome, mine, latest, choice) => {
      const release = delayAnswer();
      server.stored = written("First", 1);
      await openPage();
      const spoken = listenToStatus();

      if (outcome === "conflict") {
        server.stored = written("Obsolete conflict", 2);
      }

      write(mine);
      await wait(3000);
      expect(server.saves).toHaveLength(1);

      const newer = applySave({
        text: latest,
        expectedRevision: revision(outcome === "conflict" ? 2 : 101),
        operationId: crypto.randomUUID(),
      });

      expect(newer.status).toBe(200);
      await refresh();
      await release();
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      expect(field().value).toBe(mine);
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      expect(document.body.innerHTML).not.toContain("Obsolete conflict");
      expect(spoken).not.toContain("Draft saved.");
      expect(spoken).not.toContain("Your check-in is deleted.");
      press(choice);
      await waitFor(() => expect(field().value).toBe(latest));
    },
  );

  it.each(["save", "conflict"])(
    "keeps a late %s receipt from replacing a failed refresh with stale content",
    async (outcome) => {
      const release = delayAnswer();
      server.stored = written("First", 1);
      await openPage();
      const spoken = listenToStatus();

      if (outcome === "conflict") {
        server.stored = written("Obsolete conflict", 2);
      }

      write("Mine");
      await wait(3000);
      server.readFailure = new Response(null, { status: 503 });
      await refresh();
      await screen.findByText("We couldn’t load this");
      await release();
      await wait(100);
      expect(field().value).toBe("Mine");
      expect(screen.getByRole("main").textContent).toMatch(
        /couldn’t load this/,
      );
      expect(document.body.innerHTML).not.toContain("Obsolete conflict");
      expect(spoken).not.toContain("Draft saved.");
      server.readFailure = null;
      server.stored = written("Now current", 3);
      press("Try again");
      await screen.findByText("Now current");
      expect(field().value).toBe("Mine");
    },
  );

  it("recognizes a saved draft when the read after a failed refresh confirms its revision (REQ28-Q14)", async () => {
    server.stored = written("First", 1);
    await openPage();
    const release = delayAnswer();
    write("Mine");
    await wait(3000);
    expect(server.stored.text).toBe("Mine");
    server.readFailure = new Response(null, { status: 503 });
    await refresh();
    await screen.findByText("We couldn’t load this");
    await release();
    expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);

    server.readFailure = null;
    press("Try again");
    await says(/Draft saved/);
    noNotice();
    expect(field().value).toBe("Mine");
    expect(server.saves).toHaveLength(1);
  });

  it.each(["before", "after"])(
    "accepts a current save when a refresh reads the revision %s it commits",
    async (order) => {
      const reply = Promise.withResolvers<null>();
      server.stored = written("First", 1);
      await openPage();
      server.before = async (sent) => {
        const answer = order === "after" ? applySave(sent) : null;
        await reply.promise;

        return answer;
      };

      write("Mine");
      await wait(3000);
      await refresh();
      await act(async () => reply.resolve(null));
      await says(/Draft saved/);
      expect(field().value).toBe("Mine");
      expect(server.saves).toHaveLength(1);
      noNotice();
    },
  );

  it("takes the other text when the person chooses it", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("Mine");
    server.stored = written("Theirs", 2);
    await wait(3000);
    await notice();
    press("Use the other text");
    await waitFor(() => expect(field().value).toBe("Theirs"));
    await wait(20_000);
    expect(server.saves).toHaveLength(1);
    await says(/Draft saved/);
  });

  it.each([
    ["A newer draft", "Use the other text"],
    ["", "Discard my text"],
  ])(
    "resolves a conflict against the latest read when the choice is %s (%s)",
    async (latest, choice) => {
      server.stored = written("First", 1);
      await openPage();
      write("Mine");
      server.stored = written("Obsolete version", 2);
      await wait(3000);
      await screen.findByText("Obsolete version");
      applySave({
        text: latest,
        expectedRevision: revision(2),
        operationId: crypto.randomUUID(),
      });
      await refresh();
      expect(field().value).toBe("Mine");
      expect(document.body.innerHTML).not.toContain("Obsolete version");
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      press(choice);
      await waitFor(() => expect(field().value).toBe(latest));
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
    },
  );

  it("withholds the other text on a failed read and restores the choice only after a fresh read", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("Mine");
    server.stored = written("Obsolete version", 2);
    await wait(3000);
    await screen.findByText("Obsolete version");
    server.readFailure = new Response(null, { status: 503 });
    await refresh();
    expect(document.body.innerHTML).not.toContain("Obsolete version");
    expect(field().value).toBe("Mine");
    expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Use the other text" }),
    ).toBeNull();
    server.stored = written("Latest version", 3);
    server.readFailure = null;
    press("Try again");
    await screen.findByText("Latest version");
    press("Save my text");
    await says(/Draft saved/);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Mine",
      expectedRevision: revision(3),
    });
  });

  it("says that the saved text is gone rather than bringing it back unasked", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("First, more");
    server.stored = null;
    await wait(3000);

    expect((await notice()).textContent).toMatch(/There’s no saved check-in/);
    press("Save my text");
    await waitFor(() => expect(server.stored?.text).toBe("First, more"));
  });

  it.each([
    ["Discard my text", "before", "Mine"],
    ["Dismiss", "before", ""],
    ["Discard my text", "after", "Mine"],
    ["Dismiss", "after", ""],
  ])(
    "offers %s when a conflict arrives %s another device clears and check-ins turn off",
    async (action, when, mine) => {
      server.stored = written("First", 1);
      await openPage();
      const spoken = listenToStatus();
      const release = when === "after" ? delayAnswer() : null;
      write(mine);
      server.stored = written("Other device", 2);
      await wait(3000);

      if (!release) {
        await screen.findByText("Other device");
      }

      server.offered = false;
      expect(
        applySave({
          text: "",
          expectedRevision: revision(2),
          operationId: crypto.randomUUID(),
        }).status,
      ).toBe(200);
      await refresh();
      await release?.();
      await wait(30_000);
      expect(field().value).toBe(mine);
      expect(document.body.innerHTML).not.toContain("Other device");
      expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      press(action);
      await screen.findByText("Check-ins aren’t available");
      expect(screen.queryByLabelText(FIELD)).toBeNull();
      expect(server.saves).toHaveLength(1);
      expect(spoken).not.toContain("Your check-in is deleted.");
    },
  );

  it("respects a completed refresh that finds the original empty state again before the first save returns", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = async (sent) => {
      const response = applySave(sent);

      if (sent.expectedRevision) {
        await reply.promise;
      }

      return response;
    };

    await openPage();
    const spoken = listenToStatus();
    write("Late receipt");
    await wait(3000);
    expect(server.stored?.text).toBe("Late receipt");
    server.stored = null;
    server.operationId = null;
    server.acceptedBase = null;
    await refresh();
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(field().value).toBe("Late receipt");
    expect(server.saves).toHaveLength(2);
    expect(spoken).not.toContain("Draft saved.");
    press("Discard my text");
    expect(field().value).toBe("");
  });
});
