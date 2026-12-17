// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

import {
  IncompleteWriteError,
  RefusedWrite,
  UnknownOutcomeError,
} from "../../../../../../apps/admin/features/mission-control/route-answer";
import {
  forgetUnconfirmedWrites,
  useRereadAfterUnknown,
} from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type { ReactNode } from "react";

const UNKNOWN = new UnknownOutcomeError("The change may have been made.");

type Read = { isSuccess: boolean; data?: unknown };

function reads() {
  const answers: ((read: Read) => void)[] = [];

  const refetch = vi.fn(
    () =>
      new Promise<Read>((resolve) => {
        answers.push(resolve);
      }),
  );

  return {
    refetch,
    async answer(index: number, isSuccess: boolean, data?: unknown) {
      const answer = answers[index];
      assert.isDefined(answer);
      await act(async () => answer({ isSuccess, data }));
    },
  };
}

function mount(
  key: string,
  refetch: () => Promise<Read>,
  onReleased?: (things: string[], data: unknown) => void,
) {
  const client = new QueryClient();
  const query = { dataUpdatedAt: 0, refetch };

  return renderHook(
    () => useRereadAfterUnknown(["rule-a", key], query, onReleased),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
});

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
    expect(second.refetch).toHaveBeenCalledOnce();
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

  it("a second hold leaves the first hold's failed read standing: Read again stays offered until a read accounts for it (red: the second hold cleared it)", async () => {
    const read = reads();
    const { result } = mount("second-hold", read.refetch);
    act(() => result.current.afterWriteError(UNKNOWN, "entity-a"));
    await read.answer(0, false);
    expect(result.current.readFailed).toBe(true);

    act(() => result.current.afterWriteError(UNKNOWN, "entity-b"));
    expect(result.current.held("entity-a")).toBe(true);
    expect(result.current.readFailed).toBe(true);

    await read.answer(1, true);
    expect(result.current.unavailable).toBe(false);
    expect(result.current.readFailed).toBe(false);
  });

  it("shows a failed read beside the hold it failed for: a newer hold still being read never takes the older hold's failure (red: the newer write's title shown with the older hold's failure)", async () => {
    const read = reads();
    const { result } = mount("own-failure", read.refetch);
    act(() =>
      result.current.afterWriteError(
        new UnknownOutcomeError("The receipt may have been sent."),
        "resend_receipt",
      ),
    );
    await read.answer(0, false);
    expect(result.current.readFailed).toBe(true);

    act(() =>
      result.current.afterWriteError(
        new UnknownOutcomeError("The gift may have been approved."),
        "approve_staged_gift",
      ),
    );
    expect(result.current.write).toMatchObject({
      thing: "resend_receipt",
      message: "The receipt may have been sent.",
    });
    expect(result.current.readFailed).toBe(true);

    await read.answer(1, true);
    expect(result.current.unavailable).toBe(false);
    expect(result.current.write).toBeUndefined();
  });

  it("starts the read on a view already open when a hold on it is recorded from another screen, so it never sits held without a read (red: no read until the view was opened again)", async () => {
    const open = reads();
    const view = mount("late-hold", open.refetch);
    const closed = reads();
    const elsewhere = mount("closed-view", closed.refetch);
    expect(open.refetch).not.toHaveBeenCalled();

    act(() =>
      elsewhere.result.current.afterWriteErrorOn(
        ["rule-a", "late-hold"],
        UNKNOWN,
        "gift-a",
      ),
    );

    await waitFor(() => expect(open.refetch).toHaveBeenCalledOnce());
    expect(closed.refetch).not.toHaveBeenCalled();
    expect(view.result.current.held("gift-a")).toBe(true);
    await open.answer(0, true);
    expect(view.result.current.unavailable).toBe(false);
  });

  it("starts one read between the open views of one key when a hold arrives from elsewhere (red: none)", async () => {
    const first = reads();
    mount("shared-late-hold", first.refetch);
    const second = reads();
    mount("shared-late-hold", second.refetch);
    const elsewhere = mount("shared-elsewhere", reads().refetch);

    act(() =>
      elsewhere.result.current.afterWriteErrorOn(
        ["rule-a", "shared-late-hold"],
        UNKNOWN,
        "gift-b",
      ),
    );

    await waitFor(() =>
      expect(
        first.refetch.mock.calls.length + second.refetch.mock.calls.length,
      ).toBe(1),
    );
    await act(async () => undefined);
    expect(
      first.refetch.mock.calls.length + second.refetch.mock.calls.length,
    ).toBe(1);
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

  it("a write made while the first read is still loading is released only by a read that began after it", async () => {
    const answers: ((value: unknown) => void)[] = [];

    const queryFn = vi.fn(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { result } = renderHook(
      () =>
        useRereadAfterUnknown(
          ["rule-a", "first-read"],
          useQuery({ queryKey: ["rule-a", "first-read"], queryFn }),
        ),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );

    await waitFor(() => expect(queryFn).toHaveBeenCalledOnce());

    act(() => result.current.afterWriteError(UNKNOWN));
    const answer0 = answers[0];
    assert.isDefined(answer0);
    await act(async () => answer0({ stored: "before the write" }));

    expect(result.current.unavailable).toBe(true);
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
    const answer1 = answers[1];
    assert.isDefined(answer1);
    await act(async () => answer1({ stored: "after the write" }));
    await waitFor(() => expect(result.current.unavailable).toBe(false));
  });

  it("is not released by a read whose answer does not show the thing it holds, and says the read did not confirm it", async () => {
    const read = reads();
    const { result } = mount("accounts", read.refetch);
    act(() =>
      result.current.afterWriteError(
        UNKNOWN,
        "gift-a",
        (data) =>
          data instanceof Object && "id" in data && data.id === "gift-a",
      ),
    );

    await read.answer(0, true, { id: "gift-b" });
    expect(result.current.held("gift-a")).toBe(true);
    expect(result.current.readFailed).toBe(true);

    act(() => result.current.readAgain());
    await read.answer(1, true, { id: "gift-a" });
    expect(result.current.held("gift-a")).toBe(false);
  });

  it("checks the matching read after remount without releasing another query", async () => {
    const oldRead = reads();
    const original = mount("retained", oldRead.refetch);
    const other = reads();
    const sibling = mount("sibling", other.refetch);

    act(() => {
      original.result.current.afterWriteError(
        UNKNOWN,
        "gift",
        (data) => data === "confirmed",
      );
      sibling.result.current.afterWriteError(
        UNKNOWN,
        "gift",
        (data) => data === "different",
      );
    });
    original.unmount();

    const fresh = reads();
    const reopened = mount("retained", fresh.refetch);

    await fresh.answer(0, true, "wrong");
    expect(reopened.result.current.held("gift")).toBe(true);
    act(() => reopened.result.current.readAgain());
    await fresh.answer(1, true, "confirmed");
    await other.answer(0, true, "confirmed");
    expect(reopened.result.current.held("gift")).toBe(false);
    expect(sibling.result.current.held("gift")).toBe(true);
  });

  it("hands the read that released the things to the screen", async () => {
    const read = reads();
    const released = vi.fn<() => void>();
    const { result } = mount("released", read.refetch, released);
    act(() => result.current.afterWriteError(UNKNOWN, "invite:a@example.test"));

    await read.answer(0, true, [{ email: "a@example.test" }]);
    expect(released).toHaveBeenCalledWith(
      ["invite:a@example.test"],
      [{ email: "a@example.test" }],
    );
  });

  it("is released by a read the screen began after the write and applied itself, whichever effect began it", async () => {
    const read = reads();
    const { result } = mount("own-read", read.refetch);
    act(() => result.current.afterWriteError(UNKNOWN));
    const ticket = result.current.readStarted();

    act(() => result.current.readApplied(ticket, { isSuccess: true }));
    expect(result.current.unavailable).toBe(false);

    await read.answer(0, false);
    expect(result.current.readFailed).toBe(false);
  });

  it("is not released by a read the screen began before the write", async () => {
    const read = reads();
    const { result } = mount("own-older-read", read.refetch);
    const ticket = result.current.readStarted();
    act(() => result.current.afterWriteError(UNKNOWN));

    act(() => result.current.readApplied(ticket, { isSuccess: true }));
    expect(result.current.unavailable).toBe(true);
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
