import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { FileKind } from "../../../../../packages/api/src/files/kinds";
import { createBearerSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import {
  checkPrivateFile,
  openPrivateFile,
  readUploadedPrivateFile,
  startPrivateFile,
} from "../../../../../packages/api/src/storage/media-store";

const FILE = "22222222-2222-4222-8222-222222222222";
const KIND = z.custom<FileKind>().parse("test_statement");

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "offline-public");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-files");
});

const network = vi.fn<typeof fetch>();
const forgedAnswer = vi.fn<typeof fetch>();

beforeEach(() => {
  network.mockReset();
  forgedAnswer.mockReset();
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const uses: [string, (session: RequestSessionClient) => Promise<void>][] = [
  [
    "start",
    async (session) => {
      await startPrivateFile(session, KIND, {
        fileName: "Handbook.pdf",
        contentType: "application/pdf",
        byteSize: 24,
      });
    },
  ],
  [
    "check",
    async (session) => {
      await checkPrivateFile(session, KIND, FILE);
    },
  ],
  [
    "read",
    async (session) => {
      await readUploadedPrivateFile(session, KIND, FILE);
    },
  ],
  [
    "open",
    async (session) => {
      await openPrivateFile(session, KIND, FILE);
    },
  ],
];

describe("the server key for private files", () => {
  it.each(uses)(
    "does not %s a file for a client that Core did not make for a request",
    async (_label, use) => {
      await expect(use(createFakeSupabaseClient(forgedAnswer))).rejects.toThrow(
        /request session/i,
      );
      expect(forgedAnswer).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
    },
  );

  it("takes the client of a request, and nothing that stands in for it", async () => {
    const session = createBearerSessionClient(
      new Request("https://admin.example.test/api", {
        headers: { authorization: "Bearer someone" },
      }),
      null,
    );

    if (!session) {
      throw new Error("Expected a session");
    }

    await expect(
      openPrivateFile(new Proxy(session, {}), KIND, FILE),
    ).rejects.toThrow(/request session/i);
    expect(network).not.toHaveBeenCalled();

    await expect(openPrivateFile(session, KIND, FILE)).rejects.toThrow(
      /no such kind/i,
    );
    expect(network).not.toHaveBeenCalled();
  });
});
