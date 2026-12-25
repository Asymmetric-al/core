// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { MacroForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/macros/MacroForm";
import { SignatureForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/signatures/SignatureForm";
import { supportQueries } from "../support-fixture";

afterEach(cleanup);

test("a signature previews plain text only while the body has content", () => {
  const { client, wrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  render(
    <SignatureForm
      onSaved={vi.fn<() => void>()}
      onCancel={vi.fn<() => void>()}
    />,
    { wrapper },
  );

  const body = screen.getByLabelText("Body");
  expect(screen.queryByText("Preview")).toBeNull();
  fireEvent.change(body, { target: { value: "<b>Ana</b>\n\nSupport" } });
  expect(screen.getByText("Preview")).toBeTruthy();
  expect(screen.getByText("<b>Ana</b>")).toBeTruthy();
  expect(screen.getByText("Support")).toBeTruthy();

  fireEvent.change(body, { target: { value: " \n\t " } });
  expect(screen.queryByText("Preview")).toBeNull();
});

test("a macro previews the first added action until the last action is removed", () => {
  const { client, wrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.cannedResponses, []);
  render(
    <MacroForm onSaved={vi.fn<() => void>()} onCancel={vi.fn<() => void>()} />,
    { wrapper },
  );

  expect(screen.queryByText("Preview")).toBeNull();
  expect(screen.getByText(/No actions yet/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add action" }));
  expect(screen.getByText("Preview")).toBeTruthy();
  expect(screen.getByText("Set status: Resolved")).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Remove action 1: Set status" }),
  );
  expect(screen.queryByText("Preview")).toBeNull();
  expect(screen.getByText(/No actions yet/)).toBeTruthy();
});
