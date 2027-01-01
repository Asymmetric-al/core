// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, test } from "vitest";

import {
  capturing,
  dedicated,
  DEDICATED,
  desk,
  details,
  domain,
  FORWARDING,
  OTHER_SETUP_ID,
  proof,
  PUBLIC,
  SETUP_ID,
} from "../address-fixture";
import type { OpenDetails } from "../address-fixture";
import { answers, conflict, lost, refuses } from "../address-page";
import { DETAILS, openSetupPage } from "../setup-page";

const anyText: unknown = expect.any(String);

const REGISTER = `${DETAILS}/register`;
const CHECK = "/api/email/receiving/domains/check";
const DELIVERY = "/settings/integrations/resend";

afterEach(cleanup);

const open: typeof openSetupPage = (stored, options) =>
  openSetupPage(stored, { search: "?step=connection", ...options });

const task = async (name: string) =>
  await screen.findByRole("heading", { level: 3, name });

const button = (name: string) => screen.getByRole("button", { name });

const press = (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
};

const link = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

const ready = (change: Partial<OpenDetails> = {}) =>
  details({ obstacle: null, ...change });

describe("what stands in the way", () => {
  it.each([
    ["missing", "Receiving isn’t set up yet", "Full access"],
    ["no_key", "The key for receiving is missing", "apart from the key"],
    ["disconnected", "The email connection is off", "Connect it first"],
    ["paused", "Receiving is paused", "Switch it on again"],
    ["key_unproved", "The key for receiving isn’t confirmed", "Check it"],
    ["account_changed", "The Resend account has changed", "Check the key"],
    ["events_missing", "Resend doesn’t report new mail", "email.received"],
    ["no_signed_address", "Resend can’t reach Asym yet", "webhook"],
  ])(
    "leads to the email settings when the connection says %s",
    async (reason, title, words) => {
      open(details({ obstacle: { outcome: "connection_not_ready", reason } }));
      const heading = await task(title);

      const text = heading.parentElement?.textContent;

      expect(text).toContain(words);
      expect(text).not.toContain("replies can’t leave");
      expect(link("Open Email delivery")).toBe(DELIVERY);
      expect(screen.queryByRole("textbox")).toBeNull();
    },
  );

  it.each([
    [
      "an untested mail server",
      { outcome: "connection_not_ready", reason: "source_unqualified" },
      "Asym can’t receive this mail yet",
    ],
    ["a missing part", { outcome: "not_available" }, "Not available yet"],
  ] as const)(
    "offers nothing to do for %s, and says that the setup stays",
    async (_what, obstacle, title) => {
      open(details({ obstacle }));
      const heading = await task(title);

      expect(heading.parentElement?.textContent).toContain(
        "Your setup stays saved.",
      );
      expect(
        screen.queryByRole("link", { name: "Open Email delivery" }),
      ).toBeNull();
    },
  );

  it("names no technical reason that it doesn’t know", async () => {
    const { container } = open(
      details({
        obstacle: { outcome: "connection_not_ready", reason: "new_reason" },
      }),
    );

    await task("The email connection isn’t ready");
    expect(container.textContent).not.toContain("new_reason");
    expect(link("Open Email delivery")).toBe(DELIVERY);
  });

  it("leads to the setup that already has the address", async () => {
    open(
      details({
        obstacle: { outcome: "address_in_setup", setupId: OTHER_SETUP_ID },
      }),
    );

    await task("Another setup has this address");
    expect(link("Open that setup")).toBe(
      `/support/settings/inbox/address/${OTHER_SETUP_ID}`,
    );
  });

  it("leads to the inbox that already uses the address", async () => {
    open(
      details({ obstacle: { outcome: "address_in_use", inboxId: "gifts" } }),
    );

    await task("The Gifts inbox uses this address");
    expect(link("Open the Gifts inbox")).toBe("/support/settings/inbox");
  });

  it("leads to the email settings of an inbox whose address was set up here", async () => {
    open(
      details({ obstacle: { outcome: "address_in_use", inboxId: "gifts" } }),
      {
        known: desk({
          inboxes: [
            { id: "care", name: "Care", address: null, activeSetupId: null },
            {
              id: "gifts",
              name: "Gifts",
              address: PUBLIC,
              activeSetupId: OTHER_SETUP_ID,
            },
          ],
        }),
      },
    );

    await task("The Gifts inbox uses this address");
    expect(link("Open the Gifts inbox")).toBe(
      `/support/settings/inbox/address/${OTHER_SETUP_ID}/settings`,
    );
  });

  it.each([
    ["inbox_gone", "Choose another inbox"],
    ["inbox_has_address", "This inbox already has an address"],
    ["address_forwards", "This is a forwarding address"],
    ["address_unavailable", "This address can’t be used here"],
    ["address_signs_in", "Somebody signs in with this address"],
  ] as const)("goes back to the address for %s", async (outcome, title) => {
    const { shown } = open(details({ obstacle: { outcome } }));
    await task(title);
    press("Change the address step");

    await expect(
      screen.findByRole("heading", { level: 2, name: "Address" }),
    ).resolves.toBeTruthy();
    expect(shown).toStrictEqual(["?step=address"]);
  });

  it("leads to the email settings for a domain that still takes the old way", async () => {
    open(
      details({
        obstacle: { outcome: "domain_not_moved", domain: "church.example" },
      }),
    );

    await task("church.example has to be moved first");
    expect(link("Open Email delivery")).toBe(DELIVERY);
  });
});

