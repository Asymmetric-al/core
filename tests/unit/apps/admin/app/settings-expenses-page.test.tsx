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
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import ExpensesPage from "../../../../../apps/admin/app/(app)/settings/expenses/page-client";
import SettingsPage from "../../../../../apps/admin/app/(app)/settings/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  ExpenseProgramAnswer,
  ExpenseProgramSetup,
} from "@asym/api/field-accounts/expenses/program-answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ENTITY = "22222222-2222-4222-8222-222222222222";
const SECOND = "33333333-3333-4333-8333-333333333333";
const THIRD = "66666666-6666-4666-8666-666666666666";
const RITA = "44444444-4444-4444-8444-444444444444";
const OMAR = "55555555-5555-4555-8555-555555555555";

const TODAY = "2027-03-10";

const off: ExpenseProgramSetup = {
  legalEntityId: ENTITY,
  version: 0,
  current: null,
  planned: null,
  canStart: true,
  timeZone: "America/New_York",
  today: TODAY,
  currency: "usd",
  reviewers: [
    { reviewerId: OMAR, name: "Omar Diaz", problem: null },
    { reviewerId: RITA, name: "Rita Chen", problem: null },
  ],
  observedAt: "2027-03-10T15:00:00Z",
};

const on: ExpenseProgramSetup = {
  ...off,
  version: 1,
  current: {
    state: "on",
    startsOn: "2027-03-01",
    currency: "usd",
    reviewerId: RITA,
  },
};

const answerOf = (setup: ExpenseProgramSetup | null): ExpenseProgramAnswer => ({
  legalEntities: [{ id: ENTITY, name: "Quiet Org Inc." }],
  setup,
});

const RIGHTS = [
  "expenses.manage_program",
  "expenses.activate_program",
  "expenses.assign_reviewer",
  "expenses.cancel_program",
];

const planned = (startsOn: string, reviewerId = RITA) => ({
  state: "on" as const,
  startsOn,
  currency: "usd",
  reviewerId,
});

const offFrom = (startsOn: string) => ({
  state: "off" as const,
  startsOn,
  currency: null,
  reviewerId: null,
});

let stored: ExpenseProgramAnswer;
let readFails = false;
let denied: number | null = null;
let onRead: ((url: string) => Response | undefined) | null = null;
const reads = vi.fn<(url: string) => void>();

const commandSchema = z.strictObject({
  legalEntityId: z.string(),
  expectedVersion: z.number(),
  state: z.string(),
  expectedTimeZone: z.string().optional(),
  expectedCurrency: z.string().optional(),
  startsOn: z.string().optional(),
  reviewerId: z.string().optional(),
  commandId: z.uuid(),
});

const write =
  vi.fn<
    (body: z.infer<typeof commandSchema>) => Response | Promise<Response>
  >();

let client: QueryClient;

const saved = (state: "on" | "off", version: number, startsOn = TODAY) =>
  Response.json({
    outcome: "applied",
    state,
    version,
    startsOn,
    superseded: false,
  });

const replayed = (state: "on" | "off", version: number, superseded: boolean) =>
  Response.json({
    outcome: "exact_replay",
    state,
    version,
    startsOn: TODAY,
    superseded,
  });

const lost = () => new Response("", { status: 502 });

const UNKNOWN = "It may have been saved";
const CHANGED = "The setup has changed since";

const press = async (name: string) => {
  await waitFor(() => expect(button(name)).toHaveProperty("disabled", false));
  fireEvent.click(button(name));
};

const turnOff = async () => {
  await press("Turn off");
  fireEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Turn off",
    }),
  );
};

const refused = (code: string, error: string) =>
  Response.json({ code, error }, { status: 409 });

function show(page = <ExpensesPage />, capabilities = RIGHTS, staleTime = 0) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (url === "/api/auth/session") {
        return Response.json({
          user: { id: "staff", email: "staff@example.test" },
        });
      }

      if (init?.method === "POST") {
        return await write(
          commandSchema.parse(JSON.parse(z.string().parse(init.body))),
        );
      }

      const address = z.string().parse(url);
      reads(address);

      const custom = onRead?.(address);

      if (custom) {
        return custom;
      }

      if (denied !== null) {
        return Response.json(
          { error: "Expenses weren’t found." },
          { status: denied },
        );
      }

      return readFails
        ? new Response("", { status: 500 })
        : Response.json(stored);
    }),
  );

  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: "staff",
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: "staff@example.test",
          role: "staff",
          capabilities,
        })}
      >
        {page}
      </MCProvider>
    </QueryClientProvider>,
  );
}

const day = () =>
  screen.getByLabelText<HTMLInputElement>(/^(?:First day|Takes effect on)$/u);

const button = (name: string) => screen.getByRole("button", { name });

const reviewer = () => screen.getByRole("combobox", { name: "Reviewer" });

async function choose(name: string) {
  fireEvent.click(reviewer());
  const option = await screen.findByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() => expect(reviewer().textContent).toContain(name));
}

const sent = (call: number) => write.mock.calls[call]?.[0];

