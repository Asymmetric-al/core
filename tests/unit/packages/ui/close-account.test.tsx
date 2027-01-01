// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CloseAccount } from "../../../../packages/ui/components/auth/close-account";

type Answer = () => Response | Promise<Response>;

const answers = new Map<string, Answer>();
const sent: { key: string; body: unknown }[] = [];

const ok = (
  body: {
    delivery?: string;
    status?: string;
    stopsMonthlyGifts?: boolean;
  } = {},
) => Response.json({ ok: true, ...body });

const refusal = (code: string, error: string, status = 409) =>
  Response.json(
    { ok: false, code: `ACCOUNT_CLOSURE_${code}`, error },
    { status },
  );

beforeEach(() => {
  sent.length = 0;
  answers.clear();
  answers.set("GET /api/auth/account-closure", () =>
    Response.json({ available: true }),
  );
  answers.set("POST /api/auth/account-closure/code", () =>
    ok({ delivery: "sent" }),
  );
  answers.set("POST /api/auth/account-closure/proof", () => ok());
  answers.set("POST /api/auth/account-closure", () =>
    ok({ status: "closed", stopsMonthlyGifts: true }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(
        input instanceof Request ? input : new URL(input, location.href),
        init,
      );

      const key = `${request.method} ${new URL(request.url).pathname}`;
      const answer = answers.get(key);

      if (!answer) {
        throw new Error(`Unexpected request: ${key}`);
      }

      if (request.method === "POST") {
        sent.push({ key, body: await request.json() });
      }

      return await answer();
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

async function atCode() {
  render(<CloseAccount />);
  fireEvent.click(await screen.findByRole("button", { name: "Send a code" }));

  return await screen.findByRole("textbox", { name: "Code from the email" });
}

async function atConfirmation() {
  fireEvent.change(await atCode(), { target: { value: "1234 5678" } });
  press("Check code");

  return await screen.findByRole("alertdialog");
}

describe("closing your own account from settings", () => {
  it.each([
    ["it is off", () => Response.json({ available: false })],
    ["the answer fails", () => new Response(null, { status: 503 })],
    ["the answer is unreadable", () => new Response("<html>")],
  ])("offers nothing while %s", async (_case, answer) => {
    answers.set("GET /api/auth/account-closure", answer);
    const { container } = render(<CloseAccount />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(container.textContent).toBe("");
  });

  it("closes only after a code and a separate confirmation", async () => {
    const dialog = await atConfirmation();
    expect(dialog.textContent).toMatch(/can’t be undone/);
    expect(sent).toEqual([
      { key: "POST /api/auth/account-closure/code", body: {} },
      {
        key: "POST /api/auth/account-closure/proof",
        body: { code: "1234 5678" },
      },
    ]);

    press("Close my account");
    await screen.findByText("Your account is closed");
    expect(sent.at(-1)).toEqual({
      key: "POST /api/auth/account-closure",
      body: { confirm: true },
    });
    expect(screen.getByRole("alertdialog").textContent).toMatch(/monthly gift/);
    expect(
      screen.queryByRole("button", { name: "Keep my account" }),
    ).toBeNull();
  });

  it("closes nothing when the person keeps the account", async () => {
    await atConfirmation();
    press("Keep my account");
    await vi.waitFor(() =>
      expect(screen.queryByRole("alertdialog")).toBeNull(),
    );
    expect(sent.map(({ key }) => key)).not.toContain(
      "POST /api/auth/account-closure",
    );
    expect(
      screen.getByRole("button", { name: "Continue to close" }),
    ).toBeDefined();
  });

  it("shows a last administrator what to do, and can try again", async () => {
    answers.set("POST /api/auth/account-closure", () =>
      refusal("LAST_ADMINISTRATOR", "Make someone else an administrator."),
    );
    await atConfirmation();
    press("Close my account");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Make someone else an administrator.",
    );

    answers.set("POST /api/auth/account-closure", () =>
      ok({ status: "closed", stopsMonthlyGifts: false }),
    );
    press("Close my account");
    await screen.findByText("Your account is closed");
  });

  it("keeps the last step open after a lost answer, and doesn't claim a result", async () => {
    answers.set("POST /api/auth/account-closure", () => {
      throw new TypeError("offline");
    });
    await atConfirmation();
    press("Close my account");
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /couldn’t confirm whether/,
    );

    answers.set("POST /api/auth/account-closure", () =>
      refusal("SIGNED_OUT", "Sign in again.", 401),
    );
    press("Close my account");
    await vi.waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        /may already be closed/,
      ),
    );
  });

  it("goes back for a new code when the old one ran out", async () => {
    answers.set("POST /api/auth/account-closure", () =>
      refusal("PROOF_REQUIRED", "Your code has expired."),
    );
    await atConfirmation();
    press("Close my account");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Your code has expired.",
    );
    await screen.findByRole("button", { name: "Send a code" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("marks a refused code on its field and keeps it", async () => {
    answers.set("POST /api/auth/account-closure/proof", () =>
      refusal("CODE_REFUSED", "That code didn’t work.", 422),
    );
    const field = await atCode();
    fireEvent.change(field, { target: { value: "12345678" } });
    press("Check code");
    await screen.findByText("That code didn’t work.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field).toHaveProperty("value", "12345678");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("says when a code could not be sent", async () => {
    answers.set("POST /api/auth/account-closure/code", () =>
      refusal("MAIL_NOT_SENT", "We couldn’t send a code.", 503),
    );
    render(<CloseAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Send a code" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "We couldn’t send a code.",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("sends nothing from a page opened for an earlier sign-in", async () => {
    const { DocumentScopeProvider, retireDocumentScope } =
      await import("../../../../packages/database/document-scope");

    vi.stubGlobal(
      "location",
      Object.assign(new URL(window.location.href), { reload: vi.fn() }),
    );

    render(<CloseAccount />);

    const button = await screen.findByRole("button", { name: "Send a code" });

    const page = render(
      <DocumentScopeProvider
        scope={{
          userId: "user-one",
          tenantId: "tenant-one",
          assignmentId: "assignment-one",
          addressPrefix: "/tenant-one",
        }}
      >
        <span />
      </DocumentScopeProvider>,
    );

    page.unmount();
    retireDocumentScope();
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /different sign-in/,
    );
    expect(sent).toEqual([]);
  });
});
