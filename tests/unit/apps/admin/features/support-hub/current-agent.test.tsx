// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCurrentSupportAgentId } from "../../../../../../apps/admin/features/support-hub/lib/current-agent";
import { useSupportAgents } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-agents";
import { supportQueries } from "./support-fixture";

afterEach(cleanup);

const agent = (id: string, email: string, userId?: string | null) => ({
  id,
  name: id,
  email,
  avatarUrl: null,
  title: null,
  userId,
});

async function showAgent(
  agents: ReturnType<typeof agent>[],
  session?: () => Promise<Response>,
) {
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async () => Response.json({ agents }));

  if (session) {
    const support = globalThis.fetch;
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
      path === "/api/auth/session" ? session() : support(path, init),
    );
  }

  const { result } = renderHook(
    () => ({ loaded: useSupportAgents(), id: useCurrentSupportAgentId() }),
    { wrapper: staffWrapper },
  );

  await waitFor(() => expect(result.current.loaded.isReady).toBe(true));

  return result;
}

async function currentAgent(agents: ReturnType<typeof agent>[]) {
  const result = await showAgent(agents);

  return result.current.id;
}

describe("the signed-in person's support agent (AL-2671, FR-37)", () => {
  it("is the agent linked to the login, though the agent row still holds the address from before a change", async () => {
    await expect(
      currentAgent([
        agent("agent-other", "other@example.test", "other-user"),
        agent("agent-self", "staff.before@example.test", "staff-user"),
      ]),
    ).resolves.toBe("agent-self");
  });

  it("is the linked agent even when another agent row holds the login's address", async () => {
    await expect(
      currentAgent([
        agent("agent-address", "staff@example.test"),
        agent("agent-self", "staff.before@example.test", "staff-user"),
      ]),
    ).resolves.toBe("agent-self");
  });

  it("is never an agent linked to someone else, whatever address its row holds", async () => {
    await expect(
      currentAgent([agent("agent-other", "staff@example.test", "other-user")]),
    ).resolves.toBeNull();
  });

  it("is matched by address when no agent is linked, and by nothing when no address matches", async () => {
    await expect(
      currentAgent([agent("agent-address", "Staff@Example.test", null)]),
    ).resolves.toBe("agent-address");
    await expect(
      currentAgent([agent("agent-other", "other@example.test")]),
    ).resolves.toBeNull();
  });

  it.each([
    ["is a 503", async () => new Response(null, { status: 503 })],
    [
      "is lost with the connection",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("stays theirs when a late session answer %s (FR-172)", async (_, give) => {
    const late = Promise.withResolvers<typeof give>();

    const result = await showAgent(
      [agent("agent-self", "staff@example.test", "staff-user")],
      async () => {
        const answer = await late.promise;

        return await answer();
      },
    );

    expect(result.current.id).toBe("agent-self");

    await act(async () => {
      late.resolve(give);
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(result.current.id).toBe("agent-self");
  });
});
