// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import SettingsPage from "../../../../../apps/admin/app/(app)/settings/page-client";
import RecordsPage from "../../../../../apps/admin/app/(app)/settings/records/page-client";
import {
  Caught,
  ENTITY,
  NORTH,
  OBSERVED,
  RIGHTS,
  ROUTE,
  SECOND,
  choose,
  entityOf,
  expenses,
  holdOf,
  itemIn,
  kindOf,
  linesOf,
  panel,
  press,
  recordOf,
  recordsServer,
  region,
  sample,
  show,
  takeDown,
  wordsOf,
} from "./settings-records-harness";
import type { RecordsServer } from "./settings-records-harness";

const REVIEW = "Needs records review";
const POLICY = "Records policy";
const COPY = "What a full copy would hold today";

const LONGER =
  "A record stays longer while Asym still needs it or a legal hold covers it. Asym can’t remove records yet.";

const PROHIBITED =
  /safely archived|deleted everywhere|transferred|\bcore\b|\b(?:withdraw\w*|payable|payroll-ready|reconciled|your money|phase)\b|[a-z]+_[a-z]+/iu;

let server: RecordsServer;

beforeEach(() => {
  server = recordsServer();
});

afterEach(takeDown);

const list = (query: Readonly<Record<string, string>>) =>
  new URLSearchParams({ legalEntityId: ENTITY, ...query }).toString();

describe("where Records & exports is found", () => {
  it("is in Settings for the people who may manage records, and for nobody else", () => {
    show(<SettingsPage />);
    expect(
      screen
        .getByRole("link", { name: /^Records & exports/u })
        .getAttribute("href"),
    ).toContain("/settings/records");
    takeDown();
    show(<SettingsPage />, [
      "expenses.manage_program",
      "contributions.manage_settings",
    ]);
    expect(screen.getByRole("link", { name: /^Expenses/u })).toBeTruthy();
    expect(screen.queryByText(/records/iu)).toBeNull();
  });

  it("is on the Field Accounts page as well, since finance has no Settings in its menu", async () => {
    show(<FieldAccountsPage />);
    const way = await region("Records");
    expect(
      way.getByText(
        "How long Asym keeps the records of Field Accounts, and why.",
      ),
    ).toBeTruthy();
    expect(
      way
        .getByRole("link", { name: "See records & exports" })
        .getAttribute("href"),
    ).toMatch(/\/settings\/records$/u);
    expect(server.asked.filter((one) => one.startsWith(ROUTE))).toEqual([]);
  });

  it.each([
    ["the right is missing", ["field_accounts.view"], 200],
    ["Field Accounts can’t be read", RIGHTS, 404],
    ["the page couldn’t load", RIGHTS, 500],
  ])("leaves no trace there when %s", async (_, capabilities, status) => {
    server.read = () =>
      status === 200 ? null : Response.json({ error: "x" }, { status });
    show(<FieldAccountsPage />, capabilities);
    await screen.findByText(
      /What a field account is|No access to|couldn’t load/u,
    );
    expect(document.body.textContent).not.toMatch(/records/iu);
  });

  it("answers as an unknown address, and asks for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() => show(<RecordsPage />, ["field_accounts.view"])).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(server.asked).toEqual([]);
  });
});

