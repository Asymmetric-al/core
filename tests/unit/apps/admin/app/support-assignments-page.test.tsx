// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const DOORWAY = "/api/admin/field-accounts";
const LIST = `${DOORWAY}/support-assignments`;
const NOT_STARTED = "Field Accounts haven’t started yet";
const NO_ACTIVITY = "No activity is recorded here yet.";
const VIEW = ["field_accounts.view", "field_accounts.view_assignments"];
const MANAGE = [...VIEW, "field_accounts.manage_assignments"];

const PROHIBITED =
  /\b(available|withdraw\w*|wallet|paid|payable|ready|synced|exported|reconciled|guaranteed|your money|phase|balance|zero|0\.00)\b|\$|field_accounts|not_started/iu;

const QUIET = {
  id: "e1111111-1111-4111-8111-111111111111",
  name: "Quiet Org Inc.",
  currency: "usd",
  confirmedCurrency: null,
};

const CONFIRMED = {
  version: 1,
  currency: "usd",
  confirmedAt: "2026-12-01T09:00:00Z",
};

const NORTH = {
  id: "e2222222-2222-4222-8222-222222222222",
  name: "Quiet Org Canada",
  currency: "cad",
  confirmedCurrency: { ...CONFIRMED, currency: "cad" },
};

const assignment = (id: string, label: string, entity = QUIET) => ({
  supportAssignmentId: id,
  label,
  legalEntity: { id: entity.id, name: entity.name },
  fieldAccounts: [{ fieldAccountId: `${id}-account`, currency: "usd" }],
  createdAt: "2026-12-20T08:30:00Z",
});

const listed = (
  supportAssignments: ReturnType<typeof assignment>[] = [],
  more: { legalEntities?: object[]; hasMore?: boolean } = {},
) => ({
  legalEntities: [QUIET],
  hasMore: false,
  observedAt: "2026-12-23T10:05:00Z",
  ...more,
  supportAssignments,
});

const found = {
  state: "found",
  doorway: {
    status: "not_started",
    legalEntity: { id: QUIET.id, name: QUIET.name },
    observedAt: "2026-12-23T10:05:00Z",
  },
};

const created = {
  outcome: "applied",
  legalEntityId: QUIET.id,
  supportAssignmentId: "a1",
  fieldAccountId: "a1-account",
  currency: "usd",
  currencyVersion: 1,
  createdAt: "2026-12-23T10:06:00Z",
};

const says = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

const sentSchema = z.object({
  legalEntityId: z.string(),
  label: z.string(),
  currency: z.string(),
  currencyVersion: z.number(),
  confirmCurrency: z.boolean(),
  commandId: z.string(),
});

let doorway: () => Promise<Response>;
let list: (before: string | null) => Promise<Response>;
let create: () => Promise<Response>;
let sent: z.infer<typeof sentSchema>[];
let asked: string[];
let client: QueryClient;

