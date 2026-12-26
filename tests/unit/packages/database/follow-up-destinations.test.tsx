// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ATTENTION_DESTINATIONS } from "../../../../packages/api/src/admin/mission-control-tasks/read-model";
import { useMissionControlNeedsAttention } from "../../../../packages/database/hooks/mission-control-tasks";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

import type { ReactNode } from "react";

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

function followUp(id: string, destination: string) {
  return {
    id,
    taskId: null,
    issueType: "settings_changed",
    issueLabel: "Settings",
    urgency: "high",
    status: "open",
    summary: "Check the settings",
    contributionId: null,
    donorId: null,
    destination,
    firstSeenAt: "2026-12-01T00:00:00.000Z",
    lastSeenAt: "2026-12-01T00:00:00.000Z",
  };
}

async function destinationsShownFor(destinations: readonly string[]) {
  const items = destinations.map((destination, index) =>
    followUp(`follow-up-${index}`, destination),
  );

  vi.stubGlobal("fetch", async () => Response.json({ groups: [], items }));

  const { result } = renderHook(() => useMissionControlNeedsAttention(), {
    wrapper: Wrapper,
  });

  await waitFor(() => expect(result.current.isPending).toBe(false));

  return result.current.data?.items.map((item) => item.destination);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

test("knows every destination the server sends", async () => {
  await expect(destinationsShownFor(ATTENTION_DESTINATIONS)).resolves.toEqual([
    ...ATTENTION_DESTINATIONS,
  ]);
});

test("still lists every follow-up when one names a destination this page does not know", async () => {
  await expect(
    destinationsShownFor(["monthly_gifts", "a_later_screen"]),
  ).resolves.toEqual(["monthly_gifts", null]);
});
