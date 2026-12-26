// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LabelsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/LabelsReport";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Labels report", () => {
  it("explains how labels count in the selected range and offers only applicable filters", () => {
    const { client, wrapper } = supportQueries();

    for (const key of [
      keys.teams,
      keys.agents,
      keys.inboxes,
      keys.labels,
      keys.businessHours,
    ]) {
      client.setQueryData(key, []);
    }

    client.setQueryData(keys.reports("label-mix", null), {
      conversations: [],
      messages: [],
    });
    render(
      <NuqsTestingAdapter>
        <LabelsReport />
      </NuqsTestingAdapter>,
      { wrapper },
    );
    expect(
      screen.getByText(
        "Conversations created in this range count toward each label they carry.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Scope" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Group by/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Business hours/ })).toBeNull();
    expect(screen.queryByText("Group by")).toBeNull();
    expect(screen.queryByText("Business hours only")).toBeNull();
  });

  it.each([
    [
      "shows no window notice for a whole answer",
      { truncated: false, limit: 2000 },
      0,
    ],
    ["shows no window notice for an older server's answer", {}, 0],
    [
      "says the figures cover only the window the server cut",
      { truncated: true, limit: 2000 },
      1,
    ],
  ])("%s", async (_, window, notices) => {
    const { client, wrapper, fetchSupport } = supportQueries();

    for (const key of [keys.teams, keys.labels, keys.businessHours]) {
      client.setQueryData(key, []);
    }

    fetchSupport.mockResolvedValueOnce(
      Response.json({ conversations: [], messages: [], ...window }),
    );
    render(
      <NuqsTestingAdapter>
        <LabelsReport />
      </NuqsTestingAdapter>,
      { wrapper },
    );
    await screen.findByRole("heading", { name: "Conversations per label" });

    expect(
      screen.queryAllByText(
        "This report counts only the 2,000 most recently updated conversations",
      ),
    ).toHaveLength(notices);
  });
});
