// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { readLoadFailure } from "@asym/database/load-failure";

import {
  fetchStudioFundName,
  fetchStudioFunds,
} from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-funds";
import { fetchStudioMissionaries } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-missionaries";
import { fetchStudioSites } from "../../../../apps/admin/src/cms-ui/web-studio/sites/studio-sites";

afterEach(() => vi.unstubAllGlobals());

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

async function failedFundLookup(reply: () => Response) {
  const id = "7cc4f106-4c3d-4164-857b-d329a276d542";
  const signal = new AbortController().signal;
  const fetchMock = vi.fn<typeof fetch>(async () => reply());
  vi.stubGlobal("fetch", fetchMock);

  const error = await rejectionOf(fetchStudioFundName(id, signal));
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    `/api/admin/funds?id=${id}`,
    expect.objectContaining({ credentials: "include", signal }),
  );
  expect(error.message).toBe("Funds didn't load. Try again.");

  return error;
}

test.each([403, 503])(
  "fetchStudioFundName preserves HTTP %i even with an unreadable body",
  async (status) => {
    const error = await failedFundLookup(() => new Response("{", { status }));
    expect(error).toMatchObject({ status });
  },
);

test.each([
  ["invalid JSON", () => new Response("{"), SyntaxError],
  ["invalid rows", () => Response.json({ funds: [{ id: 42 }] }), z.ZodError],
  [
    "a dropped connection",
    () => {
      throw new TypeError("Network down");
    },
    TypeError,
  ],
] as const)(
  "fetchStudioFundName preserves the cause of %s without loading the directory",
  async (_failure, reply, cause) => {
    const error = await failedFundLookup(reply);
    expect(error.cause).toBeInstanceOf(cause);
  },
);

test("fetchStudioFunds attaches HTTP status on a 500 response", async () => {
  const fetcher = async () =>
    Response.json({ error: "Server error" }, { status: 500 });

  await expect(fetchStudioFunds(undefined, fetcher)).rejects.toMatchObject({
    message: "Funds didn't load. Try again.",
    status: 500,
  });
});

test("fetchStudioFunds attaches HTTP status on a 403 refusal", async () => {
  const fetcher = async () =>
    Response.json({ error: "Forbidden" }, { status: 403 });

  await expect(fetchStudioFunds(undefined, fetcher)).rejects.toMatchObject({
    message: "Funds didn't load. Try again.",
    status: 403,
  });
});

test("fetchStudioFunds attaches a TypeError cause on a network failure", async () => {
  const cause = new TypeError("Network down");

  const fetcher = async () => {
    throw cause;
  };

  const error = await rejectionOf(fetchStudioFunds(undefined, fetcher));

  expect(error.message).toBe("Funds didn't load. Try again.");
  expect(error.cause).toBe(cause);
});

test("fetchStudioFunds attaches a ZodError cause when the schema does not match", async () => {
  const fetcher = async () => Response.json({ funds: [{ not: "right" }] });

  const error = await rejectionOf(fetchStudioFunds(undefined, fetcher));

  expect(error.message).toBe("Funds didn't load. Try again.");
  expect(error.cause).toBeInstanceOf(z.ZodError);
});

test("fetchStudioMissionaries attaches HTTP status on a 500 response", async () => {
  const fetcher = async () =>
    Response.json({ error: "Server error" }, { status: 500 });

  await expect(
    fetchStudioMissionaries(undefined, fetcher),
  ).rejects.toMatchObject({
    message: "The missionary directory didn't load. Try again.",
    status: 500,
  });
});

test("fetchStudioMissionaries attaches a TypeError cause on a network failure", async () => {
  const fetcher = async () => {
    throw new TypeError("Network down");
  };

  const error = await rejectionOf(fetchStudioMissionaries(undefined, fetcher));

  expect(error.message).toBe(
    "The missionary directory didn't load. Try again.",
  );
  expect(error.cause).toBeInstanceOf(TypeError);
});

test("fetchStudioMissionaries attaches a ZodError cause when the schema does not match", async () => {
  const fetcher = async () => Response.json({ missionaries: [{ id: 42 }] });

  const error = await rejectionOf(fetchStudioMissionaries(undefined, fetcher));

  expect(error.message).toBe(
    "The missionary directory didn't load. Try again.",
  );
  expect(error.cause).toBeDefined();
});

test("fetchStudioSites attaches HTTP status on a 500 response", async () => {
  const fetcher = async () =>
    Response.json({ error: "Server error" }, { status: 500 });

  await expect(
    fetchStudioSites({ apiURL: "/api/cms", fetcher }),
  ).rejects.toMatchObject({
    message: "Websites didn't load. Try again.",
    status: 500,
  });
});

test("fetchStudioSites attaches HTTP status on a 403 refusal", async () => {
  const fetcher = async () =>
    Response.json({ error: "Forbidden" }, { status: 403 });

  await expect(
    fetchStudioSites({ apiURL: "/api/cms", fetcher }),
  ).rejects.toMatchObject({
    message: "Websites didn't load. Try again.",
    status: 403,
  });
});

test("fetchStudioSites attaches a TypeError cause on a network failure", async () => {
  const fetcher = async () => {
    throw new TypeError("Network down");
  };

  const error = await rejectionOf(
    fetchStudioSites({ apiURL: "/api/cms", fetcher }),
  );

  expect(error.message).toBe("Websites didn't load. Try again.");
  expect(error.cause).toBeInstanceOf(TypeError);
});

test("fetchStudioSites attaches a ZodError cause when the schema does not match", async () => {
  const fetcher = async () => Response.json({ sites: [{ id: "a" }] });

  const error = await rejectionOf(
    fetchStudioSites({ apiURL: "/api/cms", fetcher }),
  );

  expect(error.message).toBe("Websites didn't load. Try again.");
  expect(error.cause).toBeDefined();
});

test("unreadable Studio replies retain the latest loaded choices", async () => {
  const unreadable = async () => new Response("{");

  for (const fetchChoices of [
    () => fetchStudioFunds(undefined, unreadable),
    () => fetchStudioMissionaries(undefined, unreadable),
    () => fetchStudioSites({ apiURL: "/api/cms", fetcher: unreadable }),
  ]) {
    const error = await rejectionOf<unknown>(fetchChoices());
    expect(error.cause).toBeInstanceOf(SyntaxError);
    expect(readLoadFailure(error, { hasRows: true }).retained).toBe(error);
  }
});
