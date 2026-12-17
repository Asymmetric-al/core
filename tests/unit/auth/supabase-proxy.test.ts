import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateSession } from "@asym/database/supabase/proxy";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

type SetCookies = (
  cookies: { name: string; value: string }[],
  headers: Record<string, string>,
) => void;

const { refresh } = vi.hoisted(() => ({
  refresh: vi.fn<(write: SetCookies) => Promise<void>>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The legacy refresh check needs two successive setAll calls with different chunks and cache headers during a single getSession.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        setAll: SetCookies;
      };
    },
  ) => ({ auth: { getSession: () => refresh(options.cookies.setAll) } }),
}));

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "http://127.0.0.1:54321",
    "test-anon-key",
  );

  refresh.mockReset();

  return restorePublicEnv;
});

describe("legacy Supabase session refresh", () => {
  it("preserves cache headers and earlier cookie chunks across repeated writes (D-18, AL-2671 N6 PR 1: every session write sends the cookie module's one cache policy)", async () => {
    refresh.mockImplementation(async (setAll) => {
      setAll([{ name: "sb-session.0", value: "first" }], {
        "Cache-Control": "private, no-store",
        Expires: "0",
        Pragma: "no-cache",
      });
      setAll([{ name: "sb-session.1", value: "second" }], {});
    });
    const request = new NextRequest("http://localhost/dashboard");

    // oxlint-disable-next-line typescript/no-deprecated -- AL-2728: This legacy updateSession regression exercises repeated SDK cookie writes on the deprecated helper itself.
    const response = await updateSession(request);

    expect(request.cookies.get("sb-session.0")?.value).toBe("first");
    expect(request.cookies.get("sb-session.1")?.value).toBe("second");
    expect(response.cookies.get("sb-session.0")?.value).toBe("first");
    expect(response.cookies.get("sb-session.1")?.value).toBe("second");
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });
});
