// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ROUTE,
  OBSERVED,
  roof,
  bus,
  own,
  abroad,
  handedOver,
  keptOf,
  payment,
  saved,
  refused,
  show,
  section,
  amountIn,
  press,
  dialog,
  type,
  problemsIn,
  closed,
  READY,
  WAITING,
  RECORDED,
  ATTENTION,
  world,
  freshReimbursementPage,
} from "./reimbursements-harness";

freshReimbursementPage();

describe("a payment", () => {
  const paying = async () => {
    const amount = await amountIn(WAITING, "Ana Ruiz Corner Hardware");
    press(amount, "Record payment confirmation");

    return await dialog();
  };

  it("covers what is still owed, and other expenses of the same person when it was for them too", async () => {
    world.stored = {
      waiting: [
        handedOver(roof, { stage: "partly_paid", coveredMinor: 10_000 }),
        handedOver(own),
        handedOver(abroad),
      ],
      together: [handedOver(bus)],
    };

    show();
    const form = await paying();
    expect(
      form.getByRole("heading", { name: "Record a payment to Ana Ruiz" }),
    ).toBeTruthy();
    const roofField = form.getByLabelText(/^Amount for Corner Hardware/u);
    expect(roofField).toHaveProperty("value", "37.42");
    expect(
      form.getByText("Loading the other expenses of this person…"),
    ).toBeTruthy();

    const others = within(
      await form.findByRole("group", {
        name: "Did this payment cover other expenses too?",
      }),
    );

    expect(world.asked).toContain(`${ROUTE}?with=${roof.amountId}`);
    expect(others.getAllByRole("textbox")).toEqual([
      others.getByLabelText(/^Amount for Night Bus/u),
    ]);
    expect(others.getByRole("textbox")).toHaveProperty("value", "");
    expect(form.queryByText(/^Loading/u)).toBeNull();
    expect(form.queryByText(/Print Shop|Taxi Nord/u)).toBeNull();

    type(form, /^Amount for Corner Hardware/u, "37,42");
    press(form, "Record payment confirmation");
    expect(problemsIn(form)).toEqual([
      "Write the amount for Corner Hardware as a number, such as 37.42.",
      "Choose the day.",
      "Write the reference.",
    ]);
    expect(world.commands).toEqual([]);

    type(form, /^Amount for Corner Hardware/u, "37.42");
    type(form, /^Amount for Night Bus/u, "5");
    type(form, "Day of the payment", "2027-03-13");
    type(form, "Reference", " TR-1 ");
    press(form, "Record payment confirmation");
    await closed();
    expect(
      screen.getByText("Recorded: $42.42 was paid to Ana Ruiz."),
    ).toBeTruthy();
    expect(world.commands).toMatchObject([
      {
        path: ROUTE,
        body: {
          kind: "payment",
          amounts: [
            { amountId: roof.amountId, amountMinor: 3742 },
            { amountId: bus.amountId, amountMinor: 500 },
          ],
          overpaidMinor: 0,
          happenedOn: "2027-03-13",
          reference: "TR-1",
        },
      },
    ]);
  });

  it("says where the list of other expenses ends", async () => {
    world.stored = { waiting: [handedOver(roof)] };
    world.read = (url) =>
      url.searchParams.has("with")
        ? Response.json({
            amounts: [handedOver(bus)],
            hasMore: true,
            observedAt: OBSERVED,
          })
        : null;
    show();
    const form = await paying();
    await expect(
      form.findByText(
        "Write an amount only for those it covered. Leave the others empty. This person has more open expenses than one record can hold. The newest 99 others are listed.",
      ),
    ).resolves.toBeTruthy();
  });

  it("can be recorded when the other expenses couldn't load, and they can be asked for again", async () => {
    world.stored = { waiting: [handedOver(roof)], together: [handedOver(bus)] };
    world.read = (url) =>
      url.searchParams.has("with") ? new Response("", { status: 503 }) : null;
    show();
    const form = await paying();
    await expect(
      form.findByText("The other expenses of this person couldn’t load"),
    ).resolves.toBeTruthy();
    expect(
      form.getByText(
        "If this payment covered more than one expense, load them before you record it.",
      ),
    ).toBeTruthy();
    type(form, "Reference", "TR-1");

    world.read = () => null;
    press(form, "Load them again");
    await expect(
      form.findByLabelText(/^Amount for Night Bus/u),
    ).resolves.toBeTruthy();
    expect(form.queryByText(/couldn’t load/u)).toBeNull();
    expect(form.getByLabelText("Reference")).toHaveProperty("value", "TR-1");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        form.getByLabelText(/^Amount for Corner Hardware/u),
      ),
    );
  });

  it("keeps what was written for other expenses when it is refused", async () => {
    world.stored = { waiting: [handedOver(roof)], together: [handedOver(bus)] };
    world.write = () => {
      world.stored = { waiting: [handedOver(roof)], together: [] };

      return refused("recorded_for_another", "Words of the route");
    };

    show();
    const form = await paying();
    const busField = await form.findByLabelText(/^Amount for Night Bus/u);
    fireEvent.change(busField, { target: { value: "5" } });
    type(form, "Day of the payment", "2027-03-13");
    type(form, "Reference", "TR-1");
    press(form, "Record payment confirmation");
    await expect(form.findByText("Words of the route")).resolves.toBeTruthy();
    await waitFor(() => expect(world.client.isFetching()).toBe(0));
    expect(form.getByLabelText(/^Amount for Night Bus/u)).toHaveProperty(
      "value",
      "5",
    );
  });

  it("isn't of a day before the money of its expenses was spent", async () => {
    world.stored = { waiting: [handedOver(roof)], together: [handedOver(bus)] };
    show();
    const form = await paying();
    type(form, "Day of the payment", "2027-03-08");
    type(form, "Reference", "TR-1");
    press(form, "Record payment confirmation");
    expect(problemsIn(form)).toEqual([
      "The day can’t be before March 9, 2027, when the money was spent. Check the year.",
    ]);
    expect(world.commands).toEqual([]);

    fireEvent.change(await form.findByLabelText(/^Amount for Night Bus/u), {
      target: { value: "5" },
    });
    expect(form.queryByRole("link")).toBeNull();
    type(form, "Day of the payment", "2027-03-07");
    expect(problemsIn(form)).toEqual([
      "The day can’t be before March 8, 2027, when the money was spent. Check the year.",
    ]);
    type(form, "Day of the payment", "2027-03-08");
    press(form, "Record payment confirmation");
    await closed();
    expect(world.commands).toMatchObject([
      { body: { happenedOn: "2027-03-08" } },
    ]);
  });

  it("beyond what is owed is refused until the person names it an overpayment", async () => {
    world.stored = { waiting: [handedOver(roof)] };
    world.write = () =>
      refused("more_than_owed", "This is more than what is still owed.", 3600);
    show();
    const form = await paying();
    type(form, /^Amount for Corner Hardware/u, "173.42");
    type(form, "Day of the payment", "2027-03-13");
    type(form, "Reference", "TR-1");
    press(form, "Record payment confirmation");

    const over = await form.findByRole("checkbox", {
      name: "$36.00 was paid beyond what is owed",
    });

    expect(
      form.getByText("This is more than what is still owed."),
    ).toBeTruthy();

    press(form, "Record payment confirmation");
    expect(world.commands).toHaveLength(1);
    expect(
      form.getAllByText(
        "Change the amounts, or confirm that more was paid than was owed.",
      ),
    ).toHaveLength(2);

    fireEvent.click(over);
    type(form, /^Amount for Corner Hardware/u, "137.42");
    expect(form.queryByRole("checkbox")).toBeNull();
    type(form, /^Amount for Corner Hardware/u, "173.42");
    world.write = () => new Response("", { status: 503 });
    press(form, "Record payment confirmation");
    await expect(
      form.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    world.write = saved;
    press(form, "Record payment confirmation");
    await closed();
    expect(world.commands.map(({ body }) => body.overpaidMinor)).toEqual([
      0, 3600, 3600,
    ]);
    expect(world.commands[2]).toEqual(world.commands[1]);
    expect(world.commands[1]?.body.commandId).not.toBe(
      world.commands[0]?.body.commandId,
    );
  });

  it("that was made a second time is recorded too, also when nothing more is owed", async () => {
    const both = payment(13_742, {
      kept: [keptOf(roof, 13_742), keptOf(bus, 500)],
    });

    const covered = handedOver(roof, {
      stage: "recorded",
      coveredMinor: 13_742,
      records: [both],
    });

    world.stored = {
      recorded: [covered],
      attention: [
        handedOver(
          { ...roof, amountId: "a6", merchant: "Paint House" },
          {
            stage: "overpaid",
            coveredMinor: 13_742,
            overpaidMinor: 3600,
            records: [payment(17_342, { corrected: true })],
          },
        ),
      ],
      together: [handedOver(bus, { stage: "recorded", coveredMinor: 500 })],
    };

    world.write = () =>
      refused(
        "more_than_owed",
        "This is more than what is still owed.",
        14_242,
      );
    show();
    const overpaid = await amountIn(ATTENTION, "Ana Ruiz Paint House");
    expect(
      overpaid.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Download payment package", "Record another payment"]);

    const amount = await amountIn(RECORDED, "Ana Ruiz Corner Hardware");
    expect(
      amount.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual([
      "Download payment package",
      "Record returned payment",
      "Correct a mistake",
      "Record another payment",
    ]);
    press(amount, "Record another payment");
    const form = await dialog();
    expect(
      form.getByRole("heading", { name: "Record another payment to Ana Ruiz" }),
    ).toBeTruthy();
    const roofField = form.getByLabelText(/^Amount for Corner Hardware/u);
    expect(roofField).toHaveProperty("value", "");
    expect(form.getByText("Nothing more is owed for it.")).toBeTruthy();

    type(form, /^Amount for Corner Hardware/u, "all of it");
    type(form, "Day of the payment", "2027-03-14");
    type(form, "Reference", "TR-2");
    press(form, "Record another payment");
    expect(problemsIn(form)).toEqual([
      "Write the amount for Corner Hardware as a number, such as 137.42.",
    ]);

    type(form, /^Amount for Corner Hardware/u, "137.42");
    fireEvent.change(await form.findByLabelText(/^Amount for Night Bus/u), {
      target: { value: "5" },
    });
    press(form, "Record another payment");
    fireEvent.click(
      await form.findByRole("checkbox", {
        name: "$142.42 was paid beyond what is owed",
      }),
    );
    world.write = saved;
    press(form, "Record another payment");
    await closed();
    expect(world.commands.map(({ body }) => body)).toMatchObject([
      { overpaidMinor: 0 },
      {
        kind: "payment",
        amounts: [
          { amountId: roof.amountId, amountMinor: 13_742 },
          { amountId: bus.amountId, amountMinor: 500 },
        ],
        overpaidMinor: 14_242,
        happenedOn: "2027-03-14",
        reference: "TR-2",
      },
    ]);
  });

  it("that was recorded already is refused in plain words, and the form stays", async () => {
    world.stored = { waiting: [handedOver(roof)] };
    world.write = () =>
      refused(
        "already_recorded",
        "A payment to this person with this reference is already recorded.",
      );
    show();
    const form = await paying();
    type(form, "Day of the payment", "2027-03-13");
    type(form, "Reference", "TR-1");
    press(form, "Record payment confirmation");
    await expect(
      form.findByText(
        "A payment to this person with this reference is already recorded.",
      ),
    ).resolves.toBeTruthy();
    expect(form.getByLabelText("Reference")).toHaveProperty("value", "TR-1");
    expect(form.queryByRole("checkbox")).toBeNull();
    press(form, "Cancel");
    await closed();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "Record payment confirmation",
      ),
    );
    const again = await paying();
    expect(again.queryByRole("alert")).toBeNull();
    expect(again.getByLabelText("Reference")).toHaveProperty("value", "");
  });

  it("is said to be saved when only the reading after it fails, and nothing is offered on old facts", async () => {
    world.stored = { waiting: [handedOver(roof)], ready: [bus] };
    world.write = (path) => {
      world.read = () => new Response("", { status: 503 });

      return saved(path);
    };

    show();
    await (await section(READY)).findByText("Night Bus");
    const form = await paying();
    type(form, "Day of the payment", "2027-03-13");
    type(form, "Reference", "TR-1");
    press(form, "Record payment confirmation");
    await closed();
    expect(
      screen.getByText("Recorded: $137.42 was paid to Ana Ruiz."),
    ).toBeTruthy();
    await expect(
      screen.findByText("Couldn’t refresh the reimbursements"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Corner Hardware")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getAllByRole("button").map(({ textContent }) => textContent),
      ).toEqual(["Refresh", "Download payment package"]),
    );
    expect(screen.queryByRole("checkbox")).toBeNull();

    world.read = () => null;
    world.stored = {
      recorded: [
        handedOver(roof, {
          stage: "recorded",
          coveredMinor: 13_742,
          records: [payment(13_742)],
        }),
      ],
    };
    press(screen, "Refresh");
    await expect(
      amountIn(RECORDED, "Ana Ruiz Corner Hardware"),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByText("Couldn’t refresh the reimbursements"),
    ).toBeNull();
  });

  it("that came back is recorded against what is left of it", async () => {
    const both = payment(13_742, {
      kept: [keptOf(roof, 13_742), keptOf(bus, 500)],
    });

    world.stored = {
      recorded: [
        handedOver(roof, {
          stage: "recorded",
          coveredMinor: 13_742,
          records: [both],
        }),
      ],
    };

    show();
    const amount = await amountIn(RECORDED, "Ana Ruiz Corner Hardware");
    press(amount, "Record returned payment");
    const form = await dialog();
    expect(form.getByLabelText(/^Amount for Night Bus/u)).toHaveProperty(
      "value",
      "5.00",
    );
    expect(world.asked.filter((url) => url.includes("with="))).toEqual([]);
    type(form, /^Amount for Night Bus/u, "");
    type(form, "Day the money came back", "2027-03-15");
    type(form, "Reference", "BACK-0");
    world.write = () =>
      refused("already_recorded", "This is already recorded.");
    press(form, "Record returned payment");
    await expect(
      form.findByText("This is already recorded."),
    ).resolves.toBeTruthy();
    world.commands = [];
    world.write = saved;
    type(form, "Reference", "BACK-1");
    press(form, "Record returned payment");
    await closed();
    expect(
      screen.getByText(
        "Recorded: $137.42 came back from the payment to Ana Ruiz.",
      ),
    ).toBeTruthy();
    expect(world.commands).toMatchObject([
      {
        path: ROUTE,
        body: {
          kind: "return",
          recordId: both.recordId,
          amounts: [{ amountId: roof.amountId, amountMinor: 13_742 }],
          happenedOn: "2027-03-15",
          reference: "BACK-1",
        },
      },
    ]);
  });

  it("recorded by mistake is corrected, and stays visible", async () => {
    world.stored = {
      recorded: [
        handedOver(roof, {
          stage: "recorded",
          coveredMinor: 13_742,
          records: [payment(13_742)],
        }),
      ],
    };

    world.write = (path) => {
      world.stored = {
        waiting: [
          handedOver(roof, {
            records: [
              payment(13_742, { corrected: true, kept: [keptOf(roof, 0)] }),
              payment(-13_742, {
                recordId: "f3333333-3333-4333-8333-333333333333",
                kind: "payment_correction",
                happenedOn: null,
                reference: null,
                kept: null,
              }),
            ],
          }),
        ],
      };

      return saved(path);
    };

    show();
    press(
      await amountIn(RECORDED, "Ana Ruiz Corner Hardware"),
      "Correct a mistake",
    );
    const form = await dialog();
    expect(form.getByRole("heading").textContent).toBe("Correct this record?");
    press(form, "Correct the record");
    await closed();
    expect(world.commands).toMatchObject([
      { body: { kind: "correction", recordId: payment(1).recordId } },
    ]);
    const amount = await amountIn(WAITING, "Ana Ruiz Corner Hardware");
    expect(amount.getAllByRole("listitem")).toHaveLength(1);
    expect(amount.getByRole("listitem").textContent).toContain(
      "This was a mistake and was corrected. It doesn’t count.",
    );
    expect(
      amount.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Download payment package", "Record payment confirmation"]);
  });

  it("of the person's own expense is recorded by another person", async () => {
    world.stored = {
      waiting: [handedOver(own)],
      attention: [
        handedOver(
          { ...own, amountId: "a7" },
          { stage: "returned", records: [payment(13_742)] },
        ),
      ],
    };

    show();
    await amountIn(WAITING, "Fay Finance Print Shop");
    await amountIn(ATTENTION, "Fay Finance Print Shop");
    expect(screen.getAllByText(/^This is your own expense\./u)).toHaveLength(2);
    expect(
      screen.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual([
      "Refresh",
      "Download payment package",
      "Download payment package",
    ]);
  });
});
