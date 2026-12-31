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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import PaymentAccountsPage from "../../../../../../../apps/admin/app/(app)/settings/payments/page-client";
import { forgetUnconfirmedWrites } from "../../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const ACCOUNTS = "/api/admin/payment-accounts";
const CARD_FEE = "/api/admin/payment-accounts/card-fee";
const TAX_ID = "/api/admin/payment-accounts/tax-id";

const NOT_PAID = "Donors don't pay it";
const CAN_ADD = "Donors can add it";
const UNLESS = "Donors pay it unless they take it off";

const RATE_WORDS =
  "The percentage your payment processor charges for cards. Nonprofits often get a lower one.";

const WRONG_RATE =
  "Enter a rate above 0 and at most 5%, with no more than two decimals.";

const WRONG_REASON = "Enter a reason of 3 to 500 characters.";

const TAKEN =
  "Somebody else saved another answer first. Nothing of yours was saved.";

type Setting = { choice: string; rateBps: number; revision: number };

const sentSchema = z.strictObject({
  choice: z.string(),
  rateBps: z.number(),
  revision: z.number(),
  reason: z.string(),
});

type Sent = z.infer<typeof sentSchema>;

const DEFAULT: Setting = {
  choice: "optional_opt_out",
  rateBps: 290,
  revision: 0,
};

const entity = {
  id: "00000000-0000-0000-0000-000000000010",
  name: "GiveHope Organization",
  legal_name: "GiveHope Organization",
  country_code: "US",
  currency: "usd",
  tax_id: null,
  tax_time_zone: null,
  missionary_statement: null,
  missionary_statement_version: 0,
  currentBinding: null,
  bindings: [],
  openIntent: null,
};

const accounts = (cardFee: Setting) =>
  Response.json({
    tenantId: "00000000-0000-0000-0000-000000000001",
    livemode: false,
    configured: true,
    liveModeRefused: false,
    cardFee,
    legalEntities: [entity],
    requestId: "request-1",
  });

const saved = (setting: Setting, changed = true) =>
  Response.json({ result: { ...setting, changed }, requestId: "request-2" });

const refused = (status: number, error: string) =>
  Response.json({ error, requestId: "request-3" }, { status });

const fetchMock = vi.fn<typeof fetch>();
let stored: Setting;
let sent: Sent[];
let answerWrite: (body: Sent) => Response | Promise<Response>;
let answerRead: () => Response | Promise<Response>;

beforeEach(() => {
  stored = DEFAULT;
  sent = [];
  answerRead = () => accounts(stored);
  answerWrite = ({ choice, rateBps, revision }) => {
    stored = { choice, rateBps, revision: revision + 1 };

    return saved(stored);
  };

  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    if (input === ACCOUNTS && (init?.method ?? "GET") === "GET") {
      return await answerRead();
    }

    if (input === CARD_FEE && init?.method === "PATCH") {
      const request = new Request(`http://localhost${CARD_FEE}`, init);
      const body = sentSchema.parse(await request.json());

      sent.push(body);

      return await answerWrite(body);
    }

    if (input === TAX_ID && init?.method === "PATCH") {
      return Response.json({
        result: {
          tenant_id: "00000000-0000-0000-0000-000000000001",
          legal_entity_id: entity.id,
          country_code: "US",
          has_tax_id: true,
          changed: true,
        },
        requestId: "request-4",
      });
    }

    throw new Error("The page asked for something else.");
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  forgetUnconfirmedWrites();
});

const choices = () =>
  screen.getByRole("radiogroup", { name: "Do donors pay the fee?" });

const choice = (name: string) => within(choices()).getByRole("radio", { name });

const rate = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Your card rate" });

const reason = () =>
  screen.getByRole<HTMLInputElement>("textbox", {
    name: "Card processing fee audit reason",
  });

const save = () => screen.getByRole("button", { name: "Save card fee" });

const checked = () =>
  within(choices())
    .getAllByRole("radio")
    .filter((radio) => radio.getAttribute("aria-checked") === "true");

const invalid = (field: HTMLElement) =>
  field.getAttribute("aria-invalid") === "true";

