// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ASSIGNMENT,
  NOTICE,
  NOT_RECALLED,
  REVIEW,
  RISK,
  openDialog,
  pick,
  press,
  reviewOf,
  riskOf,
  server,
  show,
  type,
} from "./country-risk-harness";
import type { PolicySaved } from "../../../../../../apps/admin/features/mission-control/workers/country-risk-api";
import { CountryRiskPage } from "../../../../../../apps/admin/features/mission-control/workers/country-risk";

let api: ReturnType<typeof server>;

beforeEach(() => {
  api = server();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const saved = (overrides: Partial<PolicySaved> = {}) => ({
  version: 4,
  workers_raised: 0,
  workers_held: 0,
  reviews: 0,
  replayed: false,
  notice: null,
  ...overrides,
});

const sentBody = (index: number) =>
  z
    .looseObject({ requestId: z.guid(), expectedVersion: z.number() })
    .parse(api.sent[index]?.body);

async function fillLevels() {
  const dialog = await openDialog("Set country levels");
  await pick(dialog, "Country", "Sweden");
  await pick(dialog, "Level", "Sensitive");
  type(dialog, "Source", "Field council");
  type(dialog, "Reason", "Yearly review");

  return dialog;
}

describe("AL-2687: the country-risk policy page", () => {
  it("shows the organization's own levels, whom the policy misses, and offers no list of its own", async () => {
    show(<CountryRiskPage />);
    const row = (await screen.findByText("Norway")).closest("tr");
    expect(row?.textContent).toContain("Restricted");
    expect(row?.textContent).toContain("Board decision");
    expect(screen.getByText(/2 workers have no recorded country/)).toBeTruthy();
    expect(
      screen.getByText(/1 worker is in a country that is not listed/),
    ).toBeTruthy();
    expect(screen.getByText("Core offers no country list.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Adopt/ })).toBeNull();
  });

  it("an empty policy recommends nothing", async () => {
    api.risk.body = riskOf({ version: 0, countries: [] });
    show(<CountryRiskPage />);
    await expect(
      screen.findByText("No country has a level."),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("without clearance says so, shows no policy and offers no retry", async () => {
    api.risk = {
      status: 403,
      body: {
        error: "This needs Security Clearance.",
        code: "SECURITY_CLEARANCE_REQUIRED",
      },
    };
    show(<CountryRiskPage />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Security Clearance",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Set country levels" }),
    ).toBeNull();
  });

  it("a failed read is a failure, not an empty policy", async () => {
    api.risk = { status: 500, body: { error: "Down" } };
    show(<CountryRiskPage />);
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("No country has a level.")).toBeNull();
  });

  it("with clearance but no safety capability reads the policy and cannot change it", async () => {
    show(<CountryRiskPage />, []);
    await screen.findByText("Norway");
    expect(
      screen.queryByRole("button", { name: "Set country levels" }),
    ).toBeNull();
  });

  it.each(["Set country levels", "Change the level of Norway", "Adopt list-2"])(
    "%s says before saving that live pages come down and what cannot be recalled",
    async (name) => {
      api.risk.body = riskOf({
        seeds: [
          {
            seed_version: "list-2",
            source_ref: "Ratified list",
            effective_at: "2026-12-01T00:00:00+00:00",
            countries: 5,
          },
        ],
      });
      show(<CountryRiskPage />);
      const dialog = await openDialog(name);
      expect(dialog.textContent).toContain(
        "takes their live public pages down at once",
      );
      expect(dialog.textContent).toContain(NOT_RECALLED);
      expect(api.sent).toEqual([]);
    },
  );

  it("marks each missing entry and sends nothing", async () => {
    show(<CountryRiskPage />);
    const dialog = await openDialog("Set country levels");
    press(dialog, "Save levels");
    await within(dialog).findByText("Choose a country.");

    for (const words of [
      "Choose a level.",
      "Say where these levels come from.",
      "Give a reason.",
    ]) {
      expect(within(dialog).getByText(words)).toBeTruthy();
    }

    expect(api.sent).toEqual([]);
  });

  it("saves against the version that was read and reports what it did to workers", async () => {
    api.answer = () => ({
      status: 200,
      body: saved({
        workers_raised: 2,
        workers_held: 1,
        reviews: 1,
        notice: NOTICE,
      }),
    });
    show(<CountryRiskPage />);
    const dialog = await fillLevels();
    press(dialog, "Save levels");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.sent[0]).toMatchObject({
      method: "POST",
      path: RISK,
      body: {
        expectedVersion: 3,
        source: "Field council",
        reason: "Yearly review",
        countries: [{ countryCode: "SE", level: "sensitive" }],
      },
    });
    expect(screen.getByText("2 workers raised.")).toBeTruthy();
    expect(
      screen.getByText("1 worker hidden until they have a public alias."),
    ).toBeTruthy();
    expect(screen.getByText("1 worker to review.")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "past exports are not retracted",
    );
  });

  it("after a lost answer, sending the same levels again carries the same request", async () => {
    api.answer = () => Promise.reject(new TypeError("Failed to fetch"));
    show(<CountryRiskPage />);
    const dialog = await fillLevels();
    press(dialog, "Save levels");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "may have been saved",
    );
    api.risk.body = riskOf({ version: 4 });
    api.answer = () => ({ status: 200, body: saved({ replayed: true }) });
    press(dialog, "Save levels");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.sent[1]?.body).toEqual(api.sent[0]?.body);
    expect(sentBody(1).expectedVersion).toBe(3);
  });

  it("changed levels are a new request", async () => {
    api.answer = () => ({
      status: 409,
      body: {
        error: "Somebody changed the policy.",
        code: "COUNTRY_RISK_CHANGED",
      },
    });
    show(<CountryRiskPage />);
    const dialog = await fillLevels();
    press(dialog, "Save levels");
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Somebody changed the policy.",
    );
    type(dialog, "Reason", "Another reason");
    press(dialog, "Save levels");
    await waitFor(() => expect(api.sent).toHaveLength(2));
    expect(sentBody(1).requestId).not.toBe(sentBody(0).requestId);
  });

  it("clears only a level the organization set itself", async () => {
    api.answer = () => ({ status: 200, body: saved() });
    show(<CountryRiskPage />);
    const dialog = await openDialog("Change the level of Norway");
    await pick(dialog, "Level", "Remove your own level");
    type(dialog, "Source", "Field council");
    type(dialog, "Reason", "No longer needed");
    press(dialog, "Save levels");
    await waitFor(() => expect(api.sent).toHaveLength(1));
    expect(api.sent[0]?.body).toMatchObject({
      countries: [{ countryCode: "NO", level: null }],
    });
    await screen.findByText("No worker’s protection changed.");
  });

  it("adopts one exact version of an offered list after a reason", async () => {
    api.risk.body = riskOf({
      seeds: [
        {
          seed_version: "list-2",
          source_ref: "Ratified list",
          effective_at: "2026-12-01T00:00:00+00:00",
          countries: 5,
        },
      ],
    });
    api.answer = () => ({ status: 200, body: saved() });
    show(<CountryRiskPage />);
    const dialog = await openDialog("Adopt list-2");
    press(dialog, "Adopt list");
    await within(dialog).findByText("Give a reason.");
    expect(api.sent).toEqual([]);
    type(dialog, "Reason", "Board decision");
    press(dialog, "Adopt list");
    await waitFor(() => expect(api.sent).toHaveLength(1));
    expect(api.sent[0]).toMatchObject({
      path: `${RISK}/adopt`,
      body: {
        seedVersion: "list-2",
        expectedVersion: 3,
        reason: "Board decision",
      },
    });
  });
});

