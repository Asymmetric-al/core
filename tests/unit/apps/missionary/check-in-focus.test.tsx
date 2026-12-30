// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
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

async function holdFocusAnswer() {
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

  fireEvent(window, new Event("visibilitychange"));
  await captured.promise;

  return async () => await act(async () => pending.resolve(null));
}

describe("AL-2141: overlapping check-in reads and save replies", () => {
  const { delayAnswer, getClient, openPage, server } = setupCheckIn();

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
