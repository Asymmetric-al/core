import { describe, expect, it } from "vitest";

import {
  addressSteps,
  setupStatus,
  shownStep,
} from "../../../../../../../apps/admin/features/support-hub/lib/address-steps";
import {
  capturing,
  dedicated,
  DEDICATED,
  details,
  domain,
  live,
  proof,
  proved,
  setup,
} from "../address-fixture";
import type { OpenDetails } from "../address-fixture";

const states = (stored: OpenDetails | null) =>
  addressSteps(stored).map(({ key, state }) => `${key}: ${state}`);

const reasonOf = (stored: OpenDetails | null, key: string) =>
  addressSteps(stored).find((step) => step.key === key)?.reason;

describe("addressSteps", () => {
  it("opens only the address while nothing is saved", () => {
    expect(states(null)).toStrictEqual([
      "address: open",
      "connection: unavailable",
      "verify: unavailable",
      "review: unavailable",
    ]);
    expect(reasonOf(null, "connection")).toBe("Fill in the address first.");
  });

  it.each([
    ["the inbox", setup({ inboxId: null })],
    ["the address", setup({ publicAddress: null })],
    ["the way", setup({ path: null, publicAddress: null })],
    ["the mail service", setup({ mailService: null })],
  ])("keeps the address open while %s is missing", (_missing, saved) => {
    expect(states(details({ setup: saved, forwards: null }))).toStrictEqual([
      "address: open",
      "connection: unavailable",
      "verify: unavailable",
      "review: unavailable",
    ]);
  });

  it("needs no mail service for an address that nobody has to forward", () => {
    const saved = setup({ mailService: null });

    expect(states(details({ setup: saved, forwards: false })).at(0)).toBe(
      "address: complete",
    );
    expect(states(details({ setup: dedicated(), forwards: false })).at(0)).toBe(
      "address: complete",
    );
  });

  it("opens the connection once the address is saved", () => {
    expect(states(details())).toStrictEqual([
      "address: complete",
      "connection: open",
      "verify: unavailable",
      "review: unavailable",
    ]);
    expect(reasonOf(details(), "verify")).toBe("Finish the connection first.");
    expect(reasonOf(details(), "review")).toBe("Finish the connection first.");
  });

  it.each(["unavailable", "missing", "unproved", "paused"] as const)(
    "points at the connection while it is %s",
    (state) => {
      const connection = { state, reason: null, domains: [] };

      expect(states(details({ connection })).at(1)).toBe(
        "connection: attention",
      );
      expect(
        states(details({ connection, setup: capturing(), route: proof() })),
      ).toStrictEqual([
        "address: complete",
        "connection: attention",
        "verify: unavailable",
        "review: open",
      ]);
    },
  );

  it.each([
    ["ready", "connection: complete", "verify: open"],
    ["pending", "connection: open", "verify: unavailable"],
    ["unknown", "connection: open", "verify: unavailable"],
    ["failed", "connection: attention", "verify: unavailable"],
    ["not_moved", "connection: attention", "verify: unavailable"],
    ["unqualified", "connection: attention", "verify: unavailable"],
  ] as const)(
    "follows the domain that keeps the mail: %s",
    (state, connection, verify) => {
      const stored = details({
        setup: dedicated({ stage: "capturing", receivingAddress: DEDICATED }),
        forwards: false,
        mailbox: null,
        route: proof(),
        connection: {
          state: "ready",
          reason: null,
          domains: [
            domain(),
            domain({ name: "support.church.example", state }),
          ],
        },
      });

      expect(states(stored)).toStrictEqual([
        "address: complete",
        connection,
        verify,
        "review: open",
      ]);
    },
  );

  it("points at the connection when the domain that keeps the mail is gone", () => {
    const stored = details({
      setup: capturing(),
      route: proof(),
      connection: { state: "ready", reason: null, domains: [] },
    });

    expect(states(stored).at(1)).toBe("connection: attention");
  });

  it.each([
    ["missing", "verify: open", "To do"],
    ["checking", "verify: open", "Checking"],
    ["proved", "verify: complete", "Done"],
    ["expired", "verify: attention", "Needs attention"],
    ["refused", "verify: attention", "Needs attention"],
    ["unknown", "verify: attention", "Needs attention"],
    ["unavailable", "verify: attention", "Needs attention"],
  ] as const)("says what became of the test: %s", (state, step, words) => {
    const stored = details({ setup: capturing(), route: proof({ state }) });

    expect(states(stored).at(2)).toBe(step);
    expect(addressSteps(stored).at(2)?.stateText).toBe(words);
  });

  it("keeps a passed test open to look at while the connection has a problem", () => {
    const stored = details({
      setup: capturing(),
      route: proved(),
      connection: { state: "paused", reason: "paused", domains: [] },
    });

    expect(states(stored).at(2)).toBe("verify: complete");
  });
});

describe("shownStep", () => {
  const ready = addressSteps(details({ setup: capturing(), route: proof() }));

  it.each([
    [null, "verify"],
    ["address", "address"],
    ["review", "review"],
    ["elsewhere", "verify"],
  ])("shows for %s the step %s", (asked, shown) => {
    expect(shownStep(asked, ready)).toBe(shown);
  });

  it("doesn't show a step that isn't there yet", () => {
    expect(shownStep("review", addressSteps(details()))).toBe("connection");
    expect(shownStep("verify", addressSteps(null))).toBe("address");
  });

  it("ends at the review when everything else is done", () => {
    const tested = addressSteps(
      details({ setup: capturing(), route: proved() }),
    );

    expect(shownStep(null, tested)).toBe("review");
  });
});

describe("setupStatus", () => {
  it.each([
    [null, null, "Not saved"],
    [setup(), null, "Saved draft"],
    [capturing(), proof(), "Saved draft"],
    [capturing(), proof({ state: "checking" }), "Checking"],
    [capturing(), proved(), "Saved draft"],
    [live(), proof({ state: "checking" }), "Active"],
    [setup({ stage: "canceled" }), null, "Canceled"],
  ] as const)("names the setup %#", (stored, route, status) => {
    expect(setupStatus(stored, route)).toBe(status);
  });
});
