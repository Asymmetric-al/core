/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  updateUser: vi.fn(),
  signInWithPassword: vi.fn(),
}));
vi.mock("@asym/database/supabase", () => ({
  createBrowserClient: () => ({ auth: provider }),
}));

import { ChangeEmailForm } from "../../../../packages/ui/components/auth/change-email-form";

const SENT =
  "We’ve sent a link to your current address and one to the new address. Open both to change your sign-in e-mail.";
const changeRoute = vi.fn<(body: unknown) => Promise<Response>>();

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  for (const call of Object.values(provider))
    call.mockRejectedValue(new Error("The browser called the provider."));
  changeRoute.mockResolvedValue(Response.json({ ok: true, message: SENT }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input).endsWith("/api/auth/email-change") &&
        init?.method === "POST"
      )
        return changeRoute(JSON.parse(String(init.body)));
      throw new Error(`Unexpected request from the form: ${String(input)}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Send confirmation links" }),
  );
const refusal = (status: number, code: string, error: string) =>
  Response.json({ ok: false, code, error }, { status });

describe.each([
  ["on", "1"],
  ["off", ""],
] as const)(
  "AL-2671 N4 2c (ruling D3): the change of sign-in e-mail form, with the switch %s",
  (_mode, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
    });

    it("asks Core for both links with the new address and the current password, never the provider, and announces the answer", async () => {
      render(<ChangeEmailForm />);
      const status = screen.getByRole("status");
      expect(status.textContent).toBe("");
      fill("New sign-in e-mail", " next@example.test ");
      fill("Current password", "the current phrase");
      submit();
      await waitFor(() => expect(status.textContent).toBe(SENT));
      expect(changeRoute).toHaveBeenCalledWith({
        newEmail: "next@example.test",
        currentPassword: "the current phrase",
      });
      expect(
        (screen.getByLabelText("Current password") as HTMLInputElement).value,
      ).toBe("");
      for (const call of Object.values(provider))
        expect(call).not.toHaveBeenCalled();
    });

    it("checks both fields before asking, and asks nothing when one is missing or the address is not one", () => {
      render(<ChangeEmailForm />);
      submit();
      expect(screen.getByText("Enter the new address.")).toBeTruthy();
      expect(screen.getByText("Enter your current password.")).toBeTruthy();
      fill("New sign-in e-mail", "not an address");
      fill("Current password", "the current phrase");
      submit();
      expect(screen.getByText("Enter a full e-mail address.")).toBeTruthy();
      expect(changeRoute).not.toHaveBeenCalled();
    });

    it("puts each refusal on its field, and an outage on the form", async () => {
      render(<ChangeEmailForm />);
      const ask = async (answer: Response, text: string) => {
        changeRoute.mockResolvedValueOnce(answer);
        fill("New sign-in e-mail", "next@example.test");
        fill("Current password", "the current phrase");
        submit();
        return await screen.findByText(text);
      };
      const current = await ask(
        refusal(
          403,
          "CURRENT_PASSWORD_REFUSED",
          "That isn’t your current password.",
        ),
        "That isn’t your current password.",
      );
      expect(
        screen.getByLabelText("Current password").getAttribute("aria-invalid"),
      ).toBe("true");
      expect(current).toBeTruthy();
      const outage = await ask(
        refusal(
          503,
          "EMAIL_CHANGE_UNAVAILABLE",
          "We can’t send the links right now. Try again in a few minutes.",
        ),
        "We can’t send the links right now. Try again in a few minutes.",
      );
      expect(outage.closest('[role="alert"]')).not.toBeNull();
    });

    it("puts no refusal on the address field, since the route answers every new address alike: an unknown code is the form's (R3)", async () => {
      render(<ChangeEmailForm />);
      changeRoute.mockResolvedValueOnce(
        refusal(
          400,
          "EMAIL_CHANGE_SAME",
          "That’s already your sign-in e-mail.",
        ),
      );
      fill("New sign-in e-mail", "next@example.test");
      fill("Current password", "the current phrase");
      submit();
      const shown = await screen.findByText(
        "That’s already your sign-in e-mail.",
      );
      expect(shown.closest('[role="alert"]')).not.toBeNull();
      expect(
        screen
          .getByLabelText("New sign-in e-mail")
          .getAttribute("aria-invalid"),
      ).not.toBe("true");
    });
  },
);
