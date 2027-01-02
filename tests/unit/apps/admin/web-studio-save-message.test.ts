import { describe, expect, it, test } from "vitest";

import {
  describeSaveProblem,
  saveAdvice,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-message";

import type { SaveProblem } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-message";

const both = [false, true];

const gates = [
  ["no_session", /sign in again/i],
  ["no_selection", /choose the original organization and website/i],
  ["scope_mismatch", /original organization/i],
  ["site_mismatch", /original website/i],
] as const;

const forms = [
  { action: "save", created: false },
  { action: "save", created: true },
  { action: "try", created: false },
  { action: "try", created: true },
  { action: "restore", created: false },
] as const;

const scenarios = forms.flatMap(({ action, created }) =>
  gates.flatMap(([reason, prerequisite]) =>
    both.flatMap((unconfirmed) =>
      both.flatMap((held) =>
        both.flatMap((notice) =>
          (action === "restore" ? [false] : both).map((atRisk) => ({
            facts: {
              action,
              created,
              reason,
              unconfirmed,
              held,
              notice,
              atRisk,
            },
            prerequisite,
          })),
        ),
      ),
    ),
  ),
);

describe("what to do after a refused save or check", () => {
  it.each(scenarios)("$facts", ({ facts, prerequisite }) => {
    const advice = saveAdvice(facts);

    const { action, created, reason, unconfirmed, held, notice, atRisk } =
      facts;

    const copy = atRisk && !held && reason === "no_session";
    const reload = notice && action === "save" && atRisk;
    const restoring = action === "restore";
    const checkingCreate = action === "try" && !created && unconfirmed;

    expect(/couldn.t confirm/i.test(advice)).toBe(unconfirmed);
    expect(unconfirmed && /not saved|not created/i.test(advice)).toBe(false);
    expect(advice.includes("This was created.")).toBe(created);
    expect(advice.includes("Copy your text first")).toBe(copy);
    expect(
      copy &&
        advice.indexOf("Copy your text first") >
          advice.search(/sign in again/i),
    ).toBe(false);
    expect(advice.includes("Reloading will discard your changes.")).toBe(
      reload,
    );
    expect(advice.includes("Check the list")).toBe(copy && checkingCreate);
    expect(advice.includes("Restore as a new draft")).toBe(restoring);
    expect(action !== "save" && /save again/i.test(advice)).toBe(false);
    expect(action !== "try" && /try again/i.test(advice)).toBe(false);
    expect(
      !atRisk && /copy|your changes are still here|discard/i.test(advice),
    ).toBe(false);
    expect(advice).toMatch(
      action === "save" && !created && !atRisk && !unconfirmed && notice
        ? /reload|choose|sign in/i
        : prerequisite,
    );
  });
});

const failures: SaveProblem[] = [];

for (const action of ["autosave", "menu", "save"] as const) {
  for (const reason of [
    "server",
    "connection",
    "fields",
    "paused",
    "access",
    "locked",
    "missing",
    "refused",
    "too_large",
    "session",
  ] as const) {
    for (const unconfirmed of both) {
      if (
        (reason === "connection" && !unconfirmed) ||
        (unconfirmed && (reason === "locked" || reason === "too_large")) ||
        (action !== "autosave" && reason === "paused")
      ) {
        continue;
      }

      for (const atRisk of both) {
        failures.push({ action, reason, unconfirmed, atRisk });
      }
    }
  }
}

test.each(failures)(
  "keeps the badge, panel and speech consistent for %j",
  (facts) => {
    const { description, label, announcement } = describeSaveProblem(facts);
    expect(label).toBe(facts.unconfirmed ? "Save unconfirmed" : "Not saved");

    for (const words of [description, announcement]) {
      expect(/couldn.t confirm/i.test(words)).toBe(facts.unconfirmed);
      expect(facts.unconfirmed && /not saved/i.test(words)).toBe(false);
      expect(words.includes("Check your connection")).toBe(
        facts.reason === "connection",
      );
      expect(words.includes("server is busy")).toBe(facts.reason === "server");
      expect(words.includes("access")).toBe(facts.reason === "access");
      expect(!facts.atRisk && /copy|discard/i.test(words)).toBe(false);
      expect(facts.action !== "autosave" && words.includes("keep trying")).toBe(
        false,
      );
    }
  },
);

const checks = [
  ["connection", true],
  ["server", true],
  ["server", false],
  ["access", true],
  ["missing", true],
  ["refused", true],
] as const;

test.each(checks)(
  "only refers to the action that can check %s, unconfirmed %s",
  (reason, unconfirmed) => {
    const restore = saveAdvice({
      action: "restore",
      atRisk: false,
      unconfirmed,
      reason,
    });

    expect(restore).toContain("Restore as a new draft");
    expect(/couldn.t confirm the restore/i.test(restore)).toBe(unconfirmed);
    expect(restore).not.toMatch(/save again|try again|copy|discard/i);

    for (const created of both) {
      const problem = {
        action: "try",
        atRisk: true,
        created,
        reason,
        unconfirmed,
      } as const;

      const { description, label } = describeSaveProblem(problem);
      expect(label).toBe(unconfirmed ? "Save unconfirmed" : "Not saved");
      expect(description).toMatch(/try again/i);
      expect(description).not.toMatch(/save again|restore as/i);
      expect(description.includes("This was created.")).toBe(created);
      expect(description.includes("You won't get a second one.")).toBe(
        !created && unconfirmed,
      );
      expect(/couldn.t confirm/i.test(description)).toBe(unconfirmed);
      expect(unconfirmed && /not saved|not created/i.test(description)).toBe(
        false,
      );
      expect(description.includes("Check your connection")).toBe(
        reason === "connection",
      );
      expect(description.includes("server is busy")).toBe(reason === "server");
    }
  },
);

test.each([
  "access",
  "fields",
  "locked",
  "missing",
  "too_large",
  "refused",
] as const)(
  "a settled %s correction keeps creation and the ordinary Save action",
  (reason) => {
    const message = saveAdvice({
      action: "save",
      created: true,
      unconfirmed: false,
      atRisk: true,
      reason,
    });

    expect(message).toContain(
      "This was created. Your latest changes are not saved.",
    );
    expect(message).not.toMatch(
      /couldn.t confirm|try again|restore as|second one/i,
    );
  },
);