describe("while nobody has reviewed a period", () => {
  beforeEach(() => {
    server.entities = [
      entityOf([
        kindOf({
          total: 3,
          states: { needs_review: 3 },
          causes: { no_reviewed_schedule: 3 },
          coverage: { included_exact: 3 },
        }),
        expenses({
          schedules: [],
          ruleCauses: ["no_reviewed_schedule"],
          total: 1,
          states: { needs_review: 1 },
          causes: { no_reviewed_schedule: 1 },
          coverage: { included_exact: 1 },
        }),
        kindOf({ purpose: "support_cycle", startsFrom: "cycle_closed" }),
      ]),
    ];
  });

  it("says it once for every kind: what it means, who acts, what is needed and that the organization has nothing to do", async () => {
    show();
    const cause = await itemIn(REVIEW, "No reviewed period yet");
    expect(wordsOf(cause, "What it means")).toBe(
      "Asym keeps all of these records. Nobody can say yet when their period is over.",
    );
    expect(wordsOf(cause, "Who acts")).toBe("Asym");
    expect(wordsOf(cause, "What is needed")).toBe(
      "A qualified person reviews how long each of these kinds is kept. Country: United States.",
    );
    expect(wordsOf(cause, "What you can do")).toBe(
      "Nothing. Your work goes on as before.",
    );
    expect(
      within(
        cause.getByRole("list", {
          name: "No reviewed period yet: what it concerns",
        }),
      )
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["Support assignments: 3", "Support cycles", "Expenses: 1"]);
    expect(
      (await region(REVIEW)).getAllByRole("heading", { level: 3 }),
    ).toHaveLength(1);
  });

  it("offers no period to choose, claims no end day and says when each period would start", async () => {
    show();
    const policy = await region(POLICY);
    expect(
      policy.getByRole("heading", {
        level: 3,
        name: "Recommended configuration",
      }),
    ).toBeTruthy();
    expect(policy.getByText("Not ready yet")).toBeTruthy();
    expect(
      policy.getByText(
        "No kind of record has a reviewed period yet, so there is nothing to choose. Until then, Asym keeps every record.",
      ),
    ).toBeTruthy();

    const kind = await itemIn(POLICY, "Support assignments");
    expect(wordsOf(kind, "Kept for")).toBe(
      "Always, until somebody has reviewed a period",
    );
    expect(wordsOf(kind, "Starts from")).toBe(
      "The end of the support assignment",
    );
    expect(kind.queryByText("Kept because")).toBeNull();
    expect(wordsOf(kind, "Records")).toBe("3 (3 need review)");
    expect(wordsOf(await itemIn(POLICY, "Support cycles"), "Records")).toBe(
      "None yet",
    );
    expect(policy.queryByRole("button", { name: /period/iu })).toBeNull();
    expect(policy.queryByText(LONGER)).toBeNull();
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });
});

