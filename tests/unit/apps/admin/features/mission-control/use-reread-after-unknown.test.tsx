/** @vitest-environment jsdom */

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  IncompleteWriteError,
  RefusedWrite,
  UnknownOutcomeError,
} from "../../../../../../apps/admin/features/mission-control/route-answer";
import { useRereadAfterUnknown } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type { ReactNode } from "react";

const UNKNOWN = new UnknownOutcomeError("The change may have been made.");

function reads() {
  const answers: Array<(isSuccess: boolean) => void> = [];
  const refetch = vi.fn(
    () =>
      new Promise<{ isSuccess: boolean }>((resolve) => {
        answers.push((isSuccess) => resolve({ isSuccess }));
      }),
  );
  return {
    refetch,
    async answer(index: number, isSuccess: boolean) {
      await act(async () => answers[index]!(isSuccess));
    },
  };
}

function mount(key: string, refetch: () => Promise<{ isSuccess: boolean }>) {
  const client = new QueryClient();
  const query = { dataUpdatedAt: 0, refetch };
  return renderHook(() => useRereadAfterUnknown(["rule-a", key], query), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

afterEach(cleanup);

describe("one rule A for every screen: a write whose outcome is unknown is held until a newer read of what is stored succeeds", () => {
  it("keeps the write unconfirmed when the screen is mounted again, and the new mount reads again at once", async () => {
    const first = reads();
    const before = mount("remount", first.refetch);
    act(() => before.result.current.afterWriteError(UNKNOWN));
    expect(before.result.current.unavailable).toBe(true);
    before.unmount();

    const second = reads();
    const after = mount("remount", second.refetch);

    expect(after.result.current.unavailable).toBe(true);
    expect(second.refetch).toHaveBeenCalledTimes(1);
    await second.answer(0, true);
    expect(after.result.current.unavailable).toBe(false);
  });

  it("is not released by a read that began before the write it holds", async () => {
    const read = reads();
    const { result } = mount("older-read", read.refetch);
    act(() => result.current.afterWriteError(UNKNOWN));
    act(() => result.current.afterWriteError(UNKNOWN));

    await read.answer(0, true);
    expect(result.current.unavailable).toBe(true);

    await read.answer(1, true);
    expect(result.current.unavailable).toBe(false);
  });

  it("releases only the things written before the read began", async () => {
    const read = reads();
    const { result } = mount("things", read.refetch);
    act(() => result.current.afterWriteError(UNKNOWN, "entity-a"));
    act(() => result.current.afterWriteError(UNKNOWN, "entity-b"));

    await read.answer(0, true);
    expect(result.current.held("entity-a")).toBe(false);
    expect(result.current.held("entity-b")).toBe(true);

    await read.answer(1, true);
    expect(result.current.held("entity-b")).toBe(false);
  });

  it("keeps saying the write is unconfirmed when the read fails, and a read again can confirm it", async () => {
    const read = reads();
    const { result } = mount("failed-read", read.refetch);
    act(() => result.current.afterWriteError(UNKNOWN));

    await read.answer(0, false);
    expect(result.current.unavailable).toBe(true);
    expect(result.current.readFailed).toBe(true);
    expect(result.current.write?.message).toBe(UNKNOWN.message);

    act(() => result.current.readAgain());
    await read.answer(1, true);
    expect(result.current.unavailable).toBe(false);
    expect(result.current.readFailed).toBe(false);
  });

  it("holds nothing for a definite refusal", () => {
    const read = reads();
    const { result } = mount("refused", read.refetch);
    act(() =>
      result.current.afterWriteError(new RefusedWrite("No.", 409, null)),
    );

    expect(result.current.unavailable).toBe(false);
    expect(read.refetch).not.toHaveBeenCalled();
  });

  it("hands an incomplete write back as the screen's error only once a read has released it", async () => {
    const read = reads();
    const { result } = mount("incomplete", read.refetch);
    const incomplete = new IncompleteWriteError("The run did not finish.");
    act(() => result.current.afterWriteError(incomplete));

    expect(result.current.settledError(incomplete)).toBeNull();
    expect(result.current.settledError(UNKNOWN)).toBeNull();
    await read.answer(0, true);
    expect(result.current.settledError(incomplete)).toBe(incomplete);
    expect(result.current.settledError(UNKNOWN)).toBeNull();
  });
});
