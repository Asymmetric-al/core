// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import {
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Button } from "../../../../packages/ui/components/shadcn/button";
import { useOwnApiDownload } from "../../../../packages/ui/hooks/use-own-api-download";

const EXPORT = "/api/admin/crm/reports/export?slice=donors";
const send = vi.fn<typeof fetch>();
const handedOver = vi.fn<(filename: string) => void>();
let beforeExport: number;

function exportErrors() {
  return toast
    .getHistory()
    .slice(beforeExport)
    .filter((item) => "type" in item && item.type === "error");
}

function requestsTo(path: string) {
  return send.mock.calls.filter((call) => call[0] === path).length;
}

function ExportButton() {
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <Button
      {...buttonProps}
      onClick={() => {
        download(EXPORT, { fileName: "donors.csv" }).catch(() => undefined);
      }}
    >
      Export CSV
    </Button>
  );
}

async function exportWithAnOldSignIn() {
  const { StaffProofPrompt } =
    await import("../../../../apps/admin/app/staff-proof-prompt");

  let exports = 0;

  send.mockImplementation(async (path) => {
    if (path === "/api/admin/staff-session/password") {
      return Response.json({ ok: true });
    }

    if (path !== EXPORT) {
      throw new Error("Unexpected request");
    }

    exports += 1;

    return exports === 1
      ? Response.json(
          {
            code: "FRESH_PROOF_REQUIRED",
            error: "Confirm your identity to continue.",
          },
          { status: 403, headers: { "x-asym-fresh-proof": "required" } },
        )
      : new Response("donor,total\n");
  });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:export";
      }
      static override revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function captureDownload(this: HTMLAnchorElement) {
      handedOver(this.download);
    },
  );
  render(
    <>
      <ExportButton />
      <StaffProofPrompt />
    </>,
  );

  const button = screen.getByRole("button", { name: "Export CSV" });
  button.focus();
  fireEvent.click(button);

  const dialog = await screen.findByRole("dialog", {
    name: "Confirm your identity",
  });

  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true),
  );

  return { button, dialog };
}

beforeEach(() => {
  beforeExport = toast.getHistory().length;
  handedOver.mockReset();
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("focuses the retry instructions without resending a refused work request", async () => {
  const { StaffProofPrompt } =
    await import("../../../../apps/admin/app/staff-proof-prompt");

  send.mockImplementation(async (path) => {
    if (path === "/api/admin/staff-session/factors") {
      return Response.json({ factors: [] });
    }

    if (path !== "/api/admin/staff-session/password") {
      throw new Error("Unexpected staff proof request");
    }

    return Response.json({ ok: true });
  });
  render(<StaffProofPrompt />);
  fireEvent(window, new Event("asym-staff-proof-required"));
  const password = await screen.findByLabelText("Current password");
  fireEvent.change(password, { target: { value: randomUUID() } });
  expect(screen.getByText(/Forgot password/)).toBeTruthy();
  const confirm = screen.getByRole("button", { name: "Confirm identity" });
  confirm.focus();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(send.mock.calls.map((c) => c[0])).toContain(
      "/api/admin/staff-session/password",
    ),
  );

  const confirmed = await screen.findByRole("dialog", {
    name: "Identity confirmed",
    description: /try your action again/i,
  });

  expect(document.activeElement).toBe(confirmed);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/staff-session/password",
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
    }),
  );
});

test.each([
  ["an answer of another shape", {}],
  ["an answer whose ok the screen does not know", { ok: "yes" }],
  ["an answer that says it was not proved", { ok: false }],
])(
  "AL-2674: never says the identity is confirmed after %s, and asks again",
  async (_case, body) => {
    const { StaffProofPrompt } =
      await import("../../../../apps/admin/app/staff-proof-prompt");

    send.mockResolvedValueOnce(Response.json(body));
    render(<StaffProofPrompt />);
    fireEvent(window, new Event("asym-staff-proof-required"));
    const password = await screen.findByLabelText("Current password");
    fireEvent.change(password, { target: { value: randomUUID() } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not verify your password. Try again.",
    );
    expect(screen.queryByText("Identity confirmed")).toBeNull();
    expect(screen.queryByText(/try your action again/i)).toBeNull();
    expect(screen.getByLabelText("Current password")).toBeTruthy();
  },
);

test("starts the download that asked for identity once it is confirmed, with no second press", async () => {
  const { button } = await exportWithAnOldSignIn();

  expect(exportErrors()).toEqual([]);
  expect(requestsTo(EXPORT)).toBe(1);

  fireEvent.change(screen.getByLabelText("Current password"), {
    target: { value: randomUUID() },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));

  await waitFor(() => expect(handedOver).toHaveBeenCalledOnce());
  expect(handedOver).toHaveBeenCalledWith("donors.csv");
  expect(requestsTo(EXPORT)).toBe(2);
  expect(requestsTo("/api/admin/staff-session/password")).toBe(1);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText(/try your action again/i)).toBeNull();
  expect(exportErrors()).toEqual([]);
  await waitFor(() => expect(document.activeElement).toBe(button));
  await waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull());
});

test("downloads nothing and says why when the identity dialog is closed without confirming", async () => {
  const { button, dialog } = await exportWithAnOldSignIn();

  expect(exportErrors()).toEqual([]);
  fireEvent.keyDown(dialog, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(exportErrors()).toHaveLength(1));
  expect(exportErrors()).toContainEqual(
    expect.objectContaining({
      title: "The file didn't download.",
      description: "Confirm your identity to download this file.",
    }),
  );
  expect(requestsTo(EXPORT)).toBe(1);
  expect(send).toHaveBeenCalledOnce();
  expect(handedOver).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(button.getAttribute("aria-busy")).toBeNull();
});
