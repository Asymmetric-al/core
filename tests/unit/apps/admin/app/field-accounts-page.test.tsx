// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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

function show(
  capabilities = ["field_accounts.view"],
  publication?: (request?: RequestInit) => Promise<Response>,
) {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    requests(url);

    if (publication && url === `${URL}/publication`) {
      return await publication(init);
    }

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
    ["multi_entity_not_ready", "More than one legal entity"],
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

describe("AL-1161 missionary view", () => {
  const permissions = [
    "field_accounts.view",
    "field_accounts.manage_publication",
  ];

  const entity = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "First entity",
    version: 0,
    profile: null,
    effectiveAt: null,
  };

  const initial = { outcome: "found", legalEntities: [entity] };

  it("says in words that it is still reading what missionaries can see", async () => {
    const reading = Promise.withResolvers<Response>();
    const view = show(permissions, () => reading.promise);

    const section = await view.findByRole("region", {
      name: "What missionaries can see",
    });

    expect(section.querySelector('[role="status"]')?.textContent).toBe(
      "Loading what missionaries can see",
    );
    expect(section.querySelector('[aria-busy="true"]')).toBeTruthy();
    reading.resolve(Response.json(initial));
    await view.findByRole("button", { name: "Choose missionary view" });
    expect(textOf(view)).not.toContain("Loading what missionaries can see");
  });

  it("previews without a default or a write and reuses the exact command after a lost answer", async () => {
    const writes: string[] = [];

    const view = show(permissions, (request) => {
      if (request?.method !== "POST") {
        return says(initial);
      }

      writes.push(z.string().parse(request.body));

      return writes.length === 1
        ? says({}, 503)
        : says({ outcome: "exact_replay", version: 1, superseded: true });
    });

    fireEvent.click(
      await view.findByRole("button", { name: "Choose missionary view" }),
    );
    const choice = view.getByRole("button", { name: "Activity only" });
    expect(choice.getAttribute("aria-pressed")).toBe("false");
    expect(view.queryByRole("button", { name: "Save view" })).toBeNull();
    fireEvent.click(choice);
    expect(view.getByText(/recent gifts and reversals only/iu)).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.click(view.getByRole("button", { name: "Save view" }));
    await view.findByText(/may have been saved/iu);
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByText(/a newer choice/iu);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toBe(writes[1]);
    const id: unknown = expect.stringMatching(/^[a-f0-9-]{36}$/u);

    expect(JSON.parse(writes[0] ?? "")).toEqual({
      legalEntityId: entity.id,
      profile: "activity_only",
      expectedVersion: 0,
      commandId: id,
    });
  });

  it("keeps a reviewed choice for identity confirmation and drops it on a real denial", async () => {
    const writes: string[] = [];

    const view = show(permissions, (request) => {
      if (request?.method !== "POST") {
        return says(initial);
      }

      writes.push(z.string().parse(request.body));

      return writes.length === 1
        ? says(
            {
              code: "FRESH_PROOF_REQUIRED",
              error: "Confirm your identity to continue.",
            },
            403,
          )
        : says({ error: "Access denied." }, 403);
    });

    fireEvent.click(
      await view.findByRole("button", { name: "Choose missionary view" }),
    );
    fireEvent.click(view.getByRole("button", { name: "Balance and activity" }));
    fireEvent.click(view.getByRole("button", { name: "Save view" }));
    await view.findByText("Confirm your identity to continue.");
    expect(
      view
        .getByRole("button", { name: "Balance and activity" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(view.getByRole("button", { name: "Save view" }));
    await view.findByText(/You can no longer change this view/u);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toBe(writes[1]);
    expect(view.queryByText("First entity")).toBeNull();
    expect(view.queryByText("Save view")).toBeNull();
  });

  it("requires another review after a stale choice and clears the form when rights are lost", async () => {
    let status = 200;

    const view = show(permissions, (request) =>
      request?.method === "POST"
        ? says({ error: "The view changed." }, 409)
        : says(initial, status),
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Choose missionary view" }),
    );
    fireEvent.click(view.getByRole("button", { name: "Balance and activity" }));
    fireEvent.click(view.getByRole("button", { name: "Save view" }));
    await view.findByText(/The view changed/u);
    expect(view.queryByRole("button", { name: "Save view" })).toBeNull();
    status = 403;
    fireEvent.click(view.getByRole("button", { name: "Review current view" }));
    await waitFor(() => expect(view.queryByText("First entity")).toBeNull());
    expect(view.queryByText("Balance and activity")).toBeNull();
  });

  it("turns the view off as a new choice, and says what goes and what stays", async () => {
    const writes: string[] = [];

    const on = {
      ...entity,
      version: 3,
      profile: "balance_and_activity",
      effectiveAt: "2026-12-20T10:00:00Z",
    };

    const off = {
      ...entity,
      version: 4,
      profile: "hidden",
      effectiveAt: "2026-12-30T10:00:00Z",
    };

    const view = show(permissions, (request) => {
      if (request?.method !== "POST") {
        return says({
          outcome: "found",
          legalEntities: [writes.length > 0 ? off : on],
        });
      }

      writes.push(z.string().parse(request.body));

      return says({ outcome: "applied", version: 4, superseded: false });
    });

    fireEvent.click(
      await view.findByRole("button", { name: "Change missionary view" }),
    );

    const choices = view.getByRole("group", {
      name: "What should missionaries see?",
    });

    expect(
      [...choices.querySelectorAll("button")].map((button) => [
        button.textContent,
        button.getAttribute("aria-pressed"),
      ]),
    ).toEqual([
      ["Activity only", "false"],
      ["Balance and activity", "false"],
      ["Nothing", "false"],
    ]);

    fireEvent.click(view.getByRole("button", { name: "Nothing" }));
    expect(
      view.getByText(
        /No menu link, page, activity or balance, even for people with access\./u,
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        /^This choice applies from the next visit\. It doesn’t change accounts, amounts or access\. You can show a view again later\.$/u,
      ),
    ).toBeTruthy();
    expect(textOf(view)).not.toMatch(/earlier activity|started account/u);
    expect(writes).toEqual([]);

    fireEvent.click(view.getByRole("button", { name: "Save view" }));
    await view.findByText("Missionary view saved.");
    await view.findByText(/^Nothing · Since/u);

    expect(writes.map((body) => JSON.parse(body) as unknown)).toMatchObject([
      { legalEntityId: entity.id, profile: "hidden", expectedVersion: 3 },
    ]);
  });

  it("says that missionaries see nothing before the first choice, and what a view shows before a start", async () => {
    const view = show(permissions, () => says(initial));

    await expect(
      view.findByText("No view chosen. Missionaries see nothing."),
    ).resolves.toBeTruthy();

    fireEvent.click(
      view.getByRole("button", { name: "Choose missionary view" }),
    );

    for (const name of ["Activity only", "Balance and activity"]) {
      fireEvent.click(view.getByRole("button", { name }));
      expect(
        view.getByText(
          /Only people with access can see a started account\. Before it starts, they only see that it hasn’t started yet\./u,
        ),
      ).toBeTruthy();
    }
  });
});
