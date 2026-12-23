// @vitest-environment jsdom

import { act, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { loadedSaveKey } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";
import { useOpenSaveStatus } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  openStudioEditor,
  pass,
  PERSON,
  type,
} from "./web-studio-payload-editor";

declare const jsdom: {
  cookieJar: { setCookieSync: (cookie: string, url: string) => void };
};

function signInBrowserAs(person: string) {
  jsdom.cookieJar.setCookieSync(
    `asym-session=session-of-${person}; path=/`,
    document.URL,
  );
}

afterEach(closeStudio);

test("asks nothing and sends nothing once the session is another person's, although unsaved text was being retried", async () => {
  const network = connectStudio();
  signInBrowserAs(PERSON);
  await openStudioEditor();
  network.otherwise = disconnected;
  type("title", "One");
  await pass(3000);
  expect(network.saves).toHaveLength(1);
  expect(asksBeforeUnload()).toBe(true);

  const { result } = renderHook(() =>
    useOpenSaveStatus(loadedSaveKey("pages", DOC)),
  );

  expect(result.current?.outcome.kind).toBe("retrying");

  signInBrowserAs("00000000-0000-4000-8000-0000000000c2");
  expect(asksBeforeUnload()).toBe(false);

  await act(async () => {
    fireEvent(window, new Event("online"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
  });

  expect(network.saves).toHaveLength(1);
  expect(asksBeforeUnload()).toBe(false);
  expect(screen.queryByRole("button", { name: "Try now" })).toBeNull();

  await act(async () => {
    const refused = await window.fetch(
      `/web-studio/api/pages/${DOC}?autosave=true&draft=true`,
      { method: "PATCH" },
    );

    expect(refused.ok).toBe(false);
  });

  expect(network.saves).toHaveLength(1);
  expect(result.current?.outcome).toEqual({ kind: "ended", noticed: true });
});
