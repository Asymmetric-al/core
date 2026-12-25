import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { fetchStudioFunds } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-funds";

afterEach(() => vi.unstubAllGlobals());

test("reads every offset, so a fund past the first 200 can be chosen", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = z.string().parse(input);
    const offset = Number(new URLSearchParams(url.split("?")[1]).get("offset"));

    return Response.json({
      funds: Array.from({ length: offset === 0 ? 200 : 1 }, (_, i) => ({
        id: `f-${offset + i}`,
        name: `Fund ${offset + i}`,
      })),
    });
  });

  vi.stubGlobal("fetch", fetchMock);
  const signal = new AbortController().signal;
  const rows = await fetchStudioFunds(signal);
  expect(rows).toHaveLength(201);
  expect(rows.at(-1)).toEqual({ id: "f-200", name: "Fund 200" });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/admin/funds?limit=200&offset=0",
    "/api/admin/funds?limit=200&offset=200",
  ]);

  for (const [, init] of fetchMock.mock.calls) {
    expect(init).toEqual({
      cache: "no-store",
      headers: new Headers(),
      credentials: "include",
      signal,
    });
  }
});

test("ends on the empty page after an exact multiple of 200", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        funds: Array.from({ length: 200 }, (_, i) => ({ id: `f-${i}` })),
      }),
    )
    .mockResolvedValueOnce(Response.json({ funds: [] }));

  vi.stubGlobal("fetch", fetchMock);
  await expect(fetchStudioFunds()).resolves.toHaveLength(200);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test.each(["http", "missing rows"])(
  "rejects the whole directory when a later page fails: %s",
  async (failure) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            funds: Array.from({ length: 200 }, (_, i) => ({ id: `f-${i}` })),
          }),
        )
        .mockResolvedValueOnce(
          Response.json({}, failure === "http" ? { status: 503 } : undefined),
        ),
    );
    await expect(fetchStudioFunds()).rejects.toThrow(
      "Funds didn't load. Try again.",
    );
  },
);
