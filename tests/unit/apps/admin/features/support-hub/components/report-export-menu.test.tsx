// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ReportExportMenu } from "../../../../../../../apps/admin/features/support-hub/components/reports/ReportExportMenu";
import type { SupportReportSeries } from "../../../../../../../apps/admin/features/support-hub/types";

const send = vi.fn<typeof fetch>();
const clicked = vi.fn<(href: string, filename: string) => void>();

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    send.mockReset().mockResolvedValueOnce(new Response("file")),
  );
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

const series: SupportReportSeries = {
  slice: "volume",
  generatedAt: "2026-11-11T00:00:00Z",
  unit: "count",
  total: 1,
  buckets: [{ key: "day", label: "Day", value: 1, secondaryValue: null }],
};

test("offers CSV and JSON for each visible series", async () => {
  render(
    <ReportExportMenu
      items={[
        { label: "Received", series },
        { label: "Sent", series: { ...series, slice: "messages-sent" } },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  await expect(
    screen.findByRole("menuitem", { name: "Sent (JSON)" }),
  ).resolves.toBeTruthy();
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
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Received (CSV)" }));
  });
  const expectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const expectedParams = new URLSearchParams({
    slice: "volume",
    format: "csv",
  });

  if (expectedTz) {
    expectedParams.set("tz", expectedTz);
  }

  expect(send).toHaveBeenCalledExactlyOnceWith(
    `/api/admin/support/reports/export?${expectedParams.toString()}`,
    {
      cache: "no-store",
      credentials: "same-origin",
      headers: new Headers(),
      signal: undefined,
    },
  );
  expect(clicked).toHaveBeenCalledExactlyOnceWith(
    "blob:download",
    "support-volume-2026-11-11.csv",
  );
});

test.each(["The report is still loading.", "The report couldn’t load."])(
  "keeps blocked export focusable with a reason: %s",
  (reason) => {
    render(
      <ReportExportMenu
        items={[{ label: "Created", series }]}
        disabled
        disabledReason={reason}
      />,
    );
    const button = screen.getByRole("button", { name: "Export" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button).toHaveProperty("disabled", false);
    expect(button.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  },
);

test("exports successfully loaded zero-activity buckets", async () => {
  render(
    <ReportExportMenu
      items={[
        {
          label: "Created",
          series: {
            ...series,
            total: 0,
            buckets: [
              { key: "day", label: "Day", value: 0, secondaryValue: null },
            ],
          },
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  await expect(
    screen.findByRole("menuitem", { name: "Created (CSV)" }),
  ).resolves.toBeTruthy();
});
