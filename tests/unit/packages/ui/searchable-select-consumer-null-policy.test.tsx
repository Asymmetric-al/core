// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderControl,
  screen,
  waitFor,
} from "@testing-library/react";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  supportHubQueryKeys,
  getAdminSurfaceQueryKey,
} from "../../../../packages/database/query-keys";
import { z } from "zod";
import { MCProvider } from "@asym/lib/mission-control/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocationEditor } from "../../../../apps/admin/features/mission-control/locations/components/LocationEditor";
import { InboxSettingsForm } from "../../../../apps/admin/features/support-hub/components/settings/inbox/InboxSettingsForm";
import { NotificationPreferencesForm } from "../../../../apps/admin/features/support-hub/components/settings/notifications/NotificationPreferencesForm";
import { SignatureForm } from "../../../../apps/admin/features/support-hub/components/settings/signatures/SignatureForm";
import { SlaPolicyForm } from "../../../../apps/admin/features/support-hub/components/settings/sla/SlaPolicyForm";

import type {
  SupportInboxSettings,
  SupportNotificationPreferences,
  SupportSignature,
  SupportSlaPolicy,
} from "../../../../apps/admin/features/support-hub/types";
import type { Combobox } from "../../../../packages/ui/node_modules/@base-ui/react/combobox/index.mjs";

