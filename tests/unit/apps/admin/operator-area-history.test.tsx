// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mfa = { readFactorState: vi.fn(), readPlatformHistory: vi.fn() };

const { OperatorAreaClient } =
  await import("../../../../apps/admin/app/(operator)/operator/operator-area-client");

const { getQueryClient, QueryProvider } =
  await import("../../../../packages/database/providers");

const VERIFIED = "Your session is verified with a second factor.";
const HISTORY_TITLE = "Assistant changes for every organization";
const HISTORY_EMPTY = "No changes have been recorded.";

const HISTORY_REFUSED =
  "The database refused this history. Sign out and sign in again.";

const HISTORY_FAILED = "The history could not be loaded.";

function historyRow(
  id: string,
  action: string,
  createdAt: string,
  changeSummary = `${action} changed`,
) {
  return {
    id,
    createdAt,
    action,
    result: "succeeded",
    identityMode: "admin",
    actorId: "operator:wren",
    policyId: "eve.governance",
    changeSummary,
    decisionSummary: "Allowed",
  };
}

async function showAreaWithHistory() {
  mfa.readFactorState.mockResolvedValue({
    kind: "area",
    factors: [
      { id: "v1", friendlyName: "Phone", createdAt: "2026-11-20T10:00:00Z" },
    ],
  });
  render(<OperatorAreaClient />, { wrapper: QueryProvider });
  await screen.findByText(VERIFIED);
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  for (const fn of Object.values(mfa)) {
    fn.mockReset();
  }

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "GET" && path === "/api/operator/mfa") {
      return Response.json(await mfa.readFactorState());
    }

    if (init?.method === "GET" && path === "/api/operator/history") {
      return Response.json(await mfa.readPlatformHistory());
    }

    if (init?.method === "GET" && path === "/api/operator/tenants?search=") {
      return Response.json({ organizations: [], more: false });
    }

    unexpected = new Error(`Unexpected request: ${path}`);

    throw unexpected;
  });
  mfa.readPlatformHistory.mockResolvedValue({ kind: "rows", rows: [] });
});

