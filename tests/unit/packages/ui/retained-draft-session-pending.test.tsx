/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ loading: true }));

vi.mock("@asym/auth/use-auth", () => ({
  useAuth: () =>
    auth.loading
      ? { user: null, profile: null, loading: true }
      : {
          user: { id: "user-one" },
          profile: { id: "profile-one", role: "missionary" },
          loading: false,
        },
}));

async function load() {
  vi.resetModules();

  return await import("../../../../packages/ui/hooks/retained-draft");
}

afterEach(() => {
  cleanup();
  auth.loading = true;
});

describe("the retained-draft session's pending state", () => {
  it("follows the provider's own session read", async () => {
    const { SessionRetainedDraftProvider, useRetainedDraftSessionPending } =
      await load();

    function Probe() {
      return <p>{useRetainedDraftSessionPending() ? "pending" : "settled"}</p>;
    }

    const tree = (
      <SessionRetainedDraftProvider>
        <Probe />
      </SessionRetainedDraftProvider>
    );

    const { rerender } = render(tree);

    expect(screen.getByText("pending")).toBeTruthy();

    auth.loading = false;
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