const { emitNull, saves } = vi.hoisted(() => ({
  emitNull: new Map<string, () => void>(),
  saves: {
    notifications: vi.fn(),
    inbox: vi.fn(),
    signature: vi.fn(),
    sla: vi.fn(),
    location: vi.fn(),
  },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Base UI Combobox cannot emit implicit null on demand for a required selection. Exercise the callback separately from explicit empty choices.
vi.mock(
  "../../../../packages/ui/node_modules/@base-ui/react/combobox/index.mjs",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../packages/ui/node_modules/@base-ui/react/combobox/index.mjs")
      >();

    return {
      ...actual,
      Combobox: {
        ...actual.Combobox,
        Root: (props: Combobox.Root.Props<string>) => {
          emitNull.set(String(props.value), () =>
            props.onValueChange?.(null, {
              reason: "none",
              event: new Event("change"),
              cancel() {},
              allowPropagation() {},
              isCanceled: false,
              isPropagationAllowed: false,
              trigger: undefined,
            }),
          );

          return <actual.Combobox.Root {...props} />;
        },
      },
    };
  },
);

const agents = [
  { id: "agent-1", name: "Ada", email: "ada@example.test" },
  { id: "agent-2", name: "Grace", email: "grace@example.test" },
];

const timestamp = "2026-09-23T00:00:00Z";

const preferences: SupportNotificationPreferences[] = agents.map((agent) => ({
  id: `preferences-${agent.id}`,
  tenantId: "tenant-1",
  agentId: agent.id,
  emailMentions: true,
  emailAssignments: true,
  emailDailyDigest: false,
  inAppMentions: true,
  inAppAssignments: true,
  inAppSlaWarnings: true,
  createdAt: timestamp,
  updatedAt: timestamp,
}));

const settings: SupportInboxSettings = {
  id: "settings-1",
  tenantId: "tenant-1",
  inboxId: "inbox-1",
  defaultSignatureId: "signature-1",
  defaultSlaPolicyId: "policy-1",
  defaultBusinessHoursId: "hours-1",
  roundRobinEnabled: false,
  autoResolveAfterDays: 7,
  showContactSidecar: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const signature: SupportSignature = {
  id: "signature-1",
  tenantId: "tenant-1",
  ownerAgentId: "agent-2",
  name: "Agent signature",
  bodyText: "Kind regards",
  bodyHtml: "<p>Kind regards</p>",
  isDefault: false,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const policy: SupportSlaPolicy = {
  id: "policy-1",
  tenantId: "tenant-1",
  name: "Standard",
  description: null,
  firstResponseMinutes: 60,
  nextResponseMinutes: 120,
  resolutionMinutes: 240,
  businessHoursId: "hours-1",
  isDefault: false,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const hours = [{ id: "hours-1", name: "Weekdays" }];

const client = getQueryClient();
const defaults = client.getDefaultOptions();
const unexpected: string[] = [];

function render(element: React.ReactElement) {
  return renderControl(element, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MCProvider
          initialState={{
            user: {
              id: "agent-2",
              email: "grace@example.test",
              name: "Grace",
              role: "admin",
              tenantId: "tenant-1",
            },
            role: "admin",
            capabilities: [],
            tenant: null,
          }}
        >
          {children}
        </MCProvider>
      </QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  client.setDefaultOptions({ queries: { enabled: false, retry: false } });
  client.setQueryData(supportHubQueryKeys.agents, agents);
  client.setQueryData(supportHubQueryKeys.notificationPreferences, {
    preferences,
    access: { agentId: null, canManageAll: true },
  });
  client.setQueryData(supportHubQueryKeys.inboxes, [
    { id: "inbox-1", name: "Inbox" },
  ]);
  client.setQueryData(supportHubQueryKeys.inboxSettings, [settings]);
  client.setQueryData(supportHubQueryKeys.slaPolicies, [policy]);
  client.setQueryData(supportHubQueryKeys.businessHours, hours);
  client.setQueryData(supportHubQueryKeys.signatures, [signature]);
  client.setQueryData(getAdminSurfaceQueryKey("locations"), {
    locations: [],
    linkedEntities: {
      missionaries: [{ id: "missionary-1", full_name: "Map worker" }],
      projects: [],
    },
  });
  unexpected.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === "/api/auth/session" && init?.method === "GET") {
        return Response.json({
          user: { id: "agent-2", email: "grace@example.test" },
        });
      }

      const path = input instanceof Request ? input.url : String(input);
      const request = `${init?.method} ${path}`;

      try {
        const encoded = z.string().parse(init?.body);
        const body = z.record(z.string(), z.json()).parse(JSON.parse(encoded));

        switch (request) {
          case "PATCH /api/admin/support/notification-preferences": {
            saves.notifications(body);

            return Response.json({
              preferences: { ...preferences[1], ...body },
            });
          }

          case "PATCH /api/admin/support/inbox-settings": {
            saves.inbox(body);

            return Response.json({ settings: { ...settings, ...body } });
          }

          case "PATCH /api/admin/support/signatures/signature-1": {
            saves.signature(body);

            return Response.json({ signature: { ...signature, ...body } });
          }

          case "PATCH /api/admin/support/sla-policies/policy-1": {
            saves.sla(body);

            return Response.json({ slaPolicy: { ...policy, ...body } });
          }

          case "POST /api/admin/locations": {
            saves.location(body);

            return Response.json({ location: body });
          }

          default: {
            throw new Error("Unexpected select consumer request");
          }
        }
      } catch (error) {
        unexpected.push(request);
        throw error;
      }
    },
  );

  emitNull.clear();

  for (const save of Object.values(saves)) {
    save.mockReset();
  }

  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  if (!("scrollIntoView" in Element.prototype)) {
    Object.assign(Element.prototype, { scrollIntoView: () => {} });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  client.clear();
  client.setDefaultOptions(defaults);

  if (unexpected.length > 0) {
    throw new Error(
      `Unexpected select consumer requests: ${unexpected.join(", ")}`,
    );
  }
});

function emitImplicitNull(label: string, value: string) {
  expect(screen.getByRole("combobox", { name: label })).toBeTruthy();
  const emit = emitNull.get(value);
  expect(emit).toBeDefined();
  act(() => emit?.());
}

async function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

function saveChanges() {
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
}

describe("SearchableSelect consumer null policies", () => {
  it("keeps the selected agent and unsaved preferences on implicit null", async () => {
    const view = render(<NotificationPreferencesForm />);
    fireEvent.click(screen.getByRole("switch", { name: "SLA warnings" }));
    client.setQueryData(supportHubQueryKeys.agents, []);
    view.rerender(<NotificationPreferencesForm />);
    emitImplicitNull("Agent", "agent-2");
    expect(
      screen
        .getByRole("switch", { name: "SLA warnings" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    client.setQueryData(supportHubQueryKeys.agents, agents);
    view.rerender(<NotificationPreferencesForm />);
    expect(
      screen.getByRole("combobox", { name: "Agent" }).textContent,
    ).toContain("Grace");
    expect(
      screen
        .getByRole("switch", { name: "SLA warnings" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    saveChanges();
    await waitFor(() =>
      expect(saves.notifications).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: "agent-2",
          inAppSlaWarnings: false,
        }),
      ),
    );
    await choose("Agent", "Ada");
    expect(
      screen.getByRole("combobox", { name: "Agent" }).textContent,
    ).toContain("Ada");
    expect(
      screen
        .getByRole("switch", { name: "SLA warnings" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it.each([
    {
      label: "Default signature",
      field: "defaultSignatureId",
      value: "signature-1",
      empty: "No default signature",
    },
    {
      label: "Default SLA policy",
      field: "defaultSlaPolicyId",
      value: "policy-1",
      empty: "No SLA policy",
    },
    {
      label: "Business hours",
      field: "defaultBusinessHoursId",
      value: "hours-1",
      empty: "No default schedule",
    },
  ])(
    "preserves $label unless its explicit empty choice is selected",
    async ({ label, field, value, empty }) => {
      render(<InboxSettingsForm />);
      // Any real edit makes the form savable; round-robin is read-only.
      fireEvent.click(screen.getByRole("switch", { name: "Donor panel" }));
      emitImplicitNull(label, value);
      saveChanges();
      await waitFor(() =>
        expect(saves.inbox).toHaveBeenCalledWith(
          expect.objectContaining({ [field]: value }),
        ),
      );
      saves.inbox.mockClear();
      await choose(label, empty);
      saveChanges();
      await waitFor(() =>
        expect(saves.inbox).toHaveBeenCalledWith(
          expect.objectContaining({ [field]: null }),
        ),
      );
    },
  );

  it("changes signature ownership to workspace only through the explicit choice", async () => {
    render(
      <SignatureForm
        signature={signature}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Edited signature" },
    });
    emitImplicitNull("Owner", "agent-2");
    saveChanges();
    await waitFor(() =>
      expect(saves.signature).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerAgentId: "agent-2",
          name: "Edited signature",
        }),
      ),
    );
    saves.signature.mockClear();
    await choose("Owner", "Workspace");
    saveChanges();
    await waitFor(() =>
      expect(saves.signature).toHaveBeenCalledWith(
        expect.objectContaining({ ownerAgentId: null }),
      ),
    );
  });

  it("changes SLA coverage only through the explicit 24/7 choice", async () => {
    render(
      <SlaPolicyForm
        policy={policy}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Edited SLA" },
    });
    emitImplicitNull("Business hours", "hours-1");
    saveChanges();
    await waitFor(() =>
      expect(saves.sla).toHaveBeenCalledWith(
        expect.objectContaining({
          businessHoursId: "hours-1",
          name: "Edited SLA",
        }),
      ),
    );
    saves.sla.mockClear();
    await choose("Business hours", "24/7 coverage");
    saveChanges();
    await waitFor(() =>
      expect(saves.sla).toHaveBeenCalledWith(
        expect.objectContaining({ businessHoursId: null }),
      ),
    );
  });

  it("does not clear a saved location relationship on implicit null", async () => {
    render(
      <LocationEditor
        isOpen
        location={{
          id: "location-1",
          type: "missionary",
          linked_id: "missionary-1",
          title: "Map marker",
          // A saved location always has coordinates (the editor requires
          // them since locations can be added from the keyboard).
          lat: 6.5244,
          lng: 3.3792,
        }}
        onOpenChange={vi.fn<() => void>()}
      />,
    );
    emitImplicitNull("Link to missionary", "missionary-1");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(saves.location).toHaveBeenCalledWith(
        expect.objectContaining({ linked_id: "missionary-1" }),
      ),
    );
  });
});