beforeEach(() => {
  doorway = () => says(found);
  list = () => says(listed());
  create = () => says(created);
  sent = [];
  asked = [];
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

function show(capabilities = MANAGE) {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    asked.push(url);

    if (init?.method === "POST") {
      sent.push(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await create();
    }

    return url.startsWith(LIST)
      ? await list(new URL(url, "http://local.test").searchParams.get("before"))
      : await doorway();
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

type View = ReturnType<typeof show>;

const textOf = (view: View) => view.container.textContent ?? "";

const press = (view: View, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

async function openForm(view: View) {
  fireEvent.click(
    await view.findByRole("button", { name: "Create support assignment" }),
  );

  return await view.findByRole("form", { name: "New support assignment" });
}

async function problemSummary(view: View) {
  const title = await view.findByText("It wasn’t created");

  return z.instanceof(HTMLElement).parse(title.closest("[data-slot=alert]"));
}

const nameIt = (view: View, label: string) =>
  fireEvent.change(view.getByRole("textbox", { name: "Name" }), {
    target: { value: label },
  });

const confirmUsd = (view: View) =>
  fireEvent.click(
    view.getByRole("checkbox", {
      name: "Use USD for the Field Accounts of Quiet Org Inc.",
    }),
  );

describe("AL-1136: the list of Support Assignments", () => {
  it("shows each one with its entity, currency and time, under the words that nothing has started", async () => {
    list = () => says(listed([assignment("a1", "East field")]));
    const view = show(VIEW);

    const items = within(
      await view.findByRole("list", { name: "Support Assignments" }),
    ).getAllByRole("listitem");

    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("East field");
    expect(items[0]?.textContent).toContain("Quiet Org Inc.");
    expect(items[0]?.textContent).toContain("Field account in USD");
    expect(items[0]?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-12-20T08:30:00Z",
    );
    expect(view.getByText(NOT_STARTED)).toBeTruthy();
    expect(view.getByText(NO_ACTIVITY)).toBeTruthy();
    expect(textOf(view)).not.toMatch(PROHIBITED);
    expect(textOf(view)).not.toContain("nothing for your team to do");
  });

  it("says when there is none yet, and offers a viewer nothing to create", async () => {
    const view = show(VIEW);
    await expect(
      view.findByText("No support assignments yet"),
    ).resolves.toBeTruthy();
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Refresh"]);
    expect(textOf(view)).not.toMatch(PROHIBITED);
  });

  it("shows the list for an organization with more than one legal entity", async () => {
    doorway = () =>
      says({ state: "blocked", reason: "multi_entity_not_ready" });
    list = () =>
      says(
        listed([assignment("a1", "East field")], {
          legalEntities: [QUIET, NORTH],
        }),
      );
    const view = show();
    await expect(view.findByText("East field")).resolves.toBeTruthy();
    expect(view.getByText(NOT_STARTED)).toBeTruthy();
    expect(textOf(view)).not.toContain("can’t show them one by one");
  });

  it("offers nothing to create without a legal entity", async () => {
    doorway = () => says({ state: "blocked", reason: "legal_entity_missing" });
    list = () => says(listed([], { legalEntities: [] }));
    const view = show();
    await expect(view.findByText("No legal entity yet")).resolves.toBeTruthy();
    await waitFor(() => expect(asked).toContain(LIST));
    expect(
      view.queryByRole("button", { name: "Create support assignment" }),
    ).toBeNull();
    expect(view.queryByText("No support assignments yet")).toBeNull();
  });

  it("asks for no list, and gives no hint of one, with the start status right alone", async () => {
    const view = show(["field_accounts.view"]);
    await view.findByText(NOT_STARTED);
    expect(asked).toEqual([DOORWAY]);
    expect(textOf(view)).not.toMatch(/support assignment/iu);
  });

  it.each([403, 404])(
    "takes the list away, and what it read before, once the server answers %s",
    async (status) => {
      list = () => says(listed([assignment("a1", "East field")]));
      const view = show();
      await view.findByText("East field");
      list = () => says({ error: "x" }, status);
      press(view, "Refresh");
      await waitFor(() => expect(view.queryByText("East field")).toBeNull());
      expect(textOf(view)).not.toMatch(/support assignment/iu);
      expect(view.getByText(NOT_STARTED)).toBeTruthy();
    },
  );

  it("never says there is none when the list can’t be read, and can try again", async () => {
    list = () => says({ error: "x" }, 503);
    const view = show();
    await expect(
      view.findByText("The list couldn’t load"),
    ).resolves.toBeTruthy();
    expect(view.queryByText("No support assignments yet")).toBeNull();
    expect(
      view.queryByRole("button", { name: "Create support assignment" }),
    ).toBeNull();
    list = () => says(listed([assignment("a1", "East field")]));
    press(view, "Refresh");
    await expect(view.findByText("East field")).resolves.toBeTruthy();
  });

  it("keeps the last list and says it may be old when a refresh fails", async () => {
    list = () => says(listed([assignment("a1", "East field")]));
    const view = show();
    await view.findByText("East field");
    list = () => says({ error: "x" }, 503);
    press(view, "Refresh");
    await expect(
      view.findByText("Couldn’t refresh the list"),
    ).resolves.toBeTruthy();
    expect(view.getByText("East field")).toBeTruthy();
  });

  it("shows more on request, then puts the focus on the first new one", async () => {
    list = (before) =>
      before === "a1"
        ? says(listed([assignment("a2", "West field")]))
        : says(listed([assignment("a1", "East field")], { hasMore: true }));
    const view = show();
    await view.findByText("East field");
    press(view, "Show more");
    await expect(view.findByText("West field")).resolves.toBeTruthy();
    expect(view.getByText("East field")).toBeTruthy();
    expect(asked).toContain(`${LIST}?before=a1`);
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("West field"),
    );
  });

  it("says when more couldn’t load, and keeps the way to ask again", async () => {
    list = (before) =>
      before
        ? says({ error: "x" }, 503)
        : says(listed([assignment("a1", "East field")], { hasMore: true }));
    const view = show();
    await view.findByText("East field");
    press(view, "Show more");
    await expect(view.findByText("More couldn’t load")).resolves.toBeTruthy();
    expect(view.getByText("East field")).toBeTruthy();
    expect(view.getByRole("button", { name: "Show more" })).toBeTruthy();
  });
});

describe("AL-1136: creating a Support Assignment", () => {
  it("confirms the currency and creates in one request, then shows it and moves the focus to the list", async () => {
    const view = show();
    await openForm(view);
    expect(
      view.getByText(
        "Shown to finance staff and administrators only. You can’t rename it later.",
      ),
    ).toBeTruthy();
    expect(textOf(view)).not.toMatch(PROHIBITED);
    nameIt(view, "  East field ");
    confirmUsd(view);
    list = () =>
      says(
        listed([assignment("a1", "East field")], {
          legalEntities: [{ ...QUIET, confirmedCurrency: CONFIRMED }],
        }),
      );
    press(view, "Create");
    await expect(view.findByText("East field")).resolves.toBeTruthy();
    await expect(
      view.findByText("Support assignment created with its field account."),
    ).resolves.toBeTruthy();
    const anyCommand: unknown = expect.any(String);

    expect(sent).toEqual([
      {
        legalEntityId: QUIET.id,
        label: "East field",
        currency: "usd",
        currencyVersion: 0,
        confirmCurrency: true,
        commandId: anyCommand,
      },
    ]);
    expect(view.queryByRole("form")).toBeNull();
    expect(document.activeElement).toBe(
      view.getByRole("heading", { level: 2, name: "Support Assignments" }),
    );
    expect(document.title).not.toContain("East field");
  });

  it("asks for no confirmation once the currency is confirmed", async () => {
    list = () =>
      says(
        listed([], {
          legalEntities: [{ ...QUIET, confirmedCurrency: CONFIRMED }],
        }),
      );
    const view = show();
    const form = await openForm(view);
    expect(view.queryByRole("checkbox")).toBeNull();
    expect(form.textContent).toContain("Its field account will use USD");
    nameIt(view, "East field");
    press(view, "Create");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      currencyVersion: 1,
      confirmCurrency: false,
    });
  });

  it("lists what is missing, focuses the list and sends nothing", async () => {
    const view = show();
    await openForm(view);
    press(view, "Create");
    const summary = await problemSummary(view);
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(
      within(summary)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Enter a name.", "Tick the box to confirm the currency."]);
    fireEvent.click(
      within(summary).getByRole("link", { name: "Enter a name." }),
    );
    expect(document.activeElement).toBe(
      view.getByRole("textbox", { name: "Name" }),
    );
    expect(sent).toEqual([]);
  });

  it("counts the letters of a name as a person does", async () => {
    const view = show();
    await openForm(view);
    confirmUsd(view);
    nameIt(view, "🌍".repeat(121));
    press(view, "Create");
    expect(
      within(await problemSummary(view)).getByRole("link").textContent,
    ).toBe("Keep the name to 120 characters or fewer.");
    nameIt(view, "🌍".repeat(120));
    press(view, "Create");
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it("chooses no legal entity for a person who may act in more than one", async () => {
    list = () => says(listed([], { legalEntities: [QUIET, NORTH] }));
    const view = show();
    await openForm(view);
    expect(
      view.getByRole("combobox", { name: "Legal entity" }).textContent,
    ).toContain("Choose a legal entity");
    expect(view.queryByRole("checkbox")).toBeNull();
    nameIt(view, "East field");
    press(view, "Create");
    expect(
      within(await problemSummary(view))
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Choose a legal entity."]);
    expect(sent).toEqual([]);
  });

  it("keeps what was typed when the server refuses, says why and uses a new command id after", async () => {
    const view = show();
    await openForm(view);
    nameIt(view, "East field");
    confirmUsd(view);

    const reason =
      "This legal entity already has a support assignment with this name.";

    create = () => says({ code: "label_taken", error: reason }, 409);
    press(view, "Create");
    await expect(view.findByText(reason)).resolves.toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(view.getByRole("alert")),
    );
    expect(view.getByRole("textbox", { name: "Name" })).toHaveProperty(
      "value",
      "East field",
    );
    create = () => says(created);
    press(view, "Create");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
  });

  it("asks to confirm again after another person confirmed a currency first", async () => {
    const view = show();
    await openForm(view);
    nameIt(view, "East field");
    confirmUsd(view);
    create = () => says({ code: "stale", error: "The currency changed." }, 409);
    list = () =>
      says(
        listed([], {
          legalEntities: [{ ...QUIET, confirmedCurrency: CONFIRMED }],
        }),
      );
    press(view, "Create");
    await expect(
      view.findByText("The currency changed."),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(view.queryByRole("checkbox")).toBeNull());
    create = () => says(created);
    press(view, "Create");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({
      currencyVersion: 1,
      confirmCurrency: false,
    });
  });

  it("repeats the very same command after an unknown outcome", async () => {
    const view = show();
    await openForm(view);
    nameIt(view, "East field");
    confirmUsd(view);
    create = () => Promise.reject(new TypeError("offline"));
    list = () =>
      says(
        listed([], {
          legalEntities: [{ ...QUIET, confirmedCurrency: CONFIRMED }],
        }),
      );
    press(view, "Create");
    await expect(
      view.findByText("It may have been created"),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(view.queryByRole("checkbox")).toBeNull());
    create = () => says({ ...created, outcome: "exact_replay" });
    press(view, "Create");
    await waitFor(() => expect(view.queryByRole("form")).toBeNull());
    expect(sent[1]).toEqual(sent[0]);
  });

  it("sends one request when Create is pressed twice", async () => {
    let finish = () => {};

    const view = show();
    await openForm(view);
    nameIt(view, "East field");
    confirmUsd(view);
    create = () =>
      new Promise((resolve) => {
        finish = () => resolve(Response.json(created));
      });
    const button = view.getByRole("button", { name: "Create" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(sent).toHaveLength(1));
    finish();
    await waitFor(() => expect(view.queryByRole("form")).toBeNull());
    expect(sent).toHaveLength(1);
  });

  it("creates nothing on Cancel and gives the focus back", async () => {
    const view = show();
    await openForm(view);
    nameIt(view, "East field");
    press(view, "Cancel");
    expect(view.queryByRole("form")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("button", { name: "Create support assignment" }),
      ),
    );
    expect(sent).toEqual([]);
  });
});
