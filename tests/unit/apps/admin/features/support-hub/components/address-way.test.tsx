// @vitest-environment jsdom

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEDICATED,
  domain,
  FORWARDING,
  live,
  PUBLIC,
} from "../address-fixture";
import type { OpenDetails, OpenReview } from "../address-fixture";
import { answers } from "../address-page";
import { inUse, openSettings, panel, press } from "../settings-page";
import { CONFIRMATION, DETAILS } from "../setup-page";

const WAY = "How new mail gets here";
const FORWARDING_STEPS = "How the forwarding is set up";
const RECORDS = "DNS records of support.church.example";
const CHECK = "/api/email/receiving/domains/check";
const CHECKED_LATER = "2026-12-30T05:10:00.000Z";

afterEach(cleanup);

const way = async () => within(await panel(WAY));

const receivedBy = (
  change: Parameters<typeof domain>[0],
): OpenDetails["connection"] => ({
  state: "ready",
  reason: null,
  domains: [domain(change)],
});

const RECORD: OpenDetails["records"][number] = {
  type: "MX",
  name: "support",
  value: "inbound-smtp.eu-west-1.amazonaws.com",
  priority: 10,
  status: "verified",
  checkedAt: "2026-12-29T08:55:00.000Z",
};

const ownAddress = (records: OpenDetails["records"]) => {
  const setup = live({
    path: "new",
    publicAddress: DEDICATED,
    mailService: null,
    receivingAddress: DEDICATED,
  });

  return [
    { setup },
    {
      stored: inUse({
        setup,
        forwards: false,
        mailbox: null,
        records,
        connection: receivedBy({ name: "support.church.example" }),
      }),
    },
  ] as const;
};

