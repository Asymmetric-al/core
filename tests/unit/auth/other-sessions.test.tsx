// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");

const h = vi.hoisted(() => ({
  ownApiFetch: vi.fn(),
  createBrowserClient: vi.fn(() => {
    throw new Error("the browser's data client was made");
  }),
  user: null as unknown,
  signOut: vi.fn(),
}));

vi.mock("@asym/database/own-api", () => ({ ownApiFetch: h.ownApiFetch }));
vi.mock("@asym/database/supabase", () => ({
  createBrowserClient: h.createBrowserClient,
}));
vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: h.user }, error: null }),
      signOut: h.signOut,
    },
  }),
}));

beforeEach(() => {
  h.ownApiFetch.mockReset();
  h.createBrowserClient.mockClear();
  h.signOut.mockReset().mockResolvedValue({ error: null });
  h.user = { id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d" };
});

afterEach(() => {
  cleanup();
});

describe("AL-2671 N6 PR 1, invariant 3: other sessions end on the server", () => {
  it("the route ends every other session of the request's own session and keeps this one", async () => {
    const { POST } =
      await import("../../../packages/api/src/auth/other-sessions");
    const response = await POST(
      new Request("http://localhost/api/auth/other-sessions", {
        method: "POST",
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(h.signOut).toHaveBeenCalledWith({ scope: "others" });
  });

  it("the route refuses a request with no session, and answers an outage without claiming success", async () => {
    const { POST } =
      await import("../../../packages/api/src/auth/other-sessions");
    h.user = null;
    expect(
      (
        await POST(
          new Request("http://localhost/api/auth/other-sessions", {
            method: "POST",
          }),
        )
      ).status,
    ).toBe(401);
    expect(h.signOut).not.toHaveBeenCalled();
    h.user = { id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d" };
    h.signOut.mockResolvedValue({ error: { status: 503 } });
    expect(
      (
        await POST(
          new Request("http://localhost/api/auth/other-sessions", {
            method: "POST",
          }),
        )
      ).status,
    ).toBe(503);
  });

  it("the button asks the route, and makes no provider client", async () => {
    h.ownApiFetch.mockResolvedValue(Response.json({ ok: true }));
    const { SignOutOtherSessions } =
      await import("../../../packages/ui/components/auth/sign-out-other-sessions");
    render(<SignOutOtherSessions />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    await screen.findByText("You’re signed out everywhere else.");
    expect(h.ownApiFetch).toHaveBeenCalledWith("/api/auth/other-sessions", {
      method: "POST",
    });
    expect(h.createBrowserClient).not.toHaveBeenCalled();
  });

  it.each(["donor", "missionary"])(
    "the %s app serves the route as the shared one-line re-export",
    (app) => {
      const file = path.join(
        ROOT,
        `apps/${app}/app/api/auth/other-sessions/route.ts`,
      );
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(
        'export { POST } from "@asym/api/auth/other-sessions";\n',
      );
    },
  );
});
