// @vitest-environment jsdom
import { expect, test } from "vitest";

test("the test DOM preserves pointer identity and device type for pointer interactions", () => {
  const event = new PointerEvent("pointerdown", {
    pointerId: 7,
    pointerType: "pen",
  });

  expect(event).toBeInstanceOf(MouseEvent);
  expect(event.pointerId).toBe(7);
  expect(event.pointerType).toBe("pen");
});
