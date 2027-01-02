import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTenantExportStorage } from "../../../../packages/api/src/storage/tenant-export-store";
import type { TenantExportStorage } from "../../../../packages/api/src/storage/tenant-export-store";
import { allowUnitLoopback } from "../../../setup/unit-network.mjs";
import { collectBytes } from "../../acceptance/issue-2683/memory-export-storage";

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b2";
const USER = "00000000-0000-4000-8000-0000000000c3";

const asked: { url: string | undefined; apikey: unknown }[] = [];
let server: Server;
let origin: string;
let store: TenantExportStorage;

beforeAll(async () => {
  server = createServer((request, response) => {
    asked.push({ url: request.url, apikey: request.headers.apikey });
    response.end("the bytes");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = z.object({ port: z.number() }).parse(server.address());
  origin = `http://127.0.0.1:${port}`;
  store = createTenantExportStorage(
    createClient<Database>(origin, "the-service-key"),
  );
});

beforeEach(() => {
  asked.length = 0;
  allowUnitLoopback(origin);
});

afterAll(async () => {
  server.close();
  await once(server, "close");
});

describe("AL-2683: what an export asks Storage for with the service key", () => {
  it.each([
    [
      "another organization's file",
      "profiles",
      `avatars/${A}/${USER}/x/../../../../../cms-media/${B}/secret.webp`,
    ],
    [
      "the login service",
      "profiles",
      `avatars/${A}/${USER}/x/../../../../../../../../auth/v1/admin/users`,
    ],
    [
      "the data service",
      "profiles",
      `avatars/${A}/${USER}/x/../../../../../../../../rest/v1/donors?select=*`,
    ],
    ["a key that starts by climbing", "profiles", "../auth/v1/admin/users"],
    ["a query", "profiles", `avatars/${A}/foo?bar=1`],
    ["a fragment", "profiles", `avatars/${A}/foo#frag`],
    ["a backslash", "profiles", `avatars/${A}/a\\b`],
    ["an encoded parent", "profiles", `avatars/${A}/%2e%2e/secret`],
    ["a half-encoded parent", "profiles", `avatars/${A}/.%2E/secret`],
    ["a twice-encoded parent", "profiles", `avatars/${A}/%252e%252e/secret`],
    ["encoded slashes", "profiles", `avatars/${A}/x%2f..%2f..%2f${B}%2fsecret`],
    ["an encoded slash alone", "profiles", `avatars/${A}/a%2Fb`],
    ["encoded backslashes", "profiles", `avatars/${A}/..%5c..%5csecret`],
    ["a null character", "profiles", `avatars/${A}/bad\u0000name`],
    ["a tab inside a parent", "profiles", `avatars/${A}/.\t./secret`],
    ["a line break", "profiles", `avatars/${A}/a\nb`],
    ["a C1 control", "profiles", `avatars/${A}/a\u0085b`],
    ["a delete character", "profiles", `avatars/${A}/a\u007Fb`],
    ["half a character", "profiles", `avatars/${A}/a\uD800b`],
    ["a current folder", "profiles", `avatars/${A}/./a.png`],
    ["an empty segment", "profiles", `avatars/${A}//a.png`],
    ["a leading slash", "profiles", `/avatars/${A}/a.png`],
    ["a trailing slash", "profiles", `avatars/${A}/a/`],
    ["an empty key", "profiles", ""],
    ["another organization's avatar", "profiles", `avatars/${B}/a.png`],
    ["another folder of the bucket", "profiles", `other/${A}/a.png`],
    ["a longer organization ID", "profiles", `avatars/${A}0/a.png`],
    ["another organization's picture", "cms-media", `${B}/a`],
    ["another organization's receipt", "gift-files", `${B}/a.pdf`],
    ["another organization's private file", "private-files", `${B}/a`],
    ["another organization's export", "tenant-exports", `${B}/a/archive.tar`],
    ["another email folder", "email-assets", `email-assets/${B}/a.png`],
    ["an email asset outside its folder", "email-assets", `${A}/a.png`],
    ["the care editor's pictures", "document-uploads", `editor/${A}/a.png`],
    ["a bucket no export holds", "core-imports", `${A}/a.csv`],
    ["a bucket that climbs", "profiles/../cms-media", `${A}/a`],
  ])("sends no request for %s", async (_case, bucket, key) => {
    await expect(store.read(bucket, key, A)).rejects.toThrow(
      "its organization's own files",
    );
    expect(asked).toEqual([]);
  });

  it("sends no request when the organization is not an ID", async () => {
    await expect(store.read("cms-media", "x/a", "x")).rejects.toThrow(
      "its organization's own files",
    );
    expect(asked).toEqual([]);
  });

  it.each([
    ["profiles", `avatars/${A}/${USER}/me.png`, `avatars/${A}/${USER}/me.png`],
    ["profiles", `covers/${A}/a b.png`, `covers/${A}/a%20b.png`],
    [
      "email-assets",
      `email-assets/${A}/draft/caf\u00E9 (1), 50% + r&d..v2.png`,
      `email-assets/${A}/draft/caf%C3%A9%20(1)%2C%2050%25%20%2B%20r%26d..v2.png`,
    ],
    [
      "cms-media",
      `${A}/already%20encoded.webp`,
      `${A}/already%2520encoded.webp`,
    ],
    ["gift-files", `${A}/1.pdf`, `${A}/1.pdf`],
    ["private-files", `${A}/1`, `${A}/1`],
    ["tenant-exports", `${A}/1/archive.tar`, `${A}/1/archive.tar`],
  ])("asks for %s %s once, encoded once", async (bucket, key, path) => {
    const body = await store.read(bucket, key, A);

    expect(asked).toEqual([
      {
        url: `/storage/v1/object/${bucket}/${path}`,
        apikey: "the-service-key",
      },
    ]);
    expect(decodeURIComponent(path)).toBe(key);
    expect(body && String(await collectBytes(body))).toBe("the bytes");
  });
});
