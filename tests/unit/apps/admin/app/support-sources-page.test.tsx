// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { BoundFunctions, queries } from "@testing-library/react";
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
const ASSIGNMENTS = `${DOORWAY}/support-assignments`;
const SOURCES = `${DOORWAY}/support-sources`;
const VIEW = ["field_accounts.view", "field_accounts.view_assignments"];
const MANAGE = [...VIEW, "field_accounts.manage_assignments"];

const PROHIBITED =
  /\b(available|withdraw\w*|wallet|paid|payable|ready|synced|exported|reconciled|guaranteed|your money|phase|balance|zero|total|amount|donations?|0\.00)\b|\$|field_accounts|not_started/iu;

const QUIET = {
  id: "e1111111-1111-4111-8111-111111111111",
  name: "Quiet Org Inc.",
  currency: "usd",
  confirmedCurrency: null,
};

const NORTH = {
  ...QUIET,
  id: "e2222222-2222-4222-8222-222222222222",
  name: "Quiet Org Canada",
};

const EAST = "a1111111-1111-4111-8111-111111111111";
const WEST = "a2222222-2222-4222-8222-222222222222";
const OBSERVED = "2026-12-23T10:05:00Z";

const assignment = (id: string, label: string) => ({
  supportAssignmentId: id,
  label,
  legalEntity: { id: QUIET.id, name: QUIET.name },
  fieldAccounts: [{ fieldAccountId: `${id}-account`, currency: "usd" }],
  createdAt: "2026-12-20T08:30:00Z",
});

const at = (id: string, label: string) => ({ supportAssignmentId: id, label });

const fund = (id: string, name: string, changes = {}) => ({
  id,
  name,
  isOpen: true,
  version: 0,
  countsFor: null,
  ...changes,
});

const source = (
  kind: "missionary" | "fund",
  id: string,
  name: string,
  changes = {},
) => ({
  ...fund(id, name),
  kind,
  forMissionary: false,
  funds: [],
  ...changes,
});

const page = (sources: object[] = [], hasMore = false) => ({
  sources,
  hasMore,
  observedAt: OBSERVED,
});

const ANA = source("missionary", "m1", "Ana Field");
const WATER = source("fund", "f1", "Water project");

const saved = {
  outcome: "applied",
  legalEntityId: QUIET.id,
  supportAssignmentId: EAST,
  changed: 1,
};

const says = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

const sentSchema = z.strictObject({
  legalEntityId: z.string(),
  supportAssignmentId: z.string().nullable(),
  sources: z.array(
    z.strictObject({ kind: z.string(), id: z.string(), version: z.number() }),
  ),
  commandId: z.string(),
});

type Scope = BoundFunctions<typeof queries>;

type Asked = Record<string, string>;

let entities: object[];
let sources: (asked: Asked) => Promise<Response>;
let save: () => Promise<Response>;
let sent: z.infer<typeof sentSchema>[];
let asked: Asked[];
let client: QueryClient;

