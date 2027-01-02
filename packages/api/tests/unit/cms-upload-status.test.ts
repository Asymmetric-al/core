import { randomUUID } from "node:crypto";

import { loadWithLimits } from "../fixtures/cms-capacity";
import { afterAll, describe, expect, it, test, vi } from "vitest";

import type { UploadStatus } from "../../src/cms/media/receipt";

import type { AuthenticatedContext } from "@asym/auth/context";

vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");

afterAll(() => vi.unstubAllEnvs());

const { uploadStatuses } = await import("../../src/cms/media/status");

const tenantId = randomUUID();

const auth: AuthenticatedContext = {
  userId: randomUUID(),
  email: "staff@example.test",
  tenantId,
  role: "admin",
  profileId: randomUUID(),
  isAuthenticated: true,
  memberships: [
    {
      tenantId,
      role: "staff",
      staffRole: "development",
      isActive: true,
      isTenantAdmin: false,
    },
  ],
};

const uploading = () => ({
  assetId: randomUUID(),
  operationId: randomUUID(),
  details: { alt: "A new well", credit: null, folder: null },
  byteSize: 1024,
  mimeType: "image/jpeg" as const,
  startedAt: new Date().toISOString(),
  resumeUntil: null,
  registered: false,
  reason: null,
  status: "uploading" as const,
});

const held: ((status: "uploaded") => void)[] = [];

const unanswered = () =>
  new Promise<"uploaded">((resolve) => {
    held.push(resolve);
  });

const answers = (uploads: UploadStatus[]) =>
  uploads.map(({ status, next }) => [status, next]);

describe("the state of unfinished picture uploads", () => {
  it("answers within one time limit for the whole list, asks at most four at once and keeps what is known", async () => {
    const entries = Array.from({ length: 7 }, uploading);
    const limit = new AbortController();
    const asked: string[] = [];

    const statuses = uploadStatuses(
      auth,
      [{ ...uploading(), status: "ready" }, ...entries],
      limit.signal,
      async (_auth, assetId) => {
        asked.push(assetId);

        if (asked.length > 5) {
          return await unanswered();
        }

        return "uploaded";
      },
    );

    await vi.waitFor(() => expect(asked).toHaveLength(7));
    limit.abort();

    expect(answers(await statuses)).toEqual([
      ["ready", "library"],
      ...Array.from({ length: 5 }, () => ["uploaded", "finish"]),
      ["unknown", "check"],
      ["unknown", "check"],
    ]);
  });

  it("asks nothing more once the time limit has passed", async () => {
    const limit = new AbortController();
    const asked: string[] = [];

    const statuses = uploadStatuses(
      auth,
      Array.from({ length: 9 }, uploading),
      limit.signal,
      async (_auth, assetId) => {
        asked.push(assetId);

        return await unanswered();
      },
    );

    await vi.waitFor(() => expect(asked).toHaveLength(4));
    limit.abort();

    expect(answers(await statuses)).toEqual(
      Array.from({ length: 9 }, () => ["unknown", "check"]),
    );
    expect(asked).toHaveLength(4);
  });
});

test("the profile bounds simultaneous upload probes and their shared deadline", async ({
  onTestFinished,
}) => {
  const { uploadStatuses: check } = await loadWithLimits(
    [
      ["picture.parallelProbes", 2],
      ["picture.probeTime", 6789],
    ],
    () => import("../../src/cms/media/status"),
  );

  const controller = new AbortController();

  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);

  onTestFinished(() => timeout.mockRestore());

  const probe = vi.fn(async () => await Promise.race<"uploaded">([]));

  const result = check(
    auth,
    Array.from({ length: 5 }, uploading),
    undefined,
    probe,
  );

  controller.abort();
  await expect(result).resolves.toHaveLength(5);
  expect(timeout).toHaveBeenCalledWith(6789);
  expect(probe).toHaveBeenCalledTimes(2);
});
