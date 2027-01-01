// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import RecordsPage from "../../../../../apps/admin/app/(app)/settings/records/page-client";
import { StaffProofPrompt } from "../../../../../apps/admin/app/staff-proof-prompt";
import {
  ENTITY,
  HOLD,
  NORTH,
  ROUTE,
  choose,
  closed,
  dialog,
  digest,
  entityOf,
  expenses,
  holdOf,
  itemIn,
  kindOf,
  pick,
  press,
  problemsIn,
  recordOf,
  recordsServer,
  region,
  sample,
  show,
  takeDown,
  type,
  wordsOf,
} from "./settings-records-harness";
import type { Form, RecordsServer } from "./settings-records-harness";

const POLICY = "Records policy";
const HOLDS = "Legal holds";
const WASNT = "It wasn’t saved";
const MAYBE = "It may have been saved";

type Saved = {
  version?: number;
  superseded?: boolean;
  recorded?: number;
  remaining?: number;
  holdId?: string;
  released?: boolean;
};

const PASSWORD = "/api/admin/staff-session/password";

const saved = (rest: Saved) => Response.json({ outcome: "applied", ...rest });

const lost = () => new Response("", { status: 502 });

const refused = (code: string, error: string) =>
  Response.json({ code, error }, { status: 409 });

let server: RecordsServer;

beforeEach(() => {
  server = recordsServer();
  server.entities = [entityOf([expenses()])];
});

afterEach(takeDown);

const anyCommandId: unknown = expect.any(String);

const sent = () => server.commands.map(({ body }) => body);

const confirmIdentity = async () => {
  fireEvent.change(await screen.findByLabelText("Current password"), {
    target: { value: randomUUID() },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));
  fireEvent.click(await screen.findByRole("button", { name: "Done" }));
};

const notice = async (words: string | RegExp) => {
  const said = await screen.findByText(words);
  expect(said.closest('[role="status"]')).toBe(document.activeElement);
};

