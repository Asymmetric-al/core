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

import type { SupportPerson } from "@asym/api/field-accounts/answer";
import type { ExpenseProgramSetup } from "@asym/api/field-accounts/expenses/program-answer";
import type {
  SupportUpdates,
  SupportUpdatesAnswer,
} from "@asym/api/field-accounts/support-updates/answer";

const ROUTE = "/api/admin/field-accounts";
const UPDATES = `${ROUTE}/support-updates`;
const PROGRAM = `${ROUTE}/expense-program`;
const VIEW = ["field_accounts.view", "field_accounts.view_assignments"];
const MANAGE = [...VIEW, "field_accounts.manage_people"];
const EXPENSES = [...VIEW, "expenses.manage_program"];
const LAST_LINE = "No balance moves. No closed history changes.";

const PROHIBITED =
  /\b(available|wallet|paid|payable|ready|synced|exported|reconciled|guaranteed|your money|phase|zero|0\.00|invit\w*)\b|\$|field_accounts|not_offered|no_access/iu;

const id = (digit: number) =>
  `c${String(digit).repeat(7)}-${String(digit).repeat(4)}-4${String(digit).repeat(3)}-8${String(digit).repeat(3)}-${String(digit).repeat(12)}`;

const SUPPORT = id(1);
const ENTITY = id(2);
const AVERY = id(3);
const BLAKE = id(4);
const RITA = id(5);
const READ = `${UPDATES}?supportAssignmentId=${SUPPORT}`;

const updates = (
  gift: readonly [boolean, boolean],
  giftReversal: readonly [boolean, boolean],
): SupportUpdates => ({
  gift: { inApp: gift[0], email: gift[1] },
  giftReversal: { inApp: giftReversal[0], email: giftReversal[1] },
});

const EVERYTHING = updates([true, true], [true, true]);
const NOTHING = updates([false, false], [false, false]);

const choice = (
  membershipId: string,
  more: Partial<SupportUpdatesAnswer["choices"][number]> = {},
) => ({
  membershipId,
  version: 0,
  updates: EVERYTHING,
  changedAt: null,
  ...more,
});

const person = (
  digit: number,
  name: string,
  signIns: readonly string[],
): SupportPerson => ({
  personId: id(digit),
  workerId: null,
  name,
  associations: [],
  access: signIns.map((membershipId) => ({
    membershipId,
    grantVersion: id(9),
    grantedAt: "2026-12-22T09:00:00Z",
  })),
});

const program = (
  more: Partial<ExpenseProgramSetup> = {},
): ExpenseProgramSetup => ({
  legalEntityId: ENTITY,
  version: 1,
  current: {
    state: "on",
    startsOn: "2027-03-01",
    currency: "usd",
    reviewerId: RITA,
  },
  planned: null,
  canStart: true,
  timeZone: "America/New_York",
  today: "2027-03-10",
  currency: "usd",
  reviewers: [{ reviewerId: RITA, name: "Rita Chen", problem: null }],
  observedAt: "2027-03-10T15:00:00Z",
  ...more,
});

const says = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

const saysProgram = (more?: Partial<ExpenseProgramSetup>) =>
  says({
    legalEntities: [{ id: ENTITY, name: "Quiet Org Inc." }],
    setup: program(more),
  });

const sentSchema = z.looseObject({
  commandId: z.guid(),
  expectedVersion: z.number(),
});

let people: SupportPerson[];
let stored: Omit<SupportUpdatesAnswer, "observedAt">;
let read: () => Promise<Response>;
let save: () => Promise<Response>;
let setup: () => Promise<Response>;
let sent: z.infer<typeof sentSchema>[];
let asked: string[];
let client: QueryClient;

const readStored = () =>
  says({ ...stored, observedAt: "2026-12-23T10:05:00Z" });

const store = (version: number, chosen: SupportUpdates) => {
  stored = {
    ...stored,
    choices: [
      choice(AVERY, {
        version,
        updates: chosen,
        changedAt: "2026-12-23T10:06:00Z",
      }),
    ],
  };
};

const saves = (version: number, chosen: SupportUpdates) => () => {
  store(version, chosen);

  return says({ outcome: "applied", version, superseded: false });
};

