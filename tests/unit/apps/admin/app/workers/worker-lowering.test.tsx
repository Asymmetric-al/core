// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ASSIGNMENT,
  PARTY,
  RISK,
  TENANT,
  openDialog,
  press,
  reviewOf,
  riskOf,
  server,
  show,
  type,
  workerOf,
} from "./country-risk-harness";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import type { Worker } from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import { WorkerRecord } from "../../../../../../apps/admin/features/mission-control/workers/worker-record";

const LIFT = "Lift restriction for Worker Kestrel";
const AGREED = "Date the worker agreed";
const EVIDENCE = "Where the agreement is recorded";

let api: ReturnType<typeof server>;

beforeEach(() => {
  api = server();
});

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

type Lowered = { party_id: string; security_level: Worker["securityLevel"] };

const lowered = (overrides: Partial<Lowered> = {}) => ({
  tenant_id: TENANT,
  party_id: PARTY,
  security_level: "sensitive",
  security_level_source: "manual",
  do_not_publish: false,
  consent_id: "00000000-0000-4000-8000-00000000f0f1",
  ...overrides,
});

function choose(dialog: HTMLElement, name: string) {
  fireEvent.click(within(dialog).getByRole("radio", { name }));
}

describe("AL-2687: lowering a worker's protection", () => {
  it("asks for the worker's agreement and sends nothing without its date and record", async () => {
    show(<WorkerRecord />);
    const dialog = await openDialog(LIFT);
    expect(within(dialog).queryByLabelText(AGREED)).toBeNull();
    choose(dialog, "Sensitive");
    type(dialog, "Reason", "Moved home");
    press(dialog, "Lift restriction");

    const agreed = await within(dialog).findByLabelText(AGREED);
    await waitFor(() =>
      expect(agreed.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(document.activeElement).toBe(agreed);
    expect(
      within(dialog).getByText("Say where the worker’s agreement is recorded."),
    ).toBeTruthy();
    expect(dialog.textContent).toContain("not proof from the worker");
    expect(api.sent).toEqual([]);
  });

  it("refuses a date still to come before anything is sent", async () => {
    show(<WorkerRecord />);
    const dialog = await openDialog(LIFT);
    choose(dialog, "Sensitive");
    type(dialog, AGREED, "2999-01-01");
    type(dialog, EVIDENCE, "Signed form");
    type(dialog, "Reason", "Moved home");
    press(dialog, "Lift restriction");
    await expect(
      within(dialog).findByText("This date is still to come."),
    ).resolves.toBeTruthy();
    expect(api.sent).toEqual([]);
  });

  it("sends the level that was read, the agreement and the reason to the guarded handler only", async () => {
    api.answer = () => ({ status: 200, body: lowered() });
    show(<WorkerRecord />);
    const dialog = await openDialog(LIFT);
    choose(dialog, "Sensitive");
    type(dialog, AGREED, "2026-12-20");
    type(dialog, EVIDENCE, "Signed form");
    type(dialog, "Reason", "Moved home");
    press(dialog, "Lift restriction");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.sent).toEqual([
      {
        method: "POST",
        path: `${RISK}/workers/${PARTY}/lower`,
        body: {
          expectedLevel: "restricted",
          level: "sensitive",
          clearDoNotPublish: false,
          consentedOn: "2026-12-20",
          consentEvidence: "Signed form",
          reason: "Moved home",
        },
      },
    ]);
  });

  it.each([
    [403, "SECURITY_CLEARANCE_REQUIRED", "This needs Security Clearance."],
    [403, "FRESH_PROOF_REQUIRED", "Confirm your identity to continue."],
    [409, "WORKER_LEVEL_CHANGED", "Somebody changed this worker’s level."],
  ])(
    "keeps the dialog and shows a %i %s refusal in the server's words",
    async (status, code, error) => {
      api.answer = () => ({ status, body: { code, error } });
      show(<WorkerRecord />);
      const dialog = await openDialog(LIFT);
      choose(dialog, "Standard");
      type(dialog, AGREED, "2026-12-20");
      type(dialog, EVIDENCE, "Signed form");
      type(dialog, "Reason", "Moved home");
      press(dialog, "Lift restriction");
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        error,
      );
    },
  );

  it.each([
    ["another worker", { party_id: TENANT }],
    ["another level", { security_level: "restricted" as const }],
  ])("an answer about %s is not taken as success", async (_label, wrong) => {
    api.answer = () => ({ status: 200, body: lowered(wrong) });
    show(<WorkerRecord />);
    const dialog = await openDialog(LIFT);
    choose(dialog, "Sensitive");
    type(dialog, AGREED, "2026-12-20");
    type(dialog, EVIDENCE, "Signed form");
    type(dialog, "Reason", "Moved home");
    press(dialog, "Lift restriction");
    await expect(
      within(dialog).findByText("Change may have been saved"),
    ).resolves.toBeTruthy();
  });

  it.each([
    [
      "without Security Clearance",
      { status: 403, body: { error: "This needs Security Clearance." } },
    ],
    [
      "past the 200 reviews that the policy page lists",
      {
        status: 200,
        body: riskOf({
          reviews: {
            count: 201,
            open: Array.from({ length: 200 }, (_, index) =>
              reviewOf({
                id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
                party_id: TENANT,
                kind: "alias_required",
              }),
            ),
          },
        }),
      },
    ],
  ])(
    "asks for the agreement to end a country hold %s",
    async (_label, risk) => {
      api.worker = workerOf({ doNotPublish: true, countryHold: true });
      api.risk = risk;
      show(<WorkerRecord />);
      const dialog = await openDialog(LIFT);
      fireEvent.click(
        within(dialog).getByRole("checkbox", { name: "Clear do not publish" }),
      );
      expect(within(dialog).getByLabelText(AGREED)).toBeTruthy();
      expect(within(dialog).getByLabelText(EVIDENCE)).toBeTruthy();
      type(dialog, "Reason", "Worker asked");
      press(dialog, "Lift restriction");
      await within(dialog).findByText("Say when the worker agreed.");
      expect(api.sent).toEqual([]);
      expect(api.riskReads).toBe(0);
    },
  );

  it("shows the agreement fields when a hold began after the worker was read", async () => {
    api.worker = workerOf({ doNotPublish: true, countryHold: false });
    api.answer = () => {
      api.worker = workerOf({ doNotPublish: true, countryHold: true });

      return {
        status: 409,
        body: {
          code: "WORKER_CONSENT_REQUIRED",
          error: "Record the worker's agreement first.",
        },
      };
    };

    show(<WorkerRecord />);
    const dialog = await openDialog(LIFT);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Clear do not publish" }),
    );
    type(dialog, "Reason", "Worker asked");
    press(dialog, "Lift restriction");
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Record the worker's agreement first.",
    );
    await within(dialog).findByLabelText(AGREED);
  });

  it("ends an ordinary do not publish on the lift route, with no agreement and no level", async () => {
    api.worker = workerOf({ doNotPublish: true, countryHold: false });
    api.answer = () => ({
      status: 200,
      body: { worker: workerOf({ doNotPublish: false }) },
    });
    show(<WorkerRecord />);
    const dialog = await openDialog(LIFT);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Clear do not publish" }),
    );
    expect(within(dialog).queryByLabelText(AGREED)).toBeNull();
    type(dialog, "Reason", "Worker asked");
    press(dialog, "Lift restriction");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.sent).toEqual([
      {
        method: "POST",
        path: `/api/admin/workers/${ASSIGNMENT}/lift`,
        body: { clearDoNotPublish: true, reason: "Worker asked" },
      },
    ]);
  });

  it("ends a country hold only with the agreement, at the same level", async () => {
    api.worker = workerOf({
      securityLevel: "sensitive",
      securityLevelSource: "country_default",
      doNotPublish: true,
      countryHold: true,
    });
    api.answer = () => ({ status: 200, body: lowered() });
    show(<WorkerRecord />);
    const dialog = await openDialog(LIFT);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Clear do not publish" }),
    );
    await within(dialog).findByLabelText(AGREED);
    type(dialog, AGREED, "2026-12-20");
    type(dialog, EVIDENCE, "Signed form");
    type(dialog, "Reason", "Worker asked");
    press(dialog, "Lift restriction");
    await waitFor(() => expect(api.sent).toHaveLength(1));
    expect(api.sent[0]).toMatchObject({
      path: `${RISK}/workers/${PARTY}/lower`,
      body: {
        expectedLevel: "sensitive",
        level: "sensitive",
        clearDoNotPublish: true,
      },
    });
  });
});
