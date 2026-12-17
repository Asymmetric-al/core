import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { importStore } from "../../../../../packages/api/src/storage/import-store";
import type { Claim } from "../../../../../packages/api/src/admin/crm/imports/contract";

const sign = vi.hoisted(() => vi.fn<typeof fetch>());
const download = vi.fn<typeof fetch>();

vi.mock("@asym/database/supabase/admin", async () => {
  const { createClient } = await import("@supabase/supabase-js");

  const client = createClient("https://storage.example.test", "unit-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: sign },
  });

  return { getAdminClient: () => ({ client }) };
});

const batch = randomUUID();

const claim: Claim = {
  batch_id: batch,
  object_key: `${randomUUID()}/${batch}/input.ndjson`,
  phase: "validate",
  attempt: 1,
  cursor: 0,
  byte_offset: 0,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", download);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);

    return controller.signal;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stall(aborted: () => void): typeof fetch {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted();
        reject(new Error("private provider detail"));
      });
    });
}

test("aborts the authenticated signing request without starting a range download", async () => {
  const aborted = vi.fn<() => void>();
  sign.mockImplementationOnce(stall(aborted));
  const result = importStore.read(claim, 4).catch((error: unknown) => error);

  await vi.advanceTimersByTimeAsync(9999);
  expect(aborted).not.toHaveBeenCalled();
  const [url, init] = sign.mock.calls[0]!;
  expect(new URL(String(url)).pathname).toBe(
    `/storage/v1/object/sign/core-imports/${claim.object_key}`,
  );
  expect(new Headers(init?.headers).has("authorization")).toBe(true);
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  await vi.advanceTimersByTimeAsync(1);
  expect(aborted).toHaveBeenCalledOnce();
  await expect(result).resolves.toEqual(new Error("import_read_failed"));
  expect(download).not.toHaveBeenCalled();
});

test("counts signing time against the same deadline as the range download", async () => {
  const aborted = vi.fn<() => void>();
  sign.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 8000);
    });

    return Response.json({ signedURL: "/object/sign/core-imports/input" });
  });
  download.mockImplementationOnce(stall(aborted));
  const result = importStore.read(claim, 4).catch((error: unknown) => error);

  await vi.advanceTimersByTimeAsync(9999);
  expect(download).toHaveBeenCalledOnce();
  expect(aborted).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(aborted).toHaveBeenCalledOnce();
  await expect(result).resolves.toEqual(new Error("import_read_failed"));
});
