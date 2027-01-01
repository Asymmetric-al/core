// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { AutomationRuleList } from "../../../../../../../apps/admin/features/support-hub/components/settings/automations/AutomationRuleList";
import { BusinessHoursList } from "../../../../../../../apps/admin/features/support-hub/components/settings/business-hours/BusinessHoursList";
import { CannedResponseList } from "../../../../../../../apps/admin/features/support-hub/components/settings/canned-responses/CannedResponseList";
import { AgentsList } from "../../../../../../../apps/admin/features/support-hub/components/settings/collaborators/AgentsList";
import { TeamList } from "../../../../../../../apps/admin/features/support-hub/components/settings/collaborators/TeamList";
import { LabelsSettingsPanel } from "../../../../../../../apps/admin/features/support-hub/components/settings/labels/LabelsSettingsPanel";
import { InboxSettingsForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/inbox/InboxSettingsForm";
import { MacroList } from "../../../../../../../apps/admin/features/support-hub/components/settings/macros/MacroList";
import { SavedViewsList } from "../../../../../../../apps/admin/features/support-hub/components/settings/saved-views/SavedViewsList";
import { SettingsListState } from "../../../../../../../apps/admin/features/support-hub/components/settings/SettingsListState";
import { SettingsPanel } from "../../../../../../../apps/admin/features/support-hub/components/settings/SettingsPanel";
import { SignatureList } from "../../../../../../../apps/admin/features/support-hub/components/settings/signatures/SignatureList";
import { SlaPolicyList } from "../../../../../../../apps/admin/features/support-hub/components/settings/sla/SlaPolicyList";

import { useState } from "react";
import type * as React from "react";

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { supportQueries, pendingSupportResponse } from "../support-fixture";

interface ListCase {
  name: string;
  Component: () => React.ReactElement;
  resource: string;
  emptyAnswer: () => Response;
  noun: string;
  emptyTitle: RegExp;
  createButton: string | null;
}

const LISTS: ListCase[] = [
  {
    name: "collaborators",
    Component: AgentsList,
    resource: "agents",
    emptyAnswer: () => Response.json({ agents: [] }),
    noun: "collaborators",
    emptyTitle: /No collaborators yet/,
    createButton: null,
  },
  {
    name: "teams",
    Component: TeamList,
    resource: "teams",
    emptyAnswer: () => Response.json({ teams: [] }),
    noun: "teams",
    emptyTitle: /No teams yet/,
    createButton: "New team",
  },
  {
    name: "SLA policies",
    Component: SlaPolicyList,
    resource: "sla-policies",
    emptyAnswer: () => Response.json({ slaPolicies: [] }),
    noun: "SLA policies",
    emptyTitle: /No SLA policies yet/,
    createButton: "New policy",
  },
  {
    name: "inbox rules",
    Component: AutomationRuleList,
    resource: "automation-rules",
    emptyAnswer: () => Response.json({ automationRules: [] }),
    noun: "inbox rules",
    emptyTitle: /No inbox rules yet/,
    createButton: "New rule",
  },
  {
    name: "labels",
    Component: LabelsSettingsPanel,
    resource: "labels",
    emptyAnswer: () => Response.json({ labels: [] }),
    noun: "labels",
    emptyTitle: /No labels yet/,
    createButton: "New label",
  },
  {
    name: "macros",
    Component: MacroList,
    resource: "macros",
    emptyAnswer: () => Response.json({ macros: [] }),
    noun: "macros",
    emptyTitle: /No macros yet/,
    createButton: "New macro",
  },
  {
    name: "canned responses",
    Component: CannedResponseList,
    resource: "canned-responses",
    emptyAnswer: () => Response.json({ cannedResponses: [] }),
    noun: "canned responses",
    emptyTitle: /No canned responses yet/,
    createButton: "New response",
  },
  {
    name: "business hours",
    Component: BusinessHoursList,
    resource: "business-hours",
    emptyAnswer: () => Response.json({ businessHours: [] }),
    noun: "business hours",
    emptyTitle: /No business hours yet/,
    createButton: "New schedule",
  },
  {
    name: "signatures",
    Component: SignatureList,
    resource: "signatures",
    emptyAnswer: () => Response.json({ signatures: [] }),
    noun: "signatures",
    emptyTitle: /No signatures yet/,
    createButton: "New signature",
  },
  {
    name: "saved views",
    Component: SavedViewsList,
    resource: "saved-views",
    emptyAnswer: () =>
      Response.json({
        savedViews: [],
        access: { agentId: null, canManageAll: true },
      }),
    noun: "saved views",
    emptyTitle: /No saved views yet/,
    createButton: null,
  },
];

function listQueries(resource: string) {
  const queries = supportQueries();

  if (resource !== "agents") {
    queries.client.setQueryData(keys.agents, []);
  }

  return queries;
}

function emptySettings() {
  const { client, wrapper } = supportQueries();

  for (const key of [
    keys.agents,
    keys.teams,
    keys.automationRules,
    keys.slaPolicies,
    keys.signatures,
    keys.businessHours,
  ]) {
    client.setQueryData(key, []);
  }

  return wrapper;
}

function createAction(createButton: string | null) {
  return createButton === null
    ? screen.queryByRole<HTMLButtonElement>("button", { name: /^New / })
    : screen.getByRole<HTMLButtonElement>("button", { name: createButton });
}

const receipts = [
  {
    id: "label-1",
    tenantId: "tenant-1",
    name: "Receipts",
    slug: "receipts",
    tone: "blue",
    description: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

afterEach(cleanup);

describe("Support settings lists while loading or after a failed load", () => {
  it.each(LISTS)(
    "$name: shows a loading status, not the empty state, during the first load",
    ({ Component, resource, noun, emptyTitle, createButton }) => {
      const { wrapper, fetchSupport } = listQueries(resource);
      fetchSupport.mockReturnValueOnce(pendingSupportResponse().promise);
      render(<Component />, { wrapper });
      expect(screen.getByRole("status").textContent).toContain(
        `Loading ${noun}`,
      );
      expect(screen.queryByText(emptyTitle)).toBeNull();

      const create = createAction(createButton);

      expect(create?.disabled).toBe(createButton === null ? undefined : true);
    },
  );

  it.each(LISTS)(
    "$name: shows the failure with Try again instead of the empty state",
    async ({
      Component,
      resource,
      emptyAnswer,
      noun,
      emptyTitle,
      createButton,
    }) => {
      const { wrapper, fetchSupport } = listQueries(resource);
      fetchSupport
        .mockResolvedValueOnce(
          Response.json({ error: "Unavailable" }, { status: 500 }),
        )
        .mockResolvedValueOnce(emptyAnswer());
      render(<Component />, { wrapper });
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(`Couldn’t load ${noun}`);
      expect(screen.queryByText(emptyTitle)).toBeNull();

      // A failed read must not lead staff into creating a duplicate.
      const create = createAction(createButton);

      expect(create?.disabled).toBe(createButton === null ? undefined : true);

      const endpoint = `/api/admin/support/${resource}`;

      expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
        endpoint,
        expect.anything(),
      );
      fetchSupport.mockClear();
      fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
      await waitFor(() =>
        expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
          endpoint,
          expect.anything(),
        ),
      );
      await expect(screen.findAllByText(emptyTitle)).resolves.toBeTruthy();
    },
  );

  it.each(LISTS)(
    "$name: shows the empty state only once an empty load succeeded",
    async ({ Component, resource, emptyAnswer, emptyTitle }) => {
      const { wrapper, fetchSupport } = listQueries(resource);
      fetchSupport.mockResolvedValueOnce(emptyAnswer());
      render(<Component />, { wrapper });
      const titles = await screen.findAllByText(emptyTitle);

      expect(titles.length).toBeGreaterThan(0);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
    },
  );

  it.each(LISTS.filter((list) => list.createButton !== null))(
    "$name: keeps one create button in place through an empty first load",
    async ({ Component, resource, emptyAnswer, createButton }) => {
      const { wrapper, fetchSupport } = listQueries(resource);
      const pending = pendingSupportResponse();

      fetchSupport.mockReturnValueOnce(pending.promise);
      render(<Component />, { wrapper });
      assert.isNotNull(createButton);
      const pendingButton = screen.getByRole("button", { name: createButton });

      expect(pendingButton).toHaveProperty("disabled", true);
      pending.resolve(emptyAnswer());
      await waitFor(() =>
        expect(pendingButton).toHaveProperty("disabled", false),
      );
      expect(screen.getByRole("button", { name: createButton })).toBe(
        pendingButton,
      );
      expect(pendingButton).toHaveProperty("disabled", false);
    },
  );

  it("shows each label in its own colour, as the inbox does", () => {
    const { client, wrapper } = supportQueries();
    client.setQueryData(keys.labels, receipts);
    render(<LabelsSettingsPanel />, { wrapper });
    const badge = screen.getByText("Receipts");
    expect(badge.getAttribute("data-slot")).toBe("badge");
    expect(badge.className).toContain("text-info");
  });

  it("keeps loaded rows visible when a background refresh fails", async () => {
    const { client, wrapper, fetchSupport } = supportQueries();
    client.setQueryData(keys.labels, receipts);
    fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Unavailable" }, { status: 500 }),
    );
    render(<LabelsSettingsPanel />, { wrapper });
    await act(async () => {
      await client.invalidateQueries({ queryKey: keys.labels });
    });
    await waitFor(() =>
      expect(client.getQueryState(keys.labels)?.status).toBe("error"),
    );
    expect(screen.getByText("Receipts")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "New label" })).toHaveProperty(
      "disabled",
      false,
    );
  });
});