describe("another period", () => {
  const ask = async () => {
    show();
    press(await itemIn(POLICY, "Expenses"), "Change the period of Expenses");

    return await dialog();
  };

  const fill = (form: Form, length = "10 years", why = "Our auditor asks.") => {
    pick(form, length);
    type(form, "Why", why);
    press(form, "Save the period");
  };

  it("is one of those the review offers, counts from now on, and sends exactly what was chosen", async () => {
    const form = await ask();
    expect(
      form
        .getAllByRole("radio")
        .map((radio) => radio.closest('[data-slot="field"]')?.textContent),
    ).toEqual(["7 years (recommended, counts now)", "8 years", "10 years"]);
    expect(
      form.getByText(
        "This counts for records whose period starts after you save. Every other record keeps the period it has.",
      ),
    ).toBeTruthy();
    server.write = () => saved({ version: 1, superseded: false });
    fill(form, "10 years", "  Our auditor \n asks. ");
    await closed();
    await notice(
      "Saved. The period of Expenses is now 10 years. It counts for records whose period starts from now on.",
    );
    expect(server.commands).toEqual([
      {
        path: `${ROUTE}/period`,
        body: {
          legalEntityId: ENTITY,
          schedule: "expense_claim.US",
          scheduleVersion: 2,
          expectedVersion: 0,
          length: 10,
          reason: "Our auditor asks.",
          commandId: anyCommandId,
        },
      },
    ]);
    expect(server.asked).toEqual([ROUTE, ROUTE]);
  });

  it("starts from the choice there is, and refuses the period that already counts", async () => {
    server.entities = [
      entityOf([
        expenses({
          choices: [
            {
              schedule: sample.schedule,
              version: 4,
              length: 8,
              unit: "year",
              reason: "Eight.",
              effectiveAt: "2027-02-01T09:00:00Z",
              chosenBy: "Fay Finance",
            },
          ],
        }),
      ]),
    ];
    const form = await ask();
    fill(form, "8 years (counts now)");
    expect(problemsIn(form)).toEqual([
      "This period counts already. Choose another one.",
    ]);
    server.write = () => saved({ version: 5, superseded: false });
    fill(form, "7 years (recommended)");
    await closed();
    expect(sent()).toEqual([
      expect.objectContaining({ expectedVersion: 4, length: 7 }),
    ]);
  });

  it("needs a period and a reason, names both once and sends nothing", async () => {
    const form = await ask();
    press(form, "Save the period");
    await waitFor(() =>
      expect(form.getByText(WASNT).closest('[role="alert"]')).toBe(
        document.activeElement,
      ),
    );
    expect(problemsIn(form)).toEqual(["Choose a period.", "Write why."]);
    expect(server.commands).toEqual([]);
  });

  it("leads from each problem to the question it is about", async () => {
    const form = await ask();
    press(form, "Save the period");
    await waitFor(() => expect(problemsIn(form)).toHaveLength(2));
    fireEvent.click(form.getByRole("link", { name: "Choose a period." }));
    expect(document.activeElement).toBe(
      form.getByRole("radio", { name: "7 years (recommended, counts now)" }),
    );
    fireEvent.click(form.getByRole("link", { name: "Write why." }));
    expect(document.activeElement).toBe(form.getByLabelText("Why"));
  });

  it("is changed for one work relationship at a time", async () => {
    server.entities = [
      entityOf([
        expenses({
          schedules: [
            sample,
            {
              ...sample,
              schedule: "expense_claim.US.employee",
              version: 3,
              relationship: "employee",
            },
          ],
        }),
      ]),
    ];
    show();
    press(
      await itemIn(POLICY, "Expenses"),
      "Change the period of Expenses (Employee)",
    );
    const form = await dialog();
    server.write = () => saved({ version: 1, superseded: false });
    fill(form);
    await closed();
    await notice(
      "Saved. The period of Expenses (Employee) is now 10 years. It counts for records whose period starts from now on.",
    );
    expect(sent()).toEqual([
      expect.objectContaining({
        schedule: "expense_claim.US.employee",
        scheduleVersion: 3,
        length: 10,
      }),
    ]);
  });

  it("is sent again with the same command after a lost answer, and with a new one after a change", async () => {
    const form = await ask();
    server.write = lost;
    fill(form);
    await expect(form.findByText(MAYBE)).resolves.toBeTruthy();
    press(form, "Save the period");
    await waitFor(() => expect(server.commands).toHaveLength(2));
    await expect(
      form.findByRole("button", { name: "Save the period" }),
    ).resolves.toBeTruthy();
    server.write = () => saved({ version: 1, superseded: false });
    type(form, "Why", "Another reason.");
    press(form, "Save the period");
    await closed();
    const [first, again, changed] = sent();
    expect(again).toEqual(first);
    const { commandId: previousId } = first ?? {};
    const { commandId: changedId } = changed ?? {};
    expect(changedId).not.toBe(previousId);
  });

  it("says that the policy changed meanwhile and reads it again", async () => {
    const form = await ask();
    server.write = () =>
      refused(
        "stale",
        "The records policy changed meanwhile. Nothing was saved. Look at what it says now.",
      );
    fill(form);
    await expect(
      form.findByText(/^The records policy changed meanwhile/u),
    ).resolves.toBeTruthy();
    expect(form.getByText(WASNT)).toBeTruthy();
    await waitFor(() => expect(server.asked).toEqual([ROUTE, ROUTE]));
  });

  it("says when somebody chose again after a request whose answer was lost", async () => {
    const form = await ask();
    server.write = () =>
      Response.json({ outcome: "exact_replay", version: 1, superseded: true });
    fill(form);
    await closed();
    await notice(
      "This was saved before, and somebody has chosen another period since. Look at what the policy says now.",
    );
    expect(server.commands).toHaveLength(1);
  });

  it("isn’t offered while the review allows only one", async () => {
    server.entities = [
      entityOf([expenses({ schedules: [{ ...sample, lengths: [7] }] })]),
    ];
    show();
    const kind = await itemIn(POLICY, "Expenses");
    expect(kind.queryByRole("button", { name: /^Change/u })).toBeNull();
  });
});

describe("the dates of records", () => {
  const due = (change = {}) =>
    expenses({
      due: 12,
      fixed: 3,
      next: { records: 12, moves: 0, sha256: digest("a") },
      ...change,
    });

  const ask = async () => {
    show();
    press(await itemIn(POLICY, "Expenses"), "Record the dates of Expenses");

    return await dialog();
  };

  it("are recorded for exactly the records that were shown", async () => {
    server.entities = [entityOf([due()])];
    const form = await ask();
    expect(
      form.getByText(
        "The period of 12 records has started. Asym records until which day each one is kept. Another choice of period doesn’t change that day later.",
      ),
    ).toBeTruthy();
    server.write = () => saved({ recorded: 12, remaining: 0 });
    press(form, "Record the dates");
    await closed();
    await notice("The dates of 12 records are recorded.");
    expect(server.commands).toEqual([
      {
        path: `${ROUTE}/results`,
        body: {
          legalEntityId: ENTITY,
          purpose: "expense_claim",
          reviewedSha256: digest("a"),
          commandId: anyCommandId,
        },
      },
    ]);
  });

  it("say how many move to another day and how many wait for the next time", async () => {
    server.entities = [
      entityOf([
        due({
          due: 7000,
          next: { records: 5000, moves: 1, sha256: digest("b") },
        }),
      ]),
    ];
    const form = await ask();
    expect(
      form.getByText(
        "The period of 7,000 records has started. Asym records until which day each one is kept. Another choice of period doesn’t change that day later. 1 record gets another day than was recorded before, because the review changed. Only 5,000 fit in one step. Do it again for the others.",
      ),
    ).toBeTruthy();
    server.write = () => saved({ recorded: 5000, remaining: 2000 });
    press(form, "Record the dates");
    await closed();
    await notice("The dates of 5,000 records are recorded. 2,000 are left.");
  });

  it("aren’t offered when nothing is due", async () => {
    show();
    await itemIn(POLICY, "Expenses");
    expect(
      screen.queryByRole("button", { name: /^Record the dates/u }),
    ).toBeNull();
  });
});

