// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import CheckInPage from "../../../../apps/missionary/app/check-in/page-client";
import { checkInSaveSchema } from "../../../../packages/api/src/check-in/answer";
import { retiredScopeResponse } from "../../../../packages/database/request-scope-headers";
import { sessionEndsAndThePersonReturns } from "../../helpers/session-return";
import {
  FIELD,
  OFFLINE,
  OWNER,
  denied,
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

describe("AL-2141: check-in access and session changes", () => {
  const { applySave, delayAnswer, getClient, openPage, page, server } =
    setupCheckIn();

  it("withholds the previous writer’s cached text while the next session is checked and refused", async () => {
    server.stored = written("Only for the previous writer", 1);
    const view = await openPage();
    expect(field().value).toBe("Only for the previous writer");

    server.readFailure = denied();
    view.rerender(page({ ...OWNER, userId: revision(2) }));
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect((await notice()).textContent).toMatch(/can’t open check-ins/);
    expect(document.body.innerHTML).not.toContain(
      "Only for the previous writer",
    );
  });

  it("does not send text if the write grant ends during a reservation", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    const view = await openPage();
    const spoken = listenToStatus();
    write("Still private");
    await wait(3000);
    view.rerender(page(OWNER, <CheckInPage />, false));
    expect(field().readOnly).toBe(true);
    server.before = () => null;
    await act(async () => reply.resolve(null));
    view.rerender(page());
    await wait(30_000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    expect(server.stored).toBeNull();
    expect(spoken).toEqual([]);
    await says(/Not saved\./);
  });

  it("does not flush a pending edit when Core withdraws read access", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    write("Private change");
    server.readFailure = denied();
    await act(async () => {
      await getClient().invalidateQueries();
    });
    expect((await notice()).textContent).toMatch(/can’t open check-ins/);
    await wait(30_000);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toEqual([]);
    expect(server.stored.text).toBe("Earlier");
  });

  it("rejects a late reservation after switching tenants", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    const view = await openPage();
    write("Only mine");
    await wait(3000);
    getClient().clear();
    view.rerender(page({ ...OWNER, tenantId: revision(42) }));
    await says(/Nothing is saved\./);
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    expect(field().value).toBe("");
    expect(server.stored).toBeNull();
  });

  it("requires a deliberate retry when a reservation crosses a session end", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    write("Only mine");
    await wait(3000);
    sessionEndsAndThePersonReturns();
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    await says(/Not saved\./);
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("Only mine");
  });

  it.each(["session", "grant"])(
    "never resumes an away retry after a %s interruption without a new edit or explicit retry",
    async (interruption) => {
      server.before = OFFLINE;
      const view = await openPage();
      write("Not for a new session");
      view.rerender(page(OWNER, <p>Elsewhere</p>));
      await wait(1000);
      expect(server.saves).toHaveLength(1);
      server.before = () => null;

      if (interruption === "session") {
        sessionEndsAndThePersonReturns();
      } else {
        view.rerender(page(OWNER, <p>Elsewhere</p>, false));
        view.rerender(page(OWNER, <p>Elsewhere</p>));
      }

      await wait(30_000);
      view.rerender(page());
      await screen.findByLabelText(FIELD);
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      expect(server.stored).toBeNull();
      press("Try again");
      await says(/Draft saved/);
      expect(server.stored?.text).toBe("Not for a new session");
    },
  );

  it("clears the text when the organization or the person changes, and sends it nowhere (AC28-C30-04)", async () => {
    const view = await openPage();
    write("Only mine");
    server.stored = null;
    getClient().clear();
    view.rerender(
      page({ ...OWNER, tenantId: "00000000-0000-4000-8000-0000000000b2" }),
    );
    await waitFor(() => expect(field().value).toBe(""));
    await wait(30_000);
    expect(server.saves).toEqual([]);
    expect(document.body.innerHTML).not.toContain("Only mine");
  });

  it("keeps the text when something other than Core refuses the save", async () => {
    server.before = () =>
      new Response("<h1>Blocked</h1>", {
        status: 403,
        headers: { "content-type": "text/html" },
      });
    await openPage();
    write("Still mine");
    await wait(3000);
    await says(/Not saved\. Keep this tab open/);
    expect(field().value).toBe("Still mine");
    noNotice();
  });

  it.each(["GET", "PUT"])(
    "keeps permitted input when a proxy returns an unmarked JSON 403 on %s",
    async (method) => {
      const proxy = () =>
        Response.json({ error: "Blocked by proxy" }, { status: 403 });

      server.stored = written("Earlier", 1);
      await openPage();
      write("Only in this tab");

      if (method === "GET") {
        server.readFailure = proxy();
        await act(async () => {
          await getClient().invalidateQueries();
        });
        await wait(100);
        server.readFailure = null;
      } else {
        server.before = proxy;
        await wait(3000);
      }

      expect(field().value).toBe("Only in this tab");
      expect(document.body.textContent).not.toMatch(/can’t open check-ins/);
      server.before = () => null;
      await wait(15_000);
      await says(/Draft saved/);
      expect(server.stored.text).toBe("Only in this tab");
    },
  );

  it("clears pending input when the document scope is retired", async () => {
    server.before = () => retiredScopeResponse({ error: "Unauthorized" });
    await openPage();
    write("Retired scope");
    await wait(30_000);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(document.body.innerHTML).not.toContain("Retired scope");
    expect(server.saves).toHaveLength(1);
  });

  it("clears the text and says why once access has ended (AC28-C33-06)", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    server.before = denied;
    write("Earlier, more");
    await wait(3000);

    expect((await notice()).textContent).toMatch(
      /can’t open check-ins with this account/,
    );
    expect(document.body.innerHTML).not.toContain("Earlier");
  });

  it.each(["saved", "unsaved"])(
    "hides stale private data on a failed focus refresh with %s writing (AC28-Q08-03)",
    async (state) => {
      server.stored = written("Private saved text", 1);
      await openPage();
      const spoken = listenToStatus();

      if (state === "unsaved") {
        write("Pending changes");
      }

      server.readFailure = new Response(null, { status: 503 });
      fireEvent(window, new Event("visibilitychange"));
      await screen.findByText("We couldn’t load this");
      expect(document.body.innerHTML).not.toContain("Private saved text");
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      expect(spoken).not.toContain("Draft saved.");

      expect(screen.queryByLabelText<HTMLTextAreaElement>(FIELD)?.value).toBe(
        state === "unsaved" ? "Pending changes" : undefined,
      );

      server.readFailure = null;
      server.stored = written("Fresh from Core", 2);
      press("Try again");
      await waitFor(noNotice);
      expect(field().value).toBe(
        state === "unsaved" ? "Pending changes" : "Fresh from Core",
      );
    },
  );

  it.each(["immediately", "after another edit"])(
    "asks before deleting a save from a blank revision interrupted by reauthentication when cleared %s",
    async (when) => {
      server.emptyRevision = revision(1);
      const release = delayAnswer();
      await openPage();
      const spoken = listenToStatus();
      write("In flight");
      await wait(3000);
      expect(server.stored?.text).toBe("In flight");
      sessionEndsAndThePersonReturns();
      await release();
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      await says(/Not saved\./);

      if (when === "after another edit") {
        write("An edit after signing back in");
      }

      write("");
      await wait(3000);
      expect(server.saves).toMatchObject([
        { text: "In flight", expectedRevision: revision(1) },
        { text: "", expectedRevision: revision(1) },
      ]);
      expect(server.stored?.text).toBe("In flight");
      await says(/Choose whether to keep or delete/);
      expect(spoken).toEqual([]);
      press("Delete saved check-in");
      await says(/Nothing is saved\./);
      expect(server.saves.at(-1)).toMatchObject({
        text: "",
        expectedRevision: revision(101),
      });
      expect(server.stored).toBeNull();
    },
  );

  it("fences a delayed write from a blank revision after a session interruption", async () => {
    server.emptyRevision = revision(1);
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    write("In flight");
    await wait(3000);
    const delayed = checkInSaveSchema.parse(server.saves[0]);
    sessionEndsAndThePersonReturns();
    await act(async () => reply.reject(new TypeError("Lost reply")));
    server.before = () => null;
    await says(/Not saved\./);
    write("");
    await wait(3000);
    expect(server.saves[1]).toMatchObject({
      text: "",
      expectedRevision: revision(1),
    });
    expect(applySave(delayed).status).toBe(409);
    expect(server.stored).toBeNull();
    await says(/Nothing is saved\./);
  });
});
