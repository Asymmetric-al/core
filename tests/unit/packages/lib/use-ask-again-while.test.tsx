/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { backgroundApiFetch } from "@asym/database/own-api";
import { useAskAgainWhile } from "../../../../packages/lib/hooks/use-ask-again-while";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("WP7 1e fix round F6: no second ask starts while the first is still under way, so focus and visibility together ask once", async () => {
  let finish: () => void = () => {};
  const ask = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  renderHook(() => useAskAgainWhile(true, ask));
  act(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(ask).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish();
    await Promise.resolve();
  });
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(ask).toHaveBeenCalledTimes(2);
});

it("supplies background transport on the timer, on focus and on visibility", async () => {
  vi.useFakeTimers();
  const ask = vi.fn();
  renderHook(() => useAskAgainWhile(true, ask, 25));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(25);
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(ask.mock.calls).toEqual([
    [backgroundApiFetch],
    [backgroundApiFetch],
    [backgroundApiFetch],
  ]);
});
