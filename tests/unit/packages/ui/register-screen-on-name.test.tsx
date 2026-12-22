// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegisterScreen } from "../../../../packages/ui/components/auth/RegisterScreen";

const registrationRoute = vi.fn<(body: unknown) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (
        input: string | URL,
        init?: { method?: string; body?: string | null },
      ) => {
        if (
          String(input).endsWith("/api/auth/registration") &&
          init?.method === "POST"
        ) {
          return await registrationRoute(JSON.parse(String(init.body)));
        }

        throw new Error(`Unexpected request from the screen: ${String(input)}`);
      },
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe.each([
  ["on", "1"],
  ["off", ""],
] as const)(
  "registering, with the switch %s, goes through Core's route and its mailed link (N4 2b, ruling D4; AL-2671)",
  (_mode, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
    });

    it("asks for the address alone: no password and nothing else is typed before the link is pressed", () => {
      render(<RegisterScreen appId="donor" enabled />);
      expect(screen.getByLabelText("Email")).toBeTruthy();
      expect(screen.queryByLabelText("Password")).toBeNull();
      expect(screen.queryByLabelText("First name")).toBeNull();
      expect(screen.queryByLabelText("Last name")).toBeNull();
      expect(document.querySelector('input[type="password"]')).toBeNull();
      expect([
        ...document.querySelectorAll(
          'input, select, textarea, button, [role="combobox"], [role="radio"], [role="checkbox"]',
        ),
      ]).toEqual([
        screen.getByLabelText("Email"),
        screen.getByRole("button", { name: "Create account" }),
      ]);
    });

    it("asks Core's registration route, never the provider, and answers every address the same way", async () => {
      registrationRoute.mockResolvedValue(Response.json({ ok: true }));
      render(<RegisterScreen appId="donor" enabled />);
      type("Email", "  Ada@Example.com ");
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await waitFor(() =>
        expect(registrationRoute).toHaveBeenCalledWith({
          email: "ada@example.com",
        }),
      );
      const status = await screen.findByRole("status");
      expect(status.textContent).toContain(
        "If ada@example.com can register here, we’ve sent it a link",
      );
      expect(status.textContent).toContain("choose your password");
      expect(status.textContent).not.toContain("in this browser");
    });

    it("says so when the organization cannot send email, in the route's words, and gives the general message for any other failure", async () => {
      const error =
        "This organization can’t send email right now, so we couldn’t send a registration link. Ask the organization for help.";

      registrationRoute.mockResolvedValueOnce(
        Response.json(
          { ok: false, code: "REGISTRATION_MAIL_UNAVAILABLE", error },
          { status: 503 },
        ),
      );
      render(<RegisterScreen appId="donor" enabled />);
      type("Email", "ada@example.com");
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await expect(screen.findByText(error)).resolves.toBeTruthy();

      registrationRoute.mockResolvedValueOnce(
        Response.json(
          { ok: false, code: "REGISTRATION_UNAVAILABLE", error: "anything" },
          { status: 503 },
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await expect(
        screen.findByText(
          "Your account couldn’t be created. Try again in a moment.",
        ),
      ).resolves.toBeTruthy();
      expect(screen.queryByText("anything")).toBeNull();
    });
  },
);
