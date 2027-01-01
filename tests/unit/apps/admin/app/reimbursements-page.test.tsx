// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import ReimbursementsPage from "../../../../../apps/admin/app/(app)/field-accounts/reimbursements/page-client";
import { Toaster } from "@asym/ui/components/shadcn/sonner";
import {
  ROUTE,
  FINANCE,
  OBSERVED,
  roof,
  bus,
  own,
  abroad,
  HANDOFF,
  handedOver,
  payment,
  packed,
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
  Caught,
  world,
  freshReimbursementPage,
} from "./reimbursements-harness";

freshReimbursementPage();

describe("the reimbursements", () => {
  it("say what is owed to whom, and where each amount stands", async () => {
    world.stored = {
      ready: [roof],
      waiting: [
        handedOver(bus),
        handedOver(own, { stage: "partly_paid", coveredMinor: 10_000 }),
      ],
      recorded: [
        handedOver(abroad, {
          stage: "recorded",
          coveredMinor: 13_742,
          records: [payment(13_742)],
        }),
      ],
      attention: [
        handedOver(
          { ...roof, amountId: "a5", merchant: "Tool Barn" },
          {
            stage: "returned",
            records: [
              payment(13_742, { kept: [] }),
              payment(-13_742, {
                recordId: "f2222222-2222-4222-8222-222222222222",
                kind: "return",
                reference: "BACK-1",
                kept: null,
              }),
            ],
          },
        ),
        handedOver(
          { ...roof, amountId: "a6", merchant: "Paint House" },
          {
            stage: "overpaid",
            coveredMinor: 13_742,
            overpaidMinor: 3600,
            records: [payment(17_342)],
          },
        ),
      ],
    };

    show();

    const ready = await amountIn(READY, "Ana Ruiz Corner Hardware");
    expect(
      (await section(READY)).getByText(
        /An approval can’t be taken back yet, so don’t hand over an amount that your organization’s card already paid\./u,
      ),
    ).toBeTruthy();
    expect(ready.getByText("$137.42")).toBeTruthy();
    expect(ready.getByText("March 9, 2027")).toBeTruthy();
    expect(ready.getByText("Quiet Org Inc.")).toBeTruthy();

    const waiting = await amountIn(WAITING, "Ana Ruiz Night Bus");
    expect(
      waiting.getByText(/was handed over to First Bank website on/u),
    ).toHaveProperty(
      "textContent",
      "Payment package 1 was handed over to First Bank website on March 12, 2027 as a file, reference UP-7.",
    );

    const partly = await amountIn(WAITING, "Fay Finance Print Shop");
    expect(
      partly.getByText("$100.00 is recorded. $37.42 is still owed."),
    ).toBeTruthy();

    const recorded = await amountIn(RECORDED, "Ana Ruiz Taxi Nord");
    expect(recorded.getByText(/came through|was paid on/u)).toHaveProperty(
      "textContent",
      "CA$137.42 was paid on March 13, 2027, reference TR-1. Recorded by finance.",
    );

    const returned = await amountIn(ATTENTION, "Ana Ruiz Tool Barn");
    expect(
      returned.getByText("Money came back. $137.42 is owed again."),
    ).toBeTruthy();
    expect(returned.getByText(/came back on/u)).toHaveProperty(
      "textContent",
      "$137.42 came back on March 13, 2027, reference BACK-1. Recorded by finance.",
    );

    const overpaid = await amountIn(ATTENTION, "Ana Ruiz Paint House");
    expect(
      overpaid.getByText("$36.00 more than the amount owed was paid."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(
      /settled|reconciled|mark(ed)? paid/iu,
    );
  });

  it("say plainly when there is nothing", async () => {
    show();
    await expect(
      screen.findByText("Nothing needs attention."),
    ).resolves.toBeTruthy();
    await expect(
      (await section(READY)).findByText("Nothing is ready."),
    ).resolves.toBeTruthy();
    await expect(
      (await section(WAITING)).findByText("Nothing is waiting."),
    ).resolves.toBeTruthy();
    await expect(
      (await section(RECORDED)).findByText("Nothing is recorded yet."),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("answer as an unknown address, and ask for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() => show(["field_accounts.view", "expenses.review"])).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(world.asked).toEqual([]);
  });
});

describe("a payment package", () => {
  it("holds the chosen expenses, never the person's own, and is prepared once", async () => {
    world.stored = { ready: [roof, bus, own, abroad] };
    show();
    const ready = await section(READY);
    await ready.findByText("Taxi Nord");
    expect(
      ready.getAllByRole("checkbox").map((box) => box.ariaChecked),
    ).toEqual(["false", "false", "false"]);
    expect(
      ready.queryByRole("checkbox", { name: "Fay Finance Print Shop" }),
    ).toBeNull();
    expect(
      ready.getByText(
        "This is your own expense. Another person hands it over and records its payment.",
      ),
    ).toBeTruthy();

    press(ready, "Prepare payment package");
    expect(ready.getByText("Choose at least one expense.")).toBeTruthy();

    fireEvent.click(
      ready.getByRole("checkbox", { name: "Ana Ruiz Corner Hardware" }),
    );
    fireEvent.click(
      ready.getByRole("checkbox", { name: "Ana Ruiz Taxi Nord" }),
    );
    press(ready, "Prepare payment package");
    expect(
      ready.getByText(
        "One package is for one legal entity and one currency. Choose expenses that match.",
      ),
    ).toBeTruthy();
    expect(world.commands).toEqual([]);

    fireEvent.click(
      ready.getByRole("checkbox", { name: "Ana Ruiz Taxi Nord" }),
    );
    fireEvent.click(
      ready.getByRole("checkbox", { name: "Ana Ruiz Night Bus" }),
    );
    expect(ready.getByText("2 expenses chosen, $142.42.")).toBeTruthy();

    world.write = (path) => {
      world.stored = { ...world.stored, packages: [packed([roof, bus])] };

      return saved(path);
    };

    press(ready, "Prepare payment package");
    await expect(
      screen.findByText(
        "The payment package is prepared. You find it under Payment packages.",
      ),
    ).resolves.toBeTruthy();
    expect(world.commands).toMatchObject([
      {
        path: `${ROUTE}/packages`,
        body: {
          legalEntityId: roof.legalEntityId,
          amountIds: [roof.amountId, bus.amountId],
        },
      },
    ]);

    const made = await amountIn("Payment packages", "Payment package 1");
    expect(made.getByText("$142.42")).toBeTruthy();
    expect(made.getByText("Night Bus")).toBeTruthy();
    expect(
      ready
        .getAllByRole("checkbox")
        .every((box) => box.ariaChecked === "false"),
    ).toBe(true);
  });

  it("is named on each expense in it, so that nobody hands the expense over twice", async () => {
    world.stored = {
      ready: [
        {
          ...roof,
          packages: [
            {
              packageId: HANDOFF.packageId,
              number: 1,
              preparedAt: "2027-03-12T10:00:00Z",
              preparedBy: "Fay Finance",
            },
            {
              packageId: "d2222222-2222-4222-8222-222222222222",
              number: 4,
              preparedAt: "2027-03-13T10:00:00Z",
              preparedBy: "Omar Office",
            },
          ],
        },
        bus,
      ],
    };

    show();
    const inPackages = await amountIn(READY, "Ana Ruiz Corner Hardware");
    expect(
      inPackages
        .getAllByText(/^In payment package/u)
        .map(({ textContent }) => textContent),
    ).toEqual([
      expect.stringMatching(
        /^In payment package 1, prepared on Mar 12, 2027, .+ by Fay Finance\.$/u,
      ),
      expect.stringMatching(
        /^In payment package 4, prepared on Mar 13, 2027, .+ by Omar Office\.$/u,
      ),
    ]);

    const alone = await amountIn(READY, "Ana Ruiz Night Bus");
    expect(alone.queryByText(/payment package/u)).toBeNull();
  });

  it("is downloaded without handing anything over", async () => {
    world.stored = { ready: [roof], packages: [packed([roof])] };
    const made = vi.fn(() => "blob:package");
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: made, revokeObjectURL: vi.fn() }),
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockReturnValue();
    world.read = (url) =>
      url.pathname.endsWith("/download") ? new Response("Package\r\n") : null;
    show();

    const one = await amountIn("Payment packages", "Payment package 1");
    expect(
      one.getByText(
        "Downloading hands nothing over. Record the handoff after you have made it.",
      ),
    ).toBeTruthy();
    press(one, "Download payment package");
    await waitFor(() => expect(made).toHaveBeenCalledOnce());
    expect(world.asked).toContain(
      `${ROUTE}/packages/download?packageId=${HANDOFF.packageId}`,
    );
    expect(world.commands).toEqual([]);
    expect(
      one.getByRole("button", { name: "Record external handoff" }),
    ).toBeTruthy();
  });

  it("can still be downloaded after its handoff, from each expense in it", async () => {
    world.stored = {
      waiting: [handedOver(roof, { handoff: { ...HANDOFF, number: 7 } })],
      recorded: [handedOver(own, { stage: "recorded", coveredMinor: 13_742 })],
    };
    const made = vi.fn(() => "blob:package");
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: made, revokeObjectURL: vi.fn() }),
    );
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function click(this: HTMLAnchorElement) {
        names.push(this.download);
      },
    );
    world.read = (url) =>
      url.pathname.endsWith("/download") ? new Response("Package\r\n") : null;
    show();

    const handed = await amountIn(WAITING, "Ana Ruiz Corner Hardware");

    const download = handed.getByRole("button", {
      name: "Download payment package",
    });

    expect(handed.getByText(/^Payment package 7 was handed over to/u).id).toBe(
      download.getAttribute("aria-describedby"),
    );
    fireEvent.click(download);
    await waitFor(() => expect(names).toEqual(["reimbursement-package-7.csv"]));
    expect(world.asked).toContain(
      `${ROUTE}/packages/download?packageId=${HANDOFF.packageId}`,
    );
    expect(world.commands).toEqual([]);

    const mine = await amountIn(RECORDED, "Fay Finance Print Shop");
    expect(
      mine.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Download payment package"]);
  });

  it("that another package overtook gives no file, and is gone after a refresh", async () => {
    world.stored = { ready: [bus], packages: [packed([roof, bus])] };
    const made = vi.fn(() => "blob:package");
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: made, revokeObjectURL: vi.fn() }),
    );
    world.read = (url) =>
      url.pathname.endsWith("/download")
        ? refused("stale", "Words of the route")
        : null;
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches: false,
      media,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    show(
      FINANCE,
      <>
        <ReimbursementsPage />
        <Toaster />
      </>,
    );

    const one = await amountIn("Payment packages", "Payment package 1");
    press(one, "Download payment package");
    await expect(
      screen.findByText(
        "This package can’t be downloaded now. Refresh the page and try again.",
      ),
    ).resolves.toBeTruthy();
    expect(made).not.toHaveBeenCalled();

    world.stored = { ready: [bus], waiting: [handedOver(roof)] };
    press(screen, "Refresh");
    await expect(
      screen.findByText("No package is waiting to be handed over."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Payment package 1")).toBeNull();
    await expect(
      amountIn(WAITING, "Ana Ruiz Corner Hardware"),
    ).resolves.toBeTruthy();
  });

  it("is handed over once, with what the person says about it, also after a lost answer", async () => {
    world.stored = { ready: [roof], packages: [packed([roof])] };
    world.write = () => new Response("", { status: 503 });
    show();

    const one = await amountIn("Payment packages", "Payment package 1");
    press(one, "Record external handoff");
    const form = await dialog();
    expect(
      form.getByRole("heading", {
        name: "Record the handoff of payment package 1",
      }),
    ).toBeTruthy();
    press(form, "Record external handoff");
    expect(problemsIn(form)).toEqual([
      "Write who or what received it.",
      "Choose how you handed it over.",
      "Choose the day of the handoff.",
    ]);
    fireEvent.click(form.getByRole("link", { name: /how you handed/u }));
    expect(document.activeElement?.getAttribute("role")).toBe("radio");
    fireEvent.click(form.getByRole("link", { name: /who or what/u }));
    expect(document.activeElement).toBe(
      form.getByLabelText("Who or what received it"),
    );

    type(form, "Who or what received it", "  First  Bank website ");
    fireEvent.click(form.getByRole("radio", { name: "I sent the file" }));
    type(form, "Day of the handoff", "2027-03-12");
    press(form, "Record external handoff");
    await expect(
      form.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    expect(
      form.getByText("You can try again: it won’t be saved twice."),
    ).toBeTruthy();

    world.write = (path) => {
      world.stored = { waiting: [handedOver(roof)] };

      return saved(path);
    };

    press(form, "Record external handoff");
    await closed();
    expect(
      screen.getByText("Recorded: payment package 1 is handed over."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "Recorded: payment package 1 is handed over.",
      ),
    );
    expect(world.commands).toHaveLength(2);
    expect(world.commands[1]).toEqual(world.commands[0]);
    expect(world.commands[0]).toMatchObject({
      path: `${ROUTE}/packages/release`,
      body: {
        packageId: HANDOFF.packageId,
        handedTo: "First Bank website",
        method: "sent_file",
        handedOn: "2027-03-12",
        reference: null,
      },
    });
    await expect(
      amountIn(WAITING, "Ana Ruiz Corner Hardware"),
    ).resolves.toBeTruthy();
    await expect(
      screen.findByText("No package is waiting to be handed over."),
    ).resolves.toBeTruthy();
  });

  it("isn't handed over on a day before the money was spent", async () => {
    world.stored = { packages: [packed([roof, bus])] };
    show();
    press(
      await amountIn("Payment packages", "Payment package 1"),
      "Record external handoff",
    );
    const form = await dialog();
    type(form, "Who or what received it", "First Bank website");
    fireEvent.click(form.getByRole("radio", { name: "I sent the file" }));
    type(form, "Day of the handoff", "0027-03-12");
    press(form, "Record external handoff");

    const problem =
      "The day can’t be before March 8, 2027, when the money was spent. Check the year.";

    expect(problemsIn(form)).toEqual([problem]);
    expect(form.getByLabelText("Day of the handoff")).toHaveProperty(
      "ariaInvalid",
      "true",
    );
    type(form, "Day of the handoff", "2027-03-07");
    expect(problemsIn(form)).toEqual([problem]);
    expect(world.commands).toEqual([]);

    type(form, "Day of the handoff", "2027-03-08");
    press(form, "Record external handoff");
    await closed();
    expect(world.commands).toMatchObject([
      { body: { handedOn: "2027-03-08" } },
    ]);
  });

  it("with the person's own expense is handed over by another person", async () => {
    world.stored = { packages: [packed([roof, own])] };
    show();
    const one = await amountIn("Payment packages", "Payment package 1");
    expect(
      one.getByText(
        "Your own expense is in this package. Another person records its handoff.",
      ),
    ).toBeTruthy();
    expect(
      one.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Download payment package"]);
  });
});

