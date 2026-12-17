import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { fetchStudioMissionaries } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-missionaries";

afterEach(() => vi.unstubAllGlobals());

test("reads every offset, including the empty page after an exact multiple", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = z.string().parse(input);
    const offset = Number(new URLSearchParams(url.split("?")[1]).get("offset"));

    return Response.json({
      missionaries:
        offset < 400
          ? Array.from({ length: 200 }, (_, i) => ({ id: `m-${offset + i}` }))
          : [],
    });
  });

  vi.stubGlobal("fetch", fetchMock);
  const signal = new AbortController().signal;
  const rows = await fetchStudioMissionaries(signal);
  expect(rows).toHaveLength(400);
  expect(rows.at(-1)?.id).toBe("m-399");
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/admin/missionaries?limit=200&offset=0",
    "/api/admin/missionaries?limit=200&offset=200",
    "/api/admin/missionaries?limit=200&offset=400",
  ]);
  expect(fetchMock).toHaveBeenCalledWith(expect.any(String), {
    cache: "no-store",
    headers: new Headers(),
    credentials: "include",
    signal,
  });
});

test.each(["http", "missing rows"])(
  "rejects the full directory when a later page fails: %s",
  async (failure) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            missionaries: Array.from({ length: 200 }, (_, i) => ({
              id: `m-${i}`,
            })),
          }),
        )
        .mockResolvedValueOnce(
          Response.json({}, failure === "http" ? { status: 503 } : undefined),
        ),
    );
    await expect(fetchStudioMissionaries()).rejects.toThrow(
      "The missionary directory didn't load. Try again.",
    );
  },
);
