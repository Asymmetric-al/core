// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { ChangeEmailForm } from "../../../../packages/ui/components/auth/change-email-form";

const SENT =
  "We’ve sent a link to your current address and one to the new address. Open both to change your sign-in e-mail.";

const changeRoute = vi.fn<(body: unknown) => Promise<Response>>();

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  changeRoute.mockResolvedValue(Response.json({ ok: true, message: SENT }));
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (
        input: string | URL,
        init?: { method?: string; body?: string | null },
      ) => {
        if (
          String(input).endsWith("/api/auth/email-change") &&
          init?.method === "POST"
        ) {
          return await changeRoute(JSON.parse(String(init.body)));
        }

        throw new Error(`Unexpected request from the form: ${String(input)}`);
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
      const password = screen.getByLabelText("Current password");
      assert.instanceOf(password, HTMLInputElement);
      expect(password.value).toBe("");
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

describe("ISM-06: the change of sign-in e-mail form while a send is in flight", () => {
  const holdAnswer = () => {
    let finish: (value: Response) => void = () => undefined;
    changeRoute.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    return (value: Response) => finish(value);
  };

  const formOf = () => {
    const form = screen
      .getByRole("button", { name: "Send confirmation links" })
      .closest("form");

    assert.isNotNull(form);

    return form;
  };

  it("asks Core once when two submits reach the form before React re-renders", async () => {
    const finish = holdAnswer();
    render(<ChangeEmailForm />);
    fill("New sign-in e-mail", "next@example.test");
    fill("Current password", "the current phrase");
    const form = formOf();

    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    finish(Response.json({ ok: true, message: SENT }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(SENT),
    );
    expect(changeRoute).toHaveBeenCalledOnce();
  });

  it("asks Core once for two ordinary submits, and lets a later send through once the first has settled", async () => {
    const finish = holdAnswer();
    render(<ChangeEmailForm />);
    fill("New sign-in e-mail", "next@example.test");
    fill("Current password", "the current phrase");
    const form = formOf();

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(
      screen
        .getByRole("button", { name: "Sending links…" })
        .hasAttribute("disabled"),
    ).toBe(true);
    finish(Response.json({ ok: true, message: SENT }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(SENT),
    );
    expect(changeRoute).toHaveBeenCalledOnce();

    changeRoute.mockResolvedValueOnce(
      Response.json({ ok: true, message: SENT }),
    );
    fill("New sign-in e-mail", "other@example.test");
    fill("Current password", "the current phrase");
    submit();
    await waitFor(() => expect(changeRoute).toHaveBeenCalledTimes(2));
  });
});
