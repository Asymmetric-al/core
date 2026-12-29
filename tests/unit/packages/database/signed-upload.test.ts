// @vitest-environment jsdom

import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { retireDocumentScope } from "../../../../packages/database/document-scope";
import {
  putToSignedAddress,
  UnusableUploadAddressError,
} from "../../../../packages/database/signed-upload";
import { renderDocumentScope } from "./scope-fixture";

const STORE = "https://project.supabase.example";
const PLACE = "/storage/v1/object/upload/sign/staff-import-files/a1/b2/c3";
const ADDRESS = `${STORE}${PLACE}?token=signed`;
const bytes = new Uint8Array([1, 2, 3]).buffer;

const put = async (address: string, signal = new AbortController().signal) =>
  await putToSignedAddress(address, {
    bucket: "staff-import-files",
    contentType: "application/octet-stream",
    body: bytes,
    signal,
  });

const sent = () => vi.mocked(globalThis.fetch).mock.calls;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", STORE);
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 200 }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a PUT to an address that Core signed", () => {
  it("sends the bytes and their type, without cookies, a referrer or a redirect", async () => {
    await expect(put(ADDRESS)).resolves.toBe(true);

    expect(sent()).toHaveLength(1);
    const [address, init] = sent()[0] ?? [];
    expect(address).toBe(ADDRESS);
    expect(init).toMatchObject({
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
  });

  it.each([
    ["another host", `https://elsewhere.example${PLACE}?token=signed`],
    ["another port", `${STORE}:8443${PLACE}?token=signed`],
    ["another scheme", ADDRESS.replace("https:", "http:")],
    ["a person in it", ADDRESS.replace("https://", "https://a:b@")],
    ["another bucket", ADDRESS.replace("staff-import-files", "core-imports")],
    [
      "a bucket whose name only begins alike",
      ADDRESS.replace("staff-import-files", "staff-import-files-2"),
    ],
    [
      "a public object",
      ADDRESS.replace("upload/sign/staff-import-files", "public"),
    ],
    [
      "a way out of the bucket",
      ADDRESS.replace("/a1/b2/c3", "/../core-imports/c3"),
    ],
    [
      "a hidden way out of the bucket",
      ADDRESS.replace("/a1/b2/c3", "/..%2Fcore-imports/c3"),
    ],
    ["no object", ADDRESS.replace("/a1/b2/c3", "/")],
    ["no signature", `${STORE}${PLACE}`],
    ["a fragment", `${ADDRESS}#part`],
    ["no host", PLACE],
  ])("sends nothing to an address with %s", async (_, address) => {
    await expect(put(address)).rejects.toBeInstanceOf(
      UnusableUploadAddressError,
    );
    expect(sent()).toEqual([]);
  });

  it("sends nothing while the store isn't configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");

    await expect(put(ADDRESS)).rejects.toBeInstanceOf(
      UnusableUploadAddressError,
    );
    expect(sent()).toEqual([]);
  });

  it("names no address in its error", async () => {
    await expect(
      put(`https://elsewhere.example${PLACE}?token=signed`),
    ).rejects.toThrow(/^$/);
  });

  it.each([400, 403, 409, 413, 500])(
    "says that a %i stored nothing",
    async (status) => {
      vi.mocked(globalThis.fetch).mockResolvedValue(
        new Response("no", { status }),
      );

      await expect(put(ADDRESS)).resolves.toBe(false);
    },
  );

  it("says the same of an answer that never came", async () => {
    vi.mocked(globalThis.fetch).mockRejectedValue(new TypeError("offline"));

    await expect(put(ADDRESS)).resolves.toBe(false);
  });

  it("stops with its caller, and with the person's session", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(
      async (_address, init) =>
        await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("stopped", "AbortError"));
          });
        }),
    );
    const caller = new AbortController();
    const cancelled = put(ADDRESS, caller.signal);
    caller.abort();
    await expect(cancelled).resolves.toBe(false);

    await renderDocumentScope({
      userId: "00000000-0000-4000-8000-0000000000a1",
      tenantId: "00000000-0000-0000-0000-000000000001",
      assignmentId: "00000000-0000-4000-8000-000000000101",
      addressPrefix: "/00000000-0000-0000-0000-000000000001",
    });
    const signedOut = put(ADDRESS);
    act(retireDocumentScope);
    await expect(signedOut).resolves.toBe(false);
    expect(sent()).toHaveLength(2);

    await expect(put(ADDRESS)).resolves.toBe(false);
    expect(sent()).toHaveLength(2);
  });
});
