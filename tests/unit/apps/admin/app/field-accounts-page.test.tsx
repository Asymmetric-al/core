// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const URL = "/api/admin/field-accounts";

const NOT_STARTED = "Field Accounts haven’t started yet";

const PROHIBITED =
  /\b(available|withdraw\w*|wallet|paid|synced|exported|reconciled|done|guaranteed|your money|phase|balance|zero|0\.00)\b|\$|field_accounts|not_started/iu;

const found = (observedAt = "2026-12-23T10:05:00Z") => ({
  state: "found",
  doorway: {
    status: "not_started",
    legalEntity: { id: "entity", name: "Quiet Org Inc." },
    observedAt,
  },
});

const says = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

let answer: () => Promise<Response>;
let client: QueryClient;
const requests = vi.fn<(url: string) => void>();

beforeEach(() => {
  answer = () => says(found());
  requests.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show(capabilities = ["field_accounts.view"]) {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    requests(url);

    return await answer();
  });

  const initialState = createMCBootstrapState({
    userId: user.id,
    tenantId: "11111111-1111-4111-8111-111111111111",
    email: user.email,
    role: "finance",
    capabilities,
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider initialState={initialState}>
        <FieldAccountsPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

const textOf = (view: ReturnType<typeof show>) =>
  view.container.textContent ?? "";

describe("AL-1134: the Field Accounts page", () => {
  it("says that nothing has started, for which entity, and that the team has nothing to do", async () => {
    const view = show();
    expect(
      view.getByRole("heading", { level: 1, name: "Field Accounts" }),
    ).toBeTruthy();
    await expect(
      view.findByRole("heading", { level: 2, name: NOT_STARTED }),
    ).resolves.toBeTruthy();
    expect(view.getByText("Quiet Org Inc.")).toBeTruthy();
    expect(view.getByText(/nothing for your team to do/u)).toBeTruthy();
    expect(
      view.getByRole("link", { name: "Contributions" }).getAttribute("href"),
    ).toMatch(/\/contributions$/u);
    expect(requests.mock.calls).toEqual([[URL]]);
  });

  it("explains what a field account is and is not", async () => {
    const view = show();

    const about = await view.findByRole("region", {
      name: "What a field account is",
    });

    expect(about.textContent).toContain("your organization’s own record");
    expect(about.textContent).toContain("isn’t a bank account");
    expect(about.textContent).toContain("isn’t a worker’s own money");
  });

  it("offers nothing to start, choose or fill in", async () => {
    const view = show();
    await view.findByText(NOT_STARTED);
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Refresh"]);
    expect(view.queryByRole("combobox")).toBeNull();
    expect(view.queryByRole("switch")).toBeNull();
    expect(view.queryByRole("table")).toBeNull();
  });

  it("says in words that it is loading", async () => {
    let finish = () => {};

    answer = () =>
      new Promise((resolve) => {
        finish = () => resolve(Response.json(found()));
      });
    const view = show();
    expect(view.getByRole("status").textContent).toBe("Loading Field Accounts");
    expect(view.queryByText(NOT_STARTED)).toBeNull();
    await waitFor(() => expect(requests).toHaveBeenCalledWith(URL));
    finish();
    await expect(view.findByText(NOT_STARTED)).resolves.toBeTruthy();
  });

  it("asks nothing of the server for a person without the right", () => {
    const view = show(["accounting.view", "contributions.view_detail"]);
    expect(view.getByText("No access to Field Accounts")).toBeTruthy();
    expect(view.queryByText(NOT_STARTED)).toBeNull();
    expect(requests).not.toHaveBeenCalled();
  });

  it.each([403, 404])(
    "shows no access, and nothing it read before, once the server answers %s",
    async (status) => {
      const view = show();
      await view.findByText("Quiet Org Inc.");
      answer = () => says({ error: "x" }, status);
      fireEvent.click(view.getByRole("button", { name: "Refresh" }));
      await expect(
        view.findByText("No access to Field Accounts"),
      ).resolves.toBeTruthy();
      expect(view.queryByText("Quiet Org Inc.")).toBeNull();
    },
  );

  it.each([
    ["legal_entity_missing", "No legal entity yet"],
    ["multi_entity_not_ready", "One legal entity only for now"],
  ])("explains %s in ordinary words", async (reason, title) => {
    answer = () => says({ state: "blocked", reason });
    const view = show();
    await expect(view.findByText(title)).resolves.toBeTruthy();
    expect(view.queryByText(NOT_STARTED)).toBeNull();
    expect(textOf(view)).not.toMatch(PROHIBITED);
    expect(textOf(view)).not.toContain(reason);
  });

  it.each([
    ["the server fails", () => says({ error: "x" }, 503)],
    ["the answer has another shape", () => says({ state: "started" })],
    ["the network is gone", () => Promise.reject(new TypeError("offline"))],
  ])("never says not started when %s, and can try again", async (_, broken) => {
    answer = broken;
    const view = show();
    await expect(
      view.findByText("Field Accounts couldn’t load"),
    ).resolves.toBeTruthy();
    expect(view.queryByText(NOT_STARTED)).toBeNull();
    expect(textOf(view)).not.toMatch(PROHIBITED);
    answer = () => says(found());
    const refresh = view.getByRole("button", { name: "Refresh" });
    refresh.focus();
    fireEvent.click(refresh);
    await expect(view.findByText(NOT_STARTED)).resolves.toBeTruthy();
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Refresh" }),
    );
  });

  it("keeps the last reading, says it may be old and keeps the focus when a refresh fails", async () => {
    const view = show();
    const checked = await view.findByText(/^Checked/u);
    expect(checked.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-12-23T10:05:00Z",
    );
    answer = () => says({ error: "x" }, 503);
    const refresh = view.getByRole("button", { name: "Refresh" });
    refresh.focus();
    fireEvent.click(refresh);
    await expect(view.findByText("Couldn’t refresh")).resolves.toBeTruthy();
    expect(view.getByText(NOT_STARTED)).toBeTruthy();
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Refresh" }),
    );

    answer = () => says(found("2026-12-23T11:00:00Z"));
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(view.queryByText("Couldn’t refresh")).toBeNull(),
    );
    expect(
      view
        .getByText(/^Checked/u)
        .querySelector("time")
        ?.getAttribute("datetime"),
    ).toBe("2026-12-23T11:00:00Z");
  });

  it("uses no prohibited word, amount or internal name", async () => {
    const view = show();
    await view.findByText(NOT_STARTED);
    expect(textOf(view)).not.toMatch(PROHIBITED);
  });
});
