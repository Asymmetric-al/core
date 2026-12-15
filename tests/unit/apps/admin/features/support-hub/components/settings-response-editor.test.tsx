// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CannedResponseForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/canned-responses/CannedResponseForm";
import { SlaPolicyForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/sla/SlaPolicyForm";
import { SignatureForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/signatures/SignatureForm";

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { supportQueries, supportWriteBody } from "../support-fixture";

import type { ReactElement } from "react";

function renderEditor(element: ReactElement, existingCode?: string) {
  const { client, wrapper, fetchSupport } = supportQueries();
  const saved = vi.fn<(body: ReturnType<typeof supportWriteBody>) => void>();

  const record = {
    id: "other",
    tenantId: "tenant-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  const existing =
    existingCode === undefined
      ? []
      : [
          {
            ...record,
            title: "Thanks",
            shortCode: existingCode,
            ownerAgentId: null,
            bodyHtml: null,
            bodyText: "Thank you",
          },
        ];

  client.setQueryData(keys.cannedResponses, existing);
  client.setQueryData(keys.businessHours, []);
  client.setQueryData(keys.agents, []);

  fetchSupport.mockImplementation(async (path, init) => {
    if (init.method === "POST") {
      const body = supportWriteBody(init);
      saved(body);
      const row = { ...record, id: "created", ...body };

      switch (path) {
        case "/api/admin/support/canned-responses": {
          return Response.json({ cannedResponse: row });
        }

        case "/api/admin/support/sla-policies": {
          return Response.json({ slaPolicy: row });
        }

        case "/api/admin/support/signatures": {
          return Response.json({ signature: row });
        }

        default: {
          throw new Error(`Unexpected editor write: ${path}`);
        }
      }
    }

    switch (path) {
      case "/api/admin/support/canned-responses": {
        return Response.json({ cannedResponses: existing });
      }

      case "/api/admin/support/business-hours": {
        return Response.json({ businessHours: [] });
      }

      case "/api/admin/support/agents": {
        return Response.json({ agents: [] });
      }

      default: {
        throw new Error(`Unexpected editor read: ${path}`);
      }
    }
  });
  render(element, { wrapper });

  return saved;
}

afterEach(cleanup);

function fillResponse() {
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Thank you" },
  });
  fireEvent.change(screen.getByLabelText("Shortcode"), {
    target: { value: "thanks" },
  });
  fireEvent.change(screen.getByLabelText("Response text"), {
    target: { value: "<strong>Thanks</strong> & welcome\nNext line" },
  });
}

describe("Response editors", () => {
  it("saves duration units as whole minutes and focuses an invalid amount", async () => {
    const save = renderEditor(
      <SlaPolicyForm
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Standard" },
    });
    fireEvent.change(screen.getByLabelText("First reply amount"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create policy" }));
    await expect(
      screen.findByText("Enter a time of at least 1 minute."),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText("First reply amount"),
      ),
    );
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("First reply amount"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create policy" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ firstResponseMinutes: 120 }),
      ),
    );
  });

  it("saves escaped plain text and inserts merge variables at the selection", async () => {
    const save = renderEditor(
      <CannedResponseForm
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );

    fillResponse();
    const body = screen.getByLabelText<HTMLTextAreaElement>("Response text");
    body.focus();
    body.setSelectionRange(0, 0);
    fireEvent.click(screen.getByRole("button", { name: "{{donor.name}}" }));
    expect(body.value).toMatch(/^\{\{donor.name\}\}/);
    fireEvent.click(screen.getByRole("button", { name: "Create response" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          shortCode: "thanks",
          bodyHtml:
            "<p>{{donor.name}}&lt;strong&gt;Thanks&lt;/strong&gt; &amp; welcome<br/>Next line</p>",
        }),
      ),
    );
  });

  it("blocks malformed and duplicate shortcodes inline", async () => {
    const save = renderEditor(
      <CannedResponseForm
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
      "THANKS",
    );

    fillResponse();
    fireEvent.click(screen.getByRole("button", { name: "Create response" }));
    await expect(
      screen.findByText("This shortcode is already in use."),
    ).resolves.toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Shortcode"), {
      target: { value: "bad_code" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create response" }));
    await expect(
      screen.findByText("Use lowercase letters, numbers and hyphens."),
    ).resolves.toBeTruthy();
  });

  it("keeps signature text plain when it becomes HTML", async () => {
    const save = renderEditor(
      <SignatureForm
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Staff" },
    });
    fireEvent.change(screen.getByLabelText("Body"), {
      target: { value: "<b>Staff</b> & team" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create signature" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          bodyHtml: "<p>&lt;b&gt;Staff&lt;/b&gt; &amp; team</p>",
        }),
      ),
    );
  });
});
