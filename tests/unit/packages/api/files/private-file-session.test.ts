import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { createBearerSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import {
  checkPrivateFile,
  openPrivateFile,
  startPrivateFile,
} from "../../../../../packages/api/src/storage/media-store";

const TENANT = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";

const answer = {
  file_id: FILE,
  bucket: "private-files",
  object_key: `${TENANT}/${FILE}`,
  file_name: "Handbook.pdf",
  content_type: "application/pdf",
  byte_size: 24,
  status: "uploading",
};

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "offline-public");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-files");
});

const network = vi.fn<typeof fetch>();
const forgedAnswer = vi.fn<typeof fetch>();

beforeEach(() => {
  network.mockReset().mockImplementation(async (input, init) => {
    const { url } = new Request(input, init);

    return url.includes("/rpc/")
      ? Response.json(answer)
      : new Response("%PDF-1.7\nhandbook\n%%EOF\n");
  });
  forgedAnswer
    .mockReset()
    .mockImplementation(async () => Response.json(answer));
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const uses: [string, (session: RequestSessionClient) => Promise<void>][] = [
  [
    "start",
    async (session) => {
      await startPrivateFile(session, "staff_document", {
        fileName: "Handbook.pdf",
        contentType: "application/pdf",
        byteSize: 24,
      });
    },
  ],
  [
    "check",
    async (session) => {
      await checkPrivateFile(session, "staff_document", FILE);
    },
  ],
  [
    "open",
    async (session) => {
      await openPrivateFile(session, "staff_document", FILE);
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
      openPrivateFile(new Proxy(session, {}), "staff_document", FILE),
    ).rejects.toThrow(/request session/i);
    expect(network).not.toHaveBeenCalled();

    await expect(
      openPrivateFile(session, "staff_document", FILE),
    ).resolves.toMatchObject({ fileName: "Handbook.pdf" });
  });
});
