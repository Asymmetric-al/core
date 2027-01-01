// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { RouteBody } from "../../../../../../../apps/admin/features/mission-control/route-answer";
import {
  ANA,
  BO,
  capturing,
  desk,
  details,
  domain,
  live,
  proof,
  proved,
  PUBLIC,
  review,
  setup,
  SETUP_ID,
} from "../address-fixture";
import type { OpenDetails, OpenReview } from "../address-fixture";
import { answers, conflict, lost } from "../address-page";
import { DESK, DETAILS, openSetupPage, REVIEW } from "../setup-page";

const DELIVERY = "/settings/integrations/resend";
const INBOXES = "/support/settings/inbox";

const READY =
  "Everything is ready. Check the details below, then activate the inbox.";

afterEach(cleanup);

const ready = (change: Partial<OpenDetails> = {}) =>
  details({
    setup: capturing(),
    obstacle: null,
    mailbox: proved(),
    route: proved(),
    ...change,
  });

function openReview(
  found: RouteBody = review(),
  {
    reads = {},
    stored = ready(),
    ...options
  }: Parameters<typeof openSetupPage>[1] & { stored?: RouteBody } = {},
) {
  return openSetupPage(stored, {
    search: "?step=review",
    reads: { [REVIEW]: answers(found), ...reads },
    ...options,
  });
}

const left = (...unmet: OpenReview["unmet"]) => review({ unmet });

const status = async (text: string) => await screen.findByText(text);

const line = (name: string) =>
  screen.getByText(name, { selector: "dt" }).parentElement?.querySelector("dd")
    ?.textContent;

const task = async (name: string) =>
  await screen.findByRole("heading", { level: 3, name });

const button = (name: string) => screen.getByRole("button", { name });

const press = (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
};

const link = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

const activation = () =>
  screen.queryByRole("button", { name: "Activate inbox" });

describe("what gets reviewed", () => {
  it("shows what people will see and who handles the mail", async () => {
    openReview();
    await status(READY);

    expect(line("People write to")).toBe(PUBLIC);
    expect(line("Replies come from")).toContain(
      "Church Example <hello@mail.church.example>",
    );
    expect(line("Their reply returns to")).toBe(PUBLIC);
    expect(line("Signature")).toContain("name, title and email address");
    expect(line("Inbox")).toBe("Care");
    expect(line("Covered by")).toContain("Ana");
    expect(line("Who can read it")).toBe("Everyone on staff.");
    expect(line("New conversations")).toBe("Nobody is assigned automatically.");
    expect(line("Automatic confirmation")).toBe(
      "Off. People who write get no automatic answer.",
    );
  });

  it("leads to the places where the sender and the cover are changed", async () => {
    openReview();
    await status(READY);

    expect(link("Change the sender")).toBe(DELIVERY);
    expect(link("Change who covers it")).toBe(INBOXES);
  });

  it("names everybody who covers the inbox, also somebody without a name", async () => {
    openReview(
      review({
        cover: [
          { id: ANA, name: "Ana" },
          { id: BO, name: null },
        ],
      }),
    );
    await status(READY);

    expect(line("Covered by")).toContain("Ana, Name not set");
  });

  it("shows gaps as gaps", async () => {
    openReview(
      review({
        cover: [],
        sender: null,
        unmet: [
          { outcome: "inbox_not_covered" },
          { outcome: "sender_missing" },
        ],
      }),
    );
    await task("Nobody covers this inbox");

    expect(line("Covered by")).toContain("Nobody yet");
    expect(line("Replies come from")).toContain("No sender yet");
  });

  it("doesn’t take a failed read for a setup that is ready", async () => {
    const { reads } = openReview(review(), {
      reads: {
        [REVIEW]: lost,
      },
    });

    await screen.findByText("Couldn’t load the review");
    expect(activation()).toBeNull();
    expect(screen.queryByText(/Couldn’t load the held mail/)).toBeNull();

    reads[REVIEW] = answers(review());
    press("Try again");
    await expect(status(READY)).resolves.toBeTruthy();
  });

  it("keeps the review when a later read fails, but not the count of held mail", async () => {
    const page = openReview();
    await status(READY);
    await screen.findByText("No mail is being held for this setup.");

    page.reads[REVIEW] = lost;
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });
    await screen.findByText("Couldn’t load the held mail");

    expect(line("People write to")).toBe(PUBLIC);
    expect(activation()).toBeTruthy();
    expect(screen.queryByText(/No mail is being held/)).toBeNull();
    expect(screen.queryByText("Couldn’t load the review")).toBeNull();
  });

  it("withdraws readiness and the release count until the review refreshes", async () => {
    const page = openReview(
      review({ waiting: { count: 2, oldestAt: null, expiresAt: null } }),
    );

    await status(READY);
    await screen.findByText(/^The 2 messages that wait/);

    page.reads[REVIEW] = lost;
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });
    await screen.findByText("Couldn’t load the held mail");

    expect(screen.queryByText(READY)).toBeNull();
    expect(screen.queryByText(/^The 2 messages that wait/)).toBeNull();
    expect(button("Activate inbox").getAttribute("aria-disabled")).toBe("true");
    press("Activate inbox");
    expect(page.sent).toStrictEqual([]);

    page.reads[REVIEW] = answers(review());
    press("Try again");
    await status(READY);
    expect(button("Activate inbox").getAttribute("aria-disabled")).not.toBe(
      "true",
    );
  });

  it("explains a review refusal after an administrator loses access", async () => {
    openReview({ allowed: false });
    await screen.findByText("This is for administrators");
    expect(activation()).toBeNull();
    expect(screen.queryByText("What people see")).toBeNull();
  });
});

