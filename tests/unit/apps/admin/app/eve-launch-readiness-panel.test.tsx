// @vitest-environment jsdom

/**
 * The launch readiness panel is the only human surface for the Eve release
 * gate, so these tests cover the two operator states that are easy to break:
 * the first-run state that has no imported manifest yet, and the post-launch
 * state where the release gate must be closable without declaring an emergency.
 *
 * The panel is wrapped in the repo's own `QueryProvider` so the provider and
 * the panel share one `@tanstack/react-query` module instance.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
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

import { EveLaunchReadinessPanel } from "../../../../../apps/admin/app/(app)/settings/eve/launch-readiness-panel";
import type { EveLaunchReadinessAnswer } from "../../../../../packages/api/src/eve/launch-readiness/answer";
import { createClearedEveKillSwitchState } from "../../../../../packages/api/src/eve/governance/types";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

const CLEARED_GOVERNANCE: NonNullable<EveLaunchReadinessAnswer["governance"]> =
  {
    emergencyOff: false,
    killSwitchState: createClearedEveKillSwitchState(),
    policyStatus: "ready",
    releaseEnabled: false,
    source: "persisted",
    stateVersion: 12,
    updatedAt: "2026-11-01T12:00:00.000Z",
  };

const DISABLE_RELEASE_LABEL = "Disable release (no emergency)";

const OPERATORS_URL = "/api/admin/eve/launch-readiness/operators";

const PLATFORM_OPERATORS = [
  {
    id: "43700000-0000-4000-8000-000000000002",
    displayName: "Ada Operator",
    email: "ada.operator@example.org",
  },
  {
    id: "43700000-0000-4000-8000-000000000003",
    displayName: null,
    email: "grace@example.org",
  },
];

function readinessBody(
  governance: typeof CLEARED_GOVERNANCE,
): EveLaunchReadinessAnswer {
  return {
    canActivate: false,
    canReview: false,
    governance,
    manifests: [],
    requestId: "43700000-0000-4000-8000-000000000099",
  };
}

type PeopleAnswer = { status: number; operators?: unknown[] | { id: string } };

function stubReadinessFetch(
  governance: typeof CLEARED_GOVERNANCE,
  answer?: PeopleAnswer,
  readiness = readinessBody(governance),
  older?: EveLaunchReadinessAnswer,
) {
  const people = answer ?? { status: 200, operators: PLATFORM_OPERATORS };

  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith(OPERATORS_URL)) {
      const ok = people.status >= 200 && people.status < 300;

      return {
        ok,
        status: people.status,
        json: async () =>
          ok
            ? { operators: people.operators ?? [] }
            : {
                error:
                  people.status === 403
                    ? "Forbidden: requires a platform operator whose session passed a second factor"
                    : "Internal error",
              },
      };
    }

    return {
      ok: true,
      status: 200,
      json: async () =>
        url === "/api/admin/eve/launch-readiness?manifestPage=1"
          ? older
          : readiness,
    };
  });

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

async function choosePlatformOperator(
  view: ReturnType<typeof renderPanel>,
  search: string,
  optionName: RegExp,
) {
  const picker = await view.findByRole("combobox", {
    name: "Platform operator",
  });

  await waitFor(() =>
    expect(picker.getAttribute("aria-disabled")).not.toBe("true"),
  );
  fireEvent.click(picker);

  const searchBox = await view.findByRole("combobox", {
    name: "Search platform operators by name or email",
  });

  fireEvent.change(searchBox, { target: { value: search } });
  fireEvent.click(await view.findByRole("option", { name: optionName }));
}

function renderPanel() {
  return render(<EveLaunchReadinessPanel />, { wrapper: QueryProvider });
}

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("Eve launch readiness panel (D-18: AL-2675 WP2c rest, pull request A: the picker asks the operator route, not role=super_admin, which listed nobody, and says platform operator)", () => {
  it("announces an in-flight control change and prevents duplicate submission", async () => {
    let finishMutation: () => void = () => {};

    const pendingMutation = new Promise<void>((resolve) => {
      finishMutation = resolve;
    });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        await pendingMutation;
      }

      return {
        ok: true,
        json: async () => ({
          canActivate: false,
          canReview: false,
          governance: CLEARED_GOVERNANCE,
          manifests: [],
          requestId: "43700000-0000-4000-8000-000000000099",
        }),
      };
    });

    vi.stubGlobal("fetch", fetchMock);
    const view = renderPanel();
    await view.findByText("Latest manifest");
    fireEvent.change(
      view.getByRole("textbox", { name: "Reason for this change" }),
      {
        target: { value: "Planned maintenance" },
      },
    );
    const action = view.getByRole("button", { name: "Emergency off" });
    fireEvent.click(action);
    await expect(view.findByRole("status")).resolves.toHaveProperty(
      "textContent",
      "Updating launch readiness…",
    );
    expect(view.getByRole("status").closest('[aria-busy="true"]')).toBeNull();
    expect(action.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(action);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    await act(async () => finishMutation());
    await waitFor(() => expect(view.queryByRole("status")).toBeNull());
  });

  it("keeps the control reason available before any manifest is imported", async () => {
    stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();

    // Loaded state, still with zero manifests.
    await view.findByText("Latest manifest");
    expect(
      view.queryByRole("heading", { name: "Two-person review" }),
    ).toBeNull();

    const reason = view.getByRole("textbox", {
      name: "Reason for this change",
    });

    const emergencyOff = view.getByRole("button", { name: "Emergency off" });
    assert.instanceOf(emergencyOff, HTMLButtonElement);
    expect(emergencyOff.disabled).toBe(true);

    fireEvent.change(reason, { target: { value: "Planned first-run stop" } });

    expect(emergencyOff.disabled).toBe(false);

    const grantReview = () => {
      const button = view.getByRole("button", {
        name: "Grant: Can review launch evidence",
      });

      assert.instanceOf(button, HTMLButtonElement);

      return button;
    };

    expect(grantReview().disabled).toBe(true);

    await choosePlatformOperator(view, "Ada", /Ada Operator/);

    expect(grantReview().disabled).toBe(false);
  });

  it("says launch permissions can only go to a platform operator who belongs to this organization", async () => {
    // grant_eve_launch_permission accepts only a platform operator with a
    // live row in the tenant, so the form says so before the server refuses.
    stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();

    await view.findByText("Latest manifest");

    const picker = await view.findByRole("combobox", {
      name: "Platform operator",
    });

    expect(picker.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      view.getByText(
        "Only platform operators who belong to this organization are listed.",
      ).id,
    ).toBe(picker.getAttribute("aria-describedby"));
    expect(
      view.getByText(/can only be given to another platform operator/),
    ).toBeTruthy();
    expect(view.queryByText(/platform owner/i)).toBeNull();
  });

  it("lists the organization's platform operators by name and email and grants with the same payload", async () => {
    const fetchMock = stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();

    await view.findByText("Latest manifest");
    // Only the operators the grant accepts here are eligible, never all users.
    expect(fetchMock.mock.calls.some(([url]) => url === OPERATORS_URL)).toBe(
      true,
    );
    expect(
      fetchMock.mock.calls.some(([url]) => url.startsWith("/api/admin/users")),
    ).toBe(false);

    fireEvent.change(
      view.getByRole("textbox", { name: "Reason for this change" }),
      { target: { value: "Second reviewer for launch" } },
    );
    // Searching by email finds a person who has no name on file.
    await choosePlatformOperator(view, "grace@", /grace@example\.org/);
    fireEvent.click(
      view.getByRole("button", { name: "Grant: Can switch Eve on" }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1),
    );

    const post = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );

    expect(post?.[0]).toBe("/api/admin/eve/launch-readiness");
    const body = post?.[1]?.body;
    expect(JSON.parse(z.string().parse(body))).toEqual({
      kind: "permission",
      enabled: true,
      permission: "release.activate",
      profileId: "43700000-0000-4000-8000-000000000003",
      reason: "Second reviewer for launch",
    });
  });

  it("names permissions in plain words, not code identifiers", async () => {
    stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();

    await view.findByText("Latest manifest");
    await view.findByRole("combobox", { name: "Platform operator" });

    expect(view.queryByText(/release\.(review|activate)/)).toBeNull();

    for (const name of [
      "Grant: Can review launch evidence",
      "Revoke: Can review launch evidence",
      "Grant: Can switch Eve on",
      "Revoke: Can switch Eve on",
    ]) {
      expect(view.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("says when no platform operator belongs to the organization, and offers no one", async () => {
    stubReadinessFetch(CLEARED_GOVERNANCE, { status: 200, operators: [] });
    const view = renderPanel();

    await view.findByText("Latest manifest");

    const picker = await view.findByRole("combobox", {
      name: "Platform operator",
    });

    await waitFor(() =>
      expect(
        view.getByText("No platform operators belong to this organization."),
      ).toBeTruthy(),
    );
    expect(
      picker.hasAttribute("disabled") ||
        picker.hasAttribute("data-disabled") ||
        picker.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    expect(view.queryAllByRole("option")).toHaveLength(0);
    expect(
      view.queryByRole("textbox", { name: "Platform operator's profile ID" }),
    ).toBeNull();
  });

  it("shows only the non-operator sentence when the route refuses (403): no picker, no profile ID field, no retry", async () => {
    stubReadinessFetch(CLEARED_GOVERNANCE, { status: 403 });
    const view = renderPanel();

    await view.findByText("Latest manifest");
    await expect(
      view.findByText("Only a platform operator can grant launch permissions."),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("combobox", { name: "Platform operator" }),
    ).toBeNull();
    expect(view.queryByRole("textbox", { name: /profile ID/i })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Load platform operators again" }),
    ).toBeNull();
    expect(
      view.queryByText(/No platform operators belong to this organization/),
    ).toBeNull();
    expect(view.queryByText(/could not load/i)).toBeNull();
  });

  it.each([
    [
      "an id that is not text",
      [{ id: 7, displayName: "X", email: "x@example.org" }],
    ],
    [
      "an entry with no email field",
      [{ id: "43700000-0000-4000-8000-000000000002", displayName: "Ada" }],
    ],
    ["a list that is not a list", { id: "x" }],
  ])(
    "F4 (review of #2855): shows the failed state, never a partial or empty list, for an answer with %s",
    async (_what, operators) => {
      stubReadinessFetch(CLEARED_GOVERNANCE, {
        status: 200,
        operators,
      });
      const view = renderPanel();

      await view.findByText("Latest manifest");
      await expect(
        view.findByText(/could not load the list of platform operators/i),
      ).resolves.toBeTruthy();
      expect(
        view.queryByText("No platform operators belong to this organization."),
      ).toBeNull();
      expect(
        view.queryByRole("combobox", { name: "Platform operator" }),
      ).toBeNull();
    },
  );

  it("falls back to a profile ID field when the people list cannot load", async () => {
    const fetchMock = stubReadinessFetch(CLEARED_GOVERNANCE, { status: 500 });
    const view = renderPanel();

    await view.findByText("Latest manifest");

    const idField = await view.findByRole("textbox", {
      name: "Platform operator's profile ID",
    });

    expect(
      view.getByText(/could not load the list of platform operators/i),
    ).toBeTruthy();

    fireEvent.change(
      view.getByRole("textbox", { name: "Reason for this change" }),
      { target: { value: "Recovering access" } },
    );
    fireEvent.change(idField, {
      target: { value: " 43700000-0000-4000-8000-000000000002 " },
    });
    fireEvent.click(
      view.getByRole("button", { name: "Revoke: Can review launch evidence" }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1),
    );

    const post = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );

    const body = post?.[1]?.body;
    expect(JSON.parse(z.string().parse(body))).toEqual({
      kind: "permission",
      enabled: false,
      permission: "release.review",
      profileId: "43700000-0000-4000-8000-000000000002",
      reason: "Recovering access",
    });
  });

  it("explains where to find a profile ID and retries the people list", async () => {
    const people: PeopleAnswer = { status: 500 };
    const fetchMock = stubReadinessFetch(CLEARED_GOVERNANCE, people);
    const view = renderPanel();

    await view.findByRole("textbox", {
      name: "Platform operator's profile ID",
    });
    // Plain guidance on where the ID lives, not just a bare UUID box.
    expect(view.getByText(/copy it from Authentication > Users/i)).toBeTruthy();

    const retry = view.getByRole("button", {
      name: "Load platform operators again",
    });

    people.status = 200;
    people.operators = PLATFORM_OPERATORS;
    await act(async () => {
      fireEvent.click(retry);
    });

    const picker = await view.findByRole("combobox", {
      name: "Platform operator",
    });

    expect(picker).toBeTruthy();
    expect(
      view.queryByRole("textbox", { name: "Platform operator's profile ID" }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) => url === OPERATORS_URL),
    ).toHaveLength(2);
  });

  it("draws unavailable release controls as outlines, not filled buttons", async () => {
    stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();

    await view.findByText("Latest manifest");

    // No manifest has been imported, so activation stays unavailable.
    const activate = view.getByRole("button", {
      name: "Activate this deployment",
    });

    const emergencyOff = view.getByRole("button", { name: "Emergency off" });
    expect(activate.getAttribute("data-variant")).toBe("outline");
    expect(emergencyOff.getAttribute("data-variant")).toBe("outline");

    fireEvent.change(
      view.getByRole("textbox", { name: "Reason for this change" }),
      { target: { value: "Planned first-run stop" } },
    );

    expect(emergencyOff.getAttribute("data-variant")).toBe("destructive");
    expect(activate.getAttribute("data-variant")).toBe("outline");
  });

  it("offers a non-emergency release disable while release is enabled", async () => {
    stubReadinessFetch({ ...CLEARED_GOVERNANCE, releaseEnabled: true });
    const view = renderPanel();

    await view.findByText("Latest manifest");

    expect(
      view.getByRole("button", { name: DISABLE_RELEASE_LABEL }),
    ).toBeTruthy();
  });

  it("hides the release disable control when release is already off", async () => {
    stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();

    await view.findByText("Latest manifest");

    expect(
      view.queryByRole("button", { name: DISABLE_RELEASE_LABEL }),
    ).toBeNull();
    expect(view.getByRole("button", { name: "Emergency off" })).toBeTruthy();
  });

  it("gives launch status pills tones that match what they mean", async () => {
    stubReadinessFetch({ ...CLEARED_GOVERNANCE, emergencyOff: false });
    const view = renderPanel();

    await view.findByText("Latest manifest");

    const tone = (label: string) =>
      view
        .getByText(label)
        .parentElement?.querySelector('[data-slot="badge"]')
        ?.getAttribute("data-variant");

    expect(view.queryByText("Release")).toBeNull();
    expect(view.queryByText("Emergency")).toBeNull();
    // No runtime target in the response, so setup is incomplete.
    expect(tone("Runtime target")).toBe("warning");
    expect(tone("Latest manifest")).toBe("outline");
  });
});

type Manifest = EveLaunchReadinessAnswer["manifests"][number];

const launchTarget = {
  deploymentId: "dpl_candidate",
  environment: "staging",
  evalConfigRevision: "e".repeat(64),
  governanceStateVersion: 12,
  migrationVersion: "20260718102000_eve_final_launch_verification",
  modelPolicyRevision: "d".repeat(64),
  policyVersion: 4,
  revision: "a".repeat(40),
} as const;

function manifest(id: string, status: Manifest["status"]): Manifest {
  const createdAt = "2026-11-01T12:00:00.000Z";

  return {
    id: `43700000-0000-4000-8000-00000000000${id}`,
    auditId: "audit",
    createdAt,
    createdByProfileId: "creator",
    tenantId: "organization",
    contentHash: id.repeat(64),
    document: {
      composition: [],
      expiresAt: "2026-11-02T12:00:00.000Z",
      generatedAt: createdAt,
      observations: [],
      reversal: [],
      runbooks: [],
      schemaVersion: "eve-launch-manifest-v1",
      slices: [],
      target: launchTarget,
    },
    evaluation: {
      blockers: [],
      evaluatedAt: createdAt,
      evidenceCount: 72,
      ready: status === "ready" || status === "evidence_passed",
    },
    reviews: [],
    status,
  };
}

async function chooseManifest(
  view: ReturnType<typeof renderPanel>,
  name: RegExp,
) {
  const picker = await view.findByRole("combobox", { name: "Launch manifest" });
  await waitFor(() => expect(picker.hasAttribute("data-disabled")).toBe(false));
  fireEvent.click(picker);
  const option = await view.findByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() => expect(document.activeElement).toBe(picker));
}

async function refreshManifests() {
  await act(async () => {
    await getQueryClient().refetchQueries();
  });
}

function renderLaunchManifests(manifests: Manifest[], older?: Manifest[]) {
  const readiness = {
    ...readinessBody(CLEARED_GOVERNANCE),
    canActivate: true,
    canReview: true,
    manifests,
    hasOlderManifests: Boolean(older),
    runtimeTarget: launchTarget,
  };

  const fetchMock = stubReadinessFetch(
    CLEARED_GOVERNANCE,
    undefined,
    readiness,
    older && { ...readiness, manifests: older, hasOlderManifests: false },
  );

  const view = renderPanel();
  const reason = view.getByRole("textbox", { name: "Reason for this change" });

  const activate = view.getByRole("button", {
    name: "Activate this deployment",
  });

  return {
    fetchMock,
    view,
    readiness,
    reason,
    activate,
    explain(value: string) {
      fireEvent.change(reason, { target: { value } });
    },
    async openConfirmation() {
      fireEvent.click(activate);

      return await view.findByRole("button", {
        name: "Activate and start trial run",
      });
    },
    async posted() {
      const calls = () =>
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");

      await waitFor(() => expect(calls()).toHaveLength(1));

      return z
        .record(z.string(), z.json())
        .parse(JSON.parse(z.string().parse(calls()[0]?.[1]?.body)));
    },
  };
}

describe("Launch manifest selection", () => {
  it("withholds the previous status after an unconfirmed review until the next successful read", async () => {
    const original = manifest("a", "ready");
    const panel = renderLaunchManifests([original]);
    const { view, fetchMock } = panel;
    const picker = { name: "Launch manifest" };

    await view.findByRole("combobox", picker);
    panel.explain("Reviewing the selected evidence");
    fetchMock
      .mockRejectedValueOnce(new Error("Review response lost"))
      .mockRejectedValueOnce(new Error("Reread failed"));
    fireEvent.click(view.getByRole("button", { name: "Approve as release" }));

    const retry = await view.findByRole("button", {
      name: "Reload launch readiness",
    });

    expect(view.queryByRole("combobox", picker)).toBeNull();
    expect(view.queryByText(`SHA-256: ${original.contentHash}`)).toBeNull();
    fireEvent.click(retry);
    await view.findByText(`SHA-256: ${original.contentHash}`);
  });

  it("can confirm a ready manifest beyond the newest page while keeping the latest status visible", async () => {
    const older = manifest("a", "ready");
    const panel = renderLaunchManifests([manifest("b", "not_ready")], [older]);
    const { view } = panel;

    fireEvent.click(
      await view.findByRole("button", { name: "Older manifests" }),
    );
    await chooseManifest(view, /Ready/);
    expect(
      view.getByText("Latest manifest").parentElement?.textContent,
    ).toContain("Not ready");
    panel.explain("Reviewed the older candidate");
    fireEvent.click(await panel.openConfirmation());
    await expect(panel.posted()).resolves.toMatchObject({
      kind: "activate",
      manifestId: older.id,
    });
  });

  it("drops the action if the chosen evidence expires or disappears, even with a ready replacement", async () => {
    const older = manifest("a", "ready");
    const newer = manifest("b", "ready");
    newer.document.target = { ...launchTarget, deploymentId: "dpl_other" };
    const panel = renderLaunchManifests([newer, older]);
    const { view, readiness } = panel;

    await view.findByText(`SHA-256: ${newer.contentHash}`);
    panel.explain("Other deployment");
    expect(panel.activate).toHaveProperty("disabled", true);
    await chooseManifest(view, /dpl_candidate/);
    expect(panel.reason).toHaveProperty("value", "");
    panel.explain("This deployment");

    const confirm = await panel.openConfirmation();
    expect(view.getByRole("alertdialog").textContent).toContain(
      older.contentHash,
    );

    readiness.manifests = [manifest("c", "ready"), manifest("a", "expired")];
    await refreshManifests();
    await waitFor(() => expect(confirm).toHaveProperty("disabled", true));
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await expect(
      view.findByRole("button", { name: "Approve as release" }),
    ).resolves.toHaveProperty("disabled", true);
    readiness.manifests = [manifest("c", "ready")];
    await refreshManifests();
    await view.findByText("Choose a manifest");
    expect(
      view.queryByRole("button", { name: "Approve as release" }),
    ).toBeNull();
    expect(panel.activate).toHaveProperty("disabled", true);
    expect(view.getByRole("button", { name: "Emergency off" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("keeps the confirmation bound to the evidence the operator saw before a refresh", async () => {
    const original = manifest("a", "ready");
    const panel = renderLaunchManifests([original]);
    const { view, readiness } = panel;

    await view.findByText(`SHA-256: ${original.contentHash}`);
    panel.explain("Reviewed this candidate");
    const confirm = await panel.openConfirmation();

    readiness.manifests.unshift(manifest("b", "ready"));
    readiness.hasOlderManifests = true;
    await refreshManifests();
    await view.findByText("Older manifests");
    fireEvent.click(confirm);
    await expect(panel.posted()).resolves.toEqual({
      kind: "activate",
      manifestId: original.id,
      expectedStateVersion: 12,
      justification: "Reviewed this candidate",
    });
  });

  it("keeps the evidence being inspected selected before a reason is entered", async () => {
    const original = manifest("a", "ready");
    const { view, readiness } = renderLaunchManifests([original]);

    fireEvent.click(
      await view.findByText("Show the full evidence and its fingerprint"),
    );
    readiness.manifests.unshift(manifest("b", "not_ready"));
    await refreshManifests();
    await waitFor(() =>
      expect(
        view.getByText("Latest manifest").parentElement?.textContent,
      ).toContain("Not ready"),
    );
    expect(
      view.getByText(`SHA-256: ${original.contentHash}`).closest("details"),
    ).toHaveProperty("open", true);
  });

  it("shows the older evidence and reviews its ID even after another import", async () => {
    const older = manifest("a", "evidence_passed");
    const panel = renderLaunchManifests([manifest("b", "not_ready"), older]);
    const { view, readiness } = panel;

    await chooseManifest(view, /Evidence passed/);
    expect(view.getByText(`SHA-256: ${older.contentHash}`)).toBeTruthy();
    panel.explain("Checked the candidate");
    readiness.manifests.unshift(manifest("c", "ready"));
    await refreshManifests();
    await waitFor(() =>
      expect(
        view.getByText("Latest manifest").parentElement?.textContent,
      ).toContain("Ready"),
    );
    fireEvent.click(view.getByRole("button", { name: "Approve as release" }));
    await expect(panel.posted()).resolves.toMatchObject({
      kind: "review",
      manifestId: older.id,
      reviewerRole: "release",
      decision: "approved",
    });
  });
});

describe("Eve launch evidence import form", () => {
  it("ties the reason hint to the reason field", async () => {
    stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();
    await view.findByText("Latest manifest");

    const reason = view.getByRole("textbox", {
      name: "Reason for this change",
    });

    expect(
      document.querySelector(
        `[id="${reason.getAttribute("aria-describedby")}"]`,
      )?.textContent,
    ).toContain("Every button below needs a reason");
  });

  it.each([
    ["", "Paste the signed-off launch evidence."],
    ["{not json", "The launch evidence must be valid JSON."],
  ])(
    "reports evidence %j on the field instead of importing it",
    async (value, message) => {
      const fetchMock = stubReadinessFetch(CLEARED_GOVERNANCE);
      const view = renderPanel();
      await view.findByText("Latest manifest");

      const evidence = view.getByRole("textbox", {
        name: "Signed-off launch evidence (JSON)",
      });

      fireEvent.change(evidence, { target: { value } });
      const submit = view.getByRole("button", { name: "Validate and import" });
      expect(submit.hasAttribute("disabled")).toBe(false);
      expect(submit.getAttribute("type")).toBe("submit");

      await act(async () => {
        fireEvent.click(submit);
      });

      expect(evidence.getAttribute("aria-invalid")).toBe("true");
      expect(
        document.querySelector(
          `[id="${evidence.getAttribute("aria-describedby")}"]`,
        )?.textContent,
      ).toBe(message);
      expect(document.activeElement).toBe(evidence);
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(0);

      fireEvent.change(evidence, { target: { value: "{}" } });
      expect(evidence.hasAttribute("aria-invalid")).toBe(false);
    },
  );

  it("imports valid evidence through the form", async () => {
    const fetchMock = stubReadinessFetch(CLEARED_GOVERNANCE);
    const view = renderPanel();
    await view.findByText("Latest manifest");

    const evidence = view.getByRole("textbox", {
      name: "Signed-off launch evidence (JSON)",
    });

    fireEvent.change(evidence, {
      target: { value: '{"schemaVersion":"eve-launch-manifest-v1"}' },
    });
    fireEvent.submit(evidence);
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "POST",
      );

      const body = post?.[1]?.body;
      expect(JSON.parse(z.string().parse(body))).toMatchObject({
        kind: "manifest",
        document: { schemaVersion: "eve-launch-manifest-v1" },
      });
    });
  });
});
