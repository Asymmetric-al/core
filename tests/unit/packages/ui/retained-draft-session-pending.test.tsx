// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const sessionRead = () => {
  const pending = Promise.withResolvers<Response>();

  const transport = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== "/api/auth/session?profile=1" || init?.method !== "GET") {
        throw new Error("Unexpected retained draft request");
      }

      return await pending.promise;
    },
  );

  vi.stubGlobal("fetch", transport);

  return async () => {
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      "/api/auth/session?profile=1",
      expect.objectContaining({ method: "GET" }),
    );
    await act(async () => {
      pending.resolve(
        Response.json({
          user: { id: "user-one", email: null },
          profile: {
            id: "profile-one",
            user_id: "user-one",
            email: null,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
            role: "missionary",
          },
        }),
      );
    });
    expect(transport).toHaveBeenCalledOnce();
  };
};

async function load() {
  vi.resetModules();

  return await import("../../../../packages/ui/hooks/retained-draft");
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the retained-draft session's pending state", () => {
  it("follows the provider's own session read", async () => {
    const { SessionRetainedDraftProvider, useRetainedDraftSessionPending } =
      await load();

    function Probe() {
      return <p>{useRetainedDraftSessionPending() ? "pending" : "settled"}</p>;
    }

    const settleSession = sessionRead();

    const tree = (
      <SessionRetainedDraftProvider>
        <Probe />
      </SessionRetainedDraftProvider>
    );

    const { rerender } = render(tree);

    expect(screen.getByText("pending")).toBeTruthy();

    await settleSession();
    rerender(
      <SessionRetainedDraftProvider>
        <Probe />
      </SessionRetainedDraftProvider>,
    );

    expect(screen.getByText("settled")).toBeTruthy();
  });

  it("is settled outside a session provider", async () => {
    const { RetainedDraftProvider, useRetainedDraftSessionPending } =
      await load();

    function Probe() {
      return <p>{useRetainedDraftSessionPending() ? "pending" : "settled"}</p>;
    }

    render(
      <RetainedDraftProvider owner={null}>
        <Probe />
      </RetainedDraftProvider>,
    );

    expect(screen.getByText("settled")).toBeTruthy();
  });
});
