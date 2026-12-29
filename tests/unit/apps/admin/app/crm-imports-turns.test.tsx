// @vitest-environment jsdom

import { QueryProvider } from "@asym/database/providers";
import type { ImportBatchState, Status } from "@asym/database/types";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ImportBatchPanel } from "../../../../../apps/admin/app/(app)/crm/imports/import-batch-panel";

const TURNS =
  "Core works through imports in turns, at least every 10 minutes. You can leave this page.";

function status(state: ImportBatchState): Status {
  return {
    batch_id: "11111111-1111-4111-8111-111111111111",
    state,
    phase: state === "paused" ? "apply" : null,
    cursor: 212,
    digest: "a".repeat(64),
    expected: {
      counts: { worker: 0, fund: 1, donor: 151, gift: 243 },
      totals: {},
      created: 395,
      unchanged: 0,
    },
    actual: null,
    rejected: 0,
    errors: [],
    problem: null,
    reverse_until: null,
    discard_at: null,
    discarded: false,
    purge_problem: null,
    source: "old-crm",
    created_at: "2026-12-22T15:00:00Z",
    legal_entities: {},
    reversal: null,
    addresses: null,
  };
}

function open(state: ImportBatchState) {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  render(
    <QueryProvider>
      <ImportBatchPanel status={status(state)} />
    </QueryProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each(["validating", "committing", "reversing"] as const)(
  "says that a %s import waits for its turn, outside the count that is read out",
  (state) => {
    open(state);

    expect(screen.getByText(TURNS)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/^In progress: /);
    expect(screen.getByRole("status").textContent).not.toContain("turns");
  },
);

test.each([
  "uploading",
  "ready",
  "rejected",
  "committed",
  "reversed",
  "stopped",
  "paused",
] as const)("says nothing about turns for a %s import", (state) => {
  open(state);

  expect(screen.queryByText(/turns/)).toBeNull();
});
