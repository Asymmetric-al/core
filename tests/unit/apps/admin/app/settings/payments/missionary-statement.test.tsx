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

import PaymentAccountsPage from "../../../../../../../apps/admin/app/(app)/settings/payments/page-client";
import { forgetUnconfirmedWrites } from "../../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const ACCOUNTS = "/api/admin/payment-accounts";
const STATEMENT = "/api/admin/payment-accounts/missionary-statement";
const FIELD = "What donors read when they give to a missionary";

const HELP =
  "The same words show for every missionary, so don't name one. Donors see them once you save. To show nothing, save the field empty.";

const START =
  "Your gift supports the ministry of the missionary you chose. GiveHope Organization Inc. is responsible for how all gifts are used.";

const TAKEN = "Somebody else saved other words first. Yours were not saved.";
const OURS = "Your gift supports the missionary you chose.\nThank you.";
const THEIRS = "Our board decides how gifts for missionaries are used.";

const HOPE = "00000000-0000-0000-0000-000000000010";
const RELIEF = "00000000-0000-0000-0000-000000000020";

const HIDDEN =
  "Donors don't see these words at the moment. Write them without a person's name, then save.";

type Saved = { text: string | null; version: number; withheld?: boolean };

const sentSchema = z.strictObject({
  legalEntityId: z.string(),
  statement: z.string(),
  version: z.number(),
  reason: z.string(),
});

type Sent = z.infer<typeof sentSchema>;

let stored: Map<string, Saved>;
let sent: Sent[];
let answerWrite: (body: Sent) => Response | Promise<Response>;
let answerRead: () => Response | Promise<Response>;

const savedOf = (id: string) => {
  const found = stored.get(id);
  assert.isDefined(found);

  return found;
};

const entity = (id: string, legalName: string) => ({
  id,
  name: "GiveHope",
  legal_name: legalName,
  country_code: "US",
  currency: "usd",
  tax_id: null,
  tax_time_zone: null,
  missionary_statement: savedOf(id).text,
  missionary_statement_version: savedOf(id).version,
  missionary_statement_withheld: savedOf(id).withheld ?? false,
  currentBinding: null,
  bindings: [],
  openIntent: null,
});

const bothEntities = () => [
  entity(HOPE, "GiveHope Organization Inc."),
  entity(RELIEF, "GiveHope Relief Ltd."),
];

const accounts = (entities: object[] = bothEntities()) =>
  Response.json({
    tenantId: "00000000-0000-0000-0000-000000000001",
    livemode: false,
    configured: true,
    liveModeRefused: false,
    cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
    legalEntities: entities,
    requestId: "request-1",
  });

const saved = (id: string, { text, version }: Saved, changed = true) =>
  Response.json({
    result: {
      tenant_id: "00000000-0000-0000-0000-000000000001",
      legal_entity_id: id,
      missionary_statement: text,
      missionary_statement_version: version,
      changed,
    },
    requestId: "request-2",
  });