const somebodyElseChose = (version: number, chosen: SupportUpdates) => () => {
  store(version, chosen);

  return says(
    {
      code: "stale",
      error:
        "Somebody changed these updates in the meantime. Nothing was saved. Look at what is chosen now, then try again.",
    },
    409,
  );
};

const losesTheAnswer = () => Promise.reject(new TypeError("offline"));

beforeEach(() => {
  people = [person(6, "Avery Stone", [AVERY])];
  stored = { offered: NOTHING, choices: [choice(AVERY)] };
  read = readStored;
  save = saves(1, NOTHING);
  setup = () => saysProgram();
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

function answerTo(url: string) {
  if (url.startsWith(UPDATES)) {
    return read();
  }

  if (url.startsWith(PROGRAM)) {
    return setup();
  }

  if (url.startsWith(`${ROUTE}/people`)) {
    return says({
      people,
      hasMore: false,
      observedAt: "2026-12-23T10:05:00Z",
    });
  }

  return url.startsWith(`${ROUTE}/support-assignments`)
    ? says({
        legalEntities: [],
        supportAssignments: [
          {
            supportAssignmentId: SUPPORT,
            label: "East field",
            legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
            fieldAccounts: [],
            createdAt: "2026-12-20T08:30:00Z",
          },
        ],
        hasMore: false,
        observedAt: "2026-12-23T10:05:00Z",
      })
    : says({
        state: "found",
        doorway: {
          status: "not_started",
          legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
          observedAt: "2026-12-23T10:05:00Z",
        },
      });
}

function show(capabilities = MANAGE) {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    if (init?.method === "POST") {
      sent.push(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await save();
    }

    asked.push(url);

    return await answerTo(url);
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "finance",
          capabilities,
        })}
      >
        <FieldAccountsPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

const PANEL = "People & access for East field";
const RESPONSIBILITIES = "Responsibilities for East field";

async function openPeople(capabilities = MANAGE) {
  const view = show(capabilities);
  fireEvent.click(await view.findByRole("button", { name: PANEL }));
  const panel = await view.findByRole("region", { name: PANEL });
  await within(panel).findAllByRole("listitem");

  return { view, panel: within(panel) };
}

type Panel = Awaited<ReturnType<typeof openPeople>>["panel"];

const rowOf = (panel: Panel, name: string) => {
  const row = panel
    .getAllByRole("listitem")
    .find(({ textContent }) => textContent?.startsWith(name));

  if (!row) {
    throw new Error(`${name} has no row`);
  }

  return within(row);
};

const CHANGE = "Change updates for Avery Stone";

async function openForm() {
  const { view, panel } = await openPeople();
  const opener = await panel.findByRole("button", { name: CHANGE });
  fireEvent.click(opener);
  const form = within(await panel.findByRole("form", { name: CHANGE }));

  return { view, panel, opener, form };
}

type Form = Awaited<ReturnType<typeof openForm>>["form"];

const press = (within_: Form, name: string) =>
  fireEvent.click(within_.getByRole("button", { name }));

const GIFT = "A gift arrives";
const REVERSAL = "A gift is reversed";
const IN_APP = "In the app";
const EMAIL = "By email";

const boxOf = (form: Form, event: string, channel: string) =>
  within(form.getByRole("group", { name: event })).getByRole("checkbox", {
    name: channel,
  });

const isTicked = (form: Form, event: string, channel: string) =>
  boxOf(form, event, channel).getAttribute("aria-checked") === "true";

const ticks = (form: Form) =>
  [GIFT, REVERSAL].flatMap((event) =>
    [IN_APP, EMAIL].map((channel) => isTicked(form, event, channel)),
  );

const tick = (form: Form, event: string, channel: string) =>
  fireEvent.click(boxOf(form, event, channel));

describe("AL-1139: which updates a person gets", () => {
  it("says what is chosen for each person with access, and that Asym sends none of it yet", async () => {
    people = [
      person(6, "Avery Stone", [AVERY]),
      person(7, "Blake Reed", [BLAKE]),
    ];
    stored.choices = [
      choice(AVERY),
      choice(BLAKE, {
        version: 3,
        updates: updates([true, false], [false, false]),
        changedAt: "2026-12-23T08:00:00Z",
      }),
    ];
    const { view, panel } = await openPeople(VIEW);
    const avery = rowOf(panel, "Avery Stone");
    const blake = rowOf(panel, "Blake Reed");

    for (const line of [
      "No notifications yet",
      "Once Asym sends these updates:",
      "A gift arrives: in the app and by email",
      "A gift is reversed: in the app and by email",
      "Not changed so far",
    ]) {
      await expect(avery.findByText(line)).resolves.toBeTruthy();
    }

    expect(blake.getByText("A gift arrives: in the app")).toBeTruthy();
    expect(blake.getByText("A gift is reversed: nothing")).toBeTruthy();
    expect(
      blake
        .getByText(/^Changed/u)
        .querySelector("time")
        ?.getAttribute("datetime"),
    ).toBe("2026-12-23T08:00:00Z");
    expect(asked.filter((url) => url.startsWith(UPDATES))).toEqual([READ]);
    expect(view.container.textContent).not.toMatch(PROHIBITED);
  });

  it("tells what is sent from what is not sent yet", async () => {
    stored.offered = updates([true, false], [false, false]);
    const { panel } = await openPeople(VIEW);
    const avery = rowOf(panel, "Avery Stone");
    await expect(avery.findByText("Gets updates")).resolves.toBeTruthy();
    expect(
      avery.getByText("A gift arrives: in the app and by email (not sent yet)"),
    ).toBeTruthy();
    expect(
      avery.getByText(
        "A gift is reversed: in the app (not sent yet) and by email (not sent yet)",
      ),
    ).toBeTruthy();
    expect(avery.queryByText("Once Asym sends these updates:")).toBeNull();
  });

  it("never says that somebody gets updates when only what isn’t sent is chosen", async () => {
    stored = {
      offered: updates([true, false], [false, false]),
      choices: [
        choice(AVERY, { updates: updates([false, true], [false, false]) }),
      ],
    };
    const { panel } = await openPeople(VIEW);
    const avery = rowOf(panel, "Avery Stone");
    await expect(
      avery.findByText("No notifications yet"),
    ).resolves.toBeTruthy();
    expect(avery.queryByText("Gets updates")).toBeNull();
  });

  it("says No notifications for a person for whom everything was turned off", async () => {
    stored = {
      offered: EVERYTHING,
      choices: [
        choice(AVERY, {
          version: 1,
          updates: NOTHING,
          changedAt: "2026-12-23T08:00:00Z",
        }),
      ],
    };
    const { panel } = await openPeople(VIEW);
    const avery = rowOf(panel, "Avery Stone");
    await expect(avery.findByText("No notifications")).resolves.toBeTruthy();
    expect(avery.queryByText(/^A gift/u)).toBeNull();
  });

  it("gives a person without workspace access no updates and no control, and reads nothing for them", async () => {
    people = [person(6, "Avery Stone", [])];
    const { panel } = await openPeople();
    const avery = rowOf(panel, "Avery Stone");
    expect(avery.getByText("No workspace access")).toBeTruthy();
    expect(avery.getByText("No notifications")).toBeTruthy();
    expect(avery.getByText("Updates need workspace access.")).toBeTruthy();
    expect(panel.queryByRole("button", { name: CHANGE })).toBeNull();
    expect(asked.filter((url) => url.startsWith(UPDATES))).toEqual([]);
  });

  it("shows staff who can’t change people what is chosen, without a control", async () => {
    const { panel } = await openPeople(VIEW);
    await expect(
      panel.findByText("No notifications yet"),
    ).resolves.toBeTruthy();
    expect(panel.queryAllByRole("button")).toEqual([]);
  });

  it("keeps two sign-ins of one person apart", async () => {
    people = [person(6, "Avery Stone", [AVERY, BLAKE])];
    stored.choices = [choice(AVERY), choice(BLAKE, { updates: NOTHING })];
    const { panel } = await openPeople();

    const controls = await panel.findAllByRole("button", {
      name: /^Change updates/u,
    });

    expect(controls).toHaveLength(2);

    for (const control of controls) {
      const onlySpoken = control.querySelector(".sr-only");
      expect(onlySpoken?.querySelector("time")).toBeTruthy();
      expect(
        control.textContent?.replace(onlySpoken?.textContent ?? "", "").trim(),
      ).toBe("Change updates");
    }

    fireEvent.click(controls[1] ?? document.body);
    const form = within(await panel.findByRole("form"));
    expect(ticks(form)).toEqual([false, false, false, false]);
    press(form, "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.membershipId).toBe(BLAKE);
  });

  it.each([
    ["fails", () => says({ error: "No." }, 503)],
    [
      "leaves out the sign-in",
      () =>
        says({
          offered: NOTHING,
          choices: [],
          observedAt: "2026-12-23T10:05:00Z",
        }),
    ],
  ])(
    "keeps the rest of the row when the read %s, says so and offers no change",
    async (_how, answer) => {
      read = answer;
      const { panel } = await openPeople();
      const avery = rowOf(panel, "Avery Stone");
      await expect(
        avery.findByText(
          "Which updates they get couldn’t be read. Use Refresh to try again.",
        ),
      ).resolves.toBeTruthy();
      expect(avery.getByText("Can use the Support Workspace")).toBeTruthy();
      expect(avery.queryByText(/No notifications/u)).toBeNull();
      expect(panel.queryByRole("button", { name: CHANGE })).toBeNull();
      expect(
        panel.getByRole("button", { name: "Withdraw access of Avery Stone" }),
      ).toBeTruthy();
    },
  );

  it("marks an old reading as such and takes no change on it", async () => {
    const { view, panel } = await openPeople();
    const change = await panel.findByRole("button", { name: CHANGE });
    read = () => says({ error: "No." }, 503);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await expect(
      panel.findByText(
        "This is the last reading. Use Refresh before you change it.",
      ),
    ).resolves.toBeTruthy();
    expect(change.getAttribute("aria-disabled")).toBe("true");
  });

  it("forgets the choices once the server no longer answers this reader", async () => {
    const { view, panel } = await openPeople();
    await panel.findByText("No notifications yet");
    read = () => says({ error: "No." }, 404);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(panel.queryByText("No notifications yet")).toBeNull(),
    );
    expect(panel.queryByText(/^A gift arrives/u)).toBeNull();
  });
});

describe("AL-1139: changing the updates of one person", () => {
  it("changes one channel of one event, and says what stays as it is", async () => {
    const chosen = updates([true, true], [true, false]);
    save = saves(1, chosen);
    const { view, panel, opener, form } = await openForm();
    expect(document.activeElement).toBe(
      form.getByRole("heading", { name: CHANGE }),
    );
    expect(form.getAllByRole("checkbox")).toHaveLength(4);
    expect(ticks(form)).toEqual([true, true, true, true]);
    expect(form.queryByRole("table")).toBeNull();
    expect(
      form.getByText(
        "This changes only what they are told. It doesn’t change what they can see or whether they are associated.",
      ),
    ).toBeTruthy();
    expect(
      form.getByText(
        "Asym doesn’t send these updates yet. Your choice is kept for when it does.",
      ),
    ).toBeTruthy();
    expect(form.getByText(LAST_LINE)).toBeTruthy();
    expect(view.container.textContent).not.toMatch(PROHIBITED);
    tick(form, REVERSAL, EMAIL);
    press(form, "Save");
    await expect(
      panel.findByText("The updates for Avery Stone are saved."),
    ).resolves.toBeTruthy();
    expect(sent).toEqual([
      {
        supportAssignmentId: SUPPORT,
        membershipId: AVERY,
        expectedVersion: 0,
        updates: chosen,
        commandId: sent[0]?.commandId,
      },
    ]);
    expect(panel.queryByRole("form")).toBeNull();
    expect(panel.getByText("A gift is reversed: in the app")).toBeTruthy();
    expect(document.activeElement).toBe(opener);
  });

  it("names the channels that aren’t sent yet beside each event once some are", async () => {
    stored.offered = updates([true, false], [false, false]);
    const { form } = await openForm();
    expect(boxOf(form, GIFT, IN_APP)).toBeTruthy();
    expect(boxOf(form, GIFT, `${EMAIL} (not sent yet)`)).toBeTruthy();
    expect(boxOf(form, REVERSAL, `${IN_APP} (not sent yet)`)).toBeTruthy();
    expect(boxOf(form, REVERSAL, `${EMAIL} (not sent yet)`)).toBeTruthy();
    expect(form.queryByText(/^Asym doesn’t send these/u)).toBeNull();
  });

  it("changes nothing on Cancel and gives the focus back", async () => {
    const { panel, opener, form } = await openForm();
    tick(form, GIFT, EMAIL);
    press(form, "Cancel");
    expect(panel.queryByRole("form")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(sent).toEqual([]);
    fireEvent.click(opener);
    expect(ticks(within(await panel.findByRole("form")))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("saves nothing over somebody else’s change, shows it, and only then takes the choice on top of it", async () => {
    const { panel, form } = await openForm();
    tick(form, GIFT, EMAIL);
    save = somebodyElseChose(4, NOTHING);
    press(form, "Save");
    const problem = await form.findByRole("alert");
    expect(problem.textContent).toContain("It wasn’t saved");
    expect(problem.textContent).toContain("Look at what is chosen now");
    await waitFor(() => expect(document.activeElement).toBe(problem));
    expect(panel.getByText("No notifications")).toBeTruthy();
    expect(ticks(form)).toEqual([true, false, true, true]);
    save = saves(5, updates([true, false], [true, true]));
    press(form, "Save");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(({ expectedVersion }) => expectedVersion)).toEqual([0, 4]);
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
  });

  it("repeats the very same request after a lost answer, also when it did arrive", async () => {
    const { panel, form } = await openForm();
    tick(form, GIFT, EMAIL);
    save = () => {
      store(1, updates([true, false], [true, true]));

      return losesTheAnswer();
    };

    press(form, "Save");
    await expect(
      form.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    save = () =>
      says({ outcome: "exact_replay", version: 1, superseded: false });
    press(form, "Save");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(sent[1]).toEqual(sent[0]);
  });

  it("puts a different choice after a lost answer on top of what is stored by then", async () => {
    const { form } = await openForm();
    tick(form, GIFT, EMAIL);
    save = () => {
      store(1, updates([true, false], [true, true]));

      return losesTheAnswer();
    };

    press(form, "Save");
    await form.findByText("It may have been saved");
    tick(form, GIFT, IN_APP);
    save = saves(2, updates([false, false], [true, true]));
    press(form, "Save");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(({ expectedVersion }) => expectedVersion)).toEqual([0, 1]);
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
  });

  it("says so when a repeated request was saved but has been changed since", async () => {
    const { panel, form } = await openForm();
    save = losesTheAnswer;
    press(form, "Save");
    await form.findByText("It may have been saved");
    save = () =>
      says({ outcome: "exact_replay", version: 1, superseded: true });
    press(form, "Save");
    await expect(
      panel.findByText(
        "The updates for Avery Stone were saved, and somebody has changed them since.",
      ),
    ).resolves.toBeTruthy();
  });

  it("goes on saying that an earlier request may have been saved while it asks who is there", async () => {
    const { form } = await openForm();
    save = losesTheAnswer;
    press(form, "Save");
    await form.findByText("It may have been saved");
    save = () =>
      says(
        {
          code: "FRESH_PROOF_REQUIRED",
          error: "Confirm your identity to continue.",
        },
        403,
      );
    press(form, "Save");
    await form.findByText("Confirm your identity to continue.");
    expect(form.getByText("It may have been saved")).toBeTruthy();
    save = saves(1, EVERYTHING);
    press(form, "Save");
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(new Set(sent.map(({ commandId }) => commandId)).size).toBe(1);
  });

  it("takes no change and no second request while a save is running", async () => {
    const answer = Promise.withResolvers<Response>();
    const { panel, form } = await openForm();
    save = () => answer.promise;
    press(form, "Save");
    const saving = await form.findByRole("button", { name: "Saving…" });
    tick(form, GIFT, EMAIL);
    expect(ticks(form)).toEqual([true, true, true, true]);
    fireEvent.click(saving);
    expect(sent).toHaveLength(1);
    expect(
      form.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
    ).toBe(true);
    answer.resolve(
      Response.json({ outcome: "applied", version: 1, superseded: false }),
    );
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
  });

  it("takes the form away with the access it was for", async () => {
    const { view, panel } = await openForm();
    people = [person(6, "Avery Stone", [])];
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(panel.getByText("Updates need workspace access.")).toBeTruthy();
  });
});

describe("AL-1139: responsibilities stand apart from access and updates", () => {
  it("names who reviews expenses, for which entity and since when, and gives them no row, access or updates", async () => {
    const { view, panel } = await openPeople(EXPENSES);

    const block = within(
      await view.findByRole("region", { name: RESPONSIBILITIES }),
    );

    expect(asked).toContain(`${PROGRAM}?legalEntityId=${ENTITY}`);
    expect(block.getByText("Expenses of Quiet Org Inc.")).toBeTruthy();
    expect(block.getByText(/Rita Chen reviews\./u)).toBeTruthy();
    expect(
      block
        .getByText(/^These settings began on/u)
        .querySelector("time")
        ?.getAttribute("datetime"),
    ).toBe("2027-03-01");
    expect(
      block.getByText(
        "Reviewing expenses gives nobody workspace access or updates.",
      ),
    ).toBeTruthy();
    expect(
      block
        .getByRole("link", { name: "Expense settings" })
        .getAttribute("href"),
    ).toBe("/settings/expenses");
    expect(panel.queryByText(/Rita Chen/u)).toBeNull();
    expect(view.container.textContent).not.toMatch(PROHIBITED);
  });

  it("names a reviewer who can’t review any more as a cause for a new choice", async () => {
    setup = () =>
      saysProgram({
        reviewers: [
          {
            reviewerId: RITA,
            name: "Rita Chen",
            problem: "reviewer_could_claim",
          },
        ],
      });
    const { view } = await openPeople(EXPENSES);

    const block = within(
      await view.findByRole("region", { name: RESPONSIBILITIES }),
    );

    expect(block.getByText("Choose another reviewer")).toBeTruthy();
  });

  it("shows a reviewer who only starts later", async () => {
    const { current } = program();
    setup = () =>
      saysProgram({
        current: null,
        planned: current && { ...current, startsOn: "2027-04-01" },
      });
    const { view } = await openPeople(EXPENSES);

    const block = within(
      await view.findByRole("region", { name: RESPONSIBILITIES }),
    );

    expect(
      block
        .getByText(/Rita Chen reviews\./u)
        .querySelector("time")
        ?.getAttribute("datetime"),
    ).toBe("2027-04-01");
  });

  it.each([
    [
      "nobody reviews expenses here",
      () => saysProgram({ version: 0, current: null }),
    ],
    [
      "expenses were turned off again",
      () =>
        saysProgram({
          current: {
            state: "off",
            startsOn: "2027-03-02",
            currency: null,
            reviewerId: null,
          },
        }),
    ],
    ["the reader may not see the setup", () => says({ error: "No." }, 404)],
  ])("leaves no sign of responsibilities when %s", async (_why, answer) => {
    setup = answer;
    const { view, panel } = await openPeople(EXPENSES);
    await panel.findByText("No notifications yet");
    await waitFor(() =>
      expect(client.isFetching({ queryKey: ["admin", "field-accounts"] })).toBe(
        0,
      ),
    );
    expect(asked).toContain(`${PROGRAM}?legalEntityId=${ENTITY}`);
    expect(view.container.textContent).not.toMatch(/responsibilit|expenses/iu);
  });

  it("asks nothing about expenses for staff who don’t manage them", async () => {
    const { view, panel } = await openPeople(MANAGE);
    await panel.findByText("No notifications yet");
    expect(asked.filter((url) => url.startsWith(PROGRAM))).toEqual([]);
    expect(view.queryByRole("region", { name: RESPONSIBILITIES })).toBeNull();
  });

  it("says that the responsibilities couldn’t be read, and leaves people and updates as they are", async () => {
    setup = () => says({ error: "No." }, 503);
    const { view, panel } = await openPeople(EXPENSES);

    const block = within(
      await view.findByRole("region", { name: RESPONSIBILITIES }),
    );

    expect(
      block.getByText("Who reviews expenses couldn’t be read"),
    ).toBeTruthy();
    await expect(
      panel.findByText("No notifications yet"),
    ).resolves.toBeTruthy();
  });
});
