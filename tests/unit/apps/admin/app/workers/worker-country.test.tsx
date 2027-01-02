// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NOTICE,
  NOT_RECALLED,
  PARTY,
  RISK,
  TENANT,
  ASSIGNMENT,
  openDialog,
  pick,
  press,
  server,
  show,
  type,
  workerOf,
} from "./country-risk-harness";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import type { WorkerCountrySaved } from "../../../../../../apps/admin/features/mission-control/workers/country-risk-api";
import { WorkerRecord } from "../../../../../../apps/admin/features/mission-control/workers/worker-record";
import { WorkersDirectory } from "../../../../../../apps/admin/features/mission-control/workers/workers-directory";

const RECORD = "Record country for Worker Kestrel";
const OPEN = "Show recorded country for Worker Kestrel";

let api: ReturnType<typeof server>;

beforeEach(() => {
  api = server();
});

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

const answer = (overrides: Partial<WorkerCountrySaved> = {}) => ({
  party_id: PARTY,
  security_level: "restricted",
  security_level_source: "country_default",
  do_not_publish: false,
  raised: false,
  needs_alias: false,
  notice: null,
  ...overrides,
});

async function record() {
  const dialog = await openDialog(RECORD);
  await pick(dialog, "Country", "Norway");
  type(dialog, "Reason", "Posting confirmed");
  press(dialog, "Record country");

  return dialog;
}

describe("AL-2687: the country a worker is assessed by", () => {
  it.each([
    [RECORD, "take their live public pages down"],
    ["Restrict Worker Kestrel", "Live pages that name this worker"],
  ])(
    "%s says before saving that live pages come down and what cannot be recalled",
    async (name, pages) => {
      show(<WorkerRecord />);
      const dialog = await openDialog(name);
      expect(dialog.textContent).toContain(pages);
      expect(dialog.textContent).toContain(NOT_RECALLED);
      expect(api.sent).toEqual([]);
    },
  );

  it("needs a country and a reason before it sends", async () => {
    show(<WorkerRecord />);
    const dialog = await openDialog(RECORD);
    press(dialog, "Record country");
    await expect(
      within(dialog).findByText("Choose a country."),
    ).resolves.toBeTruthy();
    expect(within(dialog).getByText("Give a reason.")).toBeTruthy();
    expect(api.sent).toEqual([]);
  });

  it("says that the worker was raised and what is not taken back, and does not repeat the country", async () => {
    api.answer = () => ({
      status: 200,
      body: answer({ raised: true, notice: NOTICE }),
    });
    show(<WorkerRecord />);
    const dialog = await record();
    await expect(
      within(dialog).findByText("The policy raised this worker to Restricted."),
    ).resolves.toBeTruthy();
    expect(dialog.textContent).toContain("past exports are not retracted");
    expect(dialog.textContent).not.toContain("**");
    expect(dialog.textContent).not.toContain("Norway");
    expect(api.sent).toEqual([
      {
        method: "PUT",
        path: `${RISK}/workers/${PARTY}/country`,
        body: { countryCode: "NO", reason: "Posting confirmed" },
      },
    ]);
  });

  it("says when the worker is hidden until they have a public alias", async () => {
    api.answer = () => ({
      status: 200,
      body: answer({
        security_level: "sensitive",
        do_not_publish: true,
        needs_alias: true,
        notice: NOTICE,
      }),
    });
    show(<WorkerRecord />);
    const dialog = await record();
    await expect(
      within(dialog).findByText(/needs a public alias/),
    ).resolves.toBeTruthy();
  });

  it("a lost answer claims neither success nor failure", async () => {
    api.answer = () => Promise.reject(new TypeError("Failed to fetch"));
    show(<WorkerRecord />);
    const dialog = await record();
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "The country may have been saved.",
    );
    expect(within(dialog).queryByText("Country recorded")).toBeNull();
  });

  it("opens the country only with a reason, keeps it out of the cache and drops it on close", async () => {
    api.answer = () => ({
      status: 200,
      body: { party_id: PARTY, country_code: "NO" },
    });
    const { client } = show(<WorkerRecord />, []);
    const dialog = await openDialog(OPEN);
    press(dialog, "Show country");
    await within(dialog).findByText("Give a reason.");
    expect(api.sent).toEqual([]);
    type(dialog, "Reason", "Visa check");
    press(dialog, "Show country");
    const shown = await within(dialog).findByText("Norway");
    expect(shown.closest("[data-sentry-block]")).not.toBeNull();
    expect(api.sent[0]?.path).toBe(`${RISK}/workers/${PARTY}/country/reveal`);
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain('"NO"');
    press(dialog, "Hide");
    await waitFor(() => expect(screen.queryByText("Norway")).toBeNull());
  });

  it.each([
    [404, { error: "Not found" }, "No country is recorded for this worker."],
    [
      403,
      {
        error: "This needs Security Clearance.",
        code: "SECURITY_CLEARANCE_REQUIRED",
      },
      "This needs Security Clearance.",
    ],
  ])("a %i on opening the country says why", async (status, body, words) => {
    api.answer = () => ({ status, body });
    show(<WorkerRecord />);
    const dialog = await openDialog(OPEN);
    type(dialog, "Reason", "Visa check");
    press(dialog, "Show country");
    expect((await within(dialog).findByRole("alert")).textContent).toBe(words);
  });

  it("staff without the safety capability cannot record a country", async () => {
    show(<WorkerRecord />, []);
    await screen.findByRole("button", { name: OPEN });
    expect(screen.queryByRole("button", { name: RECORD })).toBeNull();
  });
});

describe("AL-2687: a new worker with a country", () => {
  async function add() {
    api.worker = workerOf();
    show(<WorkersDirectory />);
    const dialog = await openDialog("Add worker");
    await within(dialog).findByText("Entity One");
    type(dialog, "Display name", "Worker Heron");
    type(dialog, "Legal name", "Legal Heron");
    type(dialog, "Reason", "New field worker");
    await pick(dialog, "Country for the risk policy (optional)", "Norway");
    press(dialog, "Add worker");

    return dialog;
  }

  it("is created under the policy from the first moment", async () => {
    api.answer = () => ({
      status: 201,
      body: {
        tenant_id: TENANT,
        party_id: PARTY,
        assignment_id: ASSIGNMENT,
        security_level: "sensitive",
        security_level_source: "country_default",
      },
    });
    await add();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.sent).toEqual([
      {
        method: "POST",
        path: `${RISK}/workers`,
        body: {
          displayName: "Worker Heron",
          legalName: "Legal Heron",
          countryCode: "NO",
          realCountry: null,
          preciseLocation: null,
          level: null,
          alias: null,
          aliasIsPseudonym: false,
          legalEntityId: null,
          reason: "New field worker",
        },
      },
    ]);
  });

  it("shows on the alias field that the country's level needs an alias", async () => {
    const error =
      "Give this worker a public alias that differs from their legal name.";

    api.answer = () => ({
      status: 422,
      body: { error, code: "ALIAS_REQUIRED" },
    });
    const dialog = await add();
    await within(dialog).findByText(error);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByLabelText("Public alias"),
      ),
    );
  });
});