describe("a legal hold", () => {
  const support = kindOf({
    total: 3,
    schedules: [{ ...sample, schedule: "support_assignment.US" }],
    ruleCauses: [],
  });

  const ask = async () => {
    show();
    press(await region(HOLDS), "Place a legal hold");

    return await dialog();
  };

  const placed = () => saved({ holdId: HOLD, released: false });

  it("covers every record unless a person says less, and goes on until somebody releases it", async () => {
    const form = await ask();
    expect(
      form.getByText(
        "The records stay, also after their period, until somebody releases the hold. Support, expenses and payments go on as before.",
      ),
    ).toBeTruthy();
    server.write = placed;
    pick(form, "Lawsuit or claim");
    type(form, "Reference", "  Case\t12/2027 ");
    type(form, "Look at it again on", "2027-03-10");
    press(form, "Place the hold");
    await closed();
    await notice(
      "The hold is placed. Its records stay until somebody releases it.",
    );
    expect(server.commands).toEqual([
      {
        path: `${ROUTE}/holds`,
        body: {
          legalEntityId: ENTITY,
          supportAssignmentId: null,
          family: null,
          basis: "litigation",
          reference: "Case 12/2027",
          reviewOn: "2027-03-10",
          commandId: anyCommandId,
        },
      },
    ]);
  });

  it("can cover one family of one support assignment", async () => {
    server.entities = [entityOf([support, expenses()])];
    server.lists = {
      [`legalEntityId=${ENTITY}&purpose=support_assignment`]: {
        records: [
          recordOf({ key: NORTH, labels: ["North Field"] }),
          recordOf({
            key: "88888888-8888-4888-8888-888888888888",
            labels: [],
            withheld: "protected_person",
          }),
        ],
        hasMore: true,
      },
      [`legalEntityId=${ENTITY}&purpose=support_assignment&before=88888888-8888-4888-8888-888888888888`]:
        {
          records: [
            recordOf({
              key: "99999999-9999-4999-8999-999999999999",
              labels: ["Andes"],
            }),
          ],
          hasMore: false,
        },
    };
    const form = await ask();
    await expect(
      form.findByText(
        "Support assignments with a protected person, or with one whose security level nobody has reviewed, aren’t in this list. Hold the records of all of them instead.",
      ),
    ).resolves.toBeTruthy();
    fireEvent.click(form.getByRole("combobox", { name: "Support assignment" }));
    expect(
      (await screen.findAllByRole("option")).map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["All support assignments", "Andes", "North Field"]);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    await choose(form, "Support assignment", "North Field");
    await choose(form, "Kind of records", "Expenses");
    server.write = placed;
    pick(form, "Audit");
    type(form, "Reference", "Audit 2026");
    type(form, "Look at it again on", "2027-12-31");
    press(form, "Place the hold");
    await closed();
    expect(sent()).toEqual([
      expect.objectContaining({
        supportAssignmentId: NORTH,
        family: "expenses",
        basis: "audit",
      }),
    ]);
  });

  it("needs a reason, a reference and a day from today on", async () => {
    const form = await ask();
    type(form, "Look at it again on", "2027-03-09");
    press(form, "Place the hold");
    await waitFor(() =>
      expect(form.getByText(WASNT).closest('[role="alert"]')).toBe(
        document.activeElement,
      ),
    );
    expect(problemsIn(form)).toEqual([
      "Choose why the records must stay.",
      "Write a reference.",
      "Choose today or a later day.",
    ]);
    expect(server.commands).toEqual([]);
  });

  it("is listed with its reason, what it covers, its reference, who placed it and when to look again", async () => {
    server.entities = [
      entityOf([expenses()], {
        holds: [
          holdOf({ placedBy: "Worker 7" }),
          holdOf({
            id: "77777777-7777-4777-8777-777777777777",
            family: "support",
            supportAssignmentId: NORTH,
            basis: "regulator",
            reference: "Letter 4",
            reviewOn: "2027-03-01",
            reviewDue: true,
          }),
        ],
      }),
    ];
    show();
    const all = await itemIn(HOLDS, "Lawsuit or claim: all records");
    expect(wordsOf(all, "Reference")).toBe("Case 12/2027");
    expect(wordsOf(all, "Placed")).toBe("February 1, 2027, by Worker 7");
    expect(wordsOf(all, "Look at it again on")).toBe("June 1, 2027");

    const one = await itemIn(
      HOLDS,
      "Question from an authority: Support of one support assignment, name withheld",
    );

    expect(wordsOf(one, "Look at it again on")).toBe("March 1, 2027, due now");
  });

  it("ends only when a person says why", async () => {
    server.entities = [entityOf([expenses()], { holds: [holdOf()] })];
    show();
    press(await itemIn(HOLDS, "Lawsuit or claim: all records"), "Release");
    const form = await dialog();
    expect(
      form.getByText(
        "Lawsuit or claim: all records. Reference Case 12/2027. After the release, only the period of these records counts, unless another hold covers them.",
      ),
    ).toBeTruthy();
    press(form, "Release the hold");
    await waitFor(() =>
      expect(problemsIn(form)).toEqual(["Choose why the hold ends."]),
    );
    server.write = () => saved({});
    pick(form, "The matter has ended");
    press(form, "Release the hold");
    await closed();
    await notice("The hold is released.");
    expect(server.commands).toEqual([
      {
        path: `${ROUTE}/holds/release`,
        body: {
          legalEntityId: ENTITY,
          holdId: HOLD,
          reason: "matter_ended",
          commandId: anyCommandId,
        },
      },
    ]);
  });

  it("keeps what was filled in while Asym asks who the person is", async () => {
    server.entities = [entityOf([expenses()], { holds: [holdOf()] })];
    show();
    press(await itemIn(HOLDS, "Lawsuit or claim: all records"), "Release");
    const form = await dialog();
    server.write = () =>
      Response.json(
        { code: "FRESH_PROOF_REQUIRED", error: "Confirm your identity first." },
        {
          status: 403,
          headers: { "x-asym-fresh-proof": "required" },
        },
      );
    pick(form, "It was placed by mistake");
    press(form, "Release the hold");
    await expect(
      form.findByText("Confirm your identity first."),
    ).resolves.toBeTruthy();
    server.write = () => saved({});
    press(form, "Release the hold");
    await closed();
    expect(sent()).toEqual([
      expect.objectContaining({ reason: "placed_by_mistake" }),
      expect.objectContaining({ reason: "placed_by_mistake" }),
    ]);
  });

  it("puts a person back on the button they pressed once Asym knows who they are", async () => {
    server.entities = [entityOf([support])];
    server.lists = {
      [`legalEntityId=${ENTITY}&purpose=support_assignment`]: {
        records: [recordOf({ key: NORTH, labels: ["North Field"] })],
        hasMore: false,
      },
    };
    show(
      <>
        <RecordsPage />
        <StaffProofPrompt />
      </>,
    );

    const opener = (await region(HOLDS)).getByRole("button", {
      name: "Place a legal hold",
    });

    opener.focus();
    fireEvent.click(opener);
    const form = await dialog();
    pick(form, "Lawsuit or claim");
    await form.findByRole("combobox", { name: "Support assignment" });
    await choose(form, "Support assignment", "North Field");
    type(form, "Reference", "Case 12");
    type(form, "Look at it again on", "2027-03-10");
    const first = Promise.withResolvers<Response>();
    server.write = (path) =>
      path === PASSWORD ? Response.json({ ok: true }) : first.promise;
    const place = form.getByRole("button", { name: "Place the hold" });
    place.focus();
    fireEvent.click(place);
    await waitFor(() => expect(place.textContent).toBe("Saving…"));
    expect(place.matches(":disabled")).toBe(false);
    expect(place.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(place);
    fireEvent.submit(form.getByLabelText("Reference"));
    first.resolve(
      Response.json(
        { code: "FRESH_PROOF_REQUIRED", error: "Confirm it is you." },
        { status: 403, headers: { "x-asym-fresh-proof": "required" } },
      ),
    );
    await confirmIdentity();
    await waitFor(() => expect(document.activeElement).toBe(place));
    expect(server.commands.map(({ path }) => path)).toEqual([
      `${ROUTE}/holds`,
      PASSWORD,
    ]);
    server.write = placed;
    fireEvent.click(place);
    await closed();
    await notice(
      "The hold is placed. Its records stay until somebody releases it.",
    );
  });

  it("gives the focus back to its button when the person changes their mind", async () => {
    await ask();
    press(await dialog(), "Cancel");
    await closed();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Place a legal hold" }),
      ),
    );
    expect(server.commands).toEqual([]);
  });

  it("is said to be absent when there is none", async () => {
    show();
    expect(
      (await region(HOLDS)).getByText("There is no legal hold."),
    ).toBeTruthy();
  });
});