describe("checking a domain", () => {
  const unchecked = details({
    obstacle: { outcome: "domain_unchecked", domain: "in.church.example" },
    connection: {
      state: "ready",
      reason: null,
      domains: [domain({ state: "unknown" })],
    },
  });

  it("checks exactly this domain and goes on when it is ready", async () => {
    const { reads, sent } = open(unchecked, {
      writes: [
        answers({
          outcome: "checked",
          domain: {
            name: "in.church.example",
            state: "ready",
            checkedAt: "2026-12-30T05:00:00.000Z",
          },
        }),
      ],
    });

    await task("Check in.church.example again");
    expect(sent).toStrictEqual([]);
    reads[DETAILS] = answers(ready());
    press("Check in.church.example");

    const next = await task("Get the forwarding address");
    expect(document.activeElement).toBe(next);
    expect(sent).toStrictEqual([
      { path: CHECK, body: { domain: "in.church.example" } },
    ]);
  });

  const checked = (state: string) => ({
    outcome: "checked",
    domain: {
      name: "in.church.example",
      state,
      checkedAt: "2026-12-30T05:00:00.000Z",
    },
  });

  it.each([
    [checked("pending"), "hasn’t found all its DNS records yet"],
    [checked("failed"), "couldn’t confirm its DNS records"],
    [checked("unqualified"), "Asym still has to be tested"],
    [checked("unknown"), "gave no clear answer"],
    [{ outcome: "missing" }, "Add it there"],
    [{ outcome: "not_receiving" }, "Turn it on there"],
    [{ outcome: "in_use" }, "Choose another one"],
    [{ outcome: "unavailable" }, "gave no clear answer"],
    [{ outcome: "wait" }, "Wait ten seconds"],
    [{ outcome: "no_key" }, "Finish the email connection"],
    [{ outcome: "key_unproved" }, "Finish the email connection"],
    [{ outcome: "other_environment" }, "another copy of Asym"],
    [{ outcome: "changed" }, "Somebody changed the email connection"],
    [{ outcome: "off" }, "isn’t available here yet"],
  ])("says what an answer of %j means", async (answer, words) => {
    open(unchecked, { writes: [answers(answer)] });
    await task("Check in.church.example again");
    press("Check in.church.example");

    await expect(
      screen.findByText(new RegExp(words, "u")),
    ).resolves.toBeTruthy();
    await expect(
      screen.findByRole("button", { name: "Check in.church.example" }),
    ).resolves.toBeTruthy();
  });

  it("lets the person check again after a lost answer", async () => {
    const { sent } = open(unchecked, {
      writes: [lost, answers({ outcome: "wait" })],
    });

    await task("Check in.church.example again");
    press("Check in.church.example");
    await screen.findByText(/The check didn’t finish/);
    press("Check in.church.example");
    await screen.findByText(/Wait ten seconds/);

    expect(sent).toHaveLength(2);
  });

  it("tells how to connect the domain of a new address", async () => {
    const { sent } = open(
      details({
        setup: dedicated(),
        forwards: null,
        mailbox: null,
        obstacle: { outcome: "domain_unknown" },
      }),
      { writes: [answers({ outcome: "missing" })] },
    );

    const heading = await task("Connect support.church.example first");
    expect(heading.parentElement?.textContent).toContain(
      "Use a domain that gets no other mail",
    );
    press("Check support.church.example");
    await screen.findByText(/Add it there/);
    expect(sent.at(0)?.body).toStrictEqual({
      domain: "support.church.example",
    });
  });

  it("asks which domain takes the forwarded mail when none is ready", async () => {
    const { reads, sent } = open(
      details({
        obstacle: { outcome: "domain_not_ready" },
        connection: {
          state: "ready",
          reason: null,
          domains: [domain({ name: "old.church.example", state: "failed" })],
        },
      }),
      {
        writes: [
          refuses(422, {
            error: "Enter a domain, such as support.example.org.",
          }),
          answers({
            outcome: "checked",
            domain: {
              name: "in.church.example",
              state: "ready",
              checkedAt: "2026-12-30T05:00:00.000Z",
            },
          }),
        ],
      },
    );

    await task("Forwarded mail needs its own domain");
    expect(button("Check old.church.example")).toBeTruthy();

    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Domain for forwarded mail",
    });

    press("Check this domain");
    expect(sent).toStrictEqual([]);
    expect(document.activeElement).toBe(field);
    expect(screen.getByText("Enter the domain.")).toBeTruthy();

    fireEvent.change(field, { target: { value: "in church" } });
    press("Check this domain");
    await screen.findByText("Enter a domain, such as support.example.org.");
    expect(field.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(field, { target: { value: " in.church.example " } });
    reads[DETAILS] = answers(ready());
    press("Check this domain");
    await task("Get the forwarding address");
    expect(sent.at(-1)).toStrictEqual({
      path: CHECK,
      body: { domain: "in.church.example" },
    });
  });
});