describe("the reading", () => {
  it("shows more from where a section ended, and moves there", async () => {
    world.read = (url) => {
      if (url.searchParams.get("section") !== "waiting") {
        return null;
      }

      const before = url.searchParams.get("before");

      return Response.json({
        amounts: [handedOver(before ? bus : roof)],
        hasMore: before === null,
        observedAt: OBSERVED,
      });
    };

    show();
    const waiting = await section(WAITING);
    fireEvent.click(await waiting.findByRole("button", { name: "Show more" }));

    const added = await waiting.findByRole("listitem", {
      name: "Ana Ruiz Night Bus",
    });

    await waitFor(() => expect(document.activeElement).toBe(added));

    expect(world.asked).toContain(
      `${ROUTE}?section=waiting&before=${roof.amountId}`,
    );
    expect(waiting.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("says which part couldn't load, and keeps the others", async () => {
    world.stored = { ready: [roof] };
    world.read = (url) =>
      url.searchParams.get("section") === "recorded"
        ? new Response("", { status: 500 })
        : null;
    show();
    await expect(
      (await section(RECORDED)).findByText("This part couldn’t load"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Nothing is recorded yet.")).toBeNull();
    await expect(
      (await section(READY)).findByRole("checkbox"),
    ).resolves.toBeTruthy();
  });

  it("answers as an unknown address when the right or the program is gone", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    world.read = () => Response.json({ error: "Not found" }, { status: 404 });
    const caught: Error[] = [];
    show(
      FINANCE,
      <Caught errors={caught}>
        <ReimbursementsPage />
      </Caught>,
    );
    await waitFor(() =>
      expect(caught[0]).toHaveProperty(
        "digest",
        "NEXT_HTTP_ERROR_FALLBACK;404",
      ),
    );
  });
});

describe("the way there from Field Accounts", () => {
  it("is there for finance whose organization uses expenses", async () => {
    show(FINANCE, <FieldAccountsPage />);

    const link = await screen.findByRole("link", {
      name: "See reimbursements",
    });

    expect(link.getAttribute("href")).toContain(
      "/field-accounts/reimbursements",
    );
  });

  it("isn't there without a program, and isn't asked for without the right", async () => {
    world.read = (url) =>
      url.pathname === ROUTE
        ? Response.json({ error: "Not found" }, { status: 404 })
        : null;
    show(FINANCE, <FieldAccountsPage />);
    await waitFor(() =>
      expect(world.asked).toContain(`${ROUTE}?section=ready`),
    );
    await waitFor(() => expect(world.client.isFetching()).toBe(0));
    expect(document.body.textContent).not.toMatch(/reimburs/iu);
    cleanup();
    world.client.clear();
    world.asked = [];
    show(["field_accounts.view"], <FieldAccountsPage />);
    await expect(
      screen.findByRole("heading", { name: /haven’t started yet/u }),
    ).resolves.toBeTruthy();
    expect(world.asked.filter((url) => url.startsWith(ROUTE))).toEqual([]);
  });
});
