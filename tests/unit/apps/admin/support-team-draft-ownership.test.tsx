// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { AgentsList } from "../../../../apps/admin/features/support-hub/components/settings/collaborators/AgentsList";
import { TeamList } from "../../../../apps/admin/features/support-hub/components/settings/collaborators/TeamList";

import {
  supportQueries,
  supportWriteBody,
  pendingSupportResponse,
} from "./features/support-hub/support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { ConfirmProvider } from "../../../../apps/admin/features/support-hub/components/workspace/confirm-provider";

function showTeamSettings(list: React.ReactElement) {
  const { client, wrapper, fetchSupport } = supportQueries();
  client.setQueryData(keys.agents, [
    {
      id: "agent-1",
      name: "sam lee",
      email: "sam@example.org",
      title: null,
      avatarUrl: null,
    },
    {
      id: "agent-2",
      name: "Ana Ruiz",
      email: "ana@example.org",
      title: "Care coordinator",
      avatarUrl: null,
    },
  ]);
  client.setQueryData(keys.teams, [
    {
      id: "team-a",
      name: "Alpha",
      slug: "alpha",
      initials: "AA",
      description: "First team",
    },
    {
      id: "team-b",
      name: "Beta",
      slug: "beta",
      initials: "BB",
      description: "Second team",
    },
  ]);
  const pending = pendingSupportResponse();
  fetchSupport.mockReturnValue(pending.promise);

  const view = render(<ConfirmProvider>{list}</ConfirmProvider>, { wrapper });

  return { view, fetchSupport };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("support team draft ownership", () => {
  async function discardEdit(view: ReturnType<typeof render>) {
    fireEvent.click(
      within(view.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
    );

    const prompt = await view.findByRole("alertdialog", {
      name: "Discard unsaved changes?",
    });

    fireEvent.click(
      within(prompt).getByRole("button", { name: "Discard changes" }),
    );
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  }

  it("starts the second team's own draft when selection changes and saves its own slug", async () => {
    const { view, fetchSupport } = showTeamSettings(<TeamList />);
    fireEvent.click(view.getByRole("button", { name: "Edit Alpha" }));
    fireEvent.change(view.getByLabelText("Name"), {
      target: { value: "Unfinished Alpha draft" },
    });
    await discardEdit(view);
    fireEvent.click(view.getByRole("button", { name: "Edit Beta" }));
    expect(view.getByLabelText("Name")).toHaveProperty("value", "Beta");
    expect(view.getByLabelText("Initials")).toHaveProperty("value", "BB");
    // Nothing changed yet, so there is nothing to save.
    expect(
      view
        .getByRole("button", { name: "Save changes" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.change(view.getByLabelText("Description"), {
      target: { value: "Second team, renamed" },
    });
    fireEvent.click(view.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(fetchSupport).toHaveBeenCalledOnce());
    const [call] = fetchSupport.mock.calls;
    assert.isDefined(call);
    const [path, init] = call;
    expect(path).toBe("/api/admin/support/teams/team-b");
    expect(init.method).toBe("PATCH");
    expect(supportWriteBody(init)).toEqual({
      id: "team-b",
      name: "Beta",
      slug: "beta",
      initials: "BB",
      description: "Second team, renamed",
    });
  });

  it("starts an empty new-team draft after leaving an edited record", async () => {
    const { view, fetchSupport } = showTeamSettings(<TeamList />);
    fireEvent.click(view.getByRole("button", { name: "Edit Alpha" }));
    fireEvent.change(view.getByLabelText("Name"), {
      target: { value: "Unfinished Alpha draft" },
    });
    await discardEdit(view);
    fireEvent.click(view.getByRole("button", { name: "New team" }));
    expect(view.getByLabelText("Name")).toHaveProperty("value", "");
    expect(fetchSupport).not.toHaveBeenCalled();
  });

  it("never sends an empty slug when a new team's name has no Latin letters", async () => {
    const { view, fetchSupport } = showTeamSettings(<TeamList />);
    fireEvent.click(view.getByRole("button", { name: "New team" }));
    fireEvent.change(view.getByLabelText("Name"), {
      target: { value: "日本チーム" },
    });
    fireEvent.click(view.getByRole("button", { name: "Create team" }));
    await waitFor(() => expect(fetchSupport).toHaveBeenCalledOnce());
    const [call] = fetchSupport.mock.calls;
    assert.isDefined(call);
    const [path, init] = call;
    expect(path).toBe("/api/admin/support/teams");
    expect(init.method).toBe("POST");
    const input = supportWriteBody(init);
    expect(input.name).toBe("日本チーム");
    expect(input.slug).toMatch(/^team-[0-9a-f]{8}$/);
  });
});

describe("support collaborators", () => {
  it("explains when a team cannot be deleted before asking for confirmation", () => {
    const { view, fetchSupport } = showTeamSettings(<TeamList />);
    fireEvent.click(view.getByRole("button", { name: "Delete Alpha" }));
    expect(
      view.getByRole("alertdialog", {
        name: "Delete the Alpha team?",
        description:
          /can’t delete a team linked to a conversation or its assignment history/i,
      }),
    ).toBeTruthy();
    expect(fetchSupport).not.toHaveBeenCalled();
  });

  it("lists collaborators without inventing a job title", () => {
    const { view } = showTeamSettings(<AgentsList />);
    expect(view.getByText("sam@example.org")).toBeTruthy();
    expect(view.getByText("Care coordinator · ana@example.org")).toBeTruthy();
    expect(view.queryByText(/Support team member/)).toBeNull();
    expect(view.queryByText(/Roles are managed/)).toBeNull();
    // Initials read as initials even when a name is lower case.
    expect(view.getByText("SL")).toBeTruthy();
  });
});