const descriptionOf = (field: HTMLElement) =>
  (field.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ");

const unavailable = (element: HTMLElement) =>
  ("disabled" in element && element.disabled === true) ||
  element.getAttribute("aria-disabled") === "true";

const saveIfCurrent = ({ choice: given, rateBps, revision }: Sent) => {
  if (revision !== stored.revision) {
    return refused(409, TAKEN);
  }

  stored = { choice: given, rateBps, revision: revision + 1 };

  return saved(stored);
};

async function saveTaxId() {
  const read = Promise.withResolvers<undefined>();
  const answer = answerRead;

  answerRead = () => {
    read.resolve(undefined);

    return answer();
  };

  type(screen.getByLabelText("Tax ID"), "12-3456789");
  type(screen.getByLabelText("Tax ID audit reason"), "Updated tax ID");
  fireEvent.click(screen.getByRole("button", { name: "Save tax ID" }));

  await act(async () => {
    await read.promise;
  });
}

async function open() {
  render(<PaymentAccountsPage />);
  await screen.findByRole("radiogroup", { name: "Do donors pay the fee?" });
}

const type = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

describe("the organization's choice about the card processing fee (AL-705)", () => {
  it("shows the default: donors pay it unless they take it off, at 2.9 %", async () => {
    await open();

    expect(descriptionOf(choice(NOT_PAID))).toBe("Checkout shows no fee.");
    expect(descriptionOf(choice(CAN_ADD))).toBe(
      "The box at checkout starts empty.",
    );
    expect(descriptionOf(choice(UNLESS))).toBe(
      "The box at checkout starts ticked.",
    );
    expect(checked()).toEqual([choice(UNLESS)]);
    expect(
      screen
        .getByRole("radiogroup", { name: "Do donors pay the fee?" })
        .getAttribute("aria-required"),
    ).toBe("true");
    expect(rate().value).toBe("2.9");
    expect(descriptionOf(rate())).toBe(RATE_WORDS);
  });

  it.each([
    ["off", 220, NOT_PAID, "2.2"],
    ["optional_opt_in", 500, CAN_ADD, "5"],
    ["optional_opt_out", 5, UNLESS, "0.05"],
    ["optional_opt_in", 225, CAN_ADD, "2.25"],
  ])(
    "shows a saved answer: %s at %i basis points",
    async (saidChoice, rateBps, label, shown) => {
      stored = { choice: saidChoice, rateBps, revision: 4 };
      await open();

      expect(checked()).toEqual([choice(label)]);
      expect(rate().value).toBe(shown);
    },
  );

  it.each([
    [NOT_PAID, "2.2", "off", 220],
    [CAN_ADD, "5", "optional_opt_in", 500],
    [CAN_ADD, "5.00", "optional_opt_in", 500],
    [UNLESS, "0.01", "optional_opt_out", 1],
    [UNLESS, " 2.29 ", "optional_opt_out", 229],
    [UNLESS, "2,2", "optional_opt_out", 220],
    [CAN_ADD, ".5", "optional_opt_in", 50],
  ])(
    "saves %s at %s percent with the version it showed",
    async (label, typed, sentChoice, rateBps) => {
      stored = { ...DEFAULT, revision: 3 };
      await open();
      fireEvent.click(choice(label));
      type(rate(), typed);
      type(reason(), "  Our rate from Stripe  ");
      fireEvent.click(save());

      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent).toEqual([
        {
          choice: sentChoice,
          rateBps,
          revision: 3,
          reason: "Our rate from Stripe",
        },
      ]);
      await waitFor(() => expect(unavailable(save())).toBe(false));
      expect(checked()).toEqual([choice(label)]);
      expect(reason().value).toBe("");
    },
  );

  it("gives no warning about a rate below 2.4 %", async () => {
    await open();
    type(rate(), "2.2");
    type(reason(), "Our rate from Stripe");
    fireEvent.click(save());

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(descriptionOf(rate())).toBe(RATE_WORDS);
  });

  it.each([
    "",
    "0",
    "0.00",
    "5.01",
    "6",
    "-1",
    "2.905",
    "abc",
    "1e0",
    "2.9 %x",
  ])("refuses the rate %j before anything is sent", async (typed) => {
    await open();
    type(rate(), typed);
    type(reason(), "Our rate from Stripe");
    fireEvent.click(save());

    expect(invalid(rate())).toBe(true);
    expect(document.activeElement).toBe(rate());
    expect(descriptionOf(rate())).toBe(`${RATE_WORDS} ${WRONG_RATE}`);
    expect(invalid(reason())).toBe(false);
    expect(sent).toEqual([]);

    type(rate(), "2.2");

    expect(invalid(rate())).toBe(false);
  });

  it.each(["", "  ", "ab"])(
    "asks for a reason instead of %j before anything is sent",
    async (typed) => {
      await open();
      fireEvent.click(choice(CAN_ADD));
      type(reason(), typed);
      fireEvent.click(save());

      expect(invalid(reason())).toBe(true);
      expect(document.activeElement).toBe(reason());
      expect(descriptionOf(reason())).toBe(WRONG_REASON);
      expect(invalid(rate())).toBe(false);
      expect(sent).toEqual([]);
    },
  );

  it("saves twice in a row, the second time with the new version", async () => {
    await open();
    fireEvent.click(choice(NOT_PAID));
    type(reason(), "We pay the fee");
    fireEvent.click(save());
    await waitFor(() => expect(reason().value).toBe(""));
    await waitFor(() => expect(unavailable(save())).toBe(false));
    fireEvent.click(choice(CAN_ADD));
    type(reason(), "Donors asked for it");
    fireEvent.click(save());

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(({ revision }) => revision)).toEqual([0, 1]);
  });

  it("shows the other person's answer when somebody saved first", async () => {
    await open();
    fireEvent.click(choice(NOT_PAID));
    type(rate(), "3.1");
    type(reason(), "We pay the fee");
    stored = { choice: "optional_opt_in", rateBps: 220, revision: 1 };
    answerWrite = () => refused(409, TAKEN);
    fireEvent.click(save());

    await expect(screen.findByRole("alert")).resolves.toHaveProperty(
      "textContent",
      TAKEN,
    );
    await waitFor(() => expect(checked()).toEqual([choice(CAN_ADD)]));
    expect(rate().value).toBe("2.2");

    answerWrite = (body) => saved({ ...body, revision: 2 });
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({
      choice: "optional_opt_in",
      rateBps: 220,
      revision: 1,
    });
  });

  it.each([
    [
      "a rate",
      () => type(rate(), "2.2"),
      { choice: "off", rateBps: 290 },
      NOT_PAID,
      "2.9",
    ],
    [
      "a choice",
      () => fireEvent.click(choice(NOT_PAID)),
      { choice: "optional_opt_out", rateBps: 220 },
      UNLESS,
      "2.2",
    ],
  ])(
    "doesn't undo another person's answer with %s begun before it",
    async (_, begin, theirs, label, percent) => {
      answerWrite = saveIfCurrent;
      await open();
      begin();
      stored = { ...theirs, revision: 1 };
      await saveTaxId();
      type(reason(), "Our rate from Stripe");
      fireEvent.click(save());

      await expect(screen.findByRole("alert")).resolves.toHaveProperty(
        "textContent",
        TAKEN,
      );
      expect(sent.map(({ revision }) => revision)).toEqual([0]);
      expect(stored).toEqual({ ...theirs, revision: 1 });
      await waitFor(() => expect(checked()).toEqual([choice(label)]));
      expect(rate().value).toBe(percent);
    },
  );

  it("goes on from its own saved answer when another read overtook it", async () => {
    const slow = Promise.withResolvers<Response>();
    answerWrite = saveIfCurrent;
    await open();
    fireEvent.click(choice(NOT_PAID));
    type(reason(), "We pay the fee");
    answerRead = () => slow.promise;
    fireEvent.click(save());
    await waitFor(() => expect(reason().value).toBe(""));

    answerRead = () => accounts(stored);
    await saveTaxId();
    await act(async () => {
      slow.resolve(accounts(stored));
      await slow.promise;
    });
    await waitFor(() => expect(unavailable(save())).toBe(false));

    fireEvent.click(choice(CAN_ADD));
    type(reason(), "Donors asked for it");
    fireEvent.click(save());

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(({ revision }) => revision)).toEqual([0, 1]);
    expect(stored).toEqual({
      choice: "optional_opt_in",
      rateBps: 290,
      revision: 2,
    });
  });

  it("keeps what was typed when the server refuses it", async () => {
    await open();
    fireEvent.click(choice(NOT_PAID));
    type(rate(), "2.2");
    type(reason(), "We pay the fee");
    answerWrite = () => refused(400, "The card fee was refused.");
    fireEvent.click(save());

    await expect(screen.findByRole("alert")).resolves.toHaveProperty(
      "textContent",
      "The card fee was refused.",
    );
    expect(checked()).toEqual([choice(NOT_PAID)]);
    expect(rate().value).toBe("2.2");
    expect(reason().value).toBe("We pay the fee");
    expect(unavailable(save())).toBe(false);
  });

  it("holds the button after an answer it could not read, until what is stored was read", async () => {
    const read = Promise.withResolvers<Response>();
    await open();
    fireEvent.click(choice(NOT_PAID));
    type(reason(), "We pay the fee");
    answerWrite = () => new Response("{", { status: 200 });
    answerRead = () => read.promise;
    fireEvent.click(save());

    await screen.findByText("Payment account change not confirmed");
    expect(unavailable(save())).toBe(true);
    fireEvent.click(save());
    expect(sent).toHaveLength(1);

    await act(async () => {
      read.resolve(
        accounts({ choice: "optional_opt_in", rateBps: 220, revision: 1 }),
      );
      await read.promise;
    });

    await waitFor(() => expect(unavailable(save())).toBe(false));
    expect(checked()).toEqual([choice(CAN_ADD)]);
    expect(rate().value).toBe("2.2");
  });

  it("doesn't take another setting for the one that was sent", async () => {
    await open();
    type(reason(), "Our rate from Stripe");
    answerWrite = () => saved({ choice: "off", rateBps: 290, revision: 1 });
    fireEvent.click(save());

    await expect(
      screen.findByText("Payment account change not confirmed"),
    ).resolves.toBeTruthy();
  });

  it("drops an unsaved answer when the page is refreshed", async () => {
    await open();
    fireEvent.click(choice(NOT_PAID));
    type(rate(), "4");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(checked()).toEqual([choice(UNLESS)]));
    expect(rate().value).toBe("2.9");
  });

  it("can't be changed while the last loaded details may be out of date", async () => {
    await open();
    answerRead = () => refused(503, "Not now.");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await screen.findByText("Unable to refresh payment accounts");
    expect(unavailable(save())).toBe(true);
    expect(rate().disabled).toBe(true);
    expect(reason().disabled).toBe(true);
    expect(within(choices()).getAllByRole("radio").every(unavailable)).toBe(
      true,
    );
  });
});
