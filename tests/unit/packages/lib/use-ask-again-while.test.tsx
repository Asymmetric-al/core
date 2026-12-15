/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, test, vi } from "vitest";

import { useAskAgainWhile } from "../../../../packages/lib/hooks/use-ask-again-while";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("WP7 1e fix round F6: no second ask starts while the first is still under way, so focus and visibility together ask once", async () => {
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
  expect(ask).toHaveBeenCalledOnce();
  await act(async () => {
    finish();
    await Promise.resolve();
  });
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(ask).toHaveBeenCalledTimes(2);
});

test("asks on the timer, on focus and on visibility", async () => {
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
  expect(ask).toHaveBeenCalledTimes(3);
});

describe("an ask that fails", () => {
  it.each([
    {
      failure: "rejects",
      ask: () => Promise.reject(new Error("the server refused the ask")),
    },
    {
      failure: "throws before it starts",
      ask: () => {
        throw new Error("the ask could not start");
      },
    },
  ])("an ask that $failure lets the next focus ask again", async ({ ask }) => {
    const failingAsk = vi.fn(ask);
    renderHook(() => useAskAgainWhile(true, failingAsk));

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(failingAsk).toHaveBeenCalledOnce();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(failingAsk).toHaveBeenCalledTimes(2);
  });
});
