// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import CheckInPage from "../../../../apps/missionary/app/check-in/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import {
  FIELD,
  OWNER,
  delayEntryRefresh,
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

describe("AL-2141: check-in availability and menu updates", () => {
  const {
    delayAnswer,
    getClient,
    loseReservationReply,
    openPage,
    page,
    refresh,
    server,
  } = setupCheckIn();

  it("retires the page and menu after the writer deletes the last retained check-in", async () => {
    server.stored = written("From before", 1);
    server.offered = false;
    render(
      page(
        OWNER,
        <AppShell role="missionary">
          <CheckInPage />
        </AppShell>,
      ),
    );
    await screen.findByRole("link", { name: "Check-in" });
    await screen.findByLabelText(FIELD);
    expect(field().value).toBe("From before");
    expect(field().readOnly).toBe(true);
    press("Delete saved check-in");
    await wait(3000);
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.queryByRole("link", { name: "Check-in" })).toBeNull();
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: revision(1) },
    ]);
    expect(server.stored).toBeNull();
  });

  it("keeps local writing available to copy when a reservation meets a withdrawn blank", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    write("Only here");
    await wait(3000);
    expect(server.saves).toHaveLength(1);
    server.offered = false;
    server.emptyRevision = revision(3);
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(field().value).toBe("Only here");
    expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    press("Discard my text");
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toHaveLength(1);
  });

  it("recovers a lost reservation exactly after withdrawal without claiming the pending text was saved", async () => {
    server.before = loseReservationReply;
    await openPage();
    write("Local only");
    await wait(3000);
    await says(/couldn’t confirm/);
    server.offered = false;
    server.before = () => null;
    press("Try again");
    await wait(1000);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.saves[2]).toMatchObject({
      expectedRevision: server.emptyRevision,
      text: "Local only",
    });
    expect(server.stored).toBeNull();
    expect(field().value).toBe("Local only");
    await says(/Not saved/);
    press("Discard my text");
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
  });

  it("keeps a confirmed deletion closed if the menu refresh fails", async () => {
    server.stored = written("Old", 1);
    server.offered = false;
    await openPage();
    const releaseEntry = delayEntryRefresh();
    press("Delete saved check-in");
    await wait(3000);
    expect(server.stored).toBeNull();
    expect(field().readOnly).toBe(true);
    expect(field().value).toBe("");
    await releaseEntry("offline");
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toHaveLength(1);
  });

  it("allows copying or discarding over-limit local text when a fresh read withdraws writing", async () => {
    await openPage();
    const local = "x".repeat(4001);
    write(local);
    server.offered = false;
    await refresh();
    expect(field().value).toBe(local);
    expect(field().readOnly).toBe(true);
    press("Discard my text");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toEqual([]);
  });

  it("honors a newer read closing writing while a successful save reply is delayed", async () => {
    server.stored = written("From before", 1);
    await openPage();
    const release = delayAnswer();
    write("Changed");
    await wait(3000);
    server.offered = false;
    await refresh();
    expect(field().readOnly).toBe(true);
    await release();
    await wait(1000);
    expect(field().value).toBe("Changed");
    expect(field().readOnly).toBe(true);
    press("Delete saved check-in");
    await wait(3000);
    await screen.findByText("Check-ins aren’t available");
  });

  it("keeps a read-only check-in closed throughout a delayed menu refresh", async () => {
    server.stored = written("Original", 1);
    server.offered = false;
    await openPage();
    const releaseEntry = delayEntryRefresh();
    press("Delete saved check-in");
    await wait(3500);
    expect(server.stored).toBeNull();
    expect(field().readOnly).toBe(true);
    await releaseEntry("not_offered");
    await screen.findByText("Check-ins aren’t available");
    expect(server.saves).toHaveLength(1);
  });

  it("keeps a second deletion queued while the first menu refresh finishes", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseEntry = delayEntryRefresh();
    write("");
    await wait(3000);
    expect(server.stored).toBeNull();

    const releaseSave = delayAnswer();
    write("Delete this too");
    fireEvent.blur(field());
    await wait(50);
    expect(server.stored?.text).toBe("Delete this too");
    const replacement = server.stored?.revision;
    write("");
    await releaseEntry();
    await releaseSave();
    await wait(3000);
    expect(server.saves).toHaveLength(3);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: replacement,
    });
    expect(server.stored).toBeNull();
    await refresh();
    await says(/Nothing is saved\./);
  });

  it("autosaves new writing even when the first menu refresh outlasts the timer", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseEntry = delayEntryRefresh();
    const releaseClear = delayAnswer();
    write("");
    await wait(3000);
    const blank = server.emptyRevision;
    expect(blank).not.toBeNull();
    write("My next check-in");
    await releaseClear();
    await wait(3500);
    await releaseEntry();
    await wait(3000);
    expect(server.saves).toHaveLength(2);
    expect(server.saves.at(-1)).toMatchObject({
      text: "My next check-in",
      expectedRevision: blank,
    });
    expect(server.stored?.text).toBe("My next check-in");
    await says(/Draft saved/);
  });

  it("keeps a replacement local when a delayed clear succeeds after withdrawal", async () => {
    server.stored = written("From before", 1);
    await openPage();
    const spoken = listenToStatus();
    const release = delayAnswer();
    server.offered = false;
    write("");
    await wait(3000);
    write("Keep this in the tab");
    await release();
    await wait(30_000);
    expect(field().value).toBe("Keep this in the tab");
    expect(server.stored).toBeNull();
    expect(server.saves).toHaveLength(1);
    expect(spoken).not.toContain("Draft saved.");
    expect(spoken).not.toContain("Your check-in is deleted.");
    press("Discard my text");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
  });

  it("retires a delayed clear even if the writer typed and erased a replacement", async () => {
    server.stored = written("From before", 1);
    await openPage();
    const release = delayAnswer();
    server.offered = false;
    write("");
    await wait(3000);
    write("Temporary");
    write("");
    await release();
    await wait(3000);
    expect(server.saves).toHaveLength(1);
    expect(server.stored).toBeNull();
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    await screen.findByText("Check-ins aren’t available");
  });

  it("lets the writer discard a refused edit, view the retained copy and delete it", async () => {
    server.stored = written("From before", 1);
    await openPage();
    server.offered = false;

    write("From before, and more");
    await wait(3000);
    await says(/Not saved\. Check-ins aren’t available any more/);
    expect(server.stored.text).toBe("From before");
    await wait(20_000);
    expect(server.saves).toHaveLength(1);

    press("Discard my text");
    expect(field().value).toBe("From before");
    press("Delete saved check-in");
    await wait(3000);
    await screen.findByText("Check-ins aren’t available");
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(1),
    });
    expect(server.stored).toBeNull();
  });

  it("clears retained writing after a refused edit without waiting for the menu refresh", async () => {
    server.stored = written("From before", 1);
    render(
      page(
        OWNER,
        <AppShell role="missionary">
          <CheckInPage />
        </AppShell>,
      ),
    );
    await screen.findByRole("link", { name: "Check-in" });
    await screen.findByLabelText(FIELD);
    const releaseEntry = delayEntryRefresh();
    const releaseSave = delayAnswer();
    server.offered = false;
    write("Changed");
    await wait(3000);
    expect(server.saves).toHaveLength(1);
    write("");
    await releaseSave();
    await wait(5000);
    expect(server.saves).toMatchObject([
      { text: "Changed", expectedRevision: revision(1) },
      { text: "", expectedRevision: revision(1) },
    ]);
    expect(server.stored).toBeNull();
    await releaseEntry("not_offered");
    await screen.findByText("Check-ins aren’t available");
  });

  it.each(["on the page", "away"])(
    "still clears retained writing %s when an earlier edit was refused after withdrawal",
    async (where) => {
      const reply = Promise.withResolvers<null>();
      server.stored = written("From before", 1);
      server.before = () => reply.promise;
      const view = await openPage();
      write("From before, and more");
      await wait(3000);
      expect(server.saves).toHaveLength(1);
      server.offered = false;
      write("");

      if (where === "away") {
        view.rerender(page(OWNER, <p>Elsewhere</p>));
      }

      server.before = () => null;
      await act(async () => reply.resolve(null));
      await wait(30_000);
      expect(server.saves).toMatchObject([
        { text: "From before, and more", expectedRevision: revision(1) },
        { text: "", expectedRevision: revision(1) },
      ]);
      expect(server.stored).toBeNull();
    },
  );

  it("is in the menu only while it is offered", async () => {
    const shell = (
      <AppShell role="missionary">
        <p>Page</p>
      </AppShell>
    );

    const view = render(page(OWNER, shell));
    const link = await screen.findByRole("link", { name: "Check-in" });
    expect(link.getAttribute("href")).toBe("/check-in");
    view.unmount();
    getClient().clear();

    server.offered = false;
    render(page(OWNER, shell));
    await screen.findByRole("link", { name: "Home" });
    await wait(1000);
    expect(screen.queryByRole("link", { name: "Check-in" })).toBeNull();
  });
});
