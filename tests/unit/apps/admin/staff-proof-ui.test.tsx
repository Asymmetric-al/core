// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import {
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const ownApiFetch = vi.hoisted(() => vi.fn());
vi.mock("@asym/database/own-api", () => ({
  ownApiFetch,
  STAFF_PROOF_EVENT: "asym-staff-proof-required",
}));
const credentialsModule = "../../../../apps/admin/app/staff-authenticators";
afterEach(() => {
  cleanup();
  ownApiFetch.mockReset();
});
it("offers proof without resending a refused work request", async () => {
  const { StaffProofPrompt } = await import(credentialsModule);
  ownApiFetch.mockImplementation(async (path: string) =>
    Response.json(path.endsWith("factors") ? { factors: [] } : { ok: true }),
  );
  render(<StaffProofPrompt />);
  fireEvent(window, new Event("asym-staff-proof-required"));
  const password = await screen.findByLabelText("Current password");
  fireEvent.change(password, { target: { value: randomUUID() } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));
  await waitFor(() =>
    expect(ownApiFetch.mock.calls.map((c) => c[0])).toContain(
      "/api/admin/staff-session/password",
    ),
  );
  await screen.findByText(/try your action again/i);
  expect(
    ownApiFetch.mock.calls.every((c) =>
      c[0].startsWith("/api/admin/staff-session/"),
    ),
  ).toBe(true);
});
it("shows the setup key inside the blocked recording region until enrolment is dismissed", async () => {
  const { StaffAuthenticators } = await import(credentialsModule);
  const key = randomUUID();
  ownApiFetch.mockImplementation(async (path: string) =>
    Response.json(
      path.endsWith("factors")
        ? { factors: [] }
        : { ok: true, factorId: "factor", secret: key },
    ),
  );
  render(<StaffAuthenticators />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Add authenticator" }),
  );
  const secret = await screen.findByText(key);
  expect(secret.closest("[data-sentry-block]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel setup" }));
  await waitFor(() => expect(screen.queryByText(key)).toBeNull());
});
