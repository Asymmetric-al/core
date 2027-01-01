import { describe, expect, it } from "vitest";

import {
  forwardingSteps,
  setupInstructions,
} from "../../../../../../../apps/admin/features/support-hub/lib/address-instructions";
import {
  capturing,
  dedicated,
  DEDICATED,
  details,
  domain,
  FORWARDING,
  PUBLIC,
} from "../address-fixture";

const LINK = "https://asym.example/o/support/settings/inbox/address/a001";

const written = (change: Parameters<typeof details>[0]) =>
  setupInstructions(details({ obstacle: null, ...change }), LINK);

describe("the steps in the mail service", () => {
  it.each(["google", "microsoft", "other"] as const)(
    "never advise %s users to switch a protection off for everybody",
    (service) => {
      const { notes, steps } = forwardingSteps(service, PUBLIC);
      const all = [...steps, ...notes].join("\n");

      expect(steps.length).toBeGreaterThan(1);
      expect(all).not.toMatch(
        /disable|turn off (?:the )?(?:spam|protection)/iu,
      );
      expect(all).toContain(PUBLIC);
    },
  );
});

describe("the instructions to send", () => {
  it("number the steps and carry the exact address, the way back and nothing secret", () => {
    const text = written({ setup: capturing() });
    const lines = text.split("\n");

    expect(lines[0]).toBe(`Email setup for ${PUBLIC}`);
    expect(text).toContain(`Forward new mail for ${PUBLIC} to ${FORWARDING}.`);
    expect(lines.find((line) => /^\d+\. /u.test(line))).toMatch(/^1\. /u);
    expect(text).toContain(LINK);
    expect(text).toContain(
      "Only administrators of your organization can open it. This text holds no password and gives nobody new rights.",
    );
  });

  it("name the target in the step itself, because nothing stands above it", () => {
    const text = written({ setup: capturing({ mailService: "other" }) });

    expect(text).toContain(`Forward every new message to ${FORWARDING}.`);
    expect(text).not.toContain("the address above");
  });

  it("say where the code from Google shows, not what it is", () => {
    const text = written({ setup: capturing() });

    expect(text).toContain(
      "Administrators of your organization see it on the setup page in Asym.",
    );
    expect(text).toContain("Enter it in the Gmail settings and choose Verify");
  });

  it("list the DNS records exactly as Resend named them", () => {
    const text = written({
      setup: dedicated({
        stage: "capturing",
        receivingAddress: DEDICATED,
      }),
      forwards: false,
      mailbox: null,
      connection: {
        state: "ready",
        reason: null,
        domains: [domain({ name: "support.church.example", state: "pending" })],
      },
      records: [
        {
          type: "MX",
          name: "support",
          value: "inbound-smtp.eu-west-1.amazonaws.com",
          priority: 10,
          status: "pending",
          checkedAt: null,
        },
        {
          type: "TXT",
          name: "resend._domainkey.support",
          value: "p=MIGfMA0GCSqGSIb3DQEB",
          priority: null,
          status: "pending",
          checkedAt: null,
        },
      ],
    });

    expect(text).toContain(
      "Type: MX\nName: support\nValue: inbound-smtp.eu-west-1.amazonaws.com\nPriority: 10",
    );
    expect(text).toContain(
      "Type: TXT\nName: resend._domainkey.support\nValue: p=MIGfMA0GCSqGSIb3DQEB\n\n",
    );
    expect(text).toContain("Leave all other records as they are");
  });

  it("say what is missing while nothing is reserved", () => {
    expect(written({ obstacle: { outcome: "domain_not_ready" } })).toContain(
      "Forwarded mail needs its own domain",
    );
    expect(written({ obstacle: null })).toContain("The next step is in Asym.");
  });

  it("have no steps when nothing has to change outside", () => {
    const text = written({
      setup: capturing({ mailService: null, receivingAddress: PUBLIC }),
      forwards: false,
    });

    expect(text).toContain("Nothing has to change in the mail service.");
    expect(text).not.toMatch(/^1\. /mu);
  });
});
