import { loadWithLimits } from "../fixtures/cms-capacity";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { readPublicPageTrail } from "../../src/cms/public/trail";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readPublicPageTrail", () => {
  it("makes no RPC call for top-level or home paths", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    await expect(readPublicPageTrail("hope.example", "/")).resolves.toEqual([]);
    await expect(
      readPublicPageTrail("hope.example", "/about"),
    ).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads listed ancestors in one uncached RPC call and filters to valid ancestors", async () => {
    let callCount = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      callCount += 1;
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(url.pathname).toBe("/rest/v1/rpc/read_public_page_trail");
      await expect(request.json()).resolves.toEqual({
        p_host: "hope.example",
        p_path: "/about/ministry/team",
      });

      if (callCount === 1) {
        return Response.json([
          { path: "/about", title: "About" },
          { path: "/unrelated", title: "Ignored" },
          { path: "/about/ministry", title: "Ministry" },
        ]);
      }

      return Response.json([
        { path: "/about", title: "About us" },
        { path: "/about/ministry", title: "Ministry" },
      ]);
    });

    vi.stubGlobal("fetch", fetchMock);

    const firstTrail = await readPublicPageTrail(
      "hope.example",
      "/about/ministry/team",
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(firstTrail).toEqual([
      { path: "/about", title: "About" },
      { path: "/about/ministry", title: "Ministry" },
    ]);

    const secondTrail = await readPublicPageTrail(
      "hope.example",
      "/about/ministry/team",
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(secondTrail).toEqual([
      { path: "/about", title: "About us" },
      { path: "/about/ministry", title: "Ministry" },
    ]);
  });

  it("returns an empty trail if the RPC fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "down" }, { status: 500 })),
    );

    await expect(
      readPublicPageTrail("hope.example", "/about/team"),
    ).resolves.toEqual([]);
  });
});

test("accepts at most one fewer ancestors than the profile allows address parts", async () => {
  const { readPublicPageTrail: read } = await loadWithLimits(
    [["page.addressParts", 2]],
    () => import("../../src/cms/public/trail"),
  );

  const first = { path: "/a", title: "A" };
  const rows = [first];
  vi.stubGlobal("fetch", async () => Response.json(rows));
  await expect(read("hope.example", "/a/b")).resolves.toEqual([first]);
  rows.push({ path: "/a/b", title: "B" });
  await expect(read("hope.example", "/a/b/c")).resolves.toEqual([]);
});