describe("AL-2687: country-risk reviews", () => {
  it("links to the worker, lowers nobody and closes with a note", async () => {
    api.risk.body = riskOf({ reviews: { count: 1, open: [reviewOf()] } });
    api.answer = () => {
      api.risk.body = riskOf();

      return { status: 200, body: { changed: true } };
    };

    show(<CountryRiskPage />);
    const link = await screen.findByRole("link", { name: "Worker Kestrel" });
    expect(link.getAttribute("href")).toBe(`/workers/${ASSIGNMENT}`);
    expect(screen.queryByRole("button", { name: /lower/i })).toBeNull();
    const dialog = await openDialog("Keep the level of Worker Kestrel");
    press(dialog, "Keep level");
    await within(dialog).findByText("Write why this level stays.");
    expect(api.sent).toEqual([]);
    type(dialog, "Note", "Still at risk");
    press(dialog, "Keep level");
    await screen.findByText("No worker is waiting for review.");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByText("Review closed. The level stays as it was."),
      ),
    );
    expect(api.sent).toEqual([
      {
        method: "POST",
        path: `${RISK}/reviews/${REVIEW}/keep`,
        body: { note: "Still at risk" },
      },
    ]);
  });

  it("a missing alias cannot be kept", async () => {
    api.risk.body = riskOf({
      reviews: {
        count: 1,
        open: [reviewOf({ kind: "alias_required", do_not_publish: true })],
      },
    });
    show(<CountryRiskPage />);
    await screen.findByText(/needs a public alias/);
    expect(screen.queryByRole("button", { name: /Keep the level/ })).toBeNull();
  });

  it("says when more reviews wait than are shown", async () => {
    api.risk.body = riskOf({ reviews: { count: 240, open: [reviewOf()] } });
    show(<CountryRiskPage />);
    const region = await screen.findByRole("region", { name: "Reviews" });
    expect(
      within(region).getByText("The oldest 1 of 240 are shown."),
    ).toBeTruthy();
  });
});
