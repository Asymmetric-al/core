// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";

import type { SupportBusinessHours } from "../../../../../../../apps/admin/features/support-hub/types";
import { BusinessHoursForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/business-hours/BusinessHoursForm";

import { supportQueries, supportWriteBody } from "../support-fixture";

function renderHours(hours?: SupportBusinessHours) {
  const { wrapper, fetchSupport } = supportQueries();
  fetchSupport.mockImplementationOnce(async (_path, init) =>
    Response.json({
      businessHours: {
        id: "schedule-1",
        tenantId: "tenant-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        ...supportWriteBody(init),
      },
    }),
  );
  render(<BusinessHoursForm hours={hours} />, { wrapper });

  return fetchSupport;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("blocks reversed intervals and focuses the labelled closing time", async () => {
  const fetchSupport = renderHours();
  fireEvent.change(screen.getByLabelText("Monday closing time"), {
    target: { value: "08:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
  await expect(
    screen.findByText("Closing time must be after opening time."),
  ).resolves.toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByLabelText("Monday closing time"),
    ),
  );
  expect(fetchSupport).not.toHaveBeenCalled();
});

test("blocks a timezone that is not an IANA zone name and saves a valid one", async () => {
  const fetchSupport = renderHours();
  const timezone = screen.getByRole("textbox", { name: "Timezone" });
  fireEvent.change(timezone, { target: { value: "Central time" } });
  fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
  await expect(
    screen.findByText("Enter an IANA timezone, such as America/Chicago."),
  ).resolves.toBeTruthy();
  expect(timezone.getAttribute("aria-invalid")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(timezone));
  expect(fetchSupport).not.toHaveBeenCalled();
  fireEvent.change(timezone, { target: { value: " America/Chicago " } });
  fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
  await waitFor(() => expect(fetchSupport).toHaveBeenCalledOnce());
  const request = fetchSupport.mock.lastCall;
  assert.isDefined(request);
  expect(supportWriteBody(request[1])).toMatchObject({
    timezone: "America/Chicago",
  });
});

test("adds a local-calendar holiday with an empty focused name, handles clear, and trims on save", async () => {
  const fetchSupport = renderHours();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  const name = await screen.findByLabelText<HTMLInputElement>("Holiday 1 name");
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(name.value).toBe("");
  const date = screen.getByLabelText<HTMLInputElement>("Holiday 1 date");
  const today = new Date();
  expect(date.value).toBe(
    [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-"),
  );
  fireEvent.change(date, { target: { value: "" } });
  fireEvent.change(name, { target: { value: "  Office closed  " } });
  fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
  await expect(
    screen.findByText("Choose a valid holiday date."),
  ).resolves.toBeTruthy();
  expect(fetchSupport).not.toHaveBeenCalled();
  fireEvent.change(date, { target: { value: "2026-12-25" } });
  fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
  await waitFor(() =>
    expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
      "/api/admin/support/business-hours",
      expect.objectContaining({ method: "POST" }),
    ),
  );
  const request = fetchSupport.mock.lastCall;
  assert.isDefined(request);
  expect(supportWriteBody(request[1])).toMatchObject({
    holidays: [
      expect.objectContaining({
        label: "Office closed",
        date: "2026-12-25T00:00:00.000Z",
      }),
    ],
  });
});

test("labels holiday removal and blocks missing names and enabled opening times", async () => {
  const fetchSupport = renderHours();
  fireEvent.change(screen.getByLabelText("Monday opening time"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByRole("button", { name: "Remove holiday 1" })).toBeTruthy();
  expect(
    screen.getByLabelText("Holiday 1 name").getAttribute("placeholder"),
  ).toBe("Holiday name");
  fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
  await expect(
    screen.findByText("Enter a holiday name."),
  ).resolves.toBeTruthy();
  const opening = screen.getByLabelText("Monday opening time");
  expect(opening.getAttribute("aria-invalid")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(opening));
  expect(fetchSupport).not.toHaveBeenCalled();
});

test("moves focus to the next holiday, the previous one, then Add as holidays are removed", () => {
  const holiday = (id: string, label: string, day: string) => ({
    id,
    label,
    date: `2026-12-${day}T00:00:00.000Z`,
  });

  const days: SupportBusinessHours["weeklySchedule"][number]["day"][] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
  ];

  renderHours({
    tenantId: "tenant-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    weeklySchedule: days.map((day) => ({
      day,
      enabled: day !== "saturday" && day !== "sunday",
      openTime: "09:00",
      closeTime: "17:00",
    })),
    id: "schedule-1",
    name: "Office",
    timezone: "UTC",
    isDefault: false,
    holidays: [
      holiday("holiday-a", "Christmas Eve", "24"),
      holiday("holiday-b", "Christmas Day", "25"),
      holiday("holiday-c", "Boxing Day", "26"),
    ],
  });

  const remove = (name: string) => {
    const button = screen.getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
  };

  const firstDate = screen.getByLabelText("Holiday 1 date");
  const thirdDate = screen.getByLabelText("Holiday 3 date");

  remove("Remove holiday 2");
  expect(document.activeElement).toBe(thirdDate);
  remove("Remove holiday 2");
  expect(document.activeElement).toBe(firstDate);
  remove("Remove holiday 1");
  expect(screen.queryByLabelText("Holiday 1 date")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Add" }),
  );
});

test("shows each weekday name once per row while every time field keeps its day in its name", () => {
  renderHours();

  const rows = screen
    .getByText("Weekly schedule")
    .parentElement?.querySelectorAll(":scope > ul > li");

  assert.isDefined(rows);
  expect(rows).toHaveLength(7);

  for (const [index, day] of [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ].entries()) {
    const row = rows.item(index);
    expect(row.textContent?.split(day)).toHaveLength(2);
    expect(row.textContent).toContain("Opening time");
    expect(row.textContent).toContain("Closing time");
    expect(screen.getByLabelText(`${day} opening time`)).toBeTruthy();
    expect(screen.getByLabelText(`${day} closing time`)).toBeTruthy();
    expect(screen.getByRole("switch", { name: `Open on ${day}` })).toBeTruthy();
  }
});