describe("Support inbox defaults after a failed reread", () => {
  const at = "2026-01-01T00:00:00.000Z";

  it.each([
    ["signatures", keys.signatures, "Default signature"],
    ["SLA policies", keys.slaPolicies, "Default SLA policy"],
    ["business hours", keys.businessHours, "Business hours"],
  ])(
    "keeps the loaded %s to choose from on a 500, and withdraws them on a 403",
    async (noun, queryKey, label) => {
      const { client, wrapper, fetchSupport } = supportQueries();
      client.setQueryData(keys.inboxes, []);
      client.setQueryData(keys.inboxSettings, [
        {
          id: "settings-1",
          tenantId: "tenant-1",
          inboxId: "inbox-1",
          defaultSignatureId: "choice-1",
          defaultSlaPolicyId: "choice-1",
          defaultBusinessHoursId: "choice-1",
          roundRobinEnabled: false,
          autoResolveAfterDays: null,
          showContactSidecar: true,
          createdAt: at,
          updatedAt: at,
        },
      ]);

      for (const key of [
        keys.signatures,
        keys.slaPolicies,
        keys.businessHours,
      ]) {
        client.setQueryData(key, [{ id: "choice-1", name: "Loaded choice" }]);
      }

      render(<InboxSettingsForm />, { wrapper });

      const reload = async (status: number) => {
        fetchSupport.mockResolvedValueOnce(
          Response.json({ error: "Failed" }, { status }),
        );
        await act(async () => {
          await client.invalidateQueries({ queryKey });
        });
        await waitFor(() =>
          expect(client.getQueryState(queryKey)?.fetchStatus).toBe("idle"),
        );
      };

      await reload(500);
      expect(client.getQueryState(queryKey)?.status).toBe("error");
      expect(
        screen.getByRole("combobox", { name: label }).textContent,
      ).toContain("Loaded choice");
      expect(screen.queryByText(`Couldn’t load ${noun}`)).toBeNull();

      await reload(403);
      await expect(
        screen.findByText(`Couldn’t load ${noun}`),
      ).resolves.toBeTruthy();
      expect(screen.queryByRole("combobox", { name: label })).toBeNull();
    },
  );
});

