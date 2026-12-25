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
import { StaffProofPrompt } from "../../../../../apps/admin/app/staff-proof-prompt";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

import type {
  SupportPerson,
  SupportPersonSaved,
} from "@asym/api/field-accounts/answer";

type Association = SupportPerson["associations"][number];

const DOORWAY = "/api/admin/field-accounts";
const LIST = `${DOORWAY}/support-assignments`;
const PEOPLE = `${DOORWAY}/people`;
const WORKERS = "/api/admin/workers";
const PASSWORD = "/api/admin/staff-session/password";
const VIEW = ["field_accounts.view", "field_accounts.view_assignments"];
const MANAGE = [...VIEW, "field_accounts.manage_people"];
const ASSOCIATED = "Associated with this support balance";
const MAY_USE = "Can use the Support Workspace";
const NO_ACCESS = "No workspace access";
const LAST_LINE = "No balance moves. No closed history changes.";

const PROHIBITED =
  /\b(available|wallet|paid|payable|ready|synced|exported|reconciled|guaranteed|your money|phase|zero|0\.00|invit\w*)\b|\$|field_accounts|not_started|no_login/iu;

const EAST = "a1111111-1111-4111-8111-111111111111";
const WEST = "a2222222-2222-4222-8222-222222222222";

const id = (digit: number) =>
  `c${String(digit).repeat(7)}-${String(digit).repeat(4)}-4${String(digit).repeat(3)}-8${String(digit).repeat(3)}-${String(digit).repeat(12)}`;

const assignment = (supportAssignmentId: string, label: string) => ({
  supportAssignmentId,
  label,
  legalEntity: { id: "e1", name: "Quiet Org Inc." },
  fieldAccounts: [
    { fieldAccountId: `${supportAssignmentId}-1`, currency: "usd" },
  ],
  createdAt: "2026-12-20T08:30:00Z",
});

const person = (
  digit: number,
  name: string,
  more: Partial<Pick<SupportPerson, "associations" | "access">> = {},
) => ({
  personId: id(digit),
  workerId: id(digit + 3),
  name,
  associations: [],
  access: [],
  ...more,
});

const takesPart = (more: Partial<Association> = {}) => ({
  associations: [
    {
      participantId: id(9),
      startsAt: "2026-12-21T09:00:00Z",
      endsAt: null,
      reason: null,
      ...more,
    },
  ],
});

const mayUse = {
  access: [{ membershipId: id(8), grantedAt: "2026-12-22T09:00:00Z" }],
};

const peoplePage = (people: object[] = [], hasMore = false) => ({
  people,
  hasMore,
  observedAt: "2026-12-23T10:05:00Z",
});

const worker = (digit: number, displayName: string, hasLogin = true) => ({
  assignmentId: id(digit + 3),
  partyId: id(digit),
  displayName,
  publicAlias: null,
  securityLevel: "standard",
  securityLevelSource: "manual",
  doNotPublish: false,
  hasLegalIdentity: null,
  hasLogin,
  createdAt: "2026-12-01T09:00:00Z",
});

const saved = (more: Partial<SupportPersonSaved> = {}) => ({
  outcome: "applied",
  association: "unchanged",
  access: "unchanged",
  accessProblem: null,
  ...more,
});

const says = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

const sentSchema = z.looseObject({
  action: z.string(),
  commandId: z.string(),
});

let people: (query: URLSearchParams) => Promise<Response>;
let workers: () => Promise<Response>;
let save: () => Promise<Response>;
let sent: z.infer<typeof sentSchema>[];
let asked: string[];
let client: QueryClient;

