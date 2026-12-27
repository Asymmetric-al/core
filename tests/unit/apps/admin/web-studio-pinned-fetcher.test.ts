// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";

import { readPinnedDocuments } from "../../../../apps/admin/src/cms-ui/web-studio/preferences/pinned-documents";

const URL = "/api/payload-preferences/pinned-documents";

async function rejectionOf<T>(promise: Promise<T>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }

    throw new Error(`Expected Error rejection, got ${String(error)}`, {
      cause: error,
    });
  }

  throw new Error("Expected promise to reject");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("attaches HTTP status on a non-ok response so readLoadFailure can classify it", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: "Server error" }, { status: 500 }),
  );

  await expect(readPinnedDocuments(URL)).rejects.toMatchObject({
    message: "Unable to read pins",
    status: 500,
  });
});

test("attaches HTTP status on a 403 refusal", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: "Forbidden" }, { status: 403 }),
  );

  await expect(readPinnedDocuments(URL)).rejects.toMatchObject({
    message: "Unable to read pins",
    status: 403,
  });
});

test("attaches a TypeError cause on a network failure", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Network down");
  });

  const error = await rejectionOf(readPinnedDocuments(URL));

  expect(error.message).toBe("Unable to read pins");
  expect(error.cause).toBeInstanceOf(TypeError);
});

test("attaches a cause when the JSON body cannot be parsed", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response("not json", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
  );

  const error = await rejectionOf(readPinnedDocuments(URL));

  expect(error.message).toBe("Unable to read pins");
  expect(error.cause).toBeDefined();
});

test("attaches a ZodError cause when the top-level payload is not an object", async () => {
  vi.stubGlobal("fetch", async () => Response.json(42));

  const error = await rejectionOf(readPinnedDocuments(URL));

  expect(error.message).toBe("Unable to read pins");
  expect(error.cause).toBeDefined();
});