describe("what is left to do", () => {
  it("counts what is left and offers no activation before that", async () => {
    openReview(
      left(
        { outcome: "route_unproved", state: "missing", reason: null },
        { outcome: "sender_missing" },
      ),
    );

    await status(
      "2 things still have to be done before you can activate this inbox.",
    );
    expect(
      screen
        .getAllByRole("heading", { level: 3 })
        .map(({ textContent }) => textContent)
        .slice(0, 2),
    ).toStrictEqual(["The test isn’t finished", "There is no sender yet"]);
    expect(activation()).toBeNull();
    expect(screen.queryByText(READY)).toBeNull();
  });

  it("leads to the test when it is the one thing left", async () => {
    const { shown } = openReview(
      left({ outcome: "route_unproved", state: "expired", reason: null }),
      { stored: ready({ route: null }) },
    );

    await status(
      "One thing still has to be done before you can activate this inbox.",
    );
    press("Go to the test");
    await expect(
      screen.findByRole("heading", { level: 2, name: "Verify" }),
    ).resolves.toBeTruthy();
    expect(shown).toStrictEqual(["?step=verify"]);
  });

  it.each([
    [
      "Nobody covers this inbox",
      { outcome: "inbox_not_covered" },
      "Choose who covers it",
      INBOXES,
    ],
    [
      "There is no sender yet",
      { outcome: "sender_missing" },
      "Open Email delivery",
      DELIVERY,
    ],
    [
      "Receiving is paused",
      { outcome: "connection_not_ready", reason: "paused" },
      "Open Email delivery",
      DELIVERY,
    ],
  ] as const)("leads out of “%s”", async (title, unmet, name, href) => {
    openReview(left(unmet));
    const heading = await task(title);

    expect(
      within(heading.parentElement ?? document.body)
        .getByRole("link", { name })
        .getAttribute("href"),
    ).toBe(href);
  });

  it("asks to connect the domain of the forwarding address again, never the ordinary mail domain", async () => {
    openReview(left({ outcome: "domain_unknown" }));
    const heading = await task("Connect in.church.example first");

    expect(heading.parentElement?.textContent).toContain(
      "its new DNS records take over all of its mail",
    );
    expect(button("Check in.church.example")).toBeTruthy();
  });

  it("offers nothing to do for what isn’t in anybody’s hands here", async () => {
    openReview(
      left({ outcome: "connection_not_ready", reason: "source_unqualified" }),
    );

    const heading = await task("Asym can’t receive this mail yet");

    expect(heading.parentElement?.textContent).toContain(
      "Your setup stays saved.",
    );
    expect(activation()).toBeNull();
  });

  it("offers the activation as soon as the last thing is done", async () => {
    const { reads, sent } = openReview(
      left({ outcome: "domain_unchecked", domain: "in.church.example" }),
      {
        writes: [
          answers({
            outcome: "checked",
            domain: domain(),
          }),
        ],
      },
    );

    await task("Check in.church.example again");
    reads[REVIEW] = answers(review());
    press("Check in.church.example");
    const sentence = await status(READY);

    expect(activation()).toBeTruthy();
    expect(sent.map(({ path }) => path)).toStrictEqual([
      "/api/email/receiving/domains/check",
    ]);
    await waitFor(() => expect(document.activeElement).toBe(sentence));
  });

  it("moves on to the next thing when one of several is done", async () => {
    const { reads } = openReview(
      left(
        { outcome: "domain_unchecked", domain: "in.church.example" },
        { outcome: "inbox_not_covered" },
      ),
      { writes: [answers({ outcome: "checked", domain: domain() })] },
    );

    await task("Check in.church.example again");
    reads[REVIEW] = answers(left({ outcome: "inbox_not_covered" }));
    press("Check in.church.example");

    const sentence = await status(
      "One thing still has to be done before you can activate this inbox.",
    );

    await waitFor(() => expect(document.activeElement).toBe(sentence));
  });

  it("offers to connect the address again when its connection is gone", async () => {
    const { sent } = openReview(left({ outcome: "not_registered" }), {
      writes: [answers(capturing({ revision: 3, generation: 3 }))],
    });

    await task("Get the forwarding address");
    press("Show the forwarding address");
    await waitFor(() =>
      expect(sent).toMatchObject([
        { path: `${DETAILS}/register`, body: { expectedRevision: 2 } },
      ]),
    );
  });
});