beforeEach(() => {
  stored = answerOf(off);
  readFails = false;
  denied = null;
  onRead = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("where expenses are found", () => {
  it("lists Expenses in Settings for the people who may set it up, and for nobody else", () => {
    show(<SettingsPage />);
    expect(
      screen.getByRole("link", { name: /Expenses/u }).getAttribute("href"),
    ).toContain("/settings/expenses");
    cleanup();
    show(<SettingsPage />, [
      "expenses.review",
      "contributions.manage_settings",
    ]);
    expect(screen.getByText("Funds")).toBeTruthy();
    expect(screen.queryByText(/expense/iu)).toBeNull();
  });

  it("answers as an unknown address, and asks for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() => show(<ExpensesPage />, ["expenses.review"])).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(reads).not.toHaveBeenCalled();
  });
});

describe("the four steps", () => {
  it("say who can send, what is required, who reviews, and what turning on does", async () => {
    show();
    await screen.findByText("Off.");

    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map(({ textContent }) => textContent),
    ).toEqual([
      "1. Who can send expenses",
      "2. What is required",
      "3. Who reviews",
      "4. Review and turn on",
    ]);
    expect(
      screen.getByText(
        /take part in a support assignment of this legal entity/u,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/staff at the home office/u)).toBeTruthy();
    expect(screen.getByText("Receipts can’t be added yet.")).toBeTruthy();
    expect(screen.getByText(/time zone America\/New_York/u)).toBeTruthy();
    expect(screen.queryByText("Not available yet")).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /\b(?:approved|owed|reimbursed)\b/iu,
    );
  });

  it("turn on with the chosen reviewer and day, say so, and put focus there", async () => {
    show();
    await screen.findByText("Off.");
    expect(day().value).toBe(TODAY);
    await choose("Rita Chen");
    fireEvent.change(day(), { target: { value: "2027-04-01" } });
    write.mockImplementation(() => {
      stored = answerOf({
        ...off,
        version: 1,
        planned: {
          state: "on",
          startsOn: "2027-04-01",
          currency: "usd",
          reviewerId: RITA,
        },
      });

      return saved("on", 1, "2027-04-01");
    });
    fireEvent.click(button("Turn on"));

    const notice = await screen.findByText("Saved");
    expect(notice.closest('[role="status"]')).toBe(document.activeElement);
    expect(sent(0)).toMatchObject({
      legalEntityId: ENTITY,
      expectedVersion: 0,
      expectedTimeZone: "America/New_York",
      expectedCurrency: "usd",
      state: "on",
      startsOn: "2027-04-01",
      reviewerId: RITA,
    });
    expect(
      within(screen.getByRole("region", { name: "Now" })).getByText(
        /on\. Rita Chen reviews\./u,
      ),
    ).toBeTruthy();
    expect(button("Save changes")).toBeTruthy();
    expect(day().value).toBe("2027-04-01");
  });

  it("name each missing answer beside its field and in one list, and send nothing", async () => {
    show();
    await screen.findByText("Off.");
    fireEvent.change(day(), { target: { value: "2027-03-09" } });
    fireEvent.click(button("Turn on"));

    const list = (
      await screen.findByText("It wasn’t saved")
    ).closest<HTMLElement>('[role="alert"]');

    if (!list) {
      throw new Error("The list of problems is missing");
    }

    expect(
      within(list)
        .getAllByRole("link")
        .map(({ textContent }) => textContent),
    ).toEqual(["Choose who reviews.", "Choose today or a later day."]);
    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(day().getAttribute("aria-invalid")).toBe("true");
    expect(reviewer().getAttribute("aria-invalid")).toBe("true");

    fireEvent.click(
      within(list).getByRole("link", { name: "Choose who reviews." }),
    );
    expect(document.activeElement).toBe(reviewer());
    expect(write).not.toHaveBeenCalled();
  });

  it.each<[string, ExpenseProgramSetup]>([
    ["expenses are off", off],
    ["expenses are on", on],
    ["nobody can review", { ...off, reviewers: [] }],
    ["they are not available yet", { ...off, canStart: false }],
  ])(
    "mark the reviewer and the day as required when %s",
    async (_when, setup) => {
      stored = answerOf(setup);
      show();
      await screen.findByRole("form", { name: "Set up expenses" });
      expect(reviewer().getAttribute("aria-required")).toBe("true");
      expect(day()).toHaveProperty("required", true);
    },
  );

  it("answer an empty required day in their own words, not in the browser’s", async () => {
    stored = answerOf({ ...off, reviewers: [] });
    show();
    await screen.findByText("Off.");
    fireEvent.change(day(), { target: { value: "" } });
    expect(day().validity.valueMissing).toBe(true);
    fireEvent.click(button("Turn on"));

    const list = (await screen.findByText("It wasn’t saved")).closest(
      '[role="alert"]',
    );

    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(
      screen.getByRole("link", { name: "Choose who reviews." }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Enter the day." })).toBeTruthy();
    expect(day().getAttribute("aria-invalid")).toBe("true");
    expect(write).not.toHaveBeenCalled();
  });

  it("say Not available yet, before anything is typed, and send nothing", async () => {
    stored = answerOf({ ...off, canStart: false });
    show();
    await expect(screen.findByText("Not available yet")).resolves.toBeTruthy();
    await choose("Rita Chen");
    const turnOn = button("Turn on");
    expect(turnOn).toHaveProperty("disabled", false);
    expect(turnOn.getAttribute("aria-disabled")).toBe("true");
    turnOn.focus();
    expect(document.activeElement).toBe(turnOn);

    const describedBy = turnOn.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(screen.getByText("Not available yet.").id).toBe(describedBy);

    fireEvent.click(turnOn);
    const form = screen.getByRole("form", { name: "Set up expenses" });
    fireEvent.submit(form);
    expect(write).not.toHaveBeenCalled();
  });

  it("offer nobody who takes part in work here, and say why", async () => {
    stored = answerOf({
      ...off,
      reviewers: [
        {
          reviewerId: OMAR,
          name: "Omar Diaz",
          problem: "reviewer_could_claim",
        },
        { reviewerId: RITA, name: "Rita Chen", problem: null },
      ],
    });
    show();
    await expect(
      screen.findByText(
        /Nobody reviews expenses for work they take part in, so you can’t choose Omar Diaz\./u,
      ),
    ).resolves.toBeTruthy();
    fireEvent.click(reviewer());
    expect(
      (await screen.findByRole("option", { name: "Omar Diaz" })).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
  });

  it("say what is needed first without a time zone or a currency", async () => {
    stored = answerOf({ ...off, timeZone: null, today: null, currency: null });
    show();
    await expect(
      screen.findByText("Something is needed first"),
    ).resolves.toBeTruthy();
    expect(screen.getByText(/no time zone yet/u)).toBeTruthy();
    expect(screen.getByText(/No currency is confirmed/u)).toBeTruthy();
    await choose("Rita Chen");
    fireEvent.click(button("Turn on"));
    await expect(
      screen.findByText("Choose a time zone for this legal entity first."),
    ).resolves.toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("a program that is on", () => {
  it("shows who reviews and asks once more before it is turned off", async () => {
    stored = answerOf(on);
    show();
    await expect(
      screen.findByText(/Rita Chen reviews\./u),
    ).resolves.toBeTruthy();
    fireEvent.click(button("Turn off"));
    const question = await screen.findByRole("alertdialog");
    expect(write).not.toHaveBeenCalled();
    write.mockImplementation(() => {
      stored = answerOf({
        ...on,
        version: 2,
        current: {
          state: "off",
          startsOn: TODAY,
          currency: null,
          reviewerId: null,
        },
      });

      return saved("off", 2);
    });
    fireEvent.click(within(question).getByRole("button", { name: "Turn off" }));

    await expect(screen.findByText("Off.")).resolves.toBeTruthy();
    expect(sent(0)).toMatchObject({
      legalEntityId: ENTITY,
      expectedVersion: 1,
      state: "off",
    });
    expect(sent(0)).not.toHaveProperty("expectedTimeZone");
    expect(sent(0)).not.toHaveProperty("expectedCurrency");
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    expect(button("Turn on")).toBeTruthy();
  });

  it.each([
    { when: "running", setup: on, startsOn: TODAY },
    {
      when: "scheduled",
      setup: { ...off, version: 1, planned: planned("2027-04-01") },
      startsOn: "2027-04-01",
    },
  ])(
    "applies a new currency to a $when program without changing the reviewer or day",
    async ({ setup, startsOn }) => {
      stored = answerOf({ ...setup, currency: "eur" });
      show();
      await screen.findByText(/Rita Chen reviews\./u);
      expect(day().value).toBe(startsOn);
      expect(screen.getByText("EUR")).toBeTruthy();
      expect(screen.getByRole("region", { name: "Now" }).textContent).toContain(
        "USD",
      );
      write.mockImplementationOnce(() => {
        const updated = { ...planned(startsOn), currency: "eur" };
        stored = answerOf({
          ...setup,
          version: 2,
          currency: "eur",
          ...(setup.current ? { current: updated } : { planned: updated }),
        });

        return saved("on", 2, startsOn);
      });
      await press("Save changes");
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      expect(sent(0)).toMatchObject({
        expectedVersion: 1,
        expectedCurrency: "eur",
        reviewerId: RITA,
        startsOn,
      });
      await screen.findByText("Saved");
      expect(screen.getByRole("region", { name: "Now" }).textContent).toContain(
        "EUR",
      );
    },
  );

  it("doesn’t save the same setup again", async () => {
    stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    fireEvent.click(button("Save changes"));
    await expect(
      screen.findAllByText(/Nothing is different yet\./u),
    ).resolves.not.toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("says when the reviewer left, and leaves the field empty for the next one", async () => {
    stored = answerOf({
      ...on,
      reviewers: [
        { reviewerId: OMAR, name: "Omar Diaz", problem: null },
        {
          reviewerId: RITA,
          name: "Rita Chen",
          problem: "reviewer_not_eligible",
        },
      ],
    });
    show();
    await expect(
      screen.findByText(
        "Rita Chen can no longer review expenses for this legal entity.",
      ),
    ).resolves.toBeTruthy();
    expect(reviewer().textContent).toContain("Choose a person");
    write.mockReturnValue(saved("on", 2));
    await choose("Omar Diaz");
    fireEvent.click(button("Save changes"));
    await screen.findByText("Saved");
    expect(sent(0)).toMatchObject({ expectedVersion: 1, reviewerId: OMAR });
  });
});

describe("what a change means", () => {
  it("names a first day, and what it leaves out, only before expenses ever began", async () => {
    show();
    await screen.findByText("Off.");
    expect(screen.getByLabelText("First day")).toBeTruthy();
    expect(screen.getByText(/before this day can’t be sent/u)).toBeTruthy();
    cleanup();

    stored = answerOf({ ...off, version: 1, planned: planned("2027-04-01") });
    show();
    await screen.findByText("Off.");
    expect(screen.getByLabelText("First day")).toBeTruthy();
    expect(screen.getByText(/before this day can’t be sent/u)).toBeTruthy();
    cleanup();

    stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });
    show();
    await screen.findByText("Off.");
    expect(screen.getByLabelText("First day")).toBeTruthy();
    expect(screen.queryByText(/before this day/u)).toBeNull();
  });

  it("says when the settings that count began, and when a change takes effect", async () => {
    stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    expect(document.body.textContent).toContain("These settings began on");
    expect(document.body.textContent).not.toMatch(/on since|first day/iu);
    expect(screen.queryByText(/before this day/u)).toBeNull();
    expect(screen.getByLabelText("Takes effect on")).toBeTruthy();
    expect(screen.getByText(/Until then, nothing changes\./u)).toBeTruthy();
    await choose("Omar Diaz");
    write.mockReturnValue(saved("on", 2, "2027-04-01"));
    await press("Save changes");

    const notice = (await screen.findByText("Saved")).closest(
      '[role="status"]',
    );

    expect(notice?.textContent).toContain("These settings take effect on");
  });
});

describe("a reviewer who can’t review any more", () => {
  const LEFT = "reviewer_not_eligible" as const;
  const OMAR_LEFT = { reviewerId: OMAR, name: "Omar Diaz", problem: LEFT };
  const RITA_LEFT = { reviewerId: RITA, name: "Rita Chen", problem: LEFT };
  const [OMAR_FINE, RITA_FINE] = off.reviewers;
  const both = { ...on, version: 2, planned: planned("2027-04-01", OMAR) };

  it.each([
    ["the one who reviews now", [OMAR_FINE, RITA_LEFT], ["Rita Chen"]],
    ["the one planned", [OMAR_LEFT, RITA_FINE], ["Omar Diaz"]],
    ["both", [OMAR_LEFT, RITA_LEFT], ["Rita Chen", "Omar Diaz"]],
  ])("is named: %s", async (_who, reviewers, names) => {
    stored = answerOf({
      ...both,
      reviewers: reviewers.flatMap((person) => (person ? [person] : [])),
    });
    show();
    await screen.findByText("Choose another reviewer");
    expect(
      screen
        .getAllByText(/can no longer review expenses/u)
        .map(({ textContent }) => textContent),
    ).toEqual(
      names.map(
        (name) =>
          `${name} can no longer review expenses for this legal entity.`,
      ),
    );
  });

  it("is said once when the same person reviews now and later", async () => {
    stored = answerOf({
      ...both,
      planned: planned("2027-04-01"),
      reviewers: [RITA_LEFT],
    });
    show();
    await screen.findByText("Choose another reviewer");
    expect(screen.getAllByText(/can no longer review expenses/u)).toHaveLength(
      1,
    );
  });

  it("is said without a name when the answer names nobody", async () => {
    stored = answerOf({ ...on, reviewers: [] });
    show();
    await expect(
      screen.findByText(
        "The chosen reviewer can no longer review expenses for this legal entity.",
      ),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toContain(RITA);
  });

  it("is no matter once expenses are off", async () => {
    stored = answerOf({
      ...on,
      version: 2,
      current: offFrom(TODAY),
      reviewers: [RITA_LEFT],
    });
    show();
    await screen.findByText("Off.");
    expect(screen.queryByText("Choose another reviewer")).toBeNull();
  });
});

describe("separate rights", () => {
  it.each([off, on])(
    "needs cancellation to replace a future start at version $version",
    async (setup) => {
      stored = answerOf({
        ...setup,
        version: setup.version + 1,
        planned: planned("2027-05-01", OMAR),
      });
      show(<ExpensesPage />, RIGHTS.slice(0, 3));
      await screen.findByText(/Omar Diaz reviews\./u);
      expect(
        screen.queryByRole("form", { name: "Set up expenses" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    },
  );

  it("offers only what the person may do", async () => {
    stored = answerOf(on);
    show(<ExpensesPage />, RIGHTS.slice(0, 3));
    await screen.findByText(/Rita Chen reviews\./u);
    expect(button("Save changes")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    cleanup();

    for (const missing of RIGHTS.slice(1, 3)) {
      show(
        <ExpensesPage />,
        RIGHTS.filter((right) => right !== missing),
      );
      await screen.findByText(/Rita Chen reviews\./u);
      expect(screen.queryByRole("form")).toBeNull();
      expect(button("Turn off")).toBeTruthy();
      cleanup();
    }
  });

  it("still says what went wrong with turning off when nothing else is allowed", async () => {
    stored = answerOf(on);
    show(<ExpensesPage />, [
      "expenses.manage_program",
      "expenses.cancel_program",
    ]);
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValue(refused("stale", "Somebody changed this setup."));
    await turnOff();
    await expect(
      screen.findByText("Somebody changed this setup."),
    ).resolves.toBeTruthy();
  });
});

describe("after a lost answer", () => {
  const loseTurnOn = async (then: ExpenseProgramSetup) => {
    show();
    await screen.findByText("Off.");
    await choose("Rita Chen");
    write.mockImplementationOnce(() => {
      stored = answerOf(then);

      return lost();
    });
    await press("Turn on");
    await screen.findByText(UNKNOWN);
  };

  const landed = { ...on, current: planned(TODAY) };

  it.each(["Save changes", "Send it again"])(
    "sends the same request with “%s” although the page already shows it",
    async (name) => {
      await loseTurnOn(landed);
      await screen.findByText(/Rita Chen reviews\./u);
      write.mockReturnValueOnce(replayed("on", 1, false));
      await press(name);
      await expect(screen.findByText("Saved")).resolves.toBeTruthy();
      expect(sent(1)).toEqual(sent(0));
      expect(screen.queryByText("It wasn’t saved")).toBeNull();
      expect(screen.queryByText(UNKNOWN)).toBeNull();
    },
  );

  it("can ask again about turning off, which the page already shows", async () => {
    stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockImplementationOnce(() => {
      stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });

      return lost();
    });
    await turnOff();
    await screen.findByText(UNKNOWN);
    await screen.findByText("Off.");
    write.mockReturnValueOnce(replayed("off", 2, false));
    await press("Send it again");
    await expect(screen.findByText("Saved")).resolves.toBeTruthy();
    expect(sent(1)).toEqual(sent(0));
  });

  it("makes a new request of anything that was changed, with the version the person saw", async () => {
    await loseTurnOn(landed);
    await choose("Omar Diaz");
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Save changes");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    expect(sent(1)).toMatchObject({ expectedVersion: 0, reviewerId: OMAR });
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
  });

  it("reviews a new currency separately when the first activation reply was lost", async () => {
    await loseTurnOn({ ...landed, currency: "eur" });
    await screen.findByText("EUR");
    expect(screen.getByRole("region", { name: "Now" }).textContent).toContain(
      "USD",
    );
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(button("Save changes")).toHaveProperty("disabled", true);
    await press("I’ve checked the day and currency");
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Save changes");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    expect(sent(0)?.expectedCurrency).toBe("usd");
    expect(sent(1)).toMatchObject({
      expectedVersion: 0,
      reviewerId: RITA,
      startsOn: TODAY,
      expectedCurrency: "eur",
    });
    write.mockImplementationOnce(() => {
      stored = answerOf({
        ...landed,
        version: 2,
        currency: "eur",
        current: { ...planned(TODAY), currency: "eur" },
      });

      return saved("on", 2);
    });
    await press("Save changes");
    await screen.findByText("Saved");
    expect(sent(2)).toMatchObject({
      expectedVersion: 1,
      expectedCurrency: "eur",
      startsOn: TODAY,
      reviewerId: RITA,
    });
  });

  it("never retries a lost activation with a different day boundary", async () => {
    await loseTurnOn({ ...off, timeZone: "Pacific/Honolulu" });
    await screen.findByText(/time zone Pacific\/Honolulu/u);
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(button("Turn on")).toHaveProperty("disabled", true);
    await press("I’ve checked the day and currency");
    await waitFor(() => expect(document.activeElement).toBe(button("Turn on")));
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Turn on");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    expect(sent(0)?.expectedTimeZone).toBe("America/New_York");
    expect(sent(1)?.expectedTimeZone).toBe("Pacific/Honolulu");
  });

  it.each(["reviewer", "day"])(
    "withdraws the old retry after editing the %s when the lost change never landed",
    async (field) => {
      await loseTurnOn(off);
      expect(button("Send it again")).toBeTruthy();

      if (field === "reviewer") {
        await choose("Omar Diaz");
      } else {
        fireEvent.change(day(), { target: { value: "2027-05-01" } });
      }

      expect(
        screen.queryByRole("button", { name: "Send it again" }),
      ).toBeNull();
      await choose("Omar Diaz");
      fireEvent.change(day(), { target: { value: "2027-05-01" } });
      write.mockReturnValueOnce(saved("on", 1, "2027-05-01"));
      await press("Turn on");
      await screen.findByText("Saved");
      expect(sent(1)).toMatchObject({
        expectedVersion: 0,
        startsOn: "2027-05-01",
        reviewerId: OMAR,
      });
      expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    },
  );

  it("keeps the version shown when Turn off opened even if a lost activation is superseded", async () => {
    await loseTurnOn(landed);
    await screen.findByText(/Rita Chen reviews\./u);
    await press("Turn off");
    const dialog = await screen.findByRole("alertdialog");
    stored = answerOf({
      ...landed,
      version: 2,
      planned: planned("2027-06-01", OMAR),
    });
    await act(() => client.invalidateQueries());
    await screen.findByText(CHANGED);
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)).toMatchObject({ state: "off", expectedVersion: 1 });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("holds the recovered version while Turn off is being confirmed", async () => {
    stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockImplementationOnce(() => {
      stored = answerOf({ ...on, version: 3, current: planned(TODAY, OMAR) });

      return lost();
    });
    await turnOff();
    await screen.findByText(CHANGED);
    await press("Turn off");
    const dialog = await screen.findByRole("alertdialog");

    stored = answerOf({
      ...on,
      version: 4,
      current: planned(TODAY, OMAR),
      planned: planned("2027-06-01"),
    });
    await act(() => client.invalidateQueries());
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)).toMatchObject({ state: "off", expectedVersion: 3 });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("holds the first recovered version through edits after a superseded replay", async () => {
    await loseTurnOn(off);
    stored = answerOf({ ...on, version: 2, current: planned(TODAY, OMAR) });
    write.mockReturnValueOnce(replayed("on", 1, true));
    await press("Send it again");
    await screen.findByText(CHANGED);
    fireEvent.change(day(), { target: { value: "2027-05-01" } });
    stored = answerOf({ ...on, version: 3, current: offFrom(TODAY) });
    await act(() => client.invalidateQueries());
    await screen.findByText("Off.");
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Turn on");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(2)).toMatchObject({
      expectedVersion: 2,
      startsOn: "2027-05-01",
    });
  });

  it("makes a new request of Turn off once somebody turned expenses on again", async () => {
    stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockImplementationOnce(() => {
      stored = answerOf({ ...on, version: 3, current: planned(TODAY, OMAR) });

      return lost();
    });
    await turnOff();
    await expect(screen.findByText(CHANGED)).resolves.toBeTruthy();
    expect(screen.queryByText(UNKNOWN)).toBeNull();
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    write.mockReturnValueOnce(saved("off", 4));
    await turnOff();
    await screen.findByText("Saved");
    expect(sent(1)).toMatchObject({ state: "off", expectedVersion: 3 });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it.each([
    ["turned it off", { ...on, version: 2, current: offFrom(TODAY) }],
    [
      "chose another reviewer",
      { ...on, version: 2, current: planned(TODAY, OMAR) },
    ],
  ])(
    "doesn’t call an old save current when a colleague %s, also when the setup can’t be read",
    async (_what, now) => {
      show();
      await screen.findByText("Off.");
      await choose("Rita Chen");
      write.mockImplementationOnce(() => {
        readFails = true;

        return lost();
      });
      await press("Turn on");
      await screen.findByText(UNKNOWN);
      write.mockReturnValueOnce(replayed("on", 1, true));
      await press("Turn on");
      await expect(screen.findByText(CHANGED)).resolves.toBeTruthy();
      expect(screen.queryByText("Saved")).toBeNull();
      expect(screen.queryByText(/These settings take effect/u)).toBeNull();

      readFails = false;
      stored = answerOf(now);
      await press("Try again");
      await waitFor(() =>
        expect(screen.queryByText(/may be out of date/u)).toBeNull(),
      );
      expect(screen.getByText(CHANGED)).toBeTruthy();
      expect(screen.queryByText("Saved")).toBeNull();

      write.mockReturnValueOnce(saved("on", 3, "2027-06-01"));
      fireEvent.change(day(), { target: { value: "2027-06-01" } });
      await press(now.current.state === "on" ? "Save changes" : "Turn on");
      await screen.findByText("Saved");
      expect(sent(2)).toMatchObject({ expectedVersion: 2, reviewerId: RITA });
      expect(sent(2)?.commandId).not.toBe(sent(0)?.commandId);
    },
  );

  it("stops calling a save current when a later read shows a newer one", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Rita Chen");
    write.mockImplementationOnce(() => {
      stored = answerOf(landed);

      return saved("on", 1);
    });
    await press("Turn on");
    await screen.findByText("Saved");
    stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });
    act(() => day().focus());
    await act(() => client.invalidateQueries());
    await expect(screen.findByText(CHANGED)).resolves.toBeTruthy();
    expect(document.activeElement).toBe(day());
    expect(screen.queryByText("Saved")).toBeNull();
  });
});

describe("when something goes wrong", () => {
  it.each([403, 404])(
    "withdraws the setup after a denied save (%s) even if the next read fails",
    async (status) => {
      stored = answerOf(on);
      show();
      await screen.findByText(/Rita Chen reviews\./u);
      write.mockImplementationOnce(() => {
        readFails = true;

        return Response.json({ error: "Expenses weren’t found." }, { status });
      });
      await turnOff();
      await screen.findByText(/The setup (?:didn’t load|wasn’t read again)/u);
      expect(document.body.textContent).not.toMatch(/Rita Chen|Omar Diaz/u);
      expect(screen.queryByRole("form")).toBeNull();
      expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
      expect(screen.queryByText(/may be out of date/u)).toBeNull();
      expect(
        client
          .getQueriesData({
            queryKey: ["admin", "field-accounts", "expense-program"],
          })
          .every(([, data]) => data === undefined),
      ).toBe(true);
      readFails = false;
      stored = answerOf(off);
      await press("Try again");
      await screen.findByText("Off.");
      expect(write).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { timeZone: "Pacific/Kiritimati", currency: "usd" },
    { timeZone: "America/New_York", currency: "cad" },
  ])(
    "asks for review if a quiet reload changes the day boundary or currency to $timeZone and $currency",
    async (basis) => {
      show();
      await screen.findByText("Off.");
      await choose("Omar Diaz");
      fireEvent.change(day(), { target: { value: "2027-05-01" } });
      stored = answerOf({ ...off, ...basis });
      await act(() => client.invalidateQueries());
      await screen.findByText(basis.currency.toUpperCase());
      await screen.findByText(new RegExp(basis.timeZone, "u"));
      fireEvent.submit(screen.getByRole("form", { name: "Set up expenses" }));
      expect(button("Turn on")).toHaveProperty("disabled", true);
      expect(write).not.toHaveBeenCalled();
      await press("I’ve checked the day and currency");
      write.mockReturnValueOnce(
        refused("stale", "Somebody changed this setup."),
      );
      await press("Turn on");
      await screen.findByText("Somebody changed this setup.");
      expect(sent(0)).toMatchObject({
        expectedTimeZone: basis.timeZone,
        expectedCurrency: basis.currency,
        reviewerId: OMAR,
        startsOn: "2027-05-01",
      });
    },
  );

  it.each([403, 404])(
    "withdraws names, choices and the lost command on a denied refresh (%s)",
    async (status) => {
      const legalEntities = [
        { id: ENTITY, name: "Quiet Org Inc." },
        { id: SECOND, name: "Second Inc." },
      ];

      stored = { legalEntities, setup: null };
      show();

      const entity = await screen.findByRole("combobox", {
        name: "Legal entity",
      });

      stored = { legalEntities, setup: { ...on, legalEntityId: SECOND } };
      fireEvent.click(entity);
      const option = await screen.findByRole("option", { name: "Second Inc." });

      fireEvent.pointerDown(option, { pointerType: "mouse" });
      fireEvent.click(option);
      await screen.findByText(/Rita Chen reviews\./u);
      write.mockReturnValueOnce(lost());
      await turnOff();
      await screen.findByText(UNKNOWN);
      expect(button("Send it again")).toBeTruthy();
      expect(entity.textContent).toContain("Second Inc.");
      expect(
        screen.getByRole("form", { name: "Set up expenses" }),
      ).toBeTruthy();
      denied = status;
      await act(() => client.invalidateQueries());
      await screen.findByText(/Expenses weren’t found\./u);
      expect(document.body.textContent).not.toMatch(
        /Rita Chen|Second Inc\.|Quiet Org Inc\./u,
      );
      expect(
        screen.queryByRole("combobox", { name: "Legal entity" }),
      ).toBeNull();
      expect(
        screen.queryByRole("form", { name: "Set up expenses" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Send it again" }),
      ).toBeNull();
      expect(screen.queryByText(UNKNOWN)).toBeNull();
      expect(screen.queryByText(/may be out of date/u)).toBeNull();
    },
  );

  it("keeps what was typed after a stale answer, shows what is stored now, and saves on top of that", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    fireEvent.change(day(), { target: { value: "2027-05-01" } });
    write.mockImplementationOnce(() => {
      stored = answerOf(on);

      return refused("stale", "Somebody changed this setup in the meantime.");
    });
    fireEvent.click(button("Turn on"));

    await expect(
      screen.findByText("Somebody changed this setup in the meantime."),
    ).resolves.toBeTruthy();
    await expect(
      screen.findByText(/Rita Chen reviews\./u),
    ).resolves.toBeTruthy();
    expect(day().value).toBe("2027-05-01");
    expect(reviewer().textContent).toContain("Omar Diaz");

    write.mockReturnValue(saved("on", 2, "2027-05-01"));
    await waitFor(() =>
      expect(button("Save changes")).toHaveProperty("disabled", false),
    );
    fireEvent.click(button("Save changes"));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ expectedVersion: 1, reviewerId: OMAR });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("sends the version the person saw, not one a quiet reload brought", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    stored = answerOf({ ...on, version: 4 });
    await act(() => client.invalidateQueries());
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValue(refused("stale", "Somebody changed this setup."));
    fireEvent.click(button("Save changes"));
    await screen.findByText("Somebody changed this setup.");
    expect(sent(0)).toMatchObject({ expectedVersion: 0 });
  });

  it("sends the same request again after a lost answer, and a new one once something changed", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    write.mockResolvedValue(new Response("", { status: 502 }));
    fireEvent.click(button("Turn on"));
    await expect(
      screen.findByText("It may have been saved"),
    ).resolves.toBeTruthy();

    const again = async (times: number) => {
      await waitFor(() =>
        expect(button("Turn on")).toHaveProperty("disabled", false),
      );
      fireEvent.click(button("Turn on"));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(times));
    };

    await again(2);
    expect(sent(1)).toEqual(sent(0));
    await waitFor(() =>
      expect(screen.getByText("It may have been saved")).toBeTruthy(),
    );
    fireEvent.change(day(), { target: { value: "2027-05-01" } });
    await again(3);
    expect(sent(2)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("keeps the typed answers while a second save is running", async () => {
    stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    await choose("Omar Diaz");
    write.mockImplementationOnce(() => {
      stored = answerOf({ ...on, version: 2, current: planned(TODAY, OMAR) });

      return saved("on", 2);
    });
    fireEvent.click(button("Save changes"));
    await screen.findByText("Saved");
    fireEvent.change(day(), { target: { value: "2027-06-01" } });
    let answer: (response: Response) => void = () => undefined;
    write.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    fireEvent.click(button("Save changes"));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    fireEvent.click(button("Saving…"));
    expect(day().value).toBe("2027-06-01");
    await act(async () => {
      answer(saved("on", 3, "2027-06-01"));
      await Promise.resolve();
    });
    await screen.findByText("Saved");
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("says it was saved, and that the rest may be old, when the setup can’t be read again", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    write.mockImplementation(() => {
      readFails = true;

      return saved("on", 1);
    });
    fireEvent.click(button("Turn on"));
    await expect(screen.findByText("Saved")).resolves.toBeTruthy();
    expect(screen.getByText(/may be out of date/u)).toBeTruthy();
    expect(button("Turn on")).toHaveProperty("disabled", true);
    fireEvent.submit(screen.getByRole("form", { name: "Set up expenses" }));
    expect(write).toHaveBeenCalledOnce();

    readFails = false;
    stored = answerOf({ ...on, current: planned(TODAY, OMAR) });
    fireEvent.click(button("Try again"));
    await waitFor(() =>
      expect(screen.queryByText(/may be out of date/u)).toBeNull(),
    );
    await press("Save changes");
    await screen.findAllByText(/Nothing is different yet/u);
    expect(write).toHaveBeenCalledOnce();
  });

  it("waits for the saved version even when a successful read still shows the previous plan", async () => {
    stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValueOnce(saved("off", 2));
    await turnOff();
    await screen.findByText("Saved");
    expect(button("Turn off").getAttribute("aria-disabled")).toBe("true");
    expect(button("Save changes")).toHaveProperty("disabled", true);
    stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });
    await press("Refresh setup");
    await screen.findByText("Off.");
    await waitFor(() =>
      expect(button("Turn on")).toHaveProperty("disabled", false),
    );
    expect(write).toHaveBeenCalledOnce();
  });

  it("offers another try when the setup didn’t load", async () => {
    readFails = true;
    show();
    await expect(
      screen.findByText("The setup didn’t load"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Off.")).toBeNull();
    readFails = false;
    fireEvent.click(button("Try again"));
    await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  });
});

test("asks which legal entity first when there are several, and shows nothing of either before", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  stored = { legalEntities, setup: null };
  show();
  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  expect(screen.queryByText("Off.")).toBeNull();
  stored = { legalEntities, setup: { ...off, legalEntityId: SECOND } };
  fireEvent.click(entity);
  const option = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(reads).toHaveBeenLastCalledWith(
    `/api/admin/field-accounts/expense-program?legalEntityId=${SECOND}`,
  );
});

test("keeps the legal entity chooser when the chosen entity can’t be read, so staff can pick another", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  stored = { legalEntities, setup: null };
  show();

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });

  readFails = true;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await expect(
    screen.findByText("The setup didn’t load"),
  ).resolves.toBeTruthy();

  const keptEntity = screen.getByRole("combobox", { name: "Legal entity" });

  readFails = false;
  stored = { legalEntities, setup: { ...off, legalEntityId: ENTITY } };
  fireEvent.click(keptEntity);
  const first = await screen.findByRole("option", { name: "Quiet Org Inc." });
  fireEvent.pointerDown(first, { pointerType: "mouse" });
  fireEvent.click(first);
  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(reads).toHaveBeenLastCalledWith(
    `/api/admin/field-accounts/expense-program?legalEntityId=${ENTITY}`,
  );
});

test.each([403, 404])(
  "clears the kept legal entity list when reading the chosen entity is refused (%s)",
  async (status) => {
    const legalEntities = [
      { id: ENTITY, name: "Quiet Org Inc." },
      { id: SECOND, name: "Second Inc." },
    ];

    stored = { legalEntities, setup: null };
    show();

    const entity = await screen.findByRole("combobox", {
      name: "Legal entity",
    });

    denied = status;
    fireEvent.click(entity);
    const second = await screen.findByRole("option", { name: "Second Inc." });
    fireEvent.pointerDown(second, { pointerType: "mouse" });
    fireEvent.click(second);
    await expect(
      screen.findByText(/Expenses weren’t found\./u),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Legal entity" })).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /Quiet Org Inc\.|Second Inc\./u,
    );
  },
);

test.each([403, 404])(
  "after a single-entity refusal (%s), Try again returns to the chooser, moves focus there, and opens another entity",
  async (status) => {
    const initial = [
      { id: ENTITY, name: "Quiet Org Inc." },
      { id: SECOND, name: "Second Inc." },
      { id: THIRD, name: "Third Inc." },
    ];

    const remaining = [
      { id: ENTITY, name: "Quiet Org Inc." },
      { id: THIRD, name: "Third Inc." },
    ];

    let refusedSecond = false;

    onRead = (url) => {
      if (url.endsWith(`legalEntityId=${SECOND}`)) {
        return Response.json({ error: "Expenses weren’t found." }, { status });
      }

      if (url.endsWith(`legalEntityId=${ENTITY}`)) {
        return Response.json({
          legalEntities: remaining,
          setup: { ...off, legalEntityId: ENTITY },
        });
      }

      return Response.json({
        legalEntities: refusedSecond ? remaining : initial,
        setup: null,
      });
    };

    show(<ExpensesPage />, RIGHTS, 60_000);

    const entity = await screen.findByRole("combobox", {
      name: "Legal entity",
    });

    refusedSecond = true;
    fireEvent.click(entity);
    const second = await screen.findByRole("option", { name: "Second Inc." });
    fireEvent.pointerDown(second, { pointerType: "mouse" });
    fireEvent.click(second);
    await expect(
      screen.findByText(/Expenses weren’t found\./u),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Legal entity" })).toBeNull();

    const tryAgain = button("Try again");
    tryAgain.focus();
    expect(document.activeElement).toBe(tryAgain);
    fireEvent.click(tryAgain);

    const chooser = await screen.findByRole("combobox", {
      name: "Legal entity",
    });

    await waitFor(() => expect(document.activeElement).toBe(chooser));
    expect(reads).toHaveBeenLastCalledWith(
      "/api/admin/field-accounts/expense-program",
    );

    fireEvent.click(chooser);
    expect(screen.queryByRole("option", { name: "Second Inc." })).toBeNull();
    const first = await screen.findByRole("option", { name: "Quiet Org Inc." });
    fireEvent.pointerDown(first, { pointerType: "mouse" });
    fireEvent.click(first);
    await expect(screen.findByText("Off.")).resolves.toBeTruthy();
    expect(reads).toHaveBeenLastCalledWith(
      `/api/admin/field-accounts/expense-program?legalEntityId=${ENTITY}`,
    );
  },
);

test("after a single-entity refusal leaves one entity, Try again opens it directly and moves focus to the setup", async () => {
  const initial = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  let refusedSecond = false;

  onRead = (url) => {
    if (url.endsWith(`legalEntityId=${SECOND}`)) {
      return Response.json(
        { error: "Expenses weren’t found." },
        { status: 404 },
      );
    }

    return Response.json(
      refusedSecond
        ? {
            legalEntities: [{ id: ENTITY, name: "Quiet Org Inc." }],
            setup: { ...off, legalEntityId: ENTITY },
          }
        : { legalEntities: initial, setup: null },
    );
  };

  show(<ExpensesPage />, RIGHTS, 60_000);

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  refusedSecond = true;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await screen.findByText(/Expenses weren’t found\./u);

  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Legal entity" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Now" }),
    ),
  );
});

test("after a refusal when the retry is also refused, Try again reads without a choice and moves focus to the error", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  stored = { legalEntities, setup: null };
  show(<ExpensesPage />, RIGHTS, 60_000);

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  denied = 404;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await screen.findByText(/Expenses weren’t found\./u);

  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  await waitFor(() =>
    expect(reads).toHaveBeenLastCalledWith(
      "/api/admin/field-accounts/expense-program",
    ),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("alert")),
  );
});

