// @vitest-environment jsdom

import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  held,
  OPENED,
  openStudioEditor,
  pass,
} from "./web-studio-payload-editor";

const VERSION = "77777777-7777-4777-8777-777777777777";
const OLDER = "2026-12-01T07:00:00.000Z";
const NEWER = "2026-12-01T09:00:00.000Z";
const UNCONFIRMED = /choose restore as draft again/i;

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

const sent = (header: "loaded-at" | "save-key") =>
  network.saves.map(({ headers }) =>
    headers.get(`x-asym-web-studio-${header}`),
  );

const sendRestore = () =>
  window.fetch(`/web-studio/api/pages/versions/${VERSION}?draft=true`, {
    method: "POST",
  });

async function restore() {
  await act(async () => {
    await sendRestore();
  });
}

function expectUnconfirmed(isUnconfirmed: boolean) {
  expect(screen.queryAllByText(UNCONFIRMED)).toHaveLength(
    isUnconfirmed ? 1 : 0,
  );
  expect(asksBeforeUnload()).toBe(isUnconfirmed);
}

async function loseRestore() {
  const versions = await openStudioEditor({ versionId: VERSION });
  network.answers.push(disconnected);
  await restore();
  expectUnconfirmed(true);

  return versions;
}

describe("AL-1349: a restore without an answer, in Payload's own document provider", () => {
  it.each([
    ["comes with the return", false],
    ["arrives after the return", true],
  ])(
    "forgets it when a newer version %s, and restores from that version",
    async (_when, isLate) => {
      const versions = await loseRestore();
      await versions.leave();
      await versions.returnTo(isLate ? undefined : { updatedAt: NEWER });

      if (isLate) {
        expectUnconfirmed(true);
        await versions.pageDataArrives({ updatedAt: NEWER });
      }

      expectUnconfirmed(false);
      await restore();
      expect(sent("loaded-at")).toEqual([OPENED, NEWER]);
      expect(new Set(sent("save-key")).size).toBe(2);
      expectUnconfirmed(false);
    },
  );

  it.each([
    ["the same time", OPENED],
    ["the same time in another time zone", "2026-12-01T10:00:00.000+02:00"],
    ["an older time", OLDER],
  ])(
    "asks again with the original request when the page shows %s",
    async (_time, updatedAt) => {
      const versions = await loseRestore();
      await versions.leave();
      await versions.returnTo({ updatedAt });
      expectUnconfirmed(true);
      await versions.pageDataArrives({ updatedAt });
      expectUnconfirmed(true);

      await restore();
      expect(sent("loaded-at")).toEqual([OPENED, OPENED]);
      expect(new Set(sent("save-key")).size).toBe(1);
      expectUnconfirmed(false);
    },
  );

  it.each([
    ["first", false],
    ["repeated", true],
  ])(
    "forgets a %s restore whose answer gets lost after a newer version arrived",
    async (_which, isRepeated) => {
      const versions = isRepeated
        ? await loseRestore()
        : await openStudioEditor({ versionId: VERSION });

      const gate = held();
      network.answers.push(gate.answer);
      const answer = sendRestore();
      await pass(50);
      await versions.pageDataArrives({ updatedAt: NEWER });
      gate.release(disconnected);
      await act(async () => {
        await answer;
      });
      expectUnconfirmed(false);
      await restore();
      expect(sent("loaded-at").slice(-2)).toEqual([OPENED, NEWER]);
      expect(new Set(sent("save-key")).size).toBe(2);
      expectUnconfirmed(false);
    },
  );
});