describe("activating", () => {
  const ACTIVATE = `${DETAILS}/activate`;
  const anyText: unknown = expect.any(String);

  const waiting = (count: number) =>
    review({
      waiting: {
        count,
        oldestAt: "2026-12-29T08:00:00.000Z",
        expiresAt: "2099-01-12T08:00:00.000Z",
      },
    });

  const heading = async (name: string) =>
    await screen.findByRole("heading", { level: 2, name });

  it("says what changes, and changes nothing before the click", async () => {
    const { sent } = openReview();
    await status(READY);

    expect(
      screen.getByText(
        `From then on, new mail to ${PUBLIC} comes to the Care inbox.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/stops going to/)).toBeNull();
    expect(screen.queryByText(/that waits? goe?s? there too/)).toBeNull();
    expect(sent).toStrictEqual([]);
  });

  it("names the inbox that gets the mail until then", async () => {
    openReview(review(), {
      stored: ready({ goesTo: { inboxId: "gifts", byDomainRule: true } }),
    });
    await status(READY);

    expect(screen.getByText("It stops going to the Gifts inbox.")).toBeTruthy();
  });

  it("names no other inbox when the mail comes to this one already", async () => {
    openReview(review(), {
      stored: ready({ goesTo: { inboxId: "care", byDomainRule: false } }),
    });
    await status(READY);

    expect(screen.queryByText(/stops going to/)).toBeNull();
    expect(
      screen.getByText(
        `New mail to ${PUBLIC} goes on coming to the Care inbox.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/From then on/)).toBeNull();
  });

  it("claims no name for an inbox that it doesn’t know", async () => {
    openReview(review({ setup: capturing({ inboxId: "added" }) }), {
      stored: ready({
        setup: capturing({ inboxId: "added" }),
        goesTo: { inboxId: "older", byDomainRule: false },
      }),
    });
    await status(READY);

    expect(line("Inbox")).toBe("The chosen inbox");
    expect(
      screen.getByText(
        `From then on, new mail to ${PUBLIC} comes to the chosen inbox.`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("It stops going to the inbox that gets it today."),
    ).toBeTruthy();
  });

  it.each([
    [
      1,
      "The message that waits goes there too, with the time when it arrived.",
    ],
    [
      3,
      "The 3 messages that wait go there too, with the times when they arrived.",
    ],
  ])("says what becomes of held mail: %i", async (count, words) => {
    openReview(waiting(count));
    await status(READY);

    expect(screen.getByText(words)).toBeTruthy();
  });

  it.each([
    "Once it’s live, there is no way back: Changing this address, pausing it or taking it out of use isn’t possible here yet.",
    "Everyone in this inbox can read the mail for this address, password and sign-in mail too. Don’t use an address that somebody signs in with anywhere.",
  ])("says before the button: %s", async (words) => {
    openReview();
    await status(READY);

    expect(
      screen.getByText(words).compareDocumentPosition(button("Activate inbox")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("activates exactly the version that was reviewed", async () => {
    const page = openReview(review({ setup: capturing({ revision: 7 }) }), {
      stored: ready({ setup: capturing({ revision: 7 }) }),
      writes: [answers(live({ revision: 8 }))],
    });

    await status(READY);
    page.reads[DETAILS] = answers(ready({ setup: live({ revision: 8 }) }));
    press("Activate inbox");
    const title = await heading(`${PUBLIC} is live`);

    expect(document.activeElement).toBe(title);
    expect(page.sent).toStrictEqual([
      { path: ACTIVATE, body: { expectedRevision: 7, requestId: anyText } },
    ]);
  });

  it("activates what was reviewed, also when a newer version is known already", async () => {
    const newer = capturing({ revision: 3 });

    const { sent } = openReview(review({ setup: capturing() }), {
      stored: ready({ setup: newer }),
      writes: [conflict("setup_changed", { current: newer })],
    });

    await status(READY);
    press("Activate inbox");
    await screen.findByText("The address isn’t live");

    expect(sent).toMatchObject([{ body: { expectedRevision: 2 } }]);
  });

  it("sends one request, however often the button is pressed", async () => {
    const answer = Promise.withResolvers<undefined>();

    const { reads, sent } = openReview(review(), {
      writes: [
        async () => {
          await answer.promise;

          return Response.json(live());
        },
      ],
    });

    await status(READY);
    press("Activate inbox");
    await waitFor(() =>
      expect(button("One moment…").getAttribute("aria-disabled")).toBe("true"),
    );
    press("One moment…");
    expect(sent).toHaveLength(1);

    reads[DETAILS] = answers(ready({ setup: live() }));
    answer.resolve(undefined);
    await expect(heading(`${PUBLIC} is live`)).resolves.toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it("shows what the server still misses, and keeps the address as it was", async () => {
    const page = openReview(review(), {
      writes: [
        conflict("setup_not_ready", {
          unmet: [{ outcome: "inbox_not_covered" }],
        }),
      ],
    });

    await status(READY);
    page.reads[REVIEW] = answers(left({ outcome: "inbox_not_covered" }));
    press("Activate inbox");
    await task("Nobody covers this inbox");

    expect(screen.getByText("The address isn’t live")).toBeTruthy();
    expect(activation()).toBeNull();
    expect(document.activeElement?.textContent).toBe(
      "One thing still has to be done before you can activate this inbox.",
    );
  });

  it("shows what the server still misses, also when the review can’t be read again", async () => {
    const page = openReview(review(), {
      writes: [
        conflict("setup_not_ready", {
          unmet: [{ outcome: "inbox_not_covered" }],
        }),
      ],
    });

    await status(READY);
    page.reads[REVIEW] = lost;
    press("Activate inbox");
    await task("Nobody covers this inbox");

    expect(activation()).toBeNull();
  });

  it("shows the newer version after somebody else changed the setup", async () => {
    const newer = capturing({
      revision: 3,
      mailService: "microsoft",
      changedBy: { id: BO, name: "Bo" },
    });

    const page = openReview(review(), {
      writes: [
        conflict("setup_changed", { current: newer }),
        answers(live({ revision: 4 })),
      ],
    });

    await status(READY);
    page.reads[DETAILS] = answers(ready({ setup: newer }));
    page.reads[REVIEW] = answers(review({ setup: newer }));
    press("Activate inbox");

    await expect(
      screen.findByText(
        "Somebody else changed this setup. Check it again before you activate it.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.getByText("The address isn’t live")).toBeTruthy();
    await screen.findByText(/Bo/);

    page.reads[DETAILS] = answers(ready({ setup: live({ revision: 4 }) }));
    press("Activate inbox");
    await heading(`${PUBLIC} is live`);

    expect(page.sent).toMatchObject([
      { body: { expectedRevision: 2 } },
      { body: { expectedRevision: 3 } },
    ]);
    expect(page.sent[0]?.body).not.toStrictEqual(page.sent[1]?.body);
  });

  it("says why nothing went live when the change took the review away", async () => {
    const newer = setup({ revision: 3, generation: 3 });

    const page = openReview(review(), {
      writes: [conflict("setup_changed", { current: newer })],
    });

    await status(READY);
    page.reads[DETAILS] = answers(details({ setup: newer }));
    press("Activate inbox");
    await heading("Connection");

    expect(screen.getByText("The address isn’t live")).toBeTruthy();
    press("Address Done");
    await heading("Address");
    expect(screen.queryByText("The address isn’t live")).toBeNull();
  });

  it("shows that somebody else canceled the setup", async () => {
    const page = openReview(review(), {
      writes: [
        conflict("setup_ended", {
          current: capturing({ stage: "canceled", revision: 3 }),
        }),
      ],
    });

    await status(READY);
    page.reads[DETAILS] = answers(
      ready({ setup: capturing({ stage: "canceled", revision: 3 }) }),
    );
    press("Activate inbox");

    await expect(heading("This setup was canceled")).resolves.toBeTruthy();
  });

  it("sends the same request again when the answer was lost", async () => {
    const page = openReview(review(), { writes: [lost, answers(live())] });

    await status(READY);
    press("Activate inbox");
    await expect(
      screen.findByText("Your change isn’t confirmed"),
    ).resolves.toBeTruthy();
    expect(activation()).toBeNull();

    page.reads[DETAILS] = answers(ready({ setup: live() }));
    press("Send again");
    await heading(`${PUBLIC} is live`);

    expect(page.sent).toHaveLength(2);
    expect(page.sent.at(1)).toStrictEqual(page.sent.at(0));
  });

  it("asks to send a lost activation again only where its button is", async () => {
    openReview(review(), { writes: [lost] });

    await status(READY);
    press("Activate inbox");
    await screen.findByText("Your change isn’t confirmed");

    press("Address Done");
    await heading("Address");
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull();
    expect(screen.queryByText("The address isn’t live")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Review/u }));
    await heading("Review");
    expect(screen.getByText("Your change isn’t confirmed")).toBeTruthy();
    expect(button("Send again")).toBeTruthy();
  });

  it("has the rest of Support read its data again", async () => {
    const page = openReview(review(), { writes: [answers(live())] });
    page.client.setQueryData(keys.heldMail, null);

    await status(READY);
    page.reads[DETAILS] = answers(ready({ setup: live() }));
    press("Activate inbox");
    await heading(`${PUBLIC} is live`);

    expect(page.client.getQueryState(keys.heldMail)?.isInvalidated).toBe(true);
  });

  it("finds out by reading that a lost answer was a yes", async () => {
    const page = openReview(review(), { writes: [lost] });

    await status(READY);
    page.reads[DETAILS] = answers(ready({ setup: live() }));
    press("Activate inbox");
    await heading(`${PUBLIC} is live`);

    expect(page.sent).toHaveLength(1);
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull();
  });

  it("keeps the error by the button until the person goes on", async () => {
    openReview(review(), {
      writes: [conflict("setup_unknown_reason", {}, "Try this later.")],
    });

    await status(READY);
    press("Activate inbox");
    await expect(screen.findByText("Try this later.")).resolves.toBeTruthy();
    expect(screen.getByText("The address isn’t live")).toBeTruthy();
    expect(button("Activate inbox")).toBeTruthy();
  });
});

describe("what somebody else does meanwhile", () => {
  it("shows a newer address in all places, although only the review was read again", async () => {
    const newer = capturing({
      publicAddress: "help@church.example",
      revision: 5,
      generation: 3,
    });

    const page = openReview();
    await status(READY);

    page.reads[DETAILS] = answers(ready({ setup: newer }));
    page.reads[REVIEW] = answers(review({ setup: newer }));
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });

    await waitFor(() =>
      expect(line("People write to")).toBe("help@church.example"),
    );
    await expect(
      screen.findByText("help@church.example", { selector: "span" }),
    ).resolves.toBeTruthy();
  });

  it("reads the setup again only when the review shows a newer one", async () => {
    const page = openReview();
    await status(READY);

    const reading = () => page.asked.filter((path) => path === DETAILS).length;

    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });
    await waitFor(() =>
      expect(page.asked.filter((path) => path === REVIEW)).toHaveLength(2),
    );

    expect(reading()).toBe(1);
  });

  it("reads the test again when the review knows more about it", async () => {
    const page = openReview();
    await status(READY);

    const reading = (path: string) =>
      page.asked.filter((asked) => asked === path).length;

    page.reads[DETAILS] = answers(
      ready({ route: proof({ state: "expired", reason: "person_inactive" }) }),
    );
    page.reads[REVIEW] = answers(
      left({
        outcome: "route_unproved",
        state: "expired",
        reason: "person_inactive",
      }),
    );
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });

    await task("The test isn’t finished");
    await waitFor(() => expect(reading(DETAILS)).toBe(2));

    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });
    await waitFor(() => expect(reading(REVIEW)).toBe(3));
    expect(reading(DETAILS)).toBe(2);
  });

  it("reads the setup once when it is being read already", async () => {
    const newer = capturing({ revision: 3 });
    const answer = Promise.withResolvers<undefined>();
    const page = openReview();
    await status(READY);

    const reading = (path: string) =>
      page.asked.filter((asked) => asked === path).length;

    page.reads[REVIEW] = answers(review({ setup: newer, cover: [] }));
    page.reads[DETAILS] = async () => {
      await answer.promise;

      return Response.json(ready({ setup: newer }));
    };

    const again = page.client.invalidateQueries({
      queryKey: keys.addressSetup(SETUP_ID),
    });

    await screen.findByText("Nobody yet");
    answer.resolve(undefined);
    await again;

    expect(reading(REVIEW)).toBe(2);
    expect(reading(DETAILS)).toBe(2);
  });

  it("names the inbox that somebody else added and chose", async () => {
    const newer = capturing({ inboxId: "added", revision: 3 });
    const page = openReview();
    await status(READY);

    page.reads[DETAILS] = answers(ready({ setup: newer }));
    page.reads[REVIEW] = answers(review({ setup: newer }));
    page.reads[DESK] = answers(
      desk({
        inboxes: [
          {
            id: "added",
            name: "Newcomers",
            address: null,
            activeSetupId: null,
          },
        ],
      }),
    );
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });

    await waitFor(() => expect(line("Inbox")).toBe("Newcomers"));
  });

  it.each([
    ["activated it", live(), `${PUBLIC} is live`],
    [
      "canceled it",
      capturing({ stage: "canceled", revision: 3 }),
      "This setup was canceled",
    ],
  ])("follows when somebody %s", async (_what, newer, title) => {
    const page = openReview();
    await status(READY);

    page.reads[DETAILS] = answers(ready({ setup: newer }));
    page.reads[REVIEW] = answers(review({ setup: newer }));
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });

    await expect(
      screen.findByRole("heading", { level: 2, name: title }),
    ).resolves.toBeTruthy();
  });
});

describe("while setting up isn’t switched on here", () => {
  it("shows the review, but nobody can activate anything", async () => {
    openReview(review(), { known: desk({ canStart: false }) });
    await status(READY);

    expect(button("Activate inbox").getAttribute("aria-disabled")).toBe("true");
  });
});
