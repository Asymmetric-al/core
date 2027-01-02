import { createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import { createTenantExportStorage } from "../../../../packages/api/src/storage/tenant-export-store";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const EXPORT_ID = "00000000-0000-4000-8000-0000000000e1";
const ARCHIVE = `${TENANT}/${EXPORT_ID}/archive.tar`;

function storeThatAnswers(answer: () => Response) {
  const asked: { method: string; path: string; upsert: string | null }[] = [];

  const client = createClient<Database>(
    "https://storage.example.test",
    "service-key",
    {
      global: {
        fetch: async (input, init) => {
          const request = new Request(input, init);
          asked.push({
            method: request.method,
            path: new URL(request.url).pathname,
            upsert: request.headers.get("x-upsert"),
          });

          return answer();
        },
      },
    },
  );

  return { asked, store: createTenantExportStorage(client) };
}

describe("AL-2683: the storage of organization exports", () => {
  it("writes to the private export bucket and never over an object", async () => {
    const { asked, store } = storeThatAnswers(() =>
      Response.json({ Id: "1", Key: ARCHIVE }),
    );

    await expect(
      store.write(ARCHIVE, Buffer.from("tar"), "application/x-tar"),
    ).resolves.toBe("stored");
    expect(asked).toEqual([
      {
        method: "POST",
        path: `/storage/v1/object/tenant-exports/${ARCHIVE}`,
        upsert: "false",
      },
    ]);
  });

  it("says so when the object is there already", async () => {
    const { store } = storeThatAnswers(() =>
      Response.json(
        { statusCode: "409", error: "Duplicate", message: "already exists" },
        { status: 400 },
      ),
    );

    await expect(
      store.write(ARCHIVE, Buffer.from("tar"), "application/x-tar"),
    ).resolves.toBe("exists");
  });

  it.each([
    "archive.tar",
    `${TENANT}/archive.tar`,
    `${TENANT}/${EXPORT_ID}/../archive.tar`,
    `${TENANT}/${EXPORT_ID}/other.tar`,
  ])("writes nothing at %s", async (key) => {
    const { asked, store } = storeThatAnswers(() => Response.json({}));

    await expect(
      store.write(key, Buffer.from("tar"), "application/x-tar"),
    ).rejects.toThrow("under its own folder");
    expect(asked).toEqual([]);
  });

  it("reads no bucket an export does not hold, and answers null for a lost object", async () => {
    const { asked, store } = storeThatAnswers(() =>
      Response.json(
        {
          statusCode: "404",
          error: "not_found",
          message: "Object not found",
        },
        { status: 400 },
      ),
    );

    await expect(store.read("core-imports", "a")).rejects.toThrow(
      "no such bucket",
    );
    expect(asked).toEqual([]);
    await expect(store.read("gift-files", "a/b.pdf")).resolves.toBeNull();
  });

  it("has no way to remove an object", () => {
    const { store } = storeThatAnswers(() => Response.json({}));

    expect(Object.keys(store).toSorted()).toEqual(["read", "write"]);
  });
});