function Labels() {
  const [isRead, setIsRead] = useState(false);

  return (
    <SettingsListState
      noun="labels"
      isLoading={false}
      isError={!isRead}
      itemCount={isRead ? 1 : 0}
      onRetry={async () => {
        setIsRead(true);

        return { isError: false };
      }}
    >
      <p>Receipts</p>
    </SettingsListState>
  );
}

describe("SettingsListState", () => {
  it.each(["Labels", "Support settings"])(
    "returns focus to %s after retry",
    async (name) => {
      render(
        <main>
          <h1>Support settings</h1>
          {name === "Labels" ? (
            <SettingsPanel title="Labels">
              <Labels />
            </SettingsPanel>
          ) : (
            <Labels />
          )}
        </main>,
      );
      const retry = screen.getByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      await screen.findByText("Receipts");

      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name }),
      );
    },
  );

  it("leaves the focus where somebody has put it meanwhile", async () => {
    render(
      <>
        <button type="button">Elsewhere</button>
        <Labels />
      </>,
    );
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Receipts");

    expect(document.activeElement).toBe(elsewhere);
  });

  it("disables Try again while the retry runs", async () => {
    const response = pendingSupportResponse();

    const onRetry = vi.fn(async () => {
      const result = await response.promise;

      return { isError: !result.ok };
    });

    render(
      <SettingsListState
        noun="labels"
        isLoading={false}
        isError
        itemCount={0}
        onRetry={onRetry}
      >
        <p>rows</p>
      </SettingsListState>,
    );
    const retry = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).toBe("true"),
    );
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledOnce();
    response.resolve(Response.json({ labels: [] }));
    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(screen.queryByText("rows")).toBeNull();
  });

  it("renders its children once rows are on hand", () => {
    render(
      <SettingsListState
        noun="labels"
        isLoading
        isError={false}
        itemCount={2}
        onRetry={vi.fn()}
      >
        <p>rows</p>
      </SettingsListState>,
    );
    expect(screen.getByText("rows")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("Support settings that are stored but not applied yet", () => {
  const OVERCLAIMS =
    /Drives SLA timers|enable SLA timers|used by SLA timers|append the default signature|override the workspace default|takes priority over|override per agent|Applied to (new conversations|inboxes)|fall back to the default/i;

  it.each([
    {
      name: "business hours",
      Component: BusinessHoursList,
      create: "New schedule",
      note: /reports business-hours filter/,
    },
    {
      name: "SLA policies",
      Component: SlaPolicyList,
      create: "New policy",
      note: /not attached to conversations yet, so no timers run/,
    },
    {
      name: "signatures",
      Component: SignatureList,
      create: "New signature",
      note: /Saved signatures aren’t added to replies yet/,
    },
  ])(
    "$name: says once what is not applied and promises nothing that doesn't run",
    ({ Component, create, note }) => {
      const { container } = render(<Component />, { wrapper: emptySettings() });
      const notes = screen.getAllByRole("note");
      expect(notes).toHaveLength(1);
      expect(notes[0]?.textContent).toContain("Saved, not applied yet");
      expect(notes[0]?.textContent).toMatch(note);
      expect(container.textContent).not.toMatch(OVERCLAIMS);

      fireEvent.click(screen.getByRole("button", { name: create }));
      // The editor opens in a sheet outside the list's container.
      const editor = screen.getByRole("dialog");
      expect(editor.textContent).not.toMatch(OVERCLAIMS);
      // The editor doesn't repeat the page's note.
      expect(within(editor).queryAllByRole("note")).toHaveLength(0);
    },
  );

  it.each([
    {
      name: "automation rules",
      Component: AutomationRuleList,
      note: /Rules don’t run on their own yet/,
    },
    {
      name: "teams",
      Component: TeamList,
      note: /can’t be assigned to a team yet/,
    },
  ])("$name: says once what doesn't run yet", ({ Component, note }) => {
    const { container } = render(<Component />, { wrapper: emptySettings() });
    const notes = screen.getAllByRole("note");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toContain("Saved, not applied yet");
    expect(notes[0]?.textContent).toMatch(note);
    expect(container.textContent).not.toMatch(/route by function|routing/i);
  });

  it("macros: notes skipped team steps only when a macro has one", () => {
    const macro = (actions: unknown[]) => ({
      id: `macro-${actions.length}`,
      name: "Receipt resend",
      description: null,
      actions,
    });

    const { client, wrapper } = supportQueries();
    client.setQueryData(keys.labels, []);
    client.setQueryData(keys.teams, []);
    client.setQueryData(keys.agents, []);
    client.setQueryData(keys.cannedResponses, []);
    client.setQueryData(keys.macros, [
      macro([{ kind: "set_status", status: "resolved" }]),
    ]);
    const { unmount } = render(<MacroList />, { wrapper });

    expect(screen.queryByRole("note")).toBeNull();
    unmount();

    client.setQueryData(keys.macros, [
      macro([{ kind: "assign_team", teamId: "team-1" }]),
    ]);
    render(<MacroList />, { wrapper });
    expect(screen.getByRole("note").textContent).toMatch(
      /Assign team steps are skipped when a macro runs/,
    );
  });

  it("says business hours are read as UTC instead of promising time zones", () => {
    render(<BusinessHoursList />, { wrapper: emptySettings() });
    fireEvent.click(screen.getByRole("button", { name: "New schedule" }));
    const timezone = screen.getByRole("textbox", { name: "Timezone" });

    const describedBy = (timezone.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
      .join(" ");

    expect(describedBy).toMatch(/reads the times as UTC/);
  });
});