beforeEach(() => {
  entities = [QUIET];
  sources = ({ list }) => says(page(list === "assignment" ? [] : [ANA, WATER]));
  save = () => says(saved);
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

    if (init?.method === "POST" && url === SOURCES) {
      sent.push(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await save();
    }

    if (url.startsWith(SOURCES)) {
      const query = Object.fromEntries(
        new URL(url, "http://local.test").searchParams,
      );

      asked.push(query);

      return await sources(query);
    }

    return await says(
      url.startsWith(ASSIGNMENTS)
        ? {
            supportAssignments: [
              assignment(EAST, "East field"),
              assignment(WEST, "West field"),
            ],
            legalEntities: entities,
            hasMore: false,
            observedAt: OBSERVED,
          }
        : {
            state: "found",
            doorway: {
              status: "not_started",
              legalEntity: { id: QUIET.id, name: QUIET.name },
              observedAt: OBSERVED,
            },
          },
    );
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

const press = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

async function openPanel(view: View) {
  fireEvent.click(
    await view.findByRole("button", {
      name: "Gifts that count here for East field",
    }),
  );

  return within(
    await view.findByRole("group", { name: "Gifts that count for East field" }),
  );
}

async function openPicker(view: View) {
  const panel = await openPanel(view);
  fireEvent.click(
    await panel.findByRole("button", { name: "Add missionaries and funds" }),
  );

  const form = within(
    await view.findByRole("form", { name: "Add to East field" }),
  );

  await form.findAllByRole("checkbox");

  return form;
}

const tick = (form: Scope, name: string | RegExp) =>
  fireEvent.click(form.getByRole("checkbox", { name }));

const isTicked = (form: Scope, name: string | RegExp) =>
  form.getByRole("checkbox", { name }).getAttribute("aria-checked");

const counted = (
  item: ReturnType<typeof fund>,
  id = EAST,
  label = "East field",
  version = 1,
) => ({
  ...item,
  version,
  countsFor: at(id, label),
});

describe("AL-1144: what counts for a support assignment", () => {
  it("asks nothing for one until it is opened, then lists what counts there", async () => {
    sources = ({ list }) =>
      says(
        page(
          list === "assignment"
            ? [
                counted(ANA),
                counted({ ...WATER, isOpen: false }),
                counted(
                  source("fund", "f2", "Ana's travel", { forMissionary: true }),
                ),
              ]
            : [],
        ),
      );
    const view = show(VIEW);
    await view.findByText("East field");
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual({ legalEntityId: QUIET.id, list: "uncounted" });
    const panel = await openPanel(view);

    const items = await panel.findAllByRole("listitem");

    expect(items.map((item) => item.textContent)).toEqual([
      "Ana FieldMissionary",
      "Water projectFund, closed",
      "Ana's travelFund of a missionary",
    ]);
    expect(asked[1]).toEqual({
      legalEntityId: QUIET.id,
      list: "assignment",
      supportAssignmentId: EAST,
    });
    expect(panel.queryByRole("button")).toBeNull();
    expect(textOf(view)).not.toMatch(PROHIBITED);
  });

  it("says when nothing counts there yet", async () => {
    const view = show();
    const panel = await openPanel(view);
    await expect(
      panel.findByText("No missionary or fund counts here yet."),
    ).resolves.toBeTruthy();
  });

  it("tells two funds of one protected missionary apart", async () => {
    const hidden = (id: string) =>
      source("fund", id, "Friend in the north", { forMissionary: true });

    sources = () => says(page([hidden("11111111-1"), hidden("22222222-2")]));
    const view = show(VIEW);
    await expect(
      view.findByText("Friend in the north (11111111)"),
    ).resolves.toBeTruthy();
    expect(view.getByText("Friend in the north (22222222)")).toBeTruthy();
  });

  it("adds several in one save, says what will happen, and shows them", async () => {
    const view = show();
    const form = await openPicker(view);
    tick(form, "Ana Field");
    tick(form, "Water project");
    expect(form.getByText("Chosen: Ana Field, Water project")).toBeTruthy();
    expect(
      form.getByText(
        "Every gift to Ana Field and Water project will count for East field, earlier ones too.",
      ),
    ).toBeTruthy();
    expect(form.getByText(/^Nothing is counted yet\./u)).toBeTruthy();
    expect(textOf(view)).not.toMatch(PROHIBITED);
    save = () => says({ ...saved, changed: 2 });
    sources = ({ list }) =>
      says(page(list === "assignment" ? [counted(ANA), counted(WATER)] : []));
    press(view, "Save");
    await expect(
      view.findByText("Saved. 2 more count for East field."),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
    const command: unknown = expect.any(String);
    expect(sent).toEqual([
      {
        legalEntityId: QUIET.id,
        supportAssignmentId: EAST,
        sources: [
          { kind: "missionary", id: "m1", version: 0 },
          { kind: "fund", id: "f1", version: 0 },
        ],
        commandId: command,
      },
    ]);
    expect(
      view.getByText(
        "Every missionary and fund counts for a support assignment.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("group", { name: "Gifts that count for East field" }),
      ),
    );
  });

  it("ticks a missionary's own funds with them, but never one that counts elsewhere", async () => {
    const funds = [
      fund("f2", "Ana's travel"),
      fund("f3", "Ana's car", {
        version: 1,
        countsFor: at(WEST, "West field"),
      }),
      fund("f4", "Ana's house", { version: 2 }),
    ];

    sources = ({ list }) =>
      says(
        page(
          list === "assignment"
            ? []
            : [
                { ...ANA, funds },
                source("fund", "f2", "Ana's travel", { forMissionary: true }),
              ],
        ),
      );
    const view = show();
    const form = await openPicker(view);
    expect(form.getAllByRole("checkbox")).toHaveLength(4);
    tick(form, "Ana Field");
    expect(isTicked(form, "Ana's travel")).toBe("true");
    expect(isTicked(form, "Ana's house")).toBe("true");
    expect(isTicked(form, "Ana's car")).toBe("false");
    expect(
      form.getByText("Fund of a missionary, counts for West field"),
    ).toBeTruthy();
    tick(form, "Ana's car");
    expect(
      form.getByText(
        "Every gift to Ana Field and Ana's travel will count for East field, earlier ones too.",
      ),
    ).toBeTruthy();
    expect(
      form.getByText(
        "Gifts to Ana's house and Ana's car will count for East field from now on. Earlier ones stay as they are.",
      ),
    ).toBeTruthy();
    tick(form, "Ana Field");
    expect(isTicked(form, "Ana's travel")).toBe("false");
    expect(isTicked(form, "Ana's car")).toBe("true");
    press(view, "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.sources).toEqual([{ kind: "fund", id: "f3", version: 1 }]);
  });

  it("offers no box for what counts here already", async () => {
    sources = () => says(page([counted(ANA), WATER]));
    const view = show();
    const form = await openPicker(view);
    expect(form.getAllByRole("checkbox")).toHaveLength(1);
    expect(form.getByText("Missionary, counts here already")).toBeTruthy();
  });

  it("searches on the server and keeps what was ticked before", async () => {
    const view = show();
    const form = await openPicker(view);
    tick(form, "Ana Field");
    sources = ({ search }) => says(page(search === "wat" ? [WATER] : []));

    const box = form.getByRole("searchbox", {
      name: "Find a missionary or fund",
    });

    fireEvent.change(box, { target: { value: " wat " } });
    await waitFor(() =>
      expect(form.queryByRole("checkbox", { name: "Ana Field" })).toBeNull(),
    );
    await form.findByRole("checkbox", { name: "Water project" });
    expect(asked.at(-1)).toMatchObject({ list: "all", search: "wat" });
    expect(form.getByText("Chosen: Ana Field")).toBeTruthy();
    fireEvent.change(box, { target: { value: "nobody" } });
    await expect(
      form.findByText("No missionary or fund has that name."),
    ).resolves.toBeTruthy();
  });

  it("shows more on request, and goes on while a page brings nothing new", async () => {
    const travel = fund("f2", "Ana's travel");

    const listed = [
      page([{ ...ANA, funds: [travel] }], true),
      page(
        [source("fund", "f2", "Ana's travel", { forMissionary: true })],
        true,
      ),
      page([WATER]),
    ];

    sources = ({ list, afterId }) => {
      if (list !== "all") {
        return says(page());
      }

      return says(listed[["m1", "f2"].indexOf(afterId ?? "") + 1]);
    };

    const view = show();
    const form = await openPicker(view);
    fireEvent.click(form.getByRole("button", { name: "Show more" }));
    await form.findByRole("checkbox", { name: "Water project" });
    expect(asked.at(-1)).toMatchObject({ afterKind: "fund", afterId: "f2" });
    expect(form.getAllByRole("checkbox")).toHaveLength(3);
    expect(form.queryByRole("button", { name: "Show more" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("Water project"),
    );
  });

  it("asks for a choice, and sends nothing without one", async () => {
    const view = show();
    const form = await openPicker(view);
    press(view, "Save");
    await expect(
      form.findByText("Tick at least one missionary or fund."),
    ).resolves.toBeTruthy();
    expect(sent).toEqual([]);
  });

  it.each([
    ["the search field", "searchbox", "Find a missionary or fund"],
    ["a box", "checkbox", "Water project"],
  ])("saves nothing when Enter is pressed in %s", async (_at, role, name) => {
    const view = show();
    const form = await openPicker(view);
    tick(form, "Ana Field");
    const control = form.getByRole(role, { name });

    if (fireEvent.keyDown(control, { key: "Enter" })) {
      fireEvent.submit(view.getByRole("form", { name: "Add to East field" }));
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(sent).toEqual([]);
    expect(isTicked(form, "Ana Field")).toBe("true");
  });

  it("says why the server refused, reads again and lets the person choose anew", async () => {
    const view = show();
    const form = await openPicker(view);
    tick(form, "Ana Field");
    const reason = "Somebody changed one of these since you opened the list.";
    save = () => says({ code: "stale", error: reason }, 409);
    sources = ({ list }) =>
      says(
        page(
          list === "assignment"
            ? []
            : [counted(ANA, WEST, "West field"), WATER],
        ),
      );
    press(view, "Save");
    await expect(form.findByText(reason)).resolves.toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(form.getByRole("alert")),
    );
    await expect(
      form.findByText("Missionary, counts for West field"),
    ).resolves.toBeTruthy();
    expect(isTicked(form, "Ana Field")).toBe("false");
    save = () => says(saved);
    tick(form, "Ana Field");
    press(view, "Save");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.sources).toEqual([
      { kind: "missionary", id: "m1", version: 1 },
    ]);
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
  });

  it("repeats the very same command after an unknown outcome", async () => {
    const view = show();
    const form = await openPicker(view);
    tick(form, "Ana Field");
    save = () => Promise.reject(new TypeError("offline"));
    sources = () => says(page([counted(ANA)]));
    press(view, "Save");
    await expect(
      form.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    await form.findByText("Missionary, counts here already");
    save = () => says({ ...saved, outcome: "exact_replay" });
    press(view, "Save");
    await waitFor(() => expect(view.queryByRole("form")).toBeNull());
    expect(sent[1]).toEqual(sent[0]);
  });

  it("sends one request when Save is pressed twice", async () => {
    let finish = () => {};

    const view = show();
    const form = await openPicker(view);
    tick(form, "Ana Field");
    save = () =>
      new Promise((resolve) => {
        finish = () => resolve(Response.json(saved));
      });
    const button = view.getByRole("button", { name: "Save" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(sent).toHaveLength(1));
    finish();
    await waitFor(() => expect(view.queryByRole("form")).toBeNull());
    expect(sent).toHaveLength(1);
  });

  it("offers no change once it was saved and only the reading after it failed", async () => {
    sources = ({ list }) =>
      says(page(list === "assignment" ? [counted(WATER)] : [ANA]));
    const view = show();
    const form = await openPicker(view);
    expect(
      view.getByRole("button", { name: "Stop counting Water project" }),
    ).toBeTruthy();
    tick(form, "Ana Field");
    sources = () => says({ error: "x" }, 503);
    press(view, "Save");
    await expect(
      view.findByText("Saved. 1 more counts for East field."),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
    const panel = await openedPanel(view);
    expect(panel.getByText("Couldn’t refresh this list")).toBeTruthy();
    expect(panel.getByText("Water project")).toBeTruthy();
    expect(
      panel.queryByRole("button", { name: "Add missionaries and funds" }),
    ).toBeNull();
    expect(
      panel.queryByRole("button", { name: "Stop counting Water project" }),
    ).toBeNull();
    sources = ({ list }) =>
      says(page(list === "assignment" ? [counted(ANA), counted(WATER)] : []));
    press(view, "Refresh");
    await expect(
      panel.findByRole("button", { name: "Stop counting Ana Field" }),
    ).resolves.toBeTruthy();
  });

  it("takes one away after saying what that does, and gives the focus back on Cancel", async () => {
    sources = ({ list }) =>
      says(
        page(
          list === "assignment" ? [counted(ANA, EAST, "East field", 3)] : [],
        ),
      );
    const view = show();
    const panel = await openPanel(view);

    const stop = await panel.findByRole("button", {
      name: "Stop counting Ana Field",
    });

    fireEvent.click(stop);
    const dialog = within(await view.findByRole("alertdialog"));
    expect(dialog.getByText("Stop counting Ana Field here?")).toBeTruthy();
    expect(
      dialog.getByText(
        /Gifts from now on won’t count for any support assignment\. Earlier gifts still count for East field\./u,
      ),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(stop));
    expect(sent).toEqual([]);
    fireEvent.click(stop);
    const again = within(await view.findByRole("alertdialog"));
    sources = ({ list }) =>
      says(page(list === "assignment" ? [] : [{ ...ANA, version: 4 }]));
    save = () => says({ ...saved, supportAssignmentId: null });
    fireEvent.click(again.getByRole("button", { name: "Stop counting" }));
    await expect(
      view.findByText(
        "Saved. Gifts to Ana Field no longer count for East field.",
      ),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("alertdialog")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("group", { name: "Gifts that count for East field" }),
      ),
    );
    expect(sent).toMatchObject([
      {
        supportAssignmentId: null,
        sources: [{ kind: "missionary", id: "m1", version: 3 }],
      },
    ]);
  });

  it("keeps the question open and says why when it could not be taken away", async () => {
    sources = ({ list }) =>
      says(page(list === "assignment" ? [counted(ANA)] : []));
    const view = show();
    const panel = await openPanel(view);
    fireEvent.click(
      await panel.findByRole("button", { name: "Stop counting Ana Field" }),
    );
    const dialog = within(await view.findByRole("alertdialog"));
    save = () => Promise.reject(new TypeError("offline"));
    fireEvent.click(dialog.getByRole("button", { name: "Stop counting" }));
    await expect(
      dialog.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    save = () => says({ ...saved, supportAssignmentId: null });
    fireEvent.click(dialog.getByRole("button", { name: "Stop counting" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(sent[1]).toEqual(sent[0]);
  });

  it("never says that nothing counts when the list can’t be read", async () => {
    sources = () => says({ error: "x" }, 503);
    const view = show();
    const panel = await openPanel(view);
    await expect(
      panel.findByText("This list couldn’t load"),
    ).resolves.toBeTruthy();
    expect(
      panel.queryByText("No missionary or fund counts here yet."),
    ).toBeNull();
    expect(
      panel.queryByRole("button", { name: "Add missionaries and funds" }),
    ).toBeNull();
    expect(textOf(view)).not.toContain("counts for a support assignment.");
  });
});

const openedPanel = async (view: View) =>
  within(
    await view.findByRole("group", { name: "Gifts that count for East field" }),
  );

describe("AL-1144: what counts nowhere yet", () => {
  it("lists it for each legal entity by name", async () => {
    entities = [QUIET, NORTH];
    sources = ({ legalEntityId }) =>
      says(page([legalEntityId === NORTH.id ? WATER : ANA]));
    const view = show(VIEW);

    for (const [entity, name] of [
      [QUIET, "Ana Field"],
      [NORTH, "Water project"],
    ] as const) {
      const list = await view.findByRole("list", {
        name: `Counts nowhere yet: ${entity.name}`,
      });

      expect(within(list).getAllByRole("listitem")).toHaveLength(1);
      expect(within(list).getByText(name)).toBeTruthy();
    }

    expect(
      view.getAllByText(
        "Gifts to these missionaries and funds count for no support assignment.",
      ),
    ).toHaveLength(2);
    expect(textOf(view)).not.toMatch(PROHIBITED);
  });
});
