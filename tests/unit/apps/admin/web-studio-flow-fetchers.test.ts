// @vitest-environment node
import { expect, test } from "vitest";
import { readLoadFailure } from "@asym/database/load-failure";

import { fetchStudioFunds } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-funds";
import { fetchStudioMissionaries } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-missionaries";
import { fetchStudioSites } from "../../../../apps/admin/src/cms-ui/web-studio/sites/studio-sites";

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
  const fetcher = async () => {
    throw new TypeError("Network down");
  };

  const error = await rejectionOf(fetchStudioFunds(undefined, fetcher));

  expect(error.message).toBe("Funds didn't load. Try again.");
  expect(error.cause).toBeInstanceOf(TypeError);
});

test("fetchStudioFunds attaches a ZodError cause when the schema does not match", async () => {
  const fetcher = async () => Response.json({ funds: [{ not: "right" }] });

  const error = await rejectionOf(fetchStudioFunds(undefined, fetcher));

  expect(error.message).toBe("Funds didn't load. Try again.");
  expect(error.cause).toBeDefined();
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
    message: "Sites didn't load. Try again.",
    status: 500,
  });
});

test("fetchStudioSites attaches HTTP status on a 403 refusal", async () => {
  const fetcher = async () =>
    Response.json({ error: "Forbidden" }, { status: 403 });

  await expect(
    fetchStudioSites({ apiURL: "/api/cms", fetcher }),
  ).rejects.toMatchObject({
    message: "Sites didn't load. Try again.",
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

  expect(error.message).toBe("Sites didn't load. Try again.");
  expect(error.cause).toBeInstanceOf(TypeError);
});

test("fetchStudioSites attaches a ZodError cause when the schema does not match", async () => {
  const fetcher = async () => Response.json({ sites: [{ id: "a" }] });

  const error = await rejectionOf(
    fetchStudioSites({ apiURL: "/api/cms", fetcher }),
  );

  expect(error.message).toBe("Sites didn't load. Try again.");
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
