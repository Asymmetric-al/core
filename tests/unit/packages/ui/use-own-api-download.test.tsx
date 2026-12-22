// @vitest-environment jsdom
import { toast } from "sonner";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../../../packages/ui/components/shadcn/button";
import { useOwnApiDownload } from "../../../../packages/ui/hooks/use-own-api-download";

/**
 * `useOwnApiDownload` (WP2b, AL-2675; council round 1 on slice B, SB3 and the
 * minor item on the failure toast). A download button keeps keyboard focus
 * while the file loads and says it is busy, and a refusal is told in plain
 * words, never as the route's text or an HTTP status.
 */
const send = vi.fn<typeof fetch>();
const toastId: unknown = expect.any(Number);
let beforeDownload: number;

function downloadErrors() {
  return toast
    .getHistory()
    .slice(beforeDownload)
    .filter((item) => "type" in item && item.type === "error");
}

function StatementButton({ downloads }: { downloads: Promise<void>[] }) {
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <Button
      {...buttonProps}
      onClick={() => {
        downloads.push(download("/api/donor/statements/2026"));
      }}
    >
      2026 giving statement
    </Button>
  );
}

beforeEach(() => {
  beforeDownload = toast.getHistory().length;
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => {
  cleanup();

  if (vi.isFakeTimers()) {
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
  }

  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function expectStatementRequest() {
  expect(send).toHaveBeenCalledExactlyOnceWith("/api/donor/statements/2026", {
    credentials: "same-origin",
    cache: "no-store",
    headers: new Headers(),
    signal: undefined,
  });
}

describe("useOwnApiDownload", () => {
  it("keeps keyboard focus on the button while the file loads, and says it is busy", async () => {
    let finish!: (value: Response) => void;
    send.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const clicked = vi.fn<(href: string, filename: string) => void>();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL() {
          return "blob:download";
        }
        static override revokeObjectURL = vi.fn();
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function captureDownload(this: HTMLAnchorElement) {
        clicked(this.href, this.download);
      },
    );
    const downloads: Promise<void>[] = [];
    render(<StatementButton downloads={downloads} />);

    const button = screen.getByRole("button", {
      name: "2026 giving statement",
    });

    button.focus();

    fireEvent.click(button);

    // A native `disabled` would drop focus to the page; the button stays
    // focusable, refuses a second press, and reports the work in progress.
    expect(send).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(send).toHaveBeenCalledOnce();

    expectStatementRequest();
    await act(async () => {
      finish(new Response("file"));
      await Promise.all(downloads);
    });
    expect(clicked).toHaveBeenCalledExactlyOnceWith(
      "blob:download",
      "download",
    );
    expect(downloadErrors()).toHaveLength(0);

    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-busy")).toBeNull();
    // Base UI keeps the attribute on a focusable-when-disabled button, as false.
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it.each([
    [401, "Your session has ended. Sign in again, then try once more."],
    [403, "This file isn't available to your account."],
    [404, "This file couldn't be found."],
    [409, "Something went wrong on our side. Try again in a moment."],
    [500, "Something went wrong on our side. Try again in a moment."],
  ])(
    "tells a refused download (%i) in plain words, not the route's text",
    async (status, plain) => {
      send.mockResolvedValueOnce(
        Response.json({ error: "Unauthorized" }, { status }),
      );
      const downloads: Promise<void>[] = [];
      render(<StatementButton downloads={downloads} />);

      fireEvent.click(
        screen.getByRole("button", { name: "2026 giving statement" }),
      );

      await Promise.all(downloads);
      await waitFor(() => expect(downloadErrors()).toHaveLength(1));
      expectStatementRequest();
      expect(downloadErrors()).toContainEqual({
        type: "error",
        id: toastId,
        dismissible: true,
        title: "The file didn't download.",
        description: plain,
      });
      expect(JSON.stringify(downloadErrors())).not.toMatch(
        /Unauthorized|status/i,
      );
    },
  );

  it("tells a lost connection in plain words", async () => {
    send.mockRejectedValue(new TypeError("Failed to fetch"));
    const downloads: Promise<void>[] = [];
    render(<StatementButton downloads={downloads} />);

    fireEvent.click(
      screen.getByRole("button", { name: "2026 giving statement" }),
    );

    await Promise.all(downloads);
    await waitFor(() => expect(downloadErrors()).toHaveLength(1));
    expectStatementRequest();
    expect(downloadErrors()).toContainEqual({
      type: "error",
      id: toastId,
      dismissible: true,
      title: "The file didn't download.",
      description: "Check your connection and try again.",
    });
  });
});