describe("starting to keep the mail", () => {
  it("sends nothing before the click, then shows the address and stays here", async () => {
    const { reads, sent } = open(ready(), {
      search: "",
      writes: [answers(capturing())],
    });

    const heading = await task("Get the forwarding address");
    expect(heading.parentElement?.textContent).toContain(
      "up to 14 days from first receipt",
    );
    expect(sent).toStrictEqual([]);

    reads[DETAILS] = answers(ready({ setup: capturing() }));
    press("Show the forwarding address");

    await expect(screen.findByText(FORWARDING)).resolves.toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: "Connection" }),
    ).toBeTruthy();
    expect(sent).toStrictEqual([
      {
        path: REGISTER,
        body: {
          requestId: anyText,
          expectedRevision: 1,
          takesFromInboxId: null,
        },
      },
    ]);
  });

  it.each([
    [
      "a new address",
      { setup: dedicated(), mailbox: null, forwards: false },
      "Reserve care@support.church.example",
      "Show the DNS records",
    ],
    [
      "an address whose mail already comes to Asym",
      { forwards: false, mailbox: null },
      `Start with ${PUBLIC}`,
      "Start",
    ],
  ])("names the step for %s", async (_what, change, title, label) => {
    open(ready(change));
    await task(title);

    expect(button(label)).toBeTruthy();
  });

  it.each([
    [false, "goes to the Gifts inbox today."],
    [true, "goes to the Gifts inbox today, by your rule for the whole domain."],
  ])(
    "says first that the mail of another inbox will come here (domain rule: %s)",
    async (byDomainRule, words) => {
      const { sent } = open(
        ready({ goesTo: { inboxId: "gifts", byDomainRule } }),
        { writes: [answers(capturing())] },
      );

      const heading = await task("Get the forwarding address");
      expect(heading.parentElement?.textContent).toContain(words);
      expect(heading.parentElement?.textContent).toContain(
        "From the day you activate this setup, it comes to the Care inbox.",
      );
      expect(
        screen.queryByRole("button", { name: "Show the forwarding address" }),
      ).toBeNull();
      press("Confirm and show the forwarding address");

      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent.at(0)?.body).toMatchObject({ takesFromInboxId: "gifts" });
    },
  );

  it("asks for no confirmation when the mail already comes to this inbox", async () => {
    const { sent } = open(
      ready({ goesTo: { inboxId: "care", byDomainRule: false } }),
      { writes: [answers(capturing())] },
    );

    const heading = await task("Get the forwarding address");
    expect(heading.parentElement?.textContent).toContain(
      "goes on coming to this inbox",
    );
    press("Show the forwarding address");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(0)?.body).toMatchObject({ takesFromInboxId: null });
  });

  it("says why it was refused, and shows what is stored now", async () => {
    const { reads } = open(ready(), {
      writes: [
        conflict(
          "setup_takes_from",
          { inboxId: "gifts" },
          "Mail to this address goes to another inbox today.",
        ),
      ],
    });

    await task("Get the forwarding address");
    reads[DETAILS] = answers(
      ready({ goesTo: { inboxId: "gifts", byDomainRule: false } }),
    );
    press("Show the forwarding address");

    await expect(
      screen.findByText("Mail to this address goes to another inbox today."),
    ).resolves.toBeTruthy();
    await expect(
      screen.findByRole("button", {
        name: "Confirm and show the forwarding address",
      }),
    ).resolves.toBeTruthy();
  });

  it("sends the same request again when the answer was lost", async () => {
    const { reads, sent } = open(ready(), {
      writes: [lost, answers(capturing())],
    });

    await task("Get the forwarding address");
    press("Show the forwarding address");
    await screen.findByText("Your change isn’t confirmed");
    reads[DETAILS] = answers(ready({ setup: capturing() }));
    press("Send again");

    await screen.findByText(FORWARDING);
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });
});

