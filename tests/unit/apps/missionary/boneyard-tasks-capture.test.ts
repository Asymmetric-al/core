import { expect, test } from "vitest";

import { metadata } from "../../../../apps/missionary/app/boneyard/tasks/layout";
import * as tasksPage from "../../../../apps/missionary/app/boneyard/tasks/page";

test("the tasks capture route describes itself as a skeleton capture, not as archived tasks", () => {
  expect(Object.keys(tasksPage)).toEqual(["default"]);
  expect(metadata.title).toBe("Boneyard tasks");
  expect(metadata.description).toBe(
    "Capture route for the missionary tasks skeleton snapshot.",
  );
  expect(metadata.robots).toEqual({
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  });
});