beforeEach(() => {
  people = () => says(peoplePage());
  workers = () =>
    says({ workers: [worker(1, "Avery Stone"), worker(2, "Blake Reed")] });
  save = () => says(saved({ association: "started" }));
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
  if (url.startsWith(PEOPLE)) {
    return people(new URL(url, "http://local.test").searchParams);
  }

  if (url.startsWith(WORKERS)) {
    return workers();
  }

  return url.startsWith(LIST)
    ? says({
        legalEntities: [],
        supportAssignments: [
          assignment(EAST, "East field"),
          assignment(WEST, "West field"),
        ],
        hasMore: false,
        observedAt: "2026-12-23T10:05:00Z",
      })
    : says({
        state: "found",
        doorway: {
          status: "not_started",
          legalEntity: { id: "e1", name: "Quiet Org Inc." },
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

    if (url === PASSWORD) {
      return Response.json({ ok: true });
    }

    asked.push(url);

    if (init?.method === "POST") {
      sent.push(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await save();
    }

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
        <StaffProofPrompt />
      </MCProvider>
    </QueryClientProvider>,
  );
}

type View = ReturnType<typeof show>;

const opener = (label: string) => `People & access for ${label}`;

async function openPeople(view: View, label = "East field") {
  fireEvent.click(await view.findByRole("button", { name: opener(label) }));

  return within(await view.findByRole("region", { name: opener(label) }));
}

type Panel = Awaited<ReturnType<typeof openPeople>>;

const press = (panel: Panel, name: string) =>
  fireEvent.click(panel.getByRole("button", { name }));

async function openMissionaries(view: View) {
  const picker = await view.findByRole("combobox", { name: "Missionary" });

  await waitFor(() =>
    expect(picker.textContent).toContain("Choose a missionary"),
  );
  fireEvent.click(picker);
}

async function pick(view: View, name: string) {
  await openMissionaries(view);
  fireEvent.click(await view.findByRole("option", { name: new RegExp(name) }));
}

const tick = (panel: Panel, name: string) =>
  fireEvent.click(panel.getByRole("checkbox", { name }));

async function openAdd(view: View) {
  const panel = await openPeople(view);
  await panel.findByText("Nobody has been added yet");
  press(panel, "Add a person");
  await panel.findByRole("form", { name: "Add a person" });

  return panel;
}

describe("AL-1137: who takes part and who may look", () => {
  it("opens for one assignment at a time and asks about that one alone", async () => {
    people = (query) =>
      says(
        peoplePage([
          query.get("supportAssignmentId") === EAST
            ? person(1, "Avery Stone")
            : person(2, "Blake Reed"),
        ]),
      );
    const view = show(VIEW);
    const east = await openPeople(view);
    await expect(east.findByText("Avery Stone")).resolves.toBeTruthy();
    expect(asked).toContain(`${PEOPLE}?supportAssignmentId=${EAST}`);
    expect(
      view
        .getByRole("button", { name: opener("East field") })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    const west = await openPeople(view, "West field");
    await expect(west.findByText("Blake Reed")).resolves.toBeTruthy();
    expect(view.queryByText("Avery Stone")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: opener("West field") }));
    expect(view.queryByText("Blake Reed")).toBeNull();
  });

  it("shows the two facts apart, each with its exact times", async () => {
    people = () =>
      says(
        peoplePage([
          person(1, "Avery Stone", {
            ...takesPart({
              endsAt: "2027-02-01T12:00:00Z",
              reason: "no_longer_takes_part",
            }),
          }),
          person(2, "Blake Reed", mayUse),
        ]),
      );
    const view = show(VIEW);
    const panel = await openPeople(view);
    const [avery, blake] = await panel.findAllByRole("listitem");
    expect(avery?.textContent).toContain(ASSOCIATED);
    expect(avery?.textContent).toContain(NO_ACCESS);
    expect(avery?.textContent).not.toContain(MAY_USE);
    expect(
      [...(avery?.querySelectorAll("time") ?? [])].map((time) =>
        time.getAttribute("datetime"),
      ),
    ).toEqual(["2026-12-21T09:00:00Z", "2027-02-01T12:00:00Z"]);
    expect(blake?.textContent).toContain(MAY_USE);
    expect(blake?.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(blake?.textContent).not.toContain(ASSOCIATED);
    expect(panel.queryAllByRole("button")).toEqual([]);
  });

  it("tells an ended and a later association from a present one", async () => {
    people = () =>
      says(
        peoplePage([
          person(
            1,
            "Avery Stone",
            takesPart({
              endsAt: "2026-12-22T09:00:00Z",
              reason: "recorded_in_error",
            }),
          ),
          person(
            2,
            "Blake Reed",
            takesPart({ startsAt: "2027-01-01T09:00:00Z" }),
          ),
        ]),
      );
    const view = show(VIEW);
    const panel = await openPeople(view);
    const [avery, blake] = await panel.findAllByRole("listitem");
    expect(avery?.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(avery?.textContent).toContain("Recorded in error");
    expect(blake?.textContent).toContain(
      "Not associated with this support balance yet",
    );
  });

  it("adds a person with both answers in one request, then says so", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    expect(panel.getByText(LAST_LINE)).toBeTruthy();
    expect(view.container.textContent).not.toMatch(PROHIBITED);
    save = () => says(saved({ association: "started", access: "given" }));
    people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    press(panel, "Save");
    await expect(panel.findByRole("listitem")).resolves.toBeTruthy();
    expect(sent).toEqual([
      {
        action: "add",
        supportAssignmentId: EAST,
        workerId: id(4),
        associate: true,
        giveAccess: true,
        commandId: z.string().parse(sent[0]?.commandId),
      },
    ]);
    expect(
      panel.getByText(
        "Avery Stone is associated with this support balance. Avery Stone can use the Support Workspace.",
      ),
    ).toBeTruthy();
    expect(panel.queryByRole("form")).toBeNull();
    expect(document.activeElement).toBe(
      panel.getByRole("heading", { name: opener("East field") }),
    );
  });

  it("answers neither question for the person who adds, and says what is missing", async () => {
    const view = show();
    const panel = await openAdd(view);
    expect(
      panel
        .getAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-checked")),
    ).toEqual(["false", "false"]);
    press(panel, "Save");
    const summary = await panel.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(
      within(summary)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Choose a missionary.", "Choose at least one."]);
    fireEvent.click(
      within(summary).getByRole("link", { name: "Choose at least one." }),
    );
    expect(document.activeElement).toBe(
      panel.getByRole("checkbox", { name: ASSOCIATED }),
    );
    expect(sent).toEqual([]);
  });

  it("offers nobody who is already on the list", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Add a person");
    await openMissionaries(view);
    expect(
      (await view.findAllByRole("option")).map((option) => option.textContent),
    ).toEqual(["Blake Reed"]);
  });

  it("saves the association and says plainly when the person has no sign-in", async () => {
    workers = () => says({ workers: [worker(1, "Avery Stone", false)] });
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    expect(panel.getByText(/This person has no sign-in yet/u)).toBeTruthy();
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    save = () =>
      says(
        saved({
          association: "started",
          access: "blocked",
          accessProblem: "no_login",
        }),
      );
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    press(panel, "Save");
    await expect(
      panel.findByText(
        "Avery Stone is associated with this support balance. This person has no sign-in yet, so access wasn’t given.",
      ),
    ).resolves.toBeTruthy();
    expect(view.container.textContent).not.toMatch(PROHIBITED);
  });

  it("sends a chosen start with its offset, and refuses a time that has passed", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    expect(panel.queryByLabelText("Starts")).toBeNull();
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2020-01-01T09:00" } });
    press(panel, "Save");
    await expect(
      panel.findByRole("link", { name: "Choose a time that hasn’t passed." }),
    ).resolves.toBeTruthy();
    expect(sent).toEqual([]);
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    press(panel, "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.startsAt).toBe(new Date(2099, 0, 1, 9).toISOString());
  });

  it("ends an association with a reason, and says that sight goes on, with the other control beside it", async () => {
    people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    const view = show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "End association of Avery Stone");

    const form = within(
      await panel.findByRole("form", {
        name: "End association of Avery Stone",
      }),
    );

    expect(
      form.getByText("Ending this doesn’t change what they can see."),
    ).toBeTruthy();
    expect(form.getByText(MAY_USE)).toBeTruthy();
    expect(form.getByRole("button", { name: "Withdraw access" })).toBeTruthy();
    expect(form.getByText(LAST_LINE)).toBeTruthy();
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await expect(
      form.findByRole("link", { name: "Choose a reason." }),
    ).resolves.toBeTruthy();
    expect(sent).toEqual([]);
    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      action: "end_association",
      supportAssignmentId: EAST,
      participantId: id(9),
      reason: "recorded_in_error",
    });
    expect(sent[0]).not.toHaveProperty("endsAt");
  });

  it("withdraws access from the end review, and says the association goes on", async () => {
    people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    const view = show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "End association of Avery Stone");
    press(panel, "Withdraw access");

    const form = within(
      await panel.findByRole("form", {
        name: "Withdraw access of Avery Stone",
      }),
    );

    expect(
      form.getByText("Withdrawing access doesn’t end their association."),
    ).toBeTruthy();
    expect(form.getByText(LAST_LINE)).toBeTruthy();
    save = () => says(saved({ access: "withdrawn" }));
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    fireEvent.click(form.getByRole("button", { name: "Withdraw access" }));
    await expect(
      panel.findByText("Avery Stone can’t use the Support Workspace any more."),
    ).resolves.toBeTruthy();
    expect(sent).toEqual([
      {
        action: "withdraw_access",
        supportAssignmentId: EAST,
        membershipId: id(8),
        commandId: z.string().parse(sent[0]?.commandId),
      },
    ]);
  });

  it("gives access to a person on the list without touching the association", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Give access to Avery Stone");
    save = () => says(saved({ access: "given" }));
    fireEvent.click(panel.getByRole("button", { name: "Give access" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      action: "add",
      workerId: id(4),
      associate: false,
      giveAccess: true,
    });
    expect(asked).not.toContain(WORKERS);
  });

  it("keeps the answers and says why when the server refuses, then uses a new command id", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);

    const reason =
      "This person has no sign-in yet, so they can’t be given access. Nothing changed.";

    save = () => says({ code: "no_login", error: reason }, 409);
    press(panel, "Save");
    await expect(panel.findByText(reason)).resolves.toBeTruthy();
    expect(panel.getByText("It wasn’t saved")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(panel.getByRole("alert")),
    );
    save = () => says(saved({ access: "given" }));
    press(panel, "Save");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
  });

  it("leaves the focus in the password question, then on Save to try again", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    save = () =>
      Promise.resolve(
        Response.json(
          {
            code: "FRESH_PROOF_REQUIRED",
            error: "Confirm your identity to continue.",
          },
          { status: 403, headers: { "x-asym-fresh-proof": "password" } },
        ),
      );

    const reading = Promise.withResolvers<Response>();
    people = () => reading.promise;

    const again = panel.getByRole("button", { name: "Save" });
    again.focus();
    fireEvent.click(again);

    const password = await view.findByLabelText("Current password");
    await waitFor(() => expect(document.activeElement).toBe(password));
    expect(again.textContent).toBe("Saving…");
    expect(again.getAttribute("aria-disabled")).toBe("true");
    expect(again.hasAttribute("disabled")).toBe(false);
    expect(again.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(again);
    expect(sent).toHaveLength(1);
    reading.resolve(Response.json(peoplePage()));
    await panel.findByText("Confirm your identity to continue.");
    await waitFor(() => expect(again.textContent).toBe("Save"));
    expect(again.hasAttribute("data-disabled")).toBe(false);
    expect(document.activeElement).toBe(password);

    fireEvent.change(password, { target: { value: "a phrase" } });
    fireEvent.click(view.getByRole("button", { name: "Confirm identity" }));
    fireEvent.click(await view.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.activeElement).toBe(again));

    save = () => says(saved({ access: "given" }));
    fireEvent.click(again);
    await expect(
      panel.findByText("Avery Stone can use the Support Workspace."),
    ).resolves.toBeTruthy();
  });

  it("repeats the very same command after an unknown outcome", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await expect(
      panel.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(sent[1]).toEqual(sent[0]);
  });

  it("keeps the saved message and marks the list as old when it can’t be read again", async () => {
    people = () => says(peoplePage([person(2, "Blake Reed")]));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByRole("listitem");
    press(panel, "Add a person");
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    people = () => says({ error: "x" }, 503);
    press(panel, "Save");
    await expect(
      panel.findByText("Avery Stone is associated with this support balance."),
    ).resolves.toBeTruthy();
    expect(panel.getByText("Couldn’t refresh the people")).toBeTruthy();
    expect(panel.getByRole("listitem").textContent).toContain("Blake Reed");
  });

  it("offers no step again on a list it could not read again after a saved change", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Give access to Avery Stone");
    save = () => says(saved({ access: "given" }));
    people = () => says({ error: "x" }, 503);
    press(panel, "Give access");
    await panel.findByText("Avery Stone can use the Support Workspace.");

    for (const name of [
      "Add a person",
      "Give access to Avery Stone",
      "End association of Avery Stone",
    ]) {
      expect(
        panel.getByRole("button", { name }).getAttribute("aria-disabled"),
      ).toBe("true");
    }

    people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await expect(
      panel.findByRole("button", { name: "Withdraw access of Avery Stone" }),
    ).resolves.toBeTruthy();
    expect(
      panel
        .getByRole("button", { name: "Add a person" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  it("never says nobody was added when the people can’t be read", async () => {
    people = () => says({ error: "x" }, 503);
    const view = show();
    const panel = await openPeople(view);
    await expect(
      panel.findByText("The people couldn’t load"),
    ).resolves.toBeTruthy();
    expect(panel.queryByText("Nobody has been added yet")).toBeNull();
    expect(panel.queryByRole("button", { name: "Add a person" })).toBeNull();
  });

  it("takes the names away once the server no longer answers this reader", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone")]));
    const view = show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    people = () => says({ error: "x" }, 404);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(view.queryByText("Avery Stone")).toBeNull());
    expect(panel.getByText("You can’t see these people")).toBeTruthy();
  });

  it("shows more people on request and puts the focus on the first new one", async () => {
    people = (query) =>
      query.get("before") === id(1)
        ? says(peoplePage([person(2, "Blake Reed")]))
        : says(peoplePage([person(1, "Avery Stone")], true));
    const view = show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Show more people");
    await panel.findByText("Blake Reed");
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("Blake Reed"),
    );
  });

  it("changes nothing on Cancel and gives the focus back", async () => {
    const view = show();
    const panel = await openAdd(view);
    press(panel, "Cancel");
    expect(panel.queryByRole("form")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        panel.getByRole("button", { name: "Add a person" }),
      ),
    );
    expect(sent).toEqual([]);
  });
});