const refused = (status: number, error: string) =>
  Response.json({ error, requestId: "request-3" }, { status });

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  stored = new Map([
    [HOPE, { text: null, version: 0 }],
    [RELIEF, { text: null, version: 0 }],
  ]);
  sent = [];
  answerRead = () => accounts();
  answerWrite = ({ legalEntityId, statement, version }) => {
    const now = { text: statement.trim() || null, version: version + 1 };
    stored.set(legalEntityId, now);

    return saved(legalEntityId, now);
  };

  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    if (input === ACCOUNTS && (init?.method ?? "GET") === "GET") {
      return await answerRead();
    }

    if (input === STATEMENT && init?.method === "PATCH") {
      const request = new Request(`http://localhost${STATEMENT}`, init);
      const body = sentSchema.parse(await request.json());
      sent.push(body);

      return await answerWrite(body);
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

const cardOf = (legalName: string) => {
  const card = screen
    .getByText(legalName, { selector: "[data-slot=card-title]" })
    .closest("[data-slot=card]");

  assert.instanceOf(card, HTMLElement);

  return within(card);
};

const hope = () => cardOf("GiveHope Organization Inc.");

const words = () =>
  hope().getByRole<HTMLTextAreaElement>("textbox", { name: FIELD });

const reason = () =>
  hope().getByRole<HTMLInputElement>("textbox", {
    name: "Reason for changing these words",
  });

const save = () => hope().getByRole("button", { name: "Save these words" });

const startingText = () =>
  hope().queryByRole("button", { name: "Use this text" });

const descriptionOf = (field: HTMLElement) =>
  (field.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ");

const invalid = (field: HTMLElement) =>
  field.getAttribute("aria-invalid") === "true";

const unavailable = (element: HTMLElement) =>
  ("disabled" in element && element.disabled === true) ||
  element.getAttribute("aria-disabled") === "true";

async function open() {
  render(<PaymentAccountsPage />);
  await screen.findAllByRole("textbox", { name: FIELD });
}

const type = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

describe("the words an organization gives everyone who gives to a missionary (AL-695)", () => {
  it("starts empty for each legal entity, and says what the words are for", async () => {
    await open();
    expect(screen.getAllByRole("textbox", { name: FIELD })).toHaveLength(2);
    expect(words().value).toBe("");
    expect(descriptionOf(words())).toBe(`${HELP} 0 of 500 characters`);
    expect(hope().getByText(START)).toBeTruthy();
    expect(
      cardOf("GiveHope Relief Ltd.").getByText(
        /GiveHope Relief Ltd\. is responsible/u,
      ),
    ).toBeTruthy();
  });

  it("puts the starting text into the field, and saves nothing by that", async () => {
    await open();
    const offer = startingText();
    assert.isNotNull(offer);
    expect(descriptionOf(offer)).toBe(START);
    fireEvent.click(offer);
    expect(words().value).toBe(START);
    expect(document.activeElement).toBe(words());
    expect(startingText()).toBeNull();
    expect(sent).toEqual([]);

    type(words(), `${START} Thank you.`);
    type(reason(), "  The board approved it  ");
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent).toEqual([
      {
        legalEntityId: HOPE,
        statement: `${START} Thank you.`,
        version: 0,
        reason: "The board approved it",
      },
    ]);
  });

  it("shows what is saved, and saves a change of it with the version it showed", async () => {
    stored.set(HOPE, { text: OURS, version: 3 });
    await open();
    expect(words().value).toBe(OURS);
    expect(startingText()).toBeNull();
    expect(descriptionOf(words())).toBe(`${HELP} 55 of 500 characters`);

    type(words(), `${OURS}\n\nEvery gift counts.`);
    type(reason(), "Thank donors");
    fireEvent.click(save());
    await waitFor(() => expect(reason().value).toBe(""));
    expect(sent).toMatchObject([
      { statement: `${OURS}\n\nEvery gift counts.`, version: 3 },
    ]);
    await waitFor(() => expect(unavailable(save())).toBe(false));

    type(words(), OURS);
    type(reason(), "Shorter is better");
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ statement: OURS, version: 4 });
  });

  it("stops showing the words when somebody saves the field empty", async () => {
    stored.set(HOPE, { text: OURS, version: 3 });
    await open();
    type(words(), "  ");
    type(reason(), "We are rewriting them");
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ version: 3 });
    await waitFor(() => expect(words().value).toBe(""));
    expect(startingText()).toBeTruthy();
  });

  it("refuses 501 characters before anything is sent, and takes 500 emoji", async () => {
    await open();
    type(words(), "é".repeat(501));
    type(reason(), "Longer words");
    fireEvent.click(save());
    expect(invalid(words())).toBe(true);
    expect(document.activeElement).toBe(words());
    expect(descriptionOf(words())).toBe(
      `${HELP} 501 of 500 characters Write at most 500 characters.`,
    );
    expect(invalid(reason())).toBe(false);
    expect(sent).toEqual([]);

    type(words(), "😀".repeat(500));
    expect(invalid(words())).toBe(false);
    expect(descriptionOf(words())).toBe(`${HELP} 500 of 500 characters`);
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it.each(["", "  ", "ab"])(
    "asks for a reason instead of %j before anything is sent",
    async (typed) => {
      await open();
      type(words(), OURS);
      type(reason(), typed);
      fireEvent.click(save());
      expect(invalid(reason())).toBe(true);
      expect(document.activeElement).toBe(reason());
      expect(descriptionOf(reason())).toBe(
        "Enter a reason of 3 to 500 characters.",
      );
      expect(invalid(words())).toBe(false);
      expect(sent).toEqual([]);
    },
  );

  describe("when somebody else saved first", () => {
    const beaten = async (theirs: Saved) => {
      stored.set(HOPE, { text: "The first words.", version: 1 });
      await open();
      type(words(), OURS);
      type(reason(), "Friendlier words");
      stored.set(HOPE, theirs);
      const answer = answerWrite;
      answerWrite = () => refused(409, TAKEN);
      fireEvent.click(save());
      await expect(screen.findByRole("alert")).resolves.toHaveProperty(
        "textContent",
        TAKEN,
      );
      answerWrite = answer;
      expect(sent).toMatchObject([{ version: 1 }]);
    };

    it("shows their words beside the person's own, and replaces them only at a second save", async () => {
      await beaten({ text: THEIRS, version: 2 });
      const now = await hope().findByRole("group", { name: "Saved now" });
      expect(now.textContent).toContain(THEIRS);
      expect(words().value).toBe(OURS);
      expect(reason().value).toBe("Friendlier words");
      expect(sent).toHaveLength(1);

      fireEvent.click(save());
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({ statement: OURS, version: 2 });
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(hope().queryByRole("group", { name: "Saved now" })).toBeNull();
    });

    it("lets the person keep the other words", async () => {
      await beaten({ text: THEIRS, version: 2 });
      fireEvent.click(
        await hope().findByRole("button", { name: "Keep the saved words" }),
      );
      expect(words().value).toBe(THEIRS);
      expect(document.activeElement).toBe(words());
      expect(hope().queryByRole("group", { name: "Saved now" })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(sent).toHaveLength(1);
    });

    it("says that the other person cleared the words", async () => {
      await beaten({ text: null, version: 2 });
      const now = await hope().findByRole("group", { name: "Saved now" });
      expect(now.textContent).toContain(
        "Nothing. Donors read no words with these gifts.",
      );
      expect(words().value).toBe(OURS);
    });
  });

  it("doesn't take over another person's words that another save brought to the page", async () => {
    stored.set(HOPE, { text: "The first words.", version: 1 });
    await open();
    type(words(), OURS);
    type(reason(), "Friendlier words");
    stored.set(HOPE, { text: THEIRS, version: 2 });
    const relief = cardOf("GiveHope Relief Ltd.");
    type(relief.getByRole("textbox", { name: FIELD }), "Relief words");
    type(
      relief.getByRole("textbox", { name: "Reason for changing these words" }),
      "First words",
    );
    fireEvent.click(relief.getByRole("button", { name: "Save these words" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(unavailable(save())).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ legalEntityId: HOPE, version: 1 });
  });

  it("keeps what was typed when the server refuses it", async () => {
    await open();
    type(words(), OURS);
    type(reason(), "Friendlier words");
    answerWrite = () => refused(400, "Those words were refused.");
    fireEvent.click(save());
    await expect(screen.findByRole("alert")).resolves.toHaveProperty(
      "textContent",
      "Those words were refused.",
    );
    expect(words().value).toBe(OURS);
    expect(reason().value).toBe("Friendlier words");
    expect(unavailable(save())).toBe(false);
  });

  it("holds the button after an answer it could not read, until what is stored was read", async () => {
    const read = Promise.withResolvers<Response>();
    await open();
    type(words(), OURS);
    type(reason(), "First words");
    answerWrite = () => new Response("{", { status: 200 });
    answerRead = () => read.promise;
    fireEvent.click(save());
    await screen.findByText("Payment account change not confirmed");
    expect(unavailable(save())).toBe(true);
    fireEvent.click(save());
    expect(sent).toHaveLength(1);

    stored.set(HOPE, { text: OURS, version: 1 });
    await act(async () => {
      read.resolve(accounts());
      await read.promise;
    });
    await waitFor(() => expect(unavailable(save())).toBe(false));
    expect(words().value).toBe(OURS);
  });

  describe("when a save got no answer", () => {
    const lost = async (typed: string, arrived: Saved | null) => {
      const read = Promise.withResolvers<Response>();
      const answer = answerWrite;
      await open();
      type(words(), typed);
      type(reason(), "Friendlier words");
      answerWrite = () => Promise.reject(new TypeError("unreachable"));
      answerRead = () => read.promise;
      fireEvent.click(save());
      await screen.findByText("Payment account change not confirmed");
      expect(unavailable(save())).toBe(true);
      expect(savedNow()).toBeNull();

      return async () => {
        if (arrived) {
          stored.set(HOPE, arrived);
        }

        await act(async () => {
          read.resolve(accounts());
          await read.promise;
        });
        await waitFor(() => expect(unavailable(save())).toBe(false));
        answerRead = () => accounts();
        answerWrite = answer;
      };
    };

    const savedNow = () => hope().queryByRole("group", { name: "Saved now" });

    it("shows what is saved beside what was written when the save never arrived, and saves it at the second try", async () => {
      stored.set(HOPE, { text: THEIRS, version: 4 });
      const readBack = await lost(OURS, null);
      await readBack();
      expect(words().value).toBe(OURS);
      expect(reason().value).toBe("Friendlier words");
      expect(savedNow()?.textContent).toContain(THEIRS);

      fireEvent.click(save());
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({ statement: OURS, version: 4 });
      await waitFor(() => expect(savedNow()).toBeNull());
      expect(words().value).toBe(OURS);
    });

    it("says that nothing is saved when the first words never arrived", async () => {
      const readBack = await lost(OURS, null);
      await readBack();
      expect(words().value).toBe(OURS);
      expect(savedNow()?.textContent).toContain(
        "Nothing. Donors read no words with these gifts.",
      );
    });

    it.each([
      ["with the same characters", OURS],
      ["with spaces around it", `  ${OURS}\n`],
      ["with another computer's line ends", OURS.replaceAll("\n", "\r\n")],
    ])(
      "takes the saved words for the person's own when they come back, typed %s",
      async (_what, typed) => {
        const readBack = await lost(typed, { text: OURS, version: 1 });
        await readBack();
        expect(savedNow()).toBeNull();
        expect(words().value).toBe(OURS);
        type(words(), `${OURS} Always.`);
        fireEvent.click(save());
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1]).toMatchObject({ version: 1 });
      },
    );

    it("takes no words for its own when it cleared them and somebody else wrote", async () => {
      stored.set(HOPE, { text: "The first words.", version: 1 });
      const readBack = await lost("", { text: THEIRS, version: 3 });
      await readBack();
      expect(words().value).toBe("");
      expect(savedNow()?.textContent).toContain(THEIRS);
      fireEvent.click(save());
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({ statement: "", version: 3 });
    });

    it("keeps what the person went on writing while it waited", async () => {
      const readBack = await lost(OURS, { text: OURS, version: 1 });
      type(words(), `${OURS} Always.`);
      await readBack();
      expect(words().value).toBe(`${OURS} Always.`);
      expect(savedNow()?.textContent).toContain(OURS);
      fireEvent.click(save());
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({
        statement: `${OURS} Always.`,
        version: 1,
      });
    });

    it("lets the person keep the saved words", async () => {
      stored.set(HOPE, { text: THEIRS, version: 4 });
      const readBack = await lost(OURS, null);
      await readBack();
      fireEvent.click(
        hope().getByRole("button", { name: "Keep the saved words" }),
      );
      expect(words().value).toBe(THEIRS);
      expect(savedNow()).toBeNull();
      expect(sent).toHaveLength(1);
    });
  });

  describe("when the saved words name somebody who isn't shown", () => {
    it("says that donors don't see them, and not who or why", async () => {
      stored.set(HOPE, {
        text: "Ana leads the work.",
        version: 2,
        withheld: true,
      });
      await open();
      expect(words().value).toBe("Ana leads the work.");
      expect(hope().getByText(HIDDEN)).toBeTruthy();
      expect(descriptionOf(words())).toContain(HIDDEN);
      expect(cardOf("GiveHope Relief Ltd.").queryByText(HIDDEN)).toBeNull();

      type(words(), OURS);
      type(reason(), "No names");
      fireEvent.click(save());
      await waitFor(() => expect(hope().queryByText(HIDDEN)).toBeNull());
      expect(sent).toMatchObject([{ statement: OURS, version: 2 }]);
    });
  });

  it.each([
    [
      "both",
      ({
        missionary_statement: _text,
        missionary_statement_version: _version,
        missionary_statement_withheld: _withheld,
        ...older
      }: ReturnType<typeof entity>) => older,
    ],
    [
      "one",
      ({
        missionary_statement_version: _version,
        ...older
      }: ReturnType<typeof entity>) => older,
    ],
  ])(
    "leaves out only these words when an older server's answer has not %s of the two",
    async (_what, older) => {
      answerRead = () =>
        accounts([
          older(entity(HOPE, "GiveHope Organization Inc.")),
          entity(RELIEF, "GiveHope Relief Ltd."),
        ]);
      render(<PaymentAccountsPage />);
      await screen.findByRole("textbox", { name: FIELD });
      expect(hope().queryByRole("textbox", { name: FIELD })).toBeNull();
      expect(hope().getAllByLabelText(/time zone/i)).not.toHaveLength(0);
      expect(
        cardOf("GiveHope Relief Ltd.").getByRole("textbox", { name: FIELD }),
      ).toBeTruthy();
    },
  );

  it("doesn't take another legal entity's answer for the one it asked for", async () => {
    await open();
    type(words(), OURS);
    type(reason(), "First words");
    answerWrite = () => saved(RELIEF, { text: OURS, version: 1 });
    fireEvent.click(save());
    await expect(
      screen.findByText("Payment account change not confirmed"),
    ).resolves.toBeTruthy();
  });

  it("drops unsaved words when the page is refreshed", async () => {
    stored.set(HOPE, { text: THEIRS, version: 1 });
    await open();
    type(words(), OURS);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(words().value).toBe(THEIRS));
  });

  it("can't be changed while the last loaded details may be out of date", async () => {
    await open();
    answerRead = () => refused(503, "Not now.");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText("Unable to refresh payment accounts");
    expect(unavailable(save())).toBe(true);
    expect(words().disabled).toBe(true);
    expect(reason().disabled).toBe(true);
    expect(startingText()).toBeNull();
  });
});