describe("the records policy", () => {
  it("leads with the recommended configuration, then says for how long, why and from when", async () => {
    server.entities = [
      entityOf([
        expenses({
          total: 13,
          held: 3,
          states: { not_started: 4, kept: 6, period_over: 2, needs_review: 1 },
        }),
      ]),
    ];
    show();
    const policy = await region(POLICY);
    expect(policy.getByText("In use")).toBeTruthy();
    expect(
      policy.getByText(
        "Every kind of record has a reviewed period. Your organization uses the recommended ones.",
      ),
    ).toBeTruthy();
    expect(policy.getByText(LONGER)).toBeTruthy();

    const kind = await itemIn(POLICY, "Expenses");
    expect(wordsOf(kind, "Kept for")).toBe("7 years, as recommended");
    expect(wordsOf(kind, "Kept because")).toBe(
      "They show what was paid back, and why.",
    );
    expect(wordsOf(kind, "Starts from")).toBe(
      "The day the expense was approved or put away",
    );
    expect(wordsOf(kind, "Records")).toBe(
      "13 (4 not started, 6 in their period or still needed, 2 past their period, 1 needs review)",
    );
    expect(wordsOf(kind, "Under a legal hold")).toBe("3");
    await expect(region(REVIEW)).resolves.toBeTruthy();
    expect(
      (await region(REVIEW)).getByText("Nothing needs records review."),
    ).toBeTruthy();
  });

  it("counts the kinds that wait, and groups every kind under its family", async () => {
    server.entities = [
      entityOf([kindOf(), expenses(), kindOf({ purpose: "support_cycle" })]),
    ];
    show();
    const policy = await region(POLICY);
    expect(policy.getByText("Partly in use")).toBeTruthy();
    expect(
      policy.getByText(
        "1 of 3 kinds of record has a reviewed period. Asym keeps every record of the others until they have one. Your organization uses the recommended ones.",
      ),
    ).toBeTruthy();
    expect(
      policy
        .getAllByRole("heading", { level: 3 })
        .map(({ textContent }) => textContent),
    ).toEqual(["Recommended configuration", "Support", "Expenses"]);
  });

  it("keeps the review itself one step away: country, versions, limits, copies, sources and reviewer", async () => {
    server.entities = [
      entityOf([
        expenses({
          schedules: [
            {
              ...sample,
              version: 3,
              inEffect: false,
              effectiveFrom: "2028-01-01T00:00:00Z",
              lengths: [6],
              keepAtLeast: 6,
              keepAtMost: null,
              movesEarlierResults: true,
            },
            sample,
            {
              ...sample,
              version: 1,
              inEffect: false,
              effectiveFrom: "2020-01-01T00:00:00Z",
            },
          ],
        }),
      ]),
    ];
    show();
    const kind = await itemIn(POLICY, "Expenses");
    expect(kind.queryByText("Country")).toBeNull();
    const details = kind.getByRole("button", { name: "Details of Expenses" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(wordsOf(kind, "Country")).toBe("United States");
    expect(wordsOf(kind, "Version")).toBe("2, in use since January 1, 2027");
    expect(wordsOf(kind, "Shortest period")).toBe("7 years");
    expect(wordsOf(kind, "Longest period")).toBe("10 years");
    expect(wordsOf(kind, "Use")).toBe(sample.useLimits);
    expect(wordsOf(kind, "Copies")).toBe(sample.copies);
    expect(wordsOf(kind, "Based on")).toBe("Sample source ASample source B");
    expect(wordsOf(kind, "Reviewed by")).toBe(
      "Ada Reviewer, counsel, on December 1, 2026",
    );
    expect(wordsOf(kind, "Next review")).toBe("December 1, 2027");
    expect(
      within(kind.getByRole("list", { name: "Other versions" }))
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Version 3 counts from January 1, 2028: 6 years. It also moves dates that were recorded before.",
      "Version 1 counted from January 1, 2020: 7 years.",
    ]);
  });

  it("says that the organization chose another period, who did, when and why", async () => {
    server.entities = [
      entityOf([
        expenses({
          choices: [
            {
              schedule: sample.schedule,
              version: 1,
              length: 10,
              unit: "year",
              reason: "Our auditor asks for ten years.",
              effectiveAt: "2027-02-01T09:00:00Z",
              chosenBy: "Worker 7",
            },
          ],
        }),
      ]),
    ];
    show();
    expect(
      (await region(POLICY)).getByText(
        "Every kind of record has a reviewed period. Your organization chose its own period for Expenses.",
      ),
    ).toBeTruthy();
    const kind = await itemIn(POLICY, "Expenses");
    expect(wordsOf(kind, "Kept for")).toBe(
      "10 years, chosen by your organization. Recommended: 7 years.",
    );
    press(kind, "Details of Expenses");
    expect(wordsOf(kind, "Your choice")).toBe(
      "10 years, chosen by Worker 7 on February 1, 2027: Our auditor asks for ten years.",
    );
  });

  it("asks the organization to choose again when its period is no longer offered", async () => {
    server.entities = [
      entityOf([
        expenses({
          ruleCauses: ["choice_not_supported"],
          causes: { choice_not_supported: 5 },
          choices: [
            {
              schedule: sample.schedule,
              version: 1,
              length: 9,
              unit: "year",
              reason: "Nine is enough.",
              effectiveAt: "2027-02-01T09:00:00Z",
              chosenBy: "Fay Finance",
            },
          ],
        }),
      ]),
    ];
    show();

    const cause = await itemIn(
      REVIEW,
      "Your chosen period isn’t offered any more",
    );

    expect(wordsOf(cause, "Who acts")).toBe("Your organization");
    expect(wordsOf(cause, "What you can do")).toBe(
      "Under Records policy, choose one of the periods that are offered now.",
    );
    const kind = await itemIn(POLICY, "Expenses");
    expect(wordsOf(kind, "Kept for")).toBe(
      "Your organization chose 9 years. That period isn’t offered any more.",
    );
    expect(
      kind.getByRole("button", { name: "Change the period of Expenses" }),
    ).toBeTruthy();
  });

  it("shows each work relationship that has a period of its own", async () => {
    server.entities = [
      entityOf([
        expenses({
          schedules: [
            sample,
            {
              ...sample,
              schedule: "expense_claim.US.employee",
              relationship: "employee",
              lengths: [10],
              keptBecause: "Payroll questions last longer.",
            },
          ],
        }),
      ]),
    ];
    show();
    const kind = await itemIn(POLICY, "Expenses");
    const employee = within(kind.getByRole("group", { name: "Employee" }));
    expect(wordsOf(employee, "Kept for")).toBe("10 years, as recommended");
    expect(wordsOf(employee, "Kept because")).toBe(
      "Payroll questions last longer.",
    );
    expect(
      wordsOf(
        within(kind.getByRole("group", { name: "Everybody else" })),
        "Kept for",
      ),
    ).toBe("7 years, as recommended");
  });

  it("still names a kind, a start and an owner that this page doesn’t know", async () => {
    server.entities = [
      entityOf([
        kindOf({
          purpose: "later_kind",
          startsFrom: "taken_back",
          refersTo: ["bank_files"],
          total: 1,
          states: { needs_review: 1 },
        }),
      ]),
    ];
    show();
    const kind = await itemIn(POLICY, "Later kind");
    expect(wordsOf(kind, "Starts from")).toBe("Taken back");
    expect(wordsOf(await region(COPY), "Kept elsewhere")).toBe(
      "Bank files. A copy would only point there.",
    );
    expect(document.body.textContent).not.toMatch(/[a-z]+_[a-z]+/u);
  });
});

describe("the review queue", () => {
  it("puts one entry for each cause, first what the organization can settle, and opens exactly its records", async () => {
    server.entities = [
      entityOf(
        [
          kindOf({
            schedules: [{ ...sample, schedule: "support_assignment.US" }],
            ruleCauses: ["schedule_review_due"],
            total: 9,
            states: { needs_review: 2, kept: 7 },
            causes: { held_past_limit: 1, start_changed: 1 },
            withheld: { protection_level_not_reviewed: 2 },
          }),
          expenses({
            causes: { past_limit: 4, relationship_not_known: 5 },
            states: { needs_review: 9 },
          }),
        ],
        { holds: [holdOf({ reviewOn: "2027-03-01", reviewDue: true })] },
      ),
    ];
    server.lists = {
      [list({ purpose: "expense_claim", cause: "past_limit" })]: {
        records: [
          recordOf({
            state: "needs_review",
            cause: "past_limit",
            startedAt: "2016-03-01T00:00:00Z",
            keepUntil: "2023-03-01T00:00:00Z",
            keepNoLongerThan: "2026-03-01T00:00:00Z",
          }),
        ],
        hasMore: false,
      },
    };
    show();
    const queue = await region(REVIEW);
    expect(
      queue
        .getAllByRole("heading", { level: 3 })
        .map(({ textContent }) => textContent),
    ).toEqual([
      "A legal hold is due for another look",
      "A legal hold keeps records past the longest period",
      "Nobody has reviewed a person’s security level",
      "The start of a period has changed",
      "Records are past the longest period",
      "The work relationship isn’t known",
      "The reviewed period is due for another review",
    ]);

    const past = await itemIn(REVIEW, "Records are past the longest period");
    expect(wordsOf(past, "Who acts")).toBe("Asym");
    expect(wordsOf(past, "What is needed")).toBe(
      "Proof that they were removed. Asym can’t remove these records yet.",
    );
    press(past, "Expenses: 4");

    const opened = await panel();
    expect(
      opened.getByRole("heading", { level: 2, name: "Expenses" }),
    ).toBeTruthy();
    expect(
      opened.getByText("Only these: Records are past the longest period."),
    ).toBeTruthy();
    expect(linesOf(await opened.findByRole("listitem"))).toEqual([
      "Records are past the longest period.",
      "The longest period ended on March 1, 2026.",
      "In Asym since January 5, 2027.",
    ]);
  });

  it("leaves an unreviewed security level to an administrator, with the way to those workers", async () => {
    server.entities = [
      entityOf([
        expenses({
          withheld: { protection_level_not_reviewed: 2, protected_person: 1 },
        }),
      ]),
    ];
    show();

    const cause = await itemIn(
      REVIEW,
      "Nobody has reviewed a person’s security level",
    );

    expect(wordsOf(cause, "Who acts")).toBe("An administrator");
    expect(wordsOf(cause, "What it means")).toBe(
      "Until then, Asym withholds the names in these records, and a full copy would leave them out.",
    );
    expect(
      cause
        .getByRole("link", { name: "See the workers who wait for a review" })
        .getAttribute("href"),
    ).toContain("/workers?review=unreviewed");
    expect(cause.getByRole("button", { name: "Expenses: 2" })).toBeTruthy();
  });

  it("names the holds that are due and who placed them, and says that a day releases nothing", async () => {
    server.entities = [
      entityOf([expenses()], {
        holds: [
          holdOf({
            family: "expenses",
            supportAssignmentId: NORTH,
            label: "North Field",
            basis: "audit",
            reviewOn: "2027-03-01",
            reviewDue: true,
            placedBy: "Worker 7",
          }),
          holdOf({ id: "77777777-7777-4777-8777-777777777777" }),
        ],
      }),
    ];
    show();
    const cause = await itemIn(REVIEW, "A legal hold is due for another look");
    expect(wordsOf(cause, "Who acts")).toBe("Whoever placed the hold");
    expect(wordsOf(cause, "What it means")).toBe(
      "The hold goes on. It never ends by itself.",
    );
    expect(
      within(
        cause.getByRole("list", {
          name: "A legal hold is due for another look: what it concerns",
        }),
      )
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["Audit: Expenses of North Field, placed by Worker 7"]);
  });
});

describe("the records of one kind", () => {
  const SUPPORT = { purpose: "support_cycle" };

  const cycles = () =>
    entityOf([kindOf({ ...SUPPORT, startsFrom: "cycle_closed", total: 60 })]);

  const openCycles = async () => {
    const kind = await itemIn(POLICY, "Support cycles");
    press(kind, "See the records of Support cycles");

    return await panel();
  };

  it("say what each one is, where its period stands, and which dates are recorded", async () => {
    server.entities = [cycles()];
    server.lists = {
      [list(SUPPORT)]: {
        records: [
          recordOf({ key: "a", currency: "usd" }),
          recordOf({
            key: "b",
            currency: "usd",
            labels: [],
            state: "kept",
            startedAt: "2027-02-01T00:00:00Z",
            keepUntil: "2034-02-01T00:00:00Z",
            fixed: true,
          }),
          recordOf({
            key: "c",
            currency: "eur",
            state: "kept",
            startedAt: "2020-02-01T00:00:00Z",
            keepUntil: "2027-02-01T00:00:00Z",
          }),
          recordOf({
            key: "d",
            currency: "cad",
            state: "period_over",
            startedAt: "2019-02-01T00:00:00Z",
            keepUntil: "2026-02-01T00:00:00Z",
          }),
          recordOf({
            key: "h",
            currency: "cad",
            state: "period_over",
            startedAt: "2019-02-01T00:00:00Z",
            keepUntil: "2026-02-01T00:00:00Z",
            fixed: true,
            held: true,
          }),
          recordOf({
            key: "e",
            currency: "cad",
            state: "needs_review",
            cause: "no_reviewed_schedule",
          }),
          recordOf({
            key: "f",
            labels: [],
            coverage: "restricted_separate_package_required",
            withheld: "protected_person",
          }),
          recordOf({
            key: "g",
            labels: [],
            coverage: "restricted_separate_package_required",
            withheld: "protection_level_not_reviewed",
          }),
        ],
        hasMore: false,
      },
    };
    show();
    const opened = await openCycles();
    const found = await opened.findAllByRole("listitem");
    const since = "In Asym since January 5, 2027.";
    const open = "This support cycle isn’t closed.";

    expect(
      found.map(
        (record) =>
          record.querySelector('[data-slot="item-title"]')?.textContent,
      ),
    ).toEqual([
      "USD, North Field",
      "USD",
      "EUR, North Field",
      "CAD, North Field",
      "CAD, North Field",
      "CAD, North Field",
      "Name withheld",
      "Name withheld",
    ]);
    expect(found.map((record) => linesOf(record))).toEqual([
      [`${open} Its period hasn’t started.`, since],
      ["Its period ends on February 1, 2034. This date is recorded.", since],
      [
        "Its period ended on February 1, 2027. Asym still needs it, so it stays.",
        since,
      ],
      [
        "Its period ended on February 1, 2026. Asym can’t remove records yet.",
        since,
      ],
      [
        "Its period ended on February 1, 2026. This date is recorded. A legal hold keeps it.",
        since,
      ],
      [`No reviewed period yet. ${open}`, since],
      [
        `${open} Its period hasn’t started.`,
        "It is about a protected person.",
        since,
      ],
      [
        `${open} Its period hasn’t started.`,
        "Nobody has reviewed the security level of a person in it.",
        since,
      ],
    ]);
    expect(
      found.map((record) => within(record).queryAllByText("Legal hold").length),
    ).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);
    expect(opened.getByRole("listitem", { name: "USD, North Field" })).toBe(
      found[0],
    );
  });

  it("come fifty at a time, go on from the last one and put the focus on the first new one", async () => {
    const page = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        recordOf({ key: `key-${from + index}`, currency: "usd" }),
      );

    server.entities = [cycles()];
    server.lists = {
      [list(SUPPORT)]: { records: page(1, 50), hasMore: true },
      [list({ ...SUPPORT, before: "key-50" })]: {
        records: page(51, 10),
        hasMore: false,
      },
    };
    show();
    const opened = await openCycles();
    fireEvent.click(await opened.findByRole("button", { name: "Show more" }));
    await waitFor(() =>
      expect(opened.getAllByRole("listitem")).toHaveLength(60),
    );
    expect(opened.getAllByRole("listitem")[50]).toBe(document.activeElement);
    expect(opened.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("say when they can’t be read, and leave the page as it is", async () => {
    server.entities = [cycles()];
    show();
    const opened = await openCycles();
    await expect(
      opened.findByText("These records couldn’t load"),
    ).resolves.toBeTruthy();
    fireEvent.click(opened.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("button", { name: "See the records of Support cycles" }),
    ).toBe(document.activeElement);
  });

  it("are not offered for temporary work or an empty kind", async () => {
    server.entities = [
      entityOf([
        kindOf({
          purpose: "gift_retry",
          family: "working",
          startsFrom: "finished",
          total: 2,
          states: { needs_review: 2 },
        }),
        kindOf(),
      ]),
    ];
    show();
    await itemIn(POLICY, "Gifts to try again");
    expect(
      screen.queryByRole("button", { name: /^See the records of/u }),
    ).toBeNull();
  });
});

describe("what a full copy would hold", () => {
  it("counts what goes in and names everything that stays out, with its reason", async () => {
    server.entities = [
      entityOf([
        kindOf({
          total: 30,
          coverage: {
            included_exact: 25,
            restricted_separate_package_required: 5,
          },
          withheld: { protected_person: 3, protection_level_not_reviewed: 2 },
        }),
        kindOf({
          purpose: "support_cycle",
          refersTo: ["activity_log", "gifts", "processor_records"],
          total: 7,
          coverage: { included_exact: 7 },
        }),
        kindOf({
          purpose: "gift_retry",
          family: "working",
          total: 4,
          coverage: { not_applicable: 4 },
        }),
        { purpose: "expense_claim", family: "expenses", readable: false },
      ]),
    ];
    show();
    const copy = await region(COPY);
    expect(
      copy.getByText(
        "You can’t make a copy here yet. This is what one would hold and leave out.",
      ),
    ).toBeTruthy();
    expect(wordsOf(copy, "In the copy")).toBe("32 records");
    expect(wordsOf(copy, "About a protected person")).toBe(
      "3 records. They need a separate package.",
    );
    expect(wordsOf(copy, "Security level not reviewed")).toBe(
      "2 records. They stay out until an administrator has reviewed the person’s security level.",
    );
    expect(wordsOf(copy, "Temporary work")).toBe(
      "4 records. They are never part of a copy.",
    );
    expect(wordsOf(copy, "You can’t open")).toBe(
      "Expenses. They aren’t counted here.",
    );
    expect(wordsOf(copy, "Kept elsewhere")).toBe(
      "The activity log, the gifts themselves, and the records of the payment company. A copy would only point there.",
    );
  });

  it("shows a kind that the person can’t open by its name alone", async () => {
    server.entities = [
      entityOf([
        kindOf({ total: 1, coverage: { included_exact: 1 } }),
        { purpose: "expense_claim", family: "expenses", readable: false },
      ]),
    ];
    show();
    const kind = await itemIn(POLICY, "Expenses");
    expect(kind.getByText("You can’t open these records.")).toBeTruthy();
    expect(kind.queryByRole("button")).toBeNull();
    expect(kind.queryByRole("term")).toBeNull();
    expect(wordsOf(await region(COPY), "In the copy")).toBe("1 record");
    expect((await region(POLICY)).getByText(/^0 of 1|No kind/u)).toBeTruthy();
  });
});

describe("several legal entities", () => {
  it("shows one at a time and names the others that need review", async () => {
    server.entities = [
      entityOf([expenses()]),
      entityOf([kindOf({ total: 2 })], {
        id: SECOND,
        name: "Quiet Org Japan",
        jurisdiction: "JP",
      }),
    ];
    show();
    const queue = await region(REVIEW);
    expect(queue.getByText("Nothing needs records review.")).toBeTruthy();
    expect(queue.getByText("Also look at Quiet Org Japan.")).toBeTruthy();
    await choose(screen, "Legal entity", "Quiet Org Japan");
    expect(
      wordsOf(await itemIn(REVIEW, "No reviewed period yet"), "What is needed"),
    ).toContain("Country: Japan.");
    expect(screen.queryByText(/^Also look at/u)).toBeNull();
  });

  it("offers no choice when there is one", async () => {
    show();
    await region(REVIEW);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("reading the page", () => {
  it("says that it couldn’t load and reads again on Refresh", async () => {
    server.read = () => new Response("", { status: 500 });
    show();
    await expect(
      screen.findByText("The records couldn’t load"),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
    server.read = () => null;
    press(screen, "Refresh");
    await expect(region(REVIEW)).resolves.toBeTruthy();
    expect(screen.queryByText("The records couldn’t load")).toBeNull();
    expect(server.asked).toEqual([ROUTE, ROUTE]);
  });

  it("keeps the last reading, says it may be old and withholds every change when a refresh fails", async () => {
    server.entities = [entityOf([expenses()], { holds: [holdOf()] })];
    show();
    expect(
      (await itemIn(POLICY, "Expenses")).getByRole("button", {
        name: "Change the period of Expenses",
      }),
    ).toBeTruthy();
    server.read = () => new Response("", { status: 500 });
    press(screen, "Refresh");
    await expect(
      screen.findByText("Couldn’t refresh the records"),
    ).resolves.toBeTruthy();
    expect(
      (await itemIn(POLICY, "Expenses")).getByText("7 years, as recommended"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^(?:Change|Place|Release)/u }),
    ).toBeNull();
  });

  it("answers as an unknown address when the right is gone", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    server.read = () =>
      Response.json({ error: "These records weren’t found." }, { status: 404 });
    const caught: Error[] = [];
    show(
      <Caught errors={caught}>
        <RecordsPage />
      </Caught>,
    );
    await waitFor(() =>
      expect(caught).toEqual([
        expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
      ]),
    );
  });

  it("says when it was read, that it is no legal advice and whose copies are whose", async () => {
    show();
    await region(REVIEW);
    expect(
      screen.getByText(
        /^This isn’t legal advice\. Your organization decides with its own advisers what it has to keep, and looks after its own copies\./u,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/^Checked/u).querySelector("time")?.dateTime).toBe(
      OBSERVED,
    );
  });
});