describe("an address whose mail is forwarded", () => {
  it("shows where its mail goes, and that the forwarding has to stay on", async () => {
    openSettings();
    const card = await way();

    expect(
      card.getByText(
        `New mail to ${PUBLIC} is forwarded to Asym, to this address:`,
      ),
    ).toBeTruthy();
    expect(
      card.getByRole("group", { name: "Forwarding address" }).textContent,
    ).toContain(FORWARDING);
    expect(
      card.getByText(
        "Leave this forwarding on in your mail service. Without it, no new mail comes in.",
      ),
    ).toBeTruthy();
  });

  it("shows the steps on request, and asks for a code from Google only then", async () => {
    const { asked } = openSettings(
      {},
      {
        reads: {
          [CONFIRMATION]: answers({
            allowed: true,
            confirmation: {
              state: "code",
              code: "99427480",
              receivedAt: "2026-12-30T05:20:00.000Z",
            },
          }),
        },
      },
    );

    const card = await way();
    expect(card.queryByRole("list")).toBeNull();
    expect(asked).not.toContain(CONFIRMATION);

    press(FORWARDING_STEPS);
    const steps = await card.findByRole("list");
    const code = await card.findByRole("group", { name: "Code from Google" });

    expect(steps.textContent).toContain(`sign in as ${PUBLIC}`);
    expect(code.textContent).toContain("99427480");
    expect(card.getByText(/^Older mail isn’t copied/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: FORWARDING_STEPS })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("gives the steps of the mail service that forwards it", async () => {
    const setup = live({ mailService: "microsoft" });
    const { asked } = openSettings({ setup }, { stored: inUse({ setup }) });
    const card = await way();
    press(FORWARDING_STEPS);

    expect((await card.findByRole("list")).textContent).toContain(
      "Microsoft 365 admin center",
    );
    expect(asked).not.toContain(CONFIRMATION);
  });
});

describe("an address whose mail comes to Asym directly", () => {
  it("names the DNS records that bring its mail, and shows them on request", async () => {
    openSettings(...ownAddress([RECORD]));
    const card = await way();

    expect(
      card.getByText(
        `New mail to ${DEDICATED} comes to Asym directly, by the DNS records of support.church.example.`,
      ),
    ).toBeTruthy();
    expect(
      card.getByText(
        "Leave these records in place. Without them, no new mail comes in.",
      ),
    ).toBeTruthy();
    expect(
      card.queryByRole("group", { name: "Forwarding address" }),
    ).toBeNull();
    expect(card.queryByRole("button", { name: FORWARDING_STEPS })).toBeNull();
    expect(card.queryByRole("group", { name: "MX record" })).toBeNull();

    press(RECORDS);
    const record = await card.findByRole("group", { name: "MX record" });

    expect(record.textContent).toContain(
      "inbound-smtp.eu-west-1.amazonaws.com",
    );
    expect(within(record).getByText("Found")).toBeTruthy();
  });

  it("doesn’t show an empty list when Resend named no records", async () => {
    openSettings(...ownAddress([]));
    const card = await way();
    press(RECORDS);

    await expect(
      card.findByText(/^Resend has named no records yet/),
    ).resolves.toBeTruthy();
  });

  it("asks for no forwarding when the address already belongs to such a domain", async () => {
    const setup = live({ receivingAddress: PUBLIC });

    openSettings(
      { setup },
      {
        stored: inUse({
          setup,
          forwards: false,
          connection: receivedBy({ name: "church.example" }),
        }),
      },
    );

    const card = await way();

    expect(
      card.getByText(
        `New mail to ${PUBLIC} comes to Asym directly, by the DNS records of church.example.`,
      ),
    ).toBeTruthy();
    expect(
      card.queryByRole("group", { name: "Forwarding address" }),
    ).toBeNull();
    expect(card.queryByRole("button", { name: /^DNS records/ })).toBeNull();
  });
});

describe("the domain that receives the mail", () => {
  it.each([
    ["ready", "in.church.example: Ready to receive mail."],
    [
      "unknown",
      "in.church.example: It was ready at the last check. That was more than a day ago.",
    ],
  ] as const)(
    "says how it was at the last check (%s)",
    async (state, words) => {
      openSettings(
        {},
        { stored: inUse({ connection: receivedBy({ state }) }) },
      );
      const card = await way();

      expect(card.getByText(words)).toBeTruthy();
      expect(
        card
          .getByText(/^Last checked/)
          .querySelector("time")
          ?.getAttribute("dateTime"),
      ).toBe("2026-12-29T08:55:00.000Z");
    },
  );

  it("is checked again on request, without sending mail", async () => {
    const { reads, sent } = openSettings(
      {},
      {
        stored: inUse({ connection: receivedBy({ state: "unknown" }) }),
        writes: [
          answers({
            outcome: "checked",
            domain: {
              name: "in.church.example",
              state: "ready",
              checkedAt: CHECKED_LATER,
            },
          }),
        ],
      },
    );

    const card = await way();

    reads[DETAILS] = answers(
      inUse({
        connection: receivedBy({ state: "ready", checkedAt: CHECKED_LATER }),
      }),
    );

    press("Check in.church.example");
    await expect(
      card.findByText("Ready to receive mail."),
    ).resolves.toBeTruthy();

    expect(sent).toStrictEqual([
      { path: CHECK, body: { domain: "in.church.example" } },
    ]);
    expect(card.queryByText(/more than a day ago/)).toBeNull();
    await waitFor(() => {
      expect(
        card
          .getByText(/^Last checked/)
          .querySelector("time")
          ?.getAttribute("dateTime"),
      ).toBe(CHECKED_LATER);
    });
  });

  it("leaves out a time that nobody recorded", async () => {
    openSettings(
      {},
      { stored: inUse({ connection: receivedBy({ checkedAt: null }) }) },
    );
    const card = await way();

    expect(card.getByText(/Ready to receive mail/)).toBeTruthy();
    expect(card.queryByText(/^Last checked/)).toBeNull();
  });

  it.each([
    [
      "receiving is paused",
      { unmet: [{ outcome: "connection_not_ready", reason: "paused" }] },
      { connection: receivedBy({}) },
    ],
    [
      "the domain itself is the problem",
      { unmet: [{ outcome: "domain_not_ready", domain: "in.church.example" }] },
      { connection: receivedBy({ state: "failed" }) },
    ],
    [
      "Asym doesn’t know the domain",
      {},
      { connection: receivedBy({ name: "other.example" }) },
    ],
  ] satisfies [string, Partial<OpenReview>, Partial<OpenDetails>][])(
    "isn’t called ready here when %s",
    async (_what, found, change) => {
      openSettings(found, { stored: inUse(change) });
      const card = await way();

      expect(
        card.getByRole("group", { name: "Forwarding address" }),
      ).toBeTruthy();
      expect(card.queryByText(/Ready to receive mail/)).toBeNull();
      expect(card.queryByText(/^Last checked/)).toBeNull();
      expect(card.queryByRole("button", { name: /^Check/ })).toBeNull();
    },
  );

  it("is still shown when only the test has to be repeated", async () => {
    openSettings({
      unmet: [{ outcome: "route_unproved", state: "expired", reason: null }],
    });

    expect((await way()).getByText(/Ready to receive mail/)).toBeTruthy();
  });
});
