// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerUnsavedWork } from "@asym/database/unsaved-work";

import { webStudioRefusalResponse } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { readSaveStatus } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";
import {
  LOST_ANSWER_MESSAGE,
  STALE_DOCUMENT_CODE,
  STALE_DOCUMENT_MESSAGE,
} from "../../../../apps/admin/src/cms/stale-document";
import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  field,
  held,
  OPENED,
  openStudioEditor,
  pass,
  saved,
  savedTitles,
  sessionDeadlines,
  state,
  toasts,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

import type { JSDOM } from "jsdom";

declare const jsdom: JSDOM;

const MINUTES = 60_000;

const NOT_SAVED =
  "Your session ended before your latest changes were saved. Save again to keep them.";

const UNCONFIRMED =
  "We couldn’t confirm the save. Your session ended. Save again to check it.";

const TOLD = "Your last change may not have been saved";

let network: ReturnType<typeof connectStudio>;
let signal: string | undefined;
let sessions = 0;
let isLive = true;

const setCookie = (text: string) =>
  jsdom.cookieJar.setCookieSync(`${text}; path=/`, document.URL);

function signIn() {
  sessions += 1;
  signal = `session-${sessions}`;
  isLive = true;
  setCookie(`asym-session=${signal}`);
}

function nameTheEnd(reason: "expired" | "signed_out") {
  const name = reason === "expired" ? "end" : "out";
  setCookie(`asym-session-${name}=${reason}.${signal}.${Date.now()}`);
}

function endSession() {
  isLive = false;
}

const newerElsewhere = failed(409, {
  errors: [
    {
      data: {
        code: STALE_DOCUMENT_CODE,
        collection: "pages",
        id: DOC,
        loadedAt: OPENED,
        savedAt: "2026-12-01T09:00:00.000Z",
      },
      message: STALE_DOCUMENT_MESSAGE,
    },
  ],
});

function expiredSave() {
  endSession();
  nameTheEnd("expired");

  return webStudioRefusalResponse("no_session");
}

const expired = () => {
  nameTheEnd("expired");

  return Response.json(
    { code: "SESSION_EXPIRED", error: "Sign in again." },
    { status: 401 },
  );
};

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();

  if (signal === undefined) {
    signIn();
  }

  network.session = (pathname) => {
    if (pathname === "/api/assignment") {
      return isLive
        ? Response.json({ isTenantAdmin: false, state: "live" })
        : expired();
    }

    if (pathname === "/api/auth/activity") {
      return isLive ? Response.json(sessionDeadlines()) : expired();
    }

    return isLive ? null : expired();
  };
});

afterEach(closeStudio);

const open = () => openStudioEditor({ sessionSignal: signal });
const titles = () => savedTitles(network);

const isCovered = () =>
  document.querySelector("[data-staff-session-concealed]") !== null;

const cover = () => screen.queryByRole("link", { name: "Sign in again" });

const kept = () =>
  document.querySelector<HTMLInputElement>('input[name="title"]')?.value ??
  null;

async function expectCovered(text: string) {
  expect({
    asks: asksBeforeUnload(),
    covered: isCovered(),
    signIn: cover() !== null,
    text: kept(),
  }).toEqual({ asks: true, covered: true, signIn: true, text });
}

async function comeBack() {
  signIn();
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await pass(2000);
  expect(isCovered()).toBe(false);
  expect(cover()).toBeNull();
}

function saveDraft() {
  fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
}

const NEWEST_IS_A_SAVE_DRAFT = { badge: "Draft saved", row: "On" };
const NEWEST_IS_AN_AUTOSAVE = { badge: "Autosaved draft", row: "Saved" };

type KeptText = {
  repeated?: string[];
  shown?: { badge: string; row: string };
};

const saveKeys = () =>
  network.saves.map(({ headers }) => headers.get("x-asym-web-studio-save-key"));

