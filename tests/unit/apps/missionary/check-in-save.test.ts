import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveCheckIn } from "../../../../apps/missionary/components/check-in-data";

const reservation = {
  text: "",
  expectedRevision: null,
  operationId: "00000000-0000-4000-8000-000000000001",
};

const revision = "00000000-0000-4000-8000-000000000002";

describe("AL-2141: check-in save deadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("aborts a stalled PUT and ignores its late answer", async () => {
    const reply = Promise.withResolvers<Response>();
    const send = vi.fn<typeof fetch>().mockReturnValue(reply.promise);
    vi.stubGlobal("fetch", send);
    const saving = saveCheckIn(reservation);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    const late = Response.json({ state: "ready", revision });
    reply.resolve(late);
    await expect(saving).resolves.toEqual({ kind: "unreachable" });
    expect(late.bodyUsed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("includes the response body in the original PUT deadline", async () => {
    const reply = Promise.withResolvers<Response>();
    const send = vi.fn<typeof fetch>().mockReturnValue(reply.promise);
    vi.stubGlobal("fetch", send);
    const saving = saveCheckIn(reservation);
    await vi.advanceTimersByTimeAsync(20_000);
    const stream = new TransformStream();
    const response = new Response(stream.readable, { status: 400 });
    reply.resolve(response);
    await vi.advanceTimersByTimeAsync(9999);
    expect(response.bodyUsed).toBe(true);
    const signal = send.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await stream.writable.abort(new TypeError("Connection dropped"));
    await expect(saving).resolves.toEqual({ kind: "unreachable" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the deadline on success and transport failure", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ state: "ready", revision }))
      .mockRejectedValueOnce(new TypeError("Connection dropped"));

    vi.stubGlobal("fetch", send);
    await expect(saveCheckIn(reservation)).resolves.toEqual({
      kind: "ready",
      revision,
    });
    expect(vi.getTimerCount()).toBe(0);
    await expect(saveCheckIn(reservation)).resolves.toEqual({
      kind: "unreachable",
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