let unexpected: Error | undefined;

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("AL-2675 WP2c rest: the history with no organization in the operator area (D-18: moved from operator-area-client.test.tsx, review of #2855 F9)", () => {
  it.each([
    ["enrolment", { kind: "enrol" }],
    ["the challenge", { kind: "challenge", factorIds: ["v1"] }],
    ["the database's refusal", { kind: "refused" }],
    [
      "a failed read",
      { kind: "failed", message: "Something went wrong. Try again." },
    ],
  ])("reads and shows no history on %s", async (_state, state) => {
    mfa.readFactorState.mockResolvedValue(state);
    render(<OperatorAreaClient />, { wrapper: QueryProvider });
    await waitFor(() => expect(mfa.readFactorState).toHaveBeenCalledWith());
    await act(async () => undefined);
    expect(mfa.readPlatformHistory).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: HISTORY_TITLE })).toBeNull();
  });

  it("lists the changes newest first once the session is confirmed", async () => {
    mfa.readPlatformHistory.mockResolvedValue({
      kind: "rows",
      rows: [
        historyRow("h2", "kill_switch.global.set", "2026-11-27T10:00:00Z"),
        historyRow("h1", "model_policy.global.update", "2026-11-26T10:00:00Z"),
      ],
    });
    await showAreaWithHistory();

    const heading = await screen.findByRole("heading", {
      level: 2,
      name: HISTORY_TITLE,
    });

    const list = await screen.findByRole("list", { name: HISTORY_TITLE });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const item = items[0];
    assert.isDefined(item);
    expect(item.textContent).toContain("kill_switch.global.set");
    const item1 = items[0];
    assert.isDefined(item1);
    expect(item1.textContent).toContain("kill_switch.global.set changed");
    const item2 = items[0];
    assert.isDefined(item2);
    expect(item2.textContent).toContain("operator:wren");
    const item3 = items[1];
    assert.isDefined(item3);
    expect(item3.textContent).toContain("model_policy.global.update");
    const item4 = items[0];
    assert.isDefined(item4);
    expect(within(item4).getByText(/2026/).tagName).toBe("TIME");
    expect(heading).toBeTruthy();
    expect(mfa.readPlatformHistory).toHaveBeenCalledOnce();
    expect(screen.queryByText(HISTORY_EMPTY)).toBeNull();
  });

  it("keeps Sign out before the authenticator controls and the history that loads below it", async () => {
    const answer = {
      kind: "rows",
      rows: [
        historyRow("h1", "model_policy.global.update", "2026-11-26T10:00:00Z"),
      ],
    };

    const history = Promise.withResolvers<typeof answer>();
    mfa.readPlatformHistory.mockReturnValue(history.promise);
    await showAreaWithHistory();

    const signOut = screen.getByRole("button", { name: "Sign out" });

    const addAuthenticator = screen.getByRole("button", {
      name: "Add another authenticator",
    });

    const panel = screen.getByRole("region", { name: HISTORY_TITLE });
    expect(signOut.compareDocumentPosition(addAuthenticator)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(signOut.compareDocumentPosition(panel)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    await act(async () => history.resolve(answer));
    await expect(
      screen.findByRole("list", { name: HISTORY_TITLE }),
    ).resolves.toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBe(signOut);
  });

  it("says so when nothing has been recorded with no organization", async () => {
    await showAreaWithHistory();
    await expect(screen.findByText(HISTORY_EMPTY)).resolves.toBeTruthy();
    expect(screen.queryByText(HISTORY_REFUSED)).toBeNull();
  });

  it("UI-112: names the assistant changes that apply to every organization, and states an empty history without a double negative", async () => {
    await showAreaWithHistory();
    const region = await screen.findByRole("region", { name: HISTORY_TITLE });
    const empty = await within(region).findByText(HISTORY_EMPTY);

    expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe(
      HISTORY_TITLE,
    );
    expect(region.textContent).toContain("global kill switch");
    expect(region.textContent).not.toMatch(/with no organization/i);
    expect(empty.textContent).not.toMatch(/\bno\b.*\bno\b/i);
  });

  it("shows a refusal as refused, never as an empty history", async () => {
    mfa.readPlatformHistory.mockResolvedValue({ kind: "refused" });
    await showAreaWithHistory();
    await expect(screen.findByText(HISTORY_REFUSED)).resolves.toBeTruthy();
    expect(screen.queryByText(HISTORY_EMPTY)).toBeNull();
    expect(screen.queryByRole("list", { name: HISTORY_TITLE })).toBeNull();
  });

  it("shows a failed read as failed, never as an empty history, and reads again on request", async () => {
    mfa.readPlatformHistory.mockResolvedValueOnce({ kind: "failed" });
    await showAreaWithHistory();
    await expect(screen.findByText(HISTORY_FAILED)).resolves.toBeTruthy();
    expect(screen.queryByText(HISTORY_EMPTY)).toBeNull();
    mfa.readPlatformHistory.mockResolvedValueOnce({
      kind: "rows",
      rows: [
        historyRow("h1", "kill_switch.global.set", "2026-11-27T10:00:00Z"),
      ],
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Load the history again" }),
    );
    await expect(
      screen.findByRole("list", { name: HISTORY_TITLE }),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(HISTORY_FAILED)).toBeNull();
    expect(mfa.readPlatformHistory).toHaveBeenCalledTimes(2);
  });

  it("shows a busy placeholder, and no empty text, while the history loads", async () => {
    mfa.readPlatformHistory.mockReturnValue(new Promise(() => {}));
    await showAreaWithHistory();
    const region = await screen.findByRole("region", { name: HISTORY_TITLE });
    expect(region.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText(HISTORY_EMPTY)).toBeNull();
    expect(screen.queryByText(HISTORY_REFUSED)).toBeNull();
  });

  it("F5 (review of #2855): shows the whole change summary, never clamped to two lines", async () => {
    const summary = `Switched the assistant off everywhere. ${"Every organization stops answering at once. ".repeat(8)}`;
    mfa.readPlatformHistory.mockResolvedValue({
      kind: "rows",
      rows: [
        historyRow(
          "h1",
          "kill_switch.global.set",
          "2026-11-27T10:00:00Z",
          summary.trim(),
        ),
      ],
    });
    await showAreaWithHistory();
    const text = await screen.findByText(summary.trim());
    let node: HTMLElement | null = text;

    while (node && node.getAttribute("role") !== "listitem") {
      expect(node.className).not.toMatch(/(^|\s)line-clamp-(?!none)/);
      expect(node.className).not.toMatch(/(^|\s)truncate(\s|$)/);
      node = node.parentElement;
    }
  });

  it("F6 (review of #2855): announces the loaded history in a stable polite status region that starts empty, and keeps errors out of it", async () => {
    let answer: (value: unknown) => void = () => undefined;
    mfa.readPlatformHistory.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await showAreaWithHistory();
    const region = await screen.findByRole("region", { name: HISTORY_TITLE });
    const status = within(region).getByRole("status");
    expect(status.textContent).toBe("");
    expect(status.getAttribute("aria-live") ?? "polite").toBe("polite");
    await act(async () =>
      answer({
        kind: "rows",
        rows: [
          historyRow("h2", "kill_switch.global.set", "2026-11-27T10:00:00Z"),
          historyRow(
            "h1",
            "model_policy.global.update",
            "2026-11-26T10:00:00Z",
          ),
        ],
      }),
    );
    expect(within(region).getByRole("status")).toBe(status);
    expect(status.textContent).toBe("History loaded: 2 changes.");

    mfa.readPlatformHistory.mockResolvedValueOnce({ kind: "failed" });
    cleanup();
    await showAreaWithHistory();

    const failedRegion = await screen.findByRole("region", {
      name: HISTORY_TITLE,
    });

    await within(failedRegion).findByText(HISTORY_FAILED);
    expect(within(failedRegion).getByRole("status").textContent).toBe("");

    mfa.readPlatformHistory.mockResolvedValueOnce({ kind: "rows", rows: [] });
    fireEvent.click(
      within(failedRegion).getByRole("button", {
        name: "Load the history again",
      }),
    );
    await within(failedRegion).findByText(HISTORY_EMPTY);
    expect(within(failedRegion).getByRole("status").textContent).toBe(
      "History loaded: no changes.",
    );
  });
});