async function expectKeptUntilSaved(
  text: string,
  sent: string[],
  { repeated = [], shown = NEWEST_IS_A_SAVE_DRAFT }: KeptText = {},
) {
  expect(field("title").value).toBe(text);
  expect(state().badge).toBe(
    repeated.length ? "Save unconfirmed" : "Not saved",
  );
  expect(state().autosave).toEqual([
    "Stopped",
    repeated.length ? UNCONFIRMED : NOT_SAVED,
  ]);
  expect(asksBeforeUnload()).toBe(true);
  const attempts = readSaveStatus(`pages/${DOC}`)?.attempt;
  await pass(10 * MINUTES);
  expect(titles()).toEqual(sent);
  expect(readSaveStatus(`pages/${DOC}`)?.attempt).toBe(attempts);

  saveDraft();
  await pass(3000);

  const stored = [...sent, ...repeated, text];

  expect(titles()).toEqual(stored);
  expect({ badge: state().badge, row: state().autosave[0] }).toEqual(shown);
  expect(asksBeforeUnload()).toBe(false);

  await typeUntilSaved(network, `${text}, and more`);
  await pass(500);
  expect(titles()).toEqual([...stored, `${text}, and more`]);
  expect(state().autosave[0]).toBe("Saved");
}

describe("FR-170: text typed in Web Studio outlives an expired session, for the same person only", () => {
  it.each([
    ["Retry-After: 30", { "retry-after": "30" }],
    ["Retry-After: 300", { "retry-after": "300" }],
    ["no Retry-After", undefined],
  ])(
    "keeps text whose save waits for its next try (%s), and sends it only when the person saves",
    async (_name, headers) => {
      await open();
      network.answers.push(failed(503, undefined, headers));
      await typeUntilSaved(network, "One");
      type("title", "Typed in the wait");
      await pass(1000);
      endSession();
      await pass(4000);
      await expectCovered("Typed in the wait");
      expect(cover()?.closest('[role="alertdialog"]')?.textContent).toContain(
        TOLD,
      );
      await pass(10 * MINUTES);
      expect(titles()).toEqual(["One"]);

      await comeBack();
      await expectKeptUntilSaved("Typed in the wait", ["One"], {
        repeated: ["One"],
      });
      expect(network.saves[1]?.bytes).toEqual(network.saves[0]?.bytes);
      expect(saveKeys()[1]).toBe(saveKeys()[0]);
    },
  );

  it("holds preview, versions and publishing after signing back in until a repeat interrupted by a 401 is confirmed", async () => {
    network.canPublish = true;
    await open();
    network.answers.push(disconnected, expiredSave);
    await typeUntilSaved(network, "One");
    type("title", "Two");
    await pass(9000);
    await expectCovered("Two");
    await comeBack();
    expect(state().badge).toBe("Save unconfirmed");
    expect(state().autosave).toEqual(["Stopped", UNCONFIRMED]);

    const link = document.createElement("a");
    link.href = `/web-studio/preview/pages/${DOC}`;
    link.target = "_blank";
    screen.getByText("Another page").after(link);
    expect(fireEvent.click(link)).toBe(false);
    link.href = `/web-studio/collections/pages/${DOC}/versions`;
    expect(fireEvent.click(link)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await pass(500);
    expect(
      screen.getByText(/confirm the save before publishing/i),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await pass(500);
    saveDraft();
    await pass(3000);
    expect(titles()).toEqual(["One", "One", "One", "Two"]);
    expect(saveKeys()[2]).toBe(saveKeys()[0]);
    expect(fireEvent.click(link)).toBe(true);
  });

  it("does not hold a new editor of the page for a save that a closed one lost at the end of the session", async () => {
    const { leaveForGood, returnTo } = await open();
    const slow = held();
    network.answers.push(slow.answer);
    await typeUntilSaved(network, "Left behind");
    await leaveForGood();
    await returnTo({
      updatedAt: "2026-12-01T09:00:00.000Z",
      values: { title: "Theirs" },
    });
    type("title", "Theirs and mine");
    await pass(100);
    endSession();
    slow.release(() => {
      expired();
      throw new TypeError("Failed to fetch");
    });
    await pass(3000);
    await expectCovered("Theirs and mine");
    await comeBack();
    expect(readSaveStatus(`pages/${DOC}`)?.hasUnconfirmedSave).toBe(false);
    await expectKeptUntilSaved("Theirs and mine", ["Left behind"]);
  });

  it("keeps text whose save met the end of the session", async () => {
    await open();
    network.answers.push(expiredSave);
    await typeUntilSaved(network, "Met the end");
    await pass(4000);
    expect(titles()).toEqual(["Met the end"]);
    await expectCovered("Met the end");

    await comeBack();
    await expectKeptUntilSaved("Met the end", ["Met the end"]);
    expect(saveKeys()[1]).not.toBe(saveKeys()[0]);
  });

  it.each([
    ["while the page is covered", false],
    ["only after the return", true],
  ])(
    "does not send the copy that waited behind a save which is answered %s",
    async (_name, isAnsweredLate) => {
      await open();
      const slow = held();
      network.answers.push(slow.answer);
      await typeUntilSaved(network, "One");
      type("title", "One two");
      await pass(2600);
      endSession();
      await pass(3000);
      await expectCovered("One two");

      if (isAnsweredLate) {
        await comeBack();
      }

      slow.release(saved);
      await pass(5000);
      expect(titles()).toEqual(["One"]);

      if (!isAnsweredLate) {
        await comeBack();
      }

      await expectKeptUntilSaved("One two", ["One"], {
        shown: NEWEST_IS_AN_AUTOSAVE,
      });
    },
  );

  it("does not send a copy that waited behind Core's own save when that save is answered after the return", async () => {
    await open();
    const slow = held();
    network.answers.push(failed(503), slow.answer);
    await typeUntilSaved(network, "One");
    await pass(6500);
    expect(titles()).toEqual(["One", "One"]);
    type("title", "One two");
    await pass(3000);
    expect(readSaveStatus(`pages/${DOC}`)?.inFlight.size).toBe(2);
    endSession();
    await pass(4000);
    await expectCovered("One two");

    await comeBack();
    slow.release(saved);
    await pass(5000);
    await expectKeptUntilSaved("One two", ["One", "One"], {
      shown: NEWEST_IS_AN_AUTOSAVE,
    });
  });

  it("says Saved after the return when the save under way held everything and was stored", async () => {
    await open();
    const slow = held();
    network.answers.push(slow.answer);
    await typeUntilSaved(network, "One");
    endSession();
    await pass(4000);
    await expectCovered("One");
    slow.release(saved);
    await pass(1000);
    expect(cover()?.closest('[role="alertdialog"]')?.textContent).not.toContain(
      TOLD,
    );

    await comeBack();
    expect(titles()).toEqual(["One"]);
    expect(state().autosave[0]).toBe("Saved");
    expect(asksBeforeUnload()).toBe(false);
  });

  it("says that an earlier save may have gone through when a save lost its answer at the end and the next one is refused", async () => {
    await open();
    const slow = held();
    network.answers.push(slow.answer);
    await typeUntilSaved(network, "One");
    endSession();
    await pass(4000);
    await expectCovered("One");
    slow.release(disconnected);
    await pass(1000);

    await comeBack();
    expect(state().badge).toBe("Save unconfirmed");
    expect(state().autosave).toEqual(["Stopped", UNCONFIRMED]);
    network.answers.push(newerElsewhere);
    saveDraft();
    await pass(3000);
    expect(titles()).toEqual(["One", "One"]);
    expect(state().autosave).toEqual(["Stopped", LOST_ANSWER_MESSAGE]);
    expect(field("title").value).toBe("One");
  });

  it.each([
    ["an autosave", false],
    ["a Save Draft", true],
  ])(
    "leaves the session warning to the cover when the session ends during %s",
    async (_name, isAsked) => {
      await open();
      network.answers.push(expiredSave);

      if (isAsked) {
        type("title", "Met the end");
        await pass(100);
        saveDraft();
      } else {
        await typeUntilSaved(network, "Met the end");
      }

      await pass(500);
      expect(titles()).toEqual(["Met the end"]);
      expect(toasts()).toEqual([]);
      await expectCovered("Met the end");

      await comeBack();
      expect(field("title").value).toBe("Met the end");
    },
  );

  it("tells of a change the page itself makes while it is covered", async () => {
    await open();
    const forgetTyping = registerUnsavedWork(() => true);
    endSession();
    await pass(4000);

    const told = () =>
      cover()?.closest('[role="alertdialog"]')?.textContent?.includes(TOLD);

    expect(isCovered()).toBe(true);
    expect(told()).toBe(false);

    let status = 0;
    await act(async () => {
      const answer = await window.fetch("/web-studio/api/media/1", {
        method: "PATCH",
      });

      status = answer.status;
    });
    await pass(100);
    expect(status).toBe(401);
    expect(told()).toBe(true);
    forgetTyping();
    await comeBack();
  });

  it.each([
    ["was refused while the page is covered", false],
    ["is the first to find the end", true],
  ])(
    "reads the publication state once more by itself after the return when a read %s",
    async (_name, isFirst) => {
      const publish = () => screen.queryByRole("button", { name: "Publish" });

      const unavailable = () =>
        screen.queryAllByText("Publication state unavailable");

      await open();
      expect(publish()).toBeNull();
      network.otherwise = failed(503);
      await typeUntilSaved(network, "One");

      if (isFirst) {
        const { session } = network;
        const ended = signal;

        network.session = (pathname, headers) =>
          pathname.endsWith("/heads") && signal === ended
            ? expired()
            : session(pathname, headers);
      } else {
        endSession();
      }

      await pass(35_000);
      await expectCovered("One");

      network.canPublish = true;
      const { session: answerFor } = network;
      const readsAfterReturn: string[] = [];

      network.session = (pathname, headers) => {
        if (pathname.endsWith("/heads")) {
          readsAfterReturn.push(pathname);
        }

        return answerFor(pathname, headers);
      };

      await comeBack();
      expect(readsAfterReturn).toHaveLength(1);
      expect(unavailable()).toHaveLength(0);
      expect(publish()).not.toBeNull();
    },
  );

  it("goes on saving by itself after the return when every change was saved before the session ended", async () => {
    await open();
    await typeUntilSaved(network, "One");
    await pass(1000);
    expect(state().autosave[0]).toBe("Saved");
    const forgetTyping = registerUnsavedWork(() => true);
    endSession();
    await pass(4000);
    expect(isCovered()).toBe(true);
    expect(cover()?.closest('[role="alertdialog"]')?.textContent).not.toContain(
      TOLD,
    );

    await comeBack();
    forgetTyping();
    expect(state().autosave[0]).toBe("Saved");
    expect(asksBeforeUnload()).toBe(false);
    await typeUntilSaved(network, "Two");
    await pass(500);
    expect(titles()).toEqual(["One", "Two"]);
    expect(state().autosave[0]).toBe("Saved");
  });

  it.each<[string, string, RequestInit, boolean]>([
    ["tells of a change", "media/1", { method: "PATCH" }, true],
    [
      "does not tell of a read that Payload sends as a POST",
      "media",
      { headers: { "X-Payload-HTTP-Method-Override": "GET" }, method: "POST" },
      false,
    ],
    [
      "does not tell of Payload's own lock",
      "payload-locked-documents/1",
      { method: "PATCH" },
      false,
    ],
  ])("%s that met the end", async (_name, path, init, isTold) => {
    await open();
    const forgetTyping = registerUnsavedWork(() => true);
    endSession();
    await act(async () => {
      await window.fetch(`/web-studio/api/${path}`, init);
    });
    await pass(4000);
    expect(isCovered()).toBe(true);
    expect(
      cover()?.closest('[role="alertdialog"]')?.textContent?.includes(TOLD),
    ).toBe(isTold);
    forgetTyping();
    await comeBack();
  });
});