test("keeps the chosen legal entity on Try again after a transient failure and moves focus when it loads", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  stored = { legalEntities, setup: null };
  show();

  const entity = await screen.findByRole("combobox", { name: "Legal entity" });
  readFails = true;
  fireEvent.click(entity);
  const second = await screen.findByRole("option", { name: "Second Inc." });
  fireEvent.pointerDown(second, { pointerType: "mouse" });
  fireEvent.click(second);
  await screen.findByText("The setup didn’t load");

  readFails = false;
  stored = { legalEntities, setup: { ...off, legalEntityId: SECOND } };
  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  expect(reads).toHaveBeenLastCalledWith(
    `/api/admin/field-accounts/expense-program?legalEntityId=${SECOND}`,
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Now" }),
    ),
  );
});

test("without a chosen entity, Try again after a refusal reads again and moves focus to the chooser", async () => {
  const legalEntities = [
    { id: ENTITY, name: "Quiet Org Inc." },
    { id: SECOND, name: "Second Inc." },
  ];

  denied = 403;
  show();
  await screen.findByText(/Expenses weren’t found\./u);

  denied = null;
  stored = { legalEntities, setup: null };
  const tryAgain = button("Try again");
  tryAgain.focus();
  fireEvent.click(tryAgain);

  const chooser = await screen.findByRole("combobox", { name: "Legal entity" });
  await waitFor(() => expect(document.activeElement).toBe(chooser));
  expect(reads).toHaveBeenCalledTimes(2);
  expect(reads).toHaveBeenLastCalledWith(
    "/api/admin/field-accounts/expense-program",
  );
});