describe("forwarding the mail", () => {
  const forwarded = (change: Partial<OpenDetails> = {}) =>
    ready({ setup: capturing(), route: proof(), ...change });

  const steps = () =>
    screen.getAllByRole("listitem").map(({ textContent }) => textContent);

  it("shows the exact target and the steps for Gmail, then goes on to the test", async () => {
    const { sent, shown } = open(forwarded());
    const heading = await task(`Forward the mail from ${PUBLIC}`);

    expect(heading.parentElement?.textContent).toContain(
      "Complete these steps in your mail service, then return here.",
    );
    expect(
      within(
        screen.getByRole("group", { name: "Forwarding address" }),
      ).getByText(FORWARDING),
    ).toBeTruthy();
    expect(steps().join(" ")).toContain("Forwarding and POP/IMAP");
    expect(steps().join(" ")).toContain("Add a forwarding address");
    expect(steps().at(-1)).toContain("Save Changes");

    press("Continue");
    await expect(
      screen.findByRole("heading", { level: 2, name: "Verify" }),
    ).resolves.toBeTruthy();
    expect(shown).toStrictEqual(["?step=verify"]);
    expect(sent).toStrictEqual([]);
  });

  it("asks Microsoft administrators to allow this one mailbox only", async () => {
    open(forwarded({ setup: capturing({ mailService: "microsoft" }) }));
    const heading = await task(`Forward the mail from ${PUBLIC}`);
    const words = heading.parentElement?.textContent;

    expect(steps().join(" ")).toContain("Manage email forwarding");
    expect(words).toContain("5.7.520");
    expect(words).toContain("for this mailbox only");
    expect(words).toContain("Teams & groups > Shared mailboxes");
  });

  it("says for any other service what to ask for", async () => {
    open(forwarded({ setup: capturing({ mailService: "other" }) }));
    const heading = await task(`Forward the mail from ${PUBLIC}`);

    expect(heading.parentElement?.textContent).toContain(
      "Forward every new message to the address above.",
    );
  });

  it("claims neither a copy of older mail nor of answers sent elsewhere", async () => {
    open(forwarded());
    const heading = await task(`Forward the mail from ${PUBLIC}`);

    expect(heading.parentElement?.textContent).toContain(
      "Older mail isn’t copied, and answers that somebody writes in the old mailbox don’t show in Support.",
    );
  });

  it("has nothing to change when the mail already comes to Asym", async () => {
    open(
      forwarded({
        setup: capturing({ mailService: null, receivingAddress: PUBLIC }),
        forwards: false,
        connection: {
          state: "ready",
          reason: null,
          domains: [domain({ name: "church.example" })],
        },
      }),
    );

    await task("Nothing to change in your mail service");
    expect(
      screen.queryByRole("group", { name: "Forwarding address" }),
    ).toBeNull();
    expect(button("Continue")).toBeTruthy();
  });

  it("puts a connection that stopped before everything else", async () => {
    open(
      forwarded({
        connection: { state: "paused", reason: "paused", domains: [domain()] },
        route: proof({ state: "checking" }),
      }),
    );

    await task("Receiving is paused");
    expect(link("Open Email delivery")).toBe(DELIVERY);
    expect(
      screen.queryByRole("group", { name: "Forwarding address" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("offers nothing to do while the part for receiving is absent", async () => {
    open(
      forwarded({
        connection: { state: "unavailable", reason: null, domains: [] },
      }),
    );

    const heading = await task("Not available yet");
    expect(heading.parentElement?.textContent).toContain(
      "Your setup stays saved.",
    );
    expect(
      screen.queryByRole("link", { name: "Open Email delivery" }),
    ).toBeNull();
  });

  it.each([
    ["pending", "Resend hasn’t found all its DNS records yet."],
    ["failed", "Compare them with the ones that Resend shows"],
    ["unqualified", "There is nothing you have to do for it."],
  ] as const)(
    "says what is wrong with the forwarding domain, and asks for no other one: %s",
    async (state, words) => {
      open(
        details({
          setup: capturing(),
          obstacle: null,
          connection: {
            state: "ready",
            reason: null,
            domains: [domain({ state })],
          },
        }),
      );

      const heading = await task(
        "in.church.example isn’t ready to receive mail",
      );

      const text = heading.parentElement?.textContent;

      expect(text).toContain(words);
      expect(text).toContain("New mail for this inbox arrives at this domain.");
      expect(text).not.toContain("Add one");
      expect(button("Check in.church.example")).toBeTruthy();
    },
  );

  it("asks to connect the forwarding domain again when Resend doesn’t have it any more", async () => {
    open(
      forwarded({
        connection: { state: "ready", reason: null, domains: [] },
      }),
    );
    await task("Connect in.church.example first");

    expect(button("Check in.church.example")).toBeTruthy();
    expect(screen.queryByText(/more than a day old/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("asks for a new check of the forwarding domain when the last one is old", async () => {
    const { sent } = open(
      forwarded({
        connection: {
          state: "ready",
          reason: null,
          domains: [domain({ state: "unknown" })],
        },
      }),
      { writes: [answers({ outcome: "wait" })] },
    );

    await task("Check in.church.example again");
    expect(screen.queryByText(/gave no clear answer/)).toBeNull();
    press("Check in.church.example");
    await waitFor(() =>
      expect(sent).toStrictEqual([
        { path: CHECK, body: { domain: "in.church.example" } },
      ]),
    );
  });
});

describe("the DNS records of a new address", () => {
  const reserved = (
    state: OpenDetails["connection"]["domains"][number]["state"],
    records: OpenDetails["records"] = [
      {
        type: "MX",
        name: "support",
        value: "inbound-smtp.eu-west-1.amazonaws.com",
        priority: 10,
        status: "pending",
        checkedAt: "2026-12-30T05:00:00.000Z",
      },
      {
        type: "TXT",
        name: "resend._domainkey.support",
        value: "p=MIGfMA0GCSqGSIb3DQEB",
        priority: null,
        status: "verified",
        checkedAt: "2026-12-30T05:00:00.000Z",
      },
    ],
  ) =>
    ready({
      setup: dedicated({
        revision: 2,
        generation: 2,
        stage: "capturing",
        receivingAddress: DEDICATED,
      }),
      forwards: false,
      mailbox: null,
      route: proof(),
      records,
      connection: {
        state: "ready",
        reason: null,
        domains: [domain({ name: "support.church.example", state })],
      },
    });

  it("shows every record with its own copy buttons and what Resend found", async () => {
    open(reserved("pending"));

    const heading = await task(
      "Add the DNS records for support.church.example",
    );

    expect(heading.parentElement?.textContent).toContain(
      "Leave all other records as they are",
    );

    const mx = within(screen.getByRole("group", { name: "MX record" }));
    expect(mx.getByText("support")).toBeTruthy();
    expect(mx.getByText("inbound-smtp.eu-west-1.amazonaws.com")).toBeTruthy();
    expect(mx.getByText("10")).toBeTruthy();
    expect(mx.getByText("Not found yet")).toBeTruthy();
    expect(mx.getAllByRole("button")).toHaveLength(3);

    const txt = within(screen.getByRole("group", { name: "TXT record" }));
    expect(txt.getByText("Found")).toBeTruthy();
    expect(txt.queryByText("Priority")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("keeps the records as the task when Resend couldn’t confirm them", async () => {
    open(reserved("failed"));

    const heading = await task(
      "Add the DNS records for support.church.example",
    );

    expect(heading.parentElement?.textContent).toContain(
      "Compare them with the ones that Resend shows",
    );
    expect(button("Check records")).toBeTruthy();
    expect(screen.queryByText(/isn’t ready to receive mail/)).toBeNull();
  });

  it("says only once that the domain is ready", async () => {
    open(reserved("ready"));
    const heading = await task("support.church.example is ready");

    expect(heading.parentElement?.textContent).not.toContain(
      "Ready to receive mail.",
    );
    expect(button("Check records")).toBeTruthy();
  });

  it("checks the records without sending mail and goes on once they are found", async () => {
    const { reads, sent } = open(reserved("pending"), {
      writes: [
        answers({
          outcome: "checked",
          domain: {
            name: "support.church.example",
            state: "ready",
            checkedAt: "2026-12-30T05:10:00.000Z",
          },
        }),
      ],
    });

    await task("Add the DNS records for support.church.example");
    reads[DETAILS] = answers(reserved("ready"));
    press("Check records");

    await task("support.church.example is ready");
    expect(sent).toStrictEqual([
      { path: CHECK, body: { domain: "support.church.example" } },
    ]);
    expect(screen.getByRole("group", { name: "MX record" })).toBeTruthy();
    press("Continue");
    await expect(
      screen.findByRole("heading", { level: 2, name: "Verify" }),
    ).resolves.toBeTruthy();
  });

  it.each([
    [
      "unknown",
      "Check support.church.example again",
      "The last check is more than a day old.",
    ],
    [
      "unqualified",
      "support.church.example isn’t ready to receive mail",
      "There is nothing you have to do for it.",
    ],
  ] as const)(
    "doesn’t ask for records that are there while the domain is %s",
    async (state, title, words) => {
      open(reserved(state));

      const heading = await task(title);
      expect(heading.parentElement?.textContent).toContain(words);

      const list = await task("DNS records of support.church.example");
      expect(list.parentElement?.textContent).toContain(
        "Leave them in place for as long as you use this address.",
      );
      expect(
        within(list.parentElement ?? document.body).getByRole("group", {
          name: "MX record",
        }),
      ).toBeTruthy();
      expect(screen.queryByText(/^Add these records/)).toBeNull();
      expect(
        screen.queryByText(/gave no clear answer/, { selector: "p" }),
      ).toBeNull();
      expect(screen.getAllByRole("button", { name: /^Check / })).toHaveLength(
        1,
      );
      expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    },
  );

  it("leads to Email delivery when the domain still takes the old way", async () => {
    open(reserved("not_moved"));
    await task("support.church.example has to be moved first");

    expect(
      screen
        .getByRole("link", { name: "Open Email delivery" })
        .getAttribute("href"),
    ).toBe("/settings/integrations/resend");
    expect(screen.queryByText(/^Add these records/)).toBeNull();
    await expect(
      task("DNS records of support.church.example"),
    ).resolves.toBeTruthy();
  });

  it("asks to connect the domain again when Resend doesn’t have it any more", async () => {
    open({
      ...reserved("pending", []),
      connection: { state: "ready", reason: null, domains: [] },
    });
    const heading = await task("Connect support.church.example first");

    expect(heading.parentElement?.textContent).toContain(
      "Add the domain to your organization’s Resend account",
    );
    expect(button("Check support.church.example")).toBeTruthy();
    expect(screen.queryByText(/^Add these records/)).toBeNull();
    expect(screen.queryByText(/^DNS records of/)).toBeNull();
    expect(
      screen.queryByText(/gave no clear answer/, { selector: "p" }),
    ).toBeNull();
  });

  it("doesn’t show an empty list as finished", async () => {
    open(reserved("pending", []));
    await task("Add the DNS records for support.church.example");

    expect(screen.getByText(/Resend has named no records yet/)).toBeTruthy();
    expect(button("Check records")).toBeTruthy();
  });
});

describe("handing the work to an email administrator", () => {
  const instructions = () =>
    screen.getByRole("group", { name: "Setup instructions" }).textContent;

  it("gives the exact steps, the target and the way back, without a password or new rights", async () => {
    open(ready({ setup: capturing(), route: proof() }));
    await task(`Forward the mail from ${PUBLIC}`);
    expect(
      screen.queryByRole("group", { name: "Setup instructions" }),
    ).toBeNull();
    press("I need my email administrator");

    expect(instructions()).toContain(FORWARDING);
    expect(instructions()).toContain("Forwarding and POP/IMAP");
    expect(instructions()).toContain(
      `${globalThis.location.origin}/support/settings/inbox/address/${SETUP_ID}?step=connection`,
    );
    expect(instructions()).toContain("gives nobody new rights");
    expect(button("Copy setup instructions")).toBeTruthy();
    expect(screen.getByText(/Your progress is saved/)).toBeTruthy();
  });

  it("names what is missing before the address is reserved", async () => {
    open(
      details({
        obstacle: { outcome: "connection_not_ready", reason: "no_key" },
      }),
    );

    await task("The key for receiving is missing");
    press("I need my email administrator");
    expect(instructions()).toContain(PUBLIC);
    expect(instructions()).toContain("Full access");
    expect(instructions()).not.toContain("?step=");
  });

  it("isn’t offered before there is an address", async () => {
    open(
      details({
        setup: dedicated({
          publicAddress: null,
          addresses: { existing: null, new: null },
        }),
        obstacle: { outcome: "incomplete", missing: ["address"] },
      }),
    );

    await screen.findByRole("heading", { level: 2, name: "Address" });
    expect(
      screen.queryByRole("button", { name: "I need my email administrator" }),
    ).toBeNull();
  });
});

test("keeps the button off while setting up an address isn’t switched on", async () => {
  const { sent } = open(ready(), { known: desk({ canStart: false }) });
  await task("Get the forwarding address");
  expect(
    button("Show the forwarding address").getAttribute("aria-disabled"),
  ).toBe("true");
  press("Show the forwarding address");

  expect(sent).toStrictEqual([]);
  expect(
    screen.getByText("Setting up an email address isn’t available here yet."),
  ).toBeTruthy();
});
