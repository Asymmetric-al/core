// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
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
import { z } from "zod";

import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { StaffProofPrompt } from "../../../../../apps/admin/app/staff-proof-prompt";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

import type { workerListEnvelopeSchema } from "@asym/api/admin/workers/envelopes";
import type {
  SupportPerson,
  SupportPersonSaved,
} from "@asym/api/field-accounts/answer";

type Association = SupportPerson["associations"][number];

type ListedWorker = z.input<typeof workerListEnvelopeSchema>["workers"][number];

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
const BETWEEN = "2026-12-23T10:10:00Z";
const LAST_LINE = "No balance moves. No closed history changes.";

const UNCHANGED =
  "Responsibilities and notification preferences stay the same.";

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
  access: [
    {
      membershipId: id(8),
      grantVersion: id(7),
      grantedAt: "2026-12-22T09:00:00Z",
    },
  ],
};

const peoplePage = (people: object[] = [], hasMore = false) => ({
  people,
  hasMore,
  observedAt: "2026-12-23T10:05:00Z",
});

const worker = (
  digit: number,
  displayName: string,
  more: Partial<ListedWorker> = {},
) => ({
  assignmentId: id(digit + 3),
  partyId: id(digit),
  displayName,
  publicAlias: null,
  securityLevel: "standard",
  securityLevelSource: "manual",
  doNotPublish: false,
  hasLegalIdentity: null,
  hasLogin: true,
  createdAt: "2026-12-01T09:00:00Z",
  ...more,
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
let assignments: () => Promise<Response>;
let sent: z.infer<typeof sentSchema>[];
let asked: string[];
let client: QueryClient;

beforeEach(() => {
  people = () => says(peoplePage());
  workers = () =>
    says({ workers: [worker(1, "Avery Stone"), worker(2, "Blake Reed")] });
  save = () => says(saved({ association: "started" }));
  assignments = () =>
    says({
      legalEntities: [],
      supportAssignments: [
        assignment(EAST, "East field"),
        assignment(WEST, "West field"),
      ],
      hasMore: false,
      observedAt: "2026-12-23T10:05:00Z",
    });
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function answerTo(url: string) {
  if (url.startsWith(PEOPLE)) {
    return people(new URL(url, "http://local.test").searchParams);
  }

  if (url.startsWith(WORKERS)) {
    return workers();
  }

  return url.startsWith(LIST)
    ? assignments()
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

async function readMissionariesAgain() {
  await act(async () => {
    await client.refetchQueries({ queryKey: ["admin", "workers"] });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
}

async function refuseAsAssociated(panel: Panel) {
  const error =
    "This person already has an association in that time. End it first, or start the new one after it ends.";

  save = () => says({ code: "already_associated", error }, 409);
  people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
  press(panel, "Save");
  await panel.findByRole("listitem");
  await waitFor(() => expect(panel.getByText("Save")).toBeTruthy());
}

const askForIdentity = () =>
  Promise.resolve(
    Response.json(
      {
        code: "FRESH_PROOF_REQUIRED",
        error: "Confirm your identity to continue.",
      },
      { status: 403, headers: { "x-asym-fresh-proof": "password" } },
    ),
  );

async function openEnd(association: Partial<Association>, name: string) {
  people = () =>
    says(peoplePage([person(1, "Avery Stone", takesPart(association))]));
  const view = show();
  const panel = await openPeople(view);
  await panel.findByRole("listitem");
  press(panel, `${name} of Avery Stone`);

  return within(
    await panel.findByRole("form", { name: `${name} of Avery Stone` }),
  );
}

const tick = (panel: Panel, name: string) =>
  fireEvent.click(panel.getByRole("checkbox", { name }));

function descriptionOf(control: HTMLElement) {
  return (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map(
      (name) =>
        document.querySelector(`#${CSS.escape(name)}`)?.textContent ?? "",
    )
    .join(" ");
}

function problemOf(control: HTMLElement) {
  return control.getAttribute("aria-invalid") === "true"
    ? descriptionOf(control)
    : null;
}

async function openAdd(view: View) {
  const panel = await openPeople(view);
  await panel.findByText("Nobody has been added yet");
  press(panel, "Add a person");
  await panel.findByRole("form", { name: "Add a person" });

  return panel;
}

async function openTimedForm(action: string) {
  people = () =>
    says(
      peoplePage([
        person(2, "Blake Reed", takesPart()),
        person(3, "Casey Smith"),
      ]),
    );
  const view = show();
  const panel = await openPeople(view);
  await panel.findByRole("button", { name: "Associate Casey Smith" });
  const ending = action === "End association";

  if (action === "Save") {
    press(panel, "Add a person");
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
  } else if (ending) {
    press(panel, "End association of Blake Reed");
    fireEvent.click(panel.getByRole("radio", { name: "Recorded in error" }));
  } else {
    press(panel, "Associate Casey Smith");
  }

  const field = panel.getByLabelText(ending ? "Ends" : "Starts");
  assert(field instanceof HTMLInputElement);

  return { panel, field, ending };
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

  it("takes a start that was cancelled for nothing, and offers to associate the person again", async () => {
    people = () =>
      says(
        peoplePage([
          person(
            1,
            "Avery Stone",
            takesPart({
              startsAt: "2099-01-01T09:00:00Z",
              endsAt: "2099-01-01T09:00:00Z",
              reason: "recorded_in_error",
            }),
          ),
        ]),
      );
    const view = show();
    const panel = await openPeople(view);
    const item = await panel.findByRole("listitem");
    expect(item.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(item.textContent).not.toContain("yet");
    expect(
      within(item)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Associate Avery Stone", "Give access to Avery Stone"]);
  });

  it("offers a new association beside a planned end, and to change that end", async () => {
    people = () =>
      says(
        peoplePage([
          person(
            1,
            "Avery Stone",
            takesPart({
              endsAt: "2099-01-01T09:00:00Z",
              reason: "no_longer_takes_part",
            }),
          ),
        ]),
      );
    const view = show();
    const panel = await openPeople(view);
    const item = await panel.findByRole("listitem");
    expect(item.textContent).toContain(ASSOCIATED);
    expect(
      within(item)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Change the end of Avery Stone",
      "Associate Avery Stone",
      "Give access to Avery Stone",
    ]);
  });

  it("tells several planned ends apart, and keeps each within reach", async () => {
    const [first] = takesPart({
      endsAt: "2099-01-01T09:00:00Z",
      reason: "no_longer_takes_part",
    }).associations;

    const [next] = takesPart({
      participantId: id(7),
      startsAt: "2099-06-01T09:00:00Z",
      endsAt: "2099-09-01T09:00:00Z",
      reason: "no_longer_takes_part",
    }).associations;

    people = () =>
      says(
        peoplePage([
          person(1, "Avery Stone", {
            associations: [next, first].flatMap((one) => one ?? []),
          }),
        ]),
      );
    const view = show();
    const panel = await openPeople(view);
    const item = within(await panel.findByRole("listitem"));
    const changes = item.getAllByRole("button", { name: /^Change the end/u });

    expect(
      changes.map((button) =>
        button.querySelector("time")?.getAttribute("datetime"),
      ),
    ).toEqual(["2099-09-01T09:00:00Z", "2099-01-01T09:00:00Z"]);
    fireEvent.click(changes[1] ?? document.body);
    await panel.findByRole("form", { name: "Change the end of Avery Stone" });
    fireEvent.click(panel.getByRole("radio", { name: "Recorded in error" }));
    press(panel, "Change the end");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.participantId).toBe(id(9));
  });

  it("moves a planned end to an earlier time only, and says so", async () => {
    const form = await openEnd(
      { endsAt: "2099-06-01T09:00:00Z", reason: "no_longer_takes_part" },
      "Change the end",
    );

    expect(
      form.getByText("An end can only be moved to an earlier time."),
    ).toBeTruthy();
    const ends = form.getByLabelText("Ends");
    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    fireEvent.change(ends, { target: { value: "2099-07-01T09:00" } });
    fireEvent.click(form.getByRole("button", { name: "Change the end" }));
    await expect(
      form.findByRole("link", {
        name: "Choose a time before the end it has now.",
      }),
    ).resolves.toBeTruthy();
    expect(sent).toEqual([]);
    fireEvent.change(ends, { target: { value: "2099-05-01T09:00" } });
    save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "Change the end" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      action: "end_association",
      participantId: id(9),
      endsAt: new Date(2099, 4, 1, 9).toISOString(),
    });
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The end of Avery Stone’s association was set to the time you chose.",
      ),
    );
  });

  it("records an empty end with an unconfirmed start without claiming that the association ran", async () => {
    const form = await openEnd(
      { startsAt: "2099-01-01T09:00:00Z" },
      "End association",
    );

    expect(
      form.getByLabelText("Ends").getAttribute("aria-describedby"),
    ).toBeTruthy();
    expect(
      form.getByText(
        "In your own time zone. Leave it empty to end an active association now or cancel one that hasn’t started.",
      ),
    ).toBeTruthy();

    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    fireEvent.change(form.getByLabelText("Ends"), {
      target: { value: "2098-01-01T09:00" },
    });
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await expect(
      form.findByRole("link", {
        name: "Choose a time after the association starts.",
      }),
    ).resolves.toBeTruthy();
    fireEvent.change(form.getByLabelText("Ends"), { target: { value: "" } });
    save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The end of Avery Stone’s association was recorded.",
      ),
    );
    expect(document.body.textContent).not.toContain("has ended");
    expect(document.body.textContent).not.toContain("won’t start");
  });

  it("explains both empty end outcomes when the start passes with the form open", async () => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2099-01-01T10:00Z"));

    const form = await openEnd(
      { startsAt: "2099-01-01T10:05:00Z" },
      "End association",
    );

    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    now.mockReturnValue(Date.parse("2099-01-01T10:10Z"));
    expect(descriptionOf(form.getByLabelText("Ends"))).toBe(
      "In your own time zone. Leave it empty to end an active association now or cancel one that hasn’t started.",
    );
    save = () => says(saved({ association: "ended" }));
    press(form, "End association");
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The end of Avery Stone’s association was recorded.",
      ),
    );
    expect(sent[0]).not.toHaveProperty("endsAt");
  });

  it("records the end without guessing when a retry waits offline through activation", async () => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2099-01-01T10:00Z"));

    const form = await openEnd(
      { startsAt: "2099-01-01T10:05:00Z" },
      "End association",
    );

    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    save = () => Promise.reject(new TypeError("offline"));
    press(form, "End association");
    await form.findByText("It may have been saved");
    save = () => says(saved({ association: "ended" }));
    window.dispatchEvent(new Event("offline"));

    try {
      press(form, "End association");
      await form.findByText("Saving…");
      expect(sent).toHaveLength(1);
      now.mockReturnValue(Date.parse("2099-01-01T10:10Z"));
    } finally {
      window.dispatchEvent(new Event("online"));
    }

    await waitFor(() =>
      expect(
        within(document.body).queryByRole("form", {
          name: "End association of Avery Stone",
        }),
      ).toBeNull(),
    );
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[1]).not.toHaveProperty("endsAt");
    expect(document.body.textContent).toContain(
      "The end of Avery Stone’s association was recorded.",
    );
  });

  it("restores the uncertainty and time of a lost command after an invalid edit", async () => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(new Date(2099, 0, 1, 8, 59).getTime());

    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    save = askForIdentity;
    press(panel, "Save");
    fireEvent.change(await view.findByLabelText("Current password"), {
      target: { value: "a phrase" },
    });
    await panel.findByText("Confirm your identity to continue.");
    fireEvent.click(view.getByRole("button", { name: "Confirm identity" }));
    fireEvent.click(await view.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    now.mockReturnValue(new Date(2099, 0, 1, 9, 20).getTime());
    fireEvent.change(starts, { target: { value: "2099-01-01T09:15" } });
    press(panel, "Save");
    await panel.findByRole("link", {
      name: "Choose a time that hasn’t passed.",
    });
    expect(sent).toHaveLength(2);
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
    expect(problemOf(starts)).toBeNull();
    expect(panel.getByText("It may have been saved")).toBeTruthy();
    save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]).toEqual(sent[0]);
    await panel.findByText(
      "Your earlier request for Avery Stone was recorded. Check the latest People & access list for current details.",
    );
  });

  it.each(["applied", "exact_replay"] as const)(
    "retries an empty end across the start and describes the %s response",
    async (outcome) => {
      const now = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.parse("2099-01-01T10:00Z"));

      const form = await openEnd(
        { startsAt: "2099-01-01T10:05:00Z" },
        "End association",
      );

      fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
      save = () => Promise.reject(new TypeError("offline"));
      press(form, "End association");
      await form.findByText("It may have been saved");
      now.mockReturnValue(Date.parse("2099-01-01T10:10Z"));
      save = () => says(saved({ outcome, association: "ended" }));
      press(form, "End association");
      await waitFor(() =>
        expect(
          within(document.body).queryByRole("form", {
            name: "End association of Avery Stone",
          }),
        ).toBeNull(),
      );
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);
      expect(sent[1]).not.toHaveProperty("endsAt");
      expect(document.body.textContent).toContain(
        outcome === "applied"
          ? "The end of Avery Stone’s association was recorded."
          : "Your earlier request for Avery Stone was recorded. Check the latest People & access list for current details.",
      );
      expect(document.body.textContent).not.toContain("won’t start");
    },
  );

  it("confirms an end after a confirmed start even when the device clock is slow", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-20T10:00Z"));
    const form = await openEnd({}, "End association");
    fireEvent.click(form.getByRole("radio", { name: "No longer takes part" }));
    save = () => says(saved({ association: "ended" }));
    press(form, "End association");
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The association of Avery Stone has ended.",
      ),
    );
    expect(sent[0]).not.toHaveProperty("endsAt");
  });

  it("says that it won’t start when the end typed is the planned start itself", async () => {
    const start = new Date(2099, 0, 1, 9).toISOString();
    const form = await openEnd({ startsAt: start }, "End association");
    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    fireEvent.change(form.getByLabelText("Ends"), {
      target: { value: "2099-01-01T09:00" },
    });
    save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The planned association of Avery Stone won’t start.",
      ),
    );
    expect(sent[0]?.endsAt).toBe(start);
  });

  it("adds a person with both answers in one request, then says so", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    expect(panel.getByText(LAST_LINE)).toBeTruthy();
    expect(panel.getByText(UNCHANGED)).toBeTruthy();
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
        "An association was recorded for Avery Stone. Avery Stone was given access to the Support Workspace.",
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
    const [summary] = await panel.findAllByRole("alert");
    assert(summary);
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
    workers = () =>
      says({ workers: [worker(1, "Avery Stone", { hasLogin: false })] });
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    expect(
      panel.getByText(
        "This person has no sign-in yet. An administrator can give them one from Workers. You can associate them now and give access later.",
      ),
    ).toBeTruthy();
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
        "An association was recorded for Avery Stone. Access wasn’t given because this person had no active missionary sign-in here.",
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
    vi.spyOn(Date, "now").mockReturnValue(new Date(2099, 0, 1, 9, 1).getTime());
    press(panel, "Save");
    expect(sent).toEqual([]);
    vi.restoreAllMocks();
    press(panel, "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.startsAt).toBe(new Date(2099, 0, 1, 9).toISOString());
    await panel.findByText(
      "The start of Avery Stone’s association was set to the time you chose.",
    );
  });

  it("marks each answer that is missing or wrong at its own control", async () => {
    const view = show();
    const panel = await openAdd(view);
    const picker = view.getByRole("combobox", { name: "Missionary" });
    const first = panel.getByRole("checkbox", { name: ASSOCIATED });
    expect(problemOf(picker)).toBeNull();
    expect(problemOf(first)).toBeNull();
    press(panel, "Save");
    await panel.findByRole("link", { name: "Choose a missionary." });
    expect(problemOf(picker)).toContain("Choose a missionary.");
    expect(problemOf(first)).toContain("Choose at least one.");
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    expect(problemOf(picker)).toBeNull();
    expect(problemOf(first)).toBeNull();
    const starts = panel.getByLabelText("Starts");
    expect(problemOf(starts)).toBeNull();
    fireEvent.change(starts, { target: { value: "2020-01-01T09:00" } });
    press(panel, "Save");
    await waitFor(() =>
      expect(problemOf(starts)).toBe("Choose a time that hasn’t passed."),
    );
  });

  it.each(["Save", "Associate", "End association"])(
    "rejects a partial date on %s and accepts a deliberately empty date",
    async (action) => {
      const { panel, field, ending } = await openTimedForm(action);

      const incomplete = vi
        .spyOn(field.validity, "badInput", "get")
        .mockReturnValue(true);

      expect(field.value).toBe("");
      press(panel, action);
      expect(problemOf(field)).toBe(
        "Enter a complete date and time or clear the field.",
      );
      expect(sent).toEqual([]);

      incomplete.mockRestore();
      fireEvent.change(field, { target: { value: "20311-12-25T14:30" } });
      expect(field.validity.badInput).toBe(false);
      expect(field.value).toBe("20311-12-25T14:30");
      press(panel, action);
      expect(problemOf(field)).toBe(
        "Enter a valid date and time with a four-digit year.",
      );
      expect(sent).toEqual([]);

      fireEvent.change(field, { target: { value: "" } });
      press(panel, action);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).not.toHaveProperty(ending ? "endsAt" : "startsAt");
    },
  );

  it.each(["Save", "Associate", "End association"])(
    "rejects a skipped local time on %s and accepts the next valid hour",
    async (action) => {
      vi.stubEnv("TZ", "America/New_York");
      vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-03-13T12:00Z"));
      const { panel, field, ending } = await openTimedForm(action);
      fireEvent.change(field, { target: { value: "2027-03-14T02:30" } });
      press(panel, action);
      expect(problemOf(field)).toBe(
        "Choose a time that exists in your time zone.",
      );
      expect(sent).toEqual([]);
      fireEvent.change(field, { target: { value: "2027-03-14T03:30" } });
      press(panel, action);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.[ending ? "endsAt" : "startsAt"]).toBe(
        "2027-03-14T07:30:00.000Z",
      );
    },
  );

  it.each(["Associate", "End association"])(
    "locks the time while %s is saving, then permits corrections",
    async (action) => {
      const { panel, field } = await openTimedForm(action);
      const answer = Promise.withResolvers<Response>();
      save = () => answer.promise;
      field.focus();
      press(panel, action);
      await panel.findByText("Saving…");
      expect(field.readOnly).toBe(true);
      expect(field.disabled).toBe(false);
      expect(document.activeElement).toBe(field);
      answer.resolve(
        Response.json({ error: "Try a different time." }, { status: 409 }),
      );
      await panel.findByText("Try a different time.");
      expect(field.readOnly).toBe(false);
      fireEvent.change(field, { target: { value: "2099-03-14T03:30" } });
      expect(panel.queryByText("Try a different time.")).toBeNull();
    },
  );

  it("locks the end reason through the list refresh and clears its refusal on a new choice", async () => {
    const { panel } = await openTimedForm("End association");
    const reading = Promise.withResolvers<Response>();
    people = () => reading.promise;
    save = () => says({ error: "Choose another reason." }, 409);
    press(panel, "End association");
    await panel.findByText("Saving…");
    const other = panel.getByRole("radio", { name: "No longer takes part" });
    fireEvent.click(other);
    expect(other.getAttribute("aria-checked")).toBe("false");
    reading.resolve(
      Response.json(peoplePage([person(2, "Blake Reed", takesPart())])),
    );
    await panel.findByText("Choose another reason.");
    fireEvent.click(other);
    expect(other.getAttribute("aria-checked")).toBe("true");
    expect(panel.queryByText("Choose another reason.")).toBeNull();
  });

  it("marks a missing reason and a wrong end at their own controls", async () => {
    const form = await openEnd({}, "End association");
    const ends = form.getByLabelText("Ends");
    fireEvent.change(ends, { target: { value: "2020-01-01T09:00" } });
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await form.findByRole("link", { name: "Choose a reason." });
    expect(problemOf(form.getByRole("radiogroup", { name: "Reason" }))).toBe(
      "Choose a reason.",
    );
    expect(problemOf(ends)).toBe("Choose a time that hasn’t passed.");
  });

  it("sends no start for somebody it doesn’t associate", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    fireEvent.change(panel.getByLabelText("Starts"), {
      target: { value: "2099-01-01T09:00" },
    });
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    press(panel, "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ associate: false, giveAccess: true });
    expect(sent[0]).not.toHaveProperty("startsAt");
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
    expect(form.getByText(UNCHANGED)).toBeTruthy();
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

  it.each([
    { change: "removed", before: mayUse, after: {} },
    { change: "added", before: {}, after: mayUse },
    {
      change: "replaced",
      before: mayUse,
      after: {
        access: mayUse.access.map((grant) => ({
          ...grant,
          grantVersion: id(6),
        })),
      },
    },
  ])(
    "flags access $change while reviewing an end and keeps the draft",
    async ({ before, after }) => {
      const list = (grants: Partial<Pick<SupportPerson, "access">>) =>
        says(
          peoplePage([person(1, "Avery Stone", { ...takesPart(), ...grants })]),
        );

      people = () => list(before);
      const view = show();
      const panel = await openPeople(view);
      fireEvent.click(
        await panel.findByRole("button", {
          name: "End association of Avery Stone",
        }),
      );
      const form = within(panel.getByRole("form"));
      const reason = form.getByRole("radio", { name: "Recorded in error" });
      fireEvent.click(reason);
      people = () => list(after);
      fireEvent.click(view.getByRole("button", { name: "Refresh" }));
      await form.findByText(
        "Access changed. Cancel and review the latest list before withdrawing access.",
      );
      expect(form.queryByText(NO_ACCESS)).toBeNull();
      expect(form.queryByText(MAY_USE)).toBeNull();
      expect(
        form.queryByRole("button", { name: "Withdraw access" }),
      ).toBeNull();
      expect(reason.getAttribute("aria-checked")).toBe("true");
      expect(sent).toEqual([]);
    },
  );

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
    expect(form.getByText(UNCHANGED)).toBeTruthy();
    save = () => says(saved({ access: "withdrawn" }));
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    fireEvent.click(form.getByRole("button", { name: "Withdraw access" }));
    await expect(
      panel.findByText(
        "Access to the Support Workspace was withdrawn from Avery Stone.",
      ),
    ).resolves.toBeTruthy();
    expect(sent).toEqual([
      {
        action: "withdraw_access",
        supportAssignmentId: EAST,
        membershipId: id(8),
        grantVersion: id(7),
        commandId: z.string().parse(sent[0]?.commandId),
      },
    ]);
  });

  it.each([
    {
      action: "Withdraw access",
      open: "Withdraw access of Avery Stone",
      access: "withdrawn",
      before: mayUse,
      after: {
        access: mayUse.access.map((grant) => ({
          ...grant,
          grantVersion: id(6),
        })),
      },
      current: MAY_USE,
    },
    {
      action: "Give access",
      open: "Give access to Avery Stone",
      access: "given",
      before: {},
      after: {},
      current: NO_ACCESS,
    },
  ] as const)(
    "confirms the earlier request when access was $access and then reversed",
    async ({ action, open, access, before, after, current }) => {
      const list = (grants: Partial<Pick<SupportPerson, "access">>) =>
        says(
          peoplePage([person(1, "Avery Stone", { ...takesPart(), ...grants })]),
        );

      people = () => list(before);
      const panel = await openPeople(show());
      fireEvent.click(await panel.findByRole("button", { name: open }));
      save = () => Promise.reject(new TypeError("offline"));
      people = () => list(access === "given" ? mayUse : {});
      press(panel, action);
      await panel.findByText("It may have been saved");
      expect(panel.getByRole("listitem").textContent).toContain(
        access === "given" ? MAY_USE : NO_ACCESS,
      );

      people = () => list(after);
      save = () => says(saved({ outcome: "exact_replay", access }));
      press(panel, action);
      await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
      expect(sent[1]).toEqual(sent[0]);
      expect(panel.getByRole("listitem").textContent).toContain(current);
      expect(panel.getByRole("status").textContent).toBe(
        "Your earlier request for Avery Stone was recorded. Check the latest People & access list for current details.",
      );
    },
  );

  it.each([
    {
      action: "Give access",
      open: "Give access to Avery Stone",
      access: "given",
      grants: {},
      current: NO_ACCESS,
      receipt: "Avery Stone was given access to the Support Workspace.",
    },
    {
      action: "Withdraw access",
      open: "Withdraw access of Avery Stone",
      access: "withdrawn",
      grants: mayUse,
      current: MAY_USE,
      receipt:
        "Access to the Support Workspace was withdrawn from Avery Stone.",
    },
  ] as const)(
    "describes the applied $access change when the next read shows the opposite",
    async ({ action, open, access, grants, current, receipt }) => {
      people = () => says(peoplePage([person(1, "Avery Stone", grants)]));
      const panel = await openPeople(show());
      fireEvent.click(await panel.findByRole("button", { name: open }));
      save = () => says(saved({ access }));
      press(panel, action);
      await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
      expect(panel.getByRole("status").textContent).toBe(receipt);
      expect(panel.getByRole("listitem").textContent).toContain(current);
    },
  );

  it("keeps the reviewed grant on the form when the list refreshes", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone", mayUse)]));
    const view = show();
    const panel = await openPeople(view);
    fireEvent.click(
      await panel.findByRole("button", {
        name: "Withdraw access of Avery Stone",
      }),
    );

    const form = within(
      await panel.findByRole("form", {
        name: "Withdraw access of Avery Stone",
      }),
    );

    const reason =
      "Access changed. Cancel and review the latest access before trying again.";

    save = () => says({ code: "grant_changed", error: reason }, 409);
    people = () =>
      says(
        peoplePage([
          person(1, "Avery Stone", {
            access: mayUse.access.map((grant) => ({
              ...grant,
              grantVersion: id(6),
            })),
          }),
        ]),
      );
    press(form, "Withdraw access");
    await form.findByText(reason);
    expect(sent[0]).toMatchObject({ grantVersion: id(7) });
    press(form, "Cancel");
    press(panel, "Withdraw access of Avery Stone");
    press(panel, "Withdraw access");
    await waitFor(() => expect(sent[1]).toMatchObject({ grantVersion: id(6) }));
  });

  it("gives access to a person on the list without touching the association", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Give access to Avery Stone");
    expect(panel.getByText(UNCHANGED)).toBeTruthy();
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
      "This person has no active missionary sign-in here, so access wasn’t given.";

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

  it("clears a refusal only once the submitted draft changes", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    save = () => says({ code: "no_login", error: "Sign-in required." }, 409);
    press(panel, "Save");
    await panel.findByText("Sign-in required.");
    await readMissionariesAgain();
    expect(panel.getByText("Sign-in required.")).toBeTruthy();
    tick(panel, MAY_USE);
    tick(panel, ASSOCIATED);
    expect(panel.queryByText("Sign-in required.")).toBeNull();
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
  });

  it("leaves the focus in the password question, then on Save to try again", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    save = askForIdentity;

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
    expect(panel.getByText("It wasn’t saved")).toBeTruthy();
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
      panel.findByText(
        "Avery Stone was given access to the Support Workspace.",
      ),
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

  it("reports a partially successful retry without claiming access is still blocked", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    save = () =>
      says(
        saved({
          outcome: "exact_replay",
          association: "started",
          access: "blocked",
          accessProblem: "no_login",
        }),
      );
    press(panel, "Save");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(panel.getByRole("listitem").textContent).toContain(MAY_USE);
    expect(panel.getByRole("status").textContent).toBe(
      "Your earlier request recorded the association for Avery Stone without granting workspace access. Check the latest People & access list for current details.",
    );
    expect(sent[1]).toEqual(sent[0]);
  });

  it("lets a lost answer be asked for again after the chosen time has passed", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    fireEvent.change(panel.getByLabelText("Starts"), {
      target: { value: "2099-01-01T09:00" },
    });
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    vi.spyOn(Date, "now").mockReturnValue(new Date(2099, 0, 1, 9, 1).getTime());
    save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    vi.restoreAllMocks();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
  });

  it("holds a time that was changed after a lost answer against the clock of now", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    vi.spyOn(Date, "now").mockReturnValue(
      new Date(2099, 0, 1, 9, 20).getTime(),
    );
    fireEvent.change(starts, { target: { value: "2099-01-01T09:15" } });
    press(panel, "Save");
    vi.restoreAllMocks();
    await expect(
      panel.findByRole("link", { name: "Choose a time that hasn’t passed." }),
    ).resolves.toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it("says that it wasn’t saved once the server refuses after a lost answer", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");

    for (const refusal of [
      () => says({ code: "no_login", error: "No sign-in here." }, 409),
      askForIdentity,
    ]) {
      save = refusal;
      press(panel, "Save");
      await expect(panel.findByText("It wasn’t saved")).resolves.toBeTruthy();
      expect(panel.queryByText("It may have been saved")).toBeNull();
    }
  });

  it("sends a new command once the time was changed after a lost answer", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    fireEvent.change(starts, { target: { value: "2099-01-02T09:00" } });
    press(panel, "Save");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.startsAt).not.toBe(sent[0]?.startsAt);
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
  });

  it.each([
    ["saved", "Avery Stone was given access to the Support Workspace."],
    ["refused", "It wasn’t saved"],
  ])(
    "takes no change while a save is running, so a person is %s under their own name",
    async (outcome, words) => {
      const view = show();
      const panel = await openAdd(view);
      await pick(view, "Avery Stone");
      tick(panel, ASSOCIATED);
      tick(panel, MAY_USE);
      const answer = Promise.withResolvers<Response>();
      save = () => answer.promise;
      const starts = panel.getByLabelText("Starts");
      starts.focus();
      press(panel, "Save");
      await panel.findByRole("button", { name: "Saving…" });
      expect(starts.hasAttribute("readonly")).toBe(true);
      expect(starts.hasAttribute("disabled")).toBe(false);
      expect(document.activeElement).toBe(starts);
      tick(panel, MAY_USE);
      expect(
        panel
          .getByRole("checkbox", { name: MAY_USE })
          .getAttribute("aria-checked"),
      ).toBe("true");
      const picker = view.getByRole("combobox", { name: "Missionary" });
      fireEvent.click(picker);
      fireEvent.click(await view.findByRole("option", { name: "Blake Reed" }));
      expect(picker.textContent).toContain("Avery Stone");
      answer.resolve(
        outcome === "saved"
          ? Response.json(saved({ access: "given" }))
          : Response.json({ code: "no_login", error: "No." }, { status: 409 }),
      );
      await expect(panel.findByText(words)).resolves.toBeTruthy();
      expect(view.container.textContent).toContain("Avery Stone");
      expect(view.container.textContent).not.toContain("Blake Reed");
    },
  );

  it("keeps the command of a lost answer through a password question", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    save = askForIdentity;
    press(panel, "Save");
    fireEvent.change(await view.findByLabelText("Current password"), {
      target: { value: "a phrase" },
    });
    await panel.findByText("Confirm your identity to continue.");
    expect(panel.getByText("It may have been saved")).toBeTruthy();
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Confirm identity" }));
    fireEvent.click(await view.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    tick(panel, MAY_USE);
    tick(panel, ASSOCIATED);
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
    expect(panel.queryByText("Confirm your identity to continue.")).toBeNull();
    expect(
      panel.getByText(
        "Your earlier request may have been saved. Check the list before sending a different request.",
      ),
    ).toBeTruthy();
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    expect(panel.getByText("It may have been saved")).toBeTruthy();
    save = () => says(saved({ outcome: "exact_replay", access: "given" }));
    fireEvent.click(await panel.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(new Set(sent.map(({ commandId }) => commandId)).size).toBe(1);
  });

  it("goes on naming the person it will save when they have come onto the list meanwhile", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    await refuseAsAssociated(panel);
    const picker = view.getByRole("combobox", { name: "Missionary" });
    expect(picker.textContent).toContain("Avery Stone");
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    save = () => says(saved({ access: "given" }));
    press(panel, "Save");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ workerId: id(4), giveAccess: true });
  });

  it("repeats the very same command after a lost answer that did reach the list", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    save = () => Promise.reject(new TypeError("offline"));
    people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    await panel.findByRole("listitem");
    expect(
      view.getByRole("combobox", { name: "Missionary" }).textContent,
    ).toContain("Avery Stone");
    save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await expect(
      panel.findByText(
        "Your earlier request for Avery Stone was recorded. Check the latest People & access list for current details.",
      ),
    ).resolves.toBeTruthy();
    expect(sent[1]).toEqual(sent[0]);
  });

  it("keeps the chosen person when the missionaries can’t be read again, or no longer name them", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");

    for (const answer of [
      () => says({ error: "x" }, 503),
      () => says({ workers: [worker(2, "Blake Reed")] }),
    ]) {
      workers = answer;
      const before = asked.filter((url) => url === WORKERS).length;
      await readMissionariesAgain();
      expect(asked.filter((url) => url === WORKERS)).toHaveLength(before + 1);
      expect(panel.queryByText("The missionaries couldn’t load.")).toBeNull();
      expect(
        view.getByRole("combobox", { name: "Missionary" }).textContent,
      ).toContain("Avery Stone");
    }
  });

  it("says that the missionaries couldn’t load when none were ever read", async () => {
    workers = () => says({ error: "x" }, 503);
    const view = show();
    const panel = await openAdd(view);
    await expect(
      panel.findByText("The missionaries couldn’t load."),
    ).resolves.toBeTruthy();
  });

  it("names a protected person in the saved message as the list does", async () => {
    workers = () =>
      says({
        workers: [
          worker(1, "Avery Stone", {
            publicAlias: "Sam",
            securityLevel: "high_risk",
          }),
          worker(2, "Blake Reed", { securityLevel: "restricted" }),
          worker(3, "Casey Lane", { securityLevel: "sensitive" }),
        ],
      });
    const view = show();
    const panel = await openPeople(view);

    for (const [real, shown] of [
      ["Avery Stone", "Sam"],
      ["Blake Reed", "Name withheld"],
      ["Casey Lane", "Casey Lane"],
    ] as const) {
      fireEvent.click(
        await panel.findByRole("button", { name: "Add a person" }),
      );
      await pick(view, real);
      tick(panel, ASSOCIATED);
      press(panel, "Save");
      await expect(
        panel.findByText(`An association was recorded for ${shown}.`),
      ).resolves.toBeTruthy();
    }
  });

  it.each([
    ["was saved", () => says(saved({ association: "started" })), 0],
    ["was refused", () => says({ error: "Not possible now." }, 409), 1],
  ])(
    "waits for the list of people alone once a change %s, and still reads the rest again",
    async (_outcome, answer, formsLeft) => {
      const view = show();
      const panel = await openAdd(view);
      await pick(view, "Avery Stone");
      tick(panel, ASSOCIATED);
      save = answer;
      people = () => says(peoplePage([person(1, "Avery Stone", takesPart())]));
      assignments = () => new Promise(() => {});
      asked = [];
      press(panel, "Save");
      await panel.findByRole("listitem");
      await waitFor(() => expect(panel.queryByText("Saving…")).toBeNull());
      expect(panel.queryAllByRole("form")).toHaveLength(formsLeft);
      expect(asked).toContain(LIST);
    },
  );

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
      panel.findByText("An association was recorded for Avery Stone."),
    ).resolves.toBeTruthy();
    expect(panel.getByText("Couldn’t refresh the people")).toBeTruthy();
    expect(panel.getByRole("listitem").textContent).toContain("Blake Reed");
  });

  it("blocks an open withdrawal on a stale list and keeps the reviewed grant after refresh", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone", mayUse)]));
    const view = show();
    const panel = await openPeople(view);
    fireEvent.click(
      await panel.findByRole("button", {
        name: "Withdraw access of Avery Stone",
      }),
    );
    people = () => says({ error: "x" }, 503);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await panel.findByText("Couldn’t refresh the people");
    const submit = panel.getByRole("button", { name: "Withdraw access" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(submit);
      fireEvent.submit(panel.getByRole("form"));
    });
    expect(sent).toEqual([]);

    people = () =>
      says(
        peoplePage([
          person(1, "Avery Stone", {
            access: mayUse.access.map((grant) => ({
              ...grant,
              grantVersion: id(6),
            })),
          }),
        ]),
      );
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(submit.getAttribute("aria-disabled")).not.toBe("true"),
    );
    fireEvent.click(submit);
    await waitFor(() => expect(sent[0]).toMatchObject({ grantVersion: id(7) }));
  });

  it("allows only the same unanswered command while the list is stale", async () => {
    const view = show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    save = () => Promise.reject(new TypeError("offline"));
    people = () => says({ error: "x" }, 503);
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    await panel.findByText("Couldn’t refresh the people");
    tick(panel, MAY_USE);
    expect(
      panel.getByRole("button", { name: "Save" }).getAttribute("aria-disabled"),
    ).toBe("true");
    await act(async () => {
      fireEvent.submit(panel.getByRole("form"));
    });
    expect(sent).toHaveLength(1);

    tick(panel, MAY_USE);
    save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(sent[1]).toEqual(sent[0]);
    expect(panel.getByText("Couldn’t refresh the people")).toBeTruthy();
    expect(panel.getByRole("status").textContent).toContain(
      "Your earlier request",
    );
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
    await panel.findByText(
      "Avery Stone was given access to the Support Workspace.",
    );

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

  it.each(["failed", "cancelled"])(
    "keeps names and the open form hidden after a denied page and a %s reread",
    async (outcome) => {
      people = () => says(peoplePage([person(1, "Avery Stone", mayUse)], true));
      const view = show();
      const panel = await openPeople(view);
      await panel.findByRole("listitem");
      press(panel, "Withdraw access of Avery Stone");
      await panel.findByRole("form");

      const recovery = Promise.withResolvers<Response>();
      people = (query) =>
        query.has("before") ? says({ error: "x" }, 403) : recovery.promise;
      press(panel, "Show more people");
      await panel.findByText("You can’t see these people");
      expect(panel.queryByRole("listitem")).toBeNull();
      expect(panel.queryByRole("form")).toBeNull();
      expect(view.container.textContent).not.toContain("Avery Stone");
      expect(asked.filter((url) => url.startsWith(PEOPLE))).toHaveLength(3);

      if (outcome === "cancelled") {
        await act(() => client.cancelQueries());
      } else {
        recovery.resolve(Response.json({ error: "x" }, { status: 503 }));
      }

      await waitFor(() => expect(client.isFetching()).toBe(0));
      people = () => says({ error: "x" }, 503);
      await act(() => client.refetchQueries());
      expect(panel.getByText("You can’t see these people")).toBeTruthy();
      expect(view.container.textContent).not.toContain("Avery Stone");
      expect(panel.queryByRole("button", { name: "Add a person" })).toBeNull();

      people = () => says(peoplePage([person(2, "Blake Reed")]));
      fireEvent.click(view.getByRole("button", { name: "Refresh" }));
      await waitFor(() =>
        expect(panel.getByRole("listitem").textContent).toContain("Blake Reed"),
      );
      expect(panel.queryByRole("form")).toBeNull();
      expect(view.container.textContent).not.toContain("Avery Stone");
      expect(panel.getByRole("button", { name: "Add a person" })).toBeTruthy();
      expect(sent).toEqual([]);
    },
  );

  it("discards the open form when a denied page is immediately followed by a new list", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone", mayUse)], true));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByRole("listitem");
    press(panel, "Withdraw access of Avery Stone");
    await panel.findByRole("form");

    people = (query) =>
      query.has("before")
        ? says({ error: "x" }, 403)
        : says(peoplePage([person(2, "Blake Reed")]));
    press(panel, "Show more people");
    await waitFor(() =>
      expect(panel.getByRole("listitem").textContent).toContain("Blake Reed"),
    );
    expect(panel.queryByRole("form")).toBeNull();
    expect(view.container.textContent).not.toContain("Avery Stone");
    expect(sent).toEqual([]);
  });

  it("drops a named receipt on denial and stays closed across a failed refresh", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone")]));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByRole("listitem");
    press(panel, "Give access to Avery Stone");
    save = () => says(saved({ access: "given" }));
    press(panel, "Give access");
    await waitFor(() =>
      expect(panel.getByRole("status").textContent).toContain("Avery Stone"),
    );
    people = () => says({ error: "x" }, 403);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await panel.findByText("You can’t see these people");
    expect(view.container.textContent).not.toContain("Avery Stone");
    people = () => says({ error: "x" }, 503);
    await act(() => client.refetchQueries());
    expect(panel.getByText("You can’t see these people")).toBeTruthy();
    expect(view.container.textContent).not.toContain("Avery Stone");
    people = () => says(peoplePage([person(2, "Blake Reed")]));
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(panel.getByRole("listitem").textContent).toContain("Blake Reed"),
    );
    expect(view.container.textContent).not.toContain("Avery Stone");
  });

  it("keeps pagination and changes locked until the full list refresh succeeds", async () => {
    const first = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())], true));

    people = first;
    const view = show();
    const panel = await openPeople(view);
    await panel.findByRole("button", { name: "Show more people" });
    people = () => says({ error: "x" }, 503);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await panel.findByText("Couldn’t refresh the people");
    const more = panel.getByRole("button", { name: "Show more people" });
    const add = panel.getByRole("button", { name: "Add a person" });
    await act(async () => {
      fireEvent.click(more);
    });
    expect(asked.some((url) => url.includes("before="))).toBe(false);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(panel.getByText("Couldn’t refresh the people")).toBeTruthy();
    people = (query) =>
      query.has("before")
        ? says(peoplePage([person(2, "Blake Reed")]))
        : first();
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(more.getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(add.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(more);
    await waitFor(() => expect(panel.getAllByRole("listitem")).toHaveLength(2));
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

  it("judges each person by the clock of the reading that named them", async () => {
    people = (query) =>
      query.get("before") === id(1)
        ? says({
            ...peoplePage([
              person(2, "Blake Reed", takesPart({ endsAt: BETWEEN })),
            ]),
            observedAt: "2026-12-23T10:20:00Z",
          })
        : says(
            peoplePage(
              [person(1, "Avery Stone", takesPart({ endsAt: BETWEEN }))],
              true,
            ),
          );
    const panel = await openPeople(show());
    await panel.findByRole("listitem");
    press(panel, "Show more people");
    await waitFor(() => expect(panel.getAllByRole("listitem")).toHaveLength(2));
    const [avery, blake] = panel.getAllByRole("listitem");
    expect(avery?.textContent).toContain(ASSOCIATED);
    expect(blake?.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(
      panel.getByRole("button", { name: "Change the end of Avery Stone" }),
    ).toBeTruthy();
    expect(
      panel.queryByRole("button", { name: "Change the end of Blake Reed" }),
    ).toBeNull();
  });

  it("reads the list again from the start when the last person shown has gone from it", async () => {
    people = (query) =>
      query.has("before")
        ? says({ error: "x" }, 404)
        : says(
            peoplePage(
              asked.some((url) => url.includes("before="))
                ? [person(2, "Blake Reed")]
                : [person(1, "Avery Stone")],
              true,
            ),
          );
    const view = show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    const said: string[] = [];

    const observer = new MutationObserver(() => {
      said.push(view.container.textContent);
    });

    observer.observe(view.container, { childList: true, subtree: true });
    press(panel, "Show more people");
    await panel.findByText("Blake Reed");
    observer.disconnect();
    expect(said.join(" ")).not.toMatch(
      /You can’t see these people|couldn’t load|Couldn’t refresh/u,
    );
    await waitFor(() =>
      expect(
        panel
          .getByRole("button", { name: "Show more people" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
  });

  it("takes the names away when showing more proves that the reader lost the right", async () => {
    people = () => says(peoplePage([person(1, "Avery Stone")], true));
    const view = show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    people = () => says({ error: "x" }, 404);
    press(panel, "Show more people");
    await expect(
      panel.findByText("You can’t see these people"),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Avery Stone")).toBeNull();
  });

  it("tells a reader who can’t change the list who adds people", async () => {
    const words = "Finance staff add people and give access.";
    const reader = show(VIEW);
    const panel = await openPeople(reader);
    await panel.findByText("Nobody has been added yet");
    expect(panel.getByText(words)).toBeTruthy();
    cleanup();
    const manager = show();
    const managed = await openPeople(manager);
    await managed.findByText("Nobody has been added yet");
    expect(managed.queryByText(words)).toBeNull();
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
