// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import FeedLoading from "../../../apps/donor/app/(dashboard)/donor-dashboard/feed/loading";
import PledgesLoading from "../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/loading";
import SettingsLoading from "../../../apps/donor/app/(dashboard)/donor-dashboard/settings/loading";
import WalletLoading from "../../../apps/donor/app/(dashboard)/donor-dashboard/wallet/loading";
import TasksLoading from "../../../apps/missionary/app/tasks/loading";

afterEach(cleanup);

test.each([
  ["Loading updates", FeedLoading],
  ["Loading recurring gifts", PledgesLoading],
  ["Loading settings", SettingsLoading],
  ["Loading payment methods", WalletLoading],
  ["Loading tasks", TasksLoading],
])("the route fallback exposes one status named %s", (name, Loading) => {
  render(<Loading />);

  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(screen.getByRole("status", { name })).toBeTruthy();
});

test("update placeholders are not articles", () => {
  render(<FeedLoading />);

  expect(screen.queryAllByRole("article")).toHaveLength(0);
});
