import { createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import { createTenantExportStorage } from "../../../../packages/api/src/storage/tenant-export-store";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const EXPORT_ID = "00000000-0000-4000-8000-0000000000e1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const OWNER = { tenantId: TENANT, exportId: EXPORT_ID };
const ARCHIVE = `${TENANT}/${EXPORT_ID}/archive.part-00001.bin`;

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
      store.write(ARCHIVE, Buffer.from("tar"), "application/x-tar", OWNER),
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
      store.write(ARCHIVE, Buffer.from("tar"), "application/x-tar", OWNER),
    ).resolves.toBe("exists");
  });

  const PART = "archive.part-00001.bin";

  const OUTSIDE = [
    PART,
    `${TENANT}/${PART}`,
    `${TENANT}/${EXPORT_ID}/../${PART}`,
    `${TENANT}/${EXPORT_ID}/../${OTHER}/${PART}`,
    `${TENANT}/${EXPORT_ID}/%2e%2e/${PART}`,
    `${TENANT}/${EXPORT_ID}//${PART}`,
    `${TENANT}/${EXPORT_ID}/other.tar`,
    `${TENANT}/${EXPORT_ID}/archive.part-00000.bin`,
    `${TENANT}/${EXPORT_ID}/archive.part-1.bin`,
    `${TENANT}/${EXPORT_ID}/${PART}?x=1`,
    `${TENANT}/${EXPORT_ID}/${PART}\n`,
    `${TENANT}/${OTHER}/${PART}`,
    `${OTHER}/${EXPORT_ID}/${PART}`,
  ];

  it.each(OUTSIDE)("reads no part of an archive at %j", async (key) => {
    const { asked, store } = storeThatAnswers(() => new Response("bytes"));

    await expect(store.readArchivePart(key, OWNER)).rejects.toThrow(
      "only from its export's folder",
    );
    expect(asked).toEqual([]);
  });

  it("reads a part of the export's own archive", async () => {
    const { asked, store } = storeThatAnswers(() => new Response("bytes"));
    const body = await store.readArchivePart(ARCHIVE, OWNER);

    await expect(new Response(body).text()).resolves.toBe("bytes");
    expect(asked.map(({ path }) => path)).toEqual([
      `/storage/v1/object/tenant-exports/${ARCHIVE}`,
    ]);
  });

  it("reads and writes nothing for an owner that is not two IDs", async () => {
    const { asked, store } = storeThatAnswers(() => new Response("bytes"));
    const owner = { tenantId: TENANT, exportId: ".." };
    const key = `${TENANT}/../${PART}`;

    await expect(store.readArchivePart(key, owner)).rejects.toThrow(
      "only from its export's folder",
    );
    await expect(
      store.write(key, Buffer.from("x"), "application/x-tar", owner),
    ).rejects.toThrow("under its own folder");
    expect(asked).toEqual([]);
  });

  it.each(OUTSIDE)("writes nothing at %j", async (key) => {
    const { asked, store } = storeThatAnswers(() => Response.json({}));

    await expect(
      store.write(key, Buffer.from("tar"), "application/x-tar", OWNER),
    ).rejects.toThrow("under its own folder");
    expect(asked).toEqual([]);
  });

  it("answers null for a lost object", async () => {
    const { store } = storeThatAnswers(() =>
      Response.json(
        {
          statusCode: "404",
          error: "not_found",
          message: "Object not found",
        },
        { status: 400 },
      ),
    );

    const tenantId = "00000000-0000-4000-8000-0000000000a1";
    await expect(
      store.read("gift-files", `${tenantId}/b.pdf`, tenantId),
    ).resolves.toBeNull();
  });

  it("has no way to remove an object", () => {
    const { store } = storeThatAnswers(() => Response.json({}));

    expect(Object.keys(store).toSorted()).toEqual([
      "read",
      "readArchivePart",
      "write",
    ]);
  });
});
