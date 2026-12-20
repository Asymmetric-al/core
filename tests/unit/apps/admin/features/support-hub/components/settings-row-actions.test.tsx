// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SignatureList } from "../../../../../../../apps/admin/features/support-hub/components/settings/signatures/SignatureList";
import { SlaPolicyList } from "../../../../../../../apps/admin/features/support-hub/components/settings/sla/SlaPolicyList";

import type {
  SupportSignature,
  SupportSlaPolicy,
} from "../../../../../../../apps/admin/features/support-hub/types";

import { supportQueries, pendingSupportResponse } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { ConfirmProvider } from "../../../../../../../apps/admin/features/support-hub/components/workspace/confirm-provider";

function signature(id: string, name: string, isDefault: boolean) {
  return {
    id,
    tenantId: "tenant-1",
    name,
    bodyText: "Thanks",
    bodyHtml: "<p>Thanks</p>",
    ownerAgentId: null,
    isDefault,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } satisfies SupportSignature;
}

function policy(id: string, name: string, isDefault: boolean) {
  return {
    id,
    tenantId: "tenant-1",
    name,
    description: null,
    firstResponseMinutes: 480,
    nextResponseMinutes: 720,
    resolutionMinutes: 7200,
    businessHoursId: null,
    isDefault,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } satisfies SupportSlaPolicy;
}

function showSettings(list: React.ReactElement) {
  const { client, wrapper, fetchSupport } = supportQueries();
  const pending = pendingSupportResponse();
  fetchSupport.mockReturnValue(pending.promise);
  client.setQueryData(keys.slaPolicies, [
    policy("sla-standard", "Standard", true),
    policy("sla-urgent", "Urgent", false),
  ]);
  client.setQueryData(keys.signatures, [
    signature("sig-team", "Team", true),
    signature("sig-short", "Short", false),
  ]);
  client.setQueryData(keys.agents, []);

  render(<ConfirmProvider>{list}</ConfirmProvider>, { wrapper });

  return fetchSupport;
}

afterEach(cleanup);

describe("SLA policy row actions", () => {
  it("keeps Edit visible and names each row's actions", () => {
    showSettings(<SlaPolicyList />);
    expect(screen.getByRole("button", { name: "Edit Standard" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Urgent" })).toBeTruthy();
  });

  it("offers Make default only for a policy that isn't the default", async () => {
    const write = showSettings(<SlaPolicyList />);
    expect(
      screen.queryByRole("button", { name: "Make Standard default" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Make Urgent default" }),
    );
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        "/api/admin/support/sla-policies/sla-urgent?default=true",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
  });

  it("disables Make default while a default change is saving", async () => {
    const write = showSettings(<SlaPolicyList />);
    fireEvent.click(
      screen.getByRole("button", { name: "Make Urgent default" }),
    );
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        "/api/admin/support/sla-policies/sla-urgent?default=true",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Make Urgent default" })
          .hasAttribute("disabled"),
      ).toBe(true),
    );
  });

  it("moves focus to the policy's Edit button when Make default is chosen", async () => {
    const write = showSettings(<SlaPolicyList />);

    const makeDefault = screen.getByRole("button", {
      name: "Make Urgent default",
    });

    makeDefault.focus();
    fireEvent.click(makeDefault);
    // Make default is disabled while it saves and then leaves the row.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Edit Urgent" }),
    );
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        "/api/admin/support/sla-policies/sla-urgent?default=true",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
  });

  it("keeps Delete visible and behind the confirmation", async () => {
    const write = showSettings(<SlaPolicyList />);
    const remove = screen.getByRole("button", { name: "Delete Urgent" });
    fireEvent.click(remove);

    const dialogs = await screen.findAllByRole("alertdialog", {
      name: "Delete the Urgent SLA policy?",
    });

    expect(dialogs).toHaveLength(1);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("Signature row actions", () => {
  it("moves focus to the signature's Edit button when Make default is chosen", async () => {
    const write = showSettings(<SignatureList />);

    const makeDefault = screen.getByRole("button", {
      name: "Make Short default",
    });

    makeDefault.focus();
    fireEvent.click(makeDefault);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Edit Short" }),
    );
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        "/api/admin/support/signatures/sig-short?default=true",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
  });
});
