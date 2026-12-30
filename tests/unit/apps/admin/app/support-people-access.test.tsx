// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createPeoplePage,
  WORKERS,
  ASSOCIATED,
  MAY_USE,
  NO_ACCESS,
  LAST_LINE,
  UNCHANGED,
  EAST,
  id,
  person,
  takesPart,
  mayUse,
  peoplePage,
  saved,
  says,
  openPeople,
  press,
  pick,
  askForIdentity,
  tick,
  openAdd,
} from "./support-people-harness";
import type { SupportPerson } from "@asym/api/field-accounts/answer";

describe("AL-1137: workspace access and identity checks", () => {
  let page: ReturnType<typeof createPeoplePage>;

  beforeEach(() => {
    page = createPeoplePage();

    return page.dispose;
  });

  it("ends an association with a reason, and says that sight goes on, with the other control beside it", async () => {
    page.api.people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    const view = page.show();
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
    expect(page.sent).toEqual([]);
    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    page.api.save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await waitFor(() => expect(page.sent).toHaveLength(1));
    expect(page.sent[0]).toMatchObject({
      action: "end_association",
      supportAssignmentId: EAST,
      participantId: id(9),
      reason: "recorded_in_error",
    });
    expect(page.sent[0]).not.toHaveProperty("endsAt");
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

      page.api.people = () => list(before);
      const view = page.show();
      const panel = await openPeople(view);
      fireEvent.click(
        await panel.findByRole("button", {
          name: "End association of Avery Stone",
        }),
      );
      const form = within(panel.getByRole("form"));
      const reason = form.getByRole("radio", { name: "Recorded in error" });
      fireEvent.click(reason);
      page.api.people = () => list(after);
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
      expect(page.sent).toEqual([]);
    },
  );

  it("withdraws access from the end review, and says the association goes on", async () => {
    page.api.people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    const view = page.show();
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
    page.api.save = () => says(saved({ access: "withdrawn" }));
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    fireEvent.click(form.getByRole("button", { name: "Withdraw access" }));
    await expect(
      panel.findByText(
        "Access to the Support Workspace was withdrawn from Avery Stone.",
      ),
    ).resolves.toBeTruthy();
    expect(page.sent).toEqual([
      {
        action: "withdraw_access",
        supportAssignmentId: EAST,
        membershipId: id(8),
        grantVersion: id(7),
        commandId: z.string().parse(page.sent[0]?.commandId),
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

      page.api.people = () => list(before);
      const panel = await openPeople(page.show());
      fireEvent.click(await panel.findByRole("button", { name: open }));
      page.api.save = () => Promise.reject(new TypeError("offline"));
      page.api.people = () => list(access === "given" ? mayUse : {});
      press(panel, action);
      await panel.findByText("It may have been saved");
      expect(panel.getByRole("listitem").textContent).toContain(
        access === "given" ? MAY_USE : NO_ACCESS,
      );

      page.api.people = () => list(after);
      page.api.save = () => says(saved({ outcome: "exact_replay", access }));
      press(panel, action);
      await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
      expect(page.sent[1]).toEqual(page.sent[0]);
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
      page.api.people = () =>
        says(peoplePage([person(1, "Avery Stone", grants)]));
      const panel = await openPeople(page.show());
      fireEvent.click(await panel.findByRole("button", { name: open }));
      page.api.save = () => says(saved({ access }));
      press(panel, action);
      await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
      expect(panel.getByRole("status").textContent).toBe(receipt);
      expect(panel.getByRole("listitem").textContent).toContain(current);
    },
  );

  it("keeps the reviewed grant on the form when the list refreshes", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", mayUse)]));
    const view = page.show();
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

    page.api.save = () => says({ code: "grant_changed", error: reason }, 409);
    page.api.people = () =>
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
    expect(page.sent[0]).toMatchObject({ grantVersion: id(7) });
    press(form, "Cancel");
    press(panel, "Withdraw access of Avery Stone");
    press(panel, "Withdraw access");
    await waitFor(() =>
      expect(page.sent[1]).toMatchObject({ grantVersion: id(6) }),
    );
  });

  it("gives access to a person on the list without touching the association", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const view = page.show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Give access to Avery Stone");
    expect(panel.getByText(UNCHANGED)).toBeTruthy();
    page.api.save = () => says(saved({ access: "given" }));
    fireEvent.click(panel.getByRole("button", { name: "Give access" }));
    await waitFor(() => expect(page.sent).toHaveLength(1));
    expect(page.sent[0]).toMatchObject({
      action: "add",
      workerId: id(4),
      associate: false,
      giveAccess: true,
    });
    expect(page.asked).not.toContain(WORKERS);
  });

  it("keeps the answers and says why when the server refuses, then uses a new command id", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);

    const reason =
      "This person has no active missionary sign-in here, so access wasn’t given.";

    page.api.save = () => says({ code: "no_login", error: reason }, 409);
    press(panel, "Save");
    await expect(panel.findByText(reason)).resolves.toBeTruthy();
    expect(panel.getByText("It wasn’t saved")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(panel.getByRole("alert")),
    );
    page.api.save = () => says(saved({ access: "given" }));
    press(panel, "Save");
    await waitFor(() => expect(page.sent).toHaveLength(2));
    expect(page.sent[1]?.commandId).not.toBe(page.sent[0]?.commandId);
  });

  it("clears a refusal only once the submitted draft changes", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    page.api.save = () =>
      says({ code: "no_login", error: "Sign-in required." }, 409);
    press(panel, "Save");
    await panel.findByText("Sign-in required.");
    await page.readMissionariesAgain();
    expect(panel.getByText("Sign-in required.")).toBeTruthy();
    tick(panel, MAY_USE);
    tick(panel, ASSOCIATED);
    expect(panel.queryByText("Sign-in required.")).toBeNull();
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
  });

  it("leaves the focus in the password question, then on Save to try again", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    page.api.save = askForIdentity;

    const reading = Promise.withResolvers<Response>();
    page.api.people = () => reading.promise;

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
    expect(page.sent).toHaveLength(1);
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

    page.api.save = () => says(saved({ access: "given" }));
    fireEvent.click(again);
    await expect(
      panel.findByText(
        "Avery Stone was given access to the Support Workspace.",
      ),
    ).resolves.toBeTruthy();
  });
});
