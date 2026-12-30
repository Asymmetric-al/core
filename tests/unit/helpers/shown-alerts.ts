import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

export const shownAlerts = () =>
  screen
    .queryAllByRole("alert")
    .filter((alert) => !alert.hasAttribute("data-ui-sdk-announcer"));

export const findShownAlert = () =>
  waitFor(() => {
    const shown = shownAlerts();
    const [alert] = shown;
    expect(shown).toHaveLength(1);

    if (!alert) {
      throw new Error("No alert is shown");
    }

    return alert;
  });
