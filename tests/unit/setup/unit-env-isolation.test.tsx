// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

const RENDERED = "Rendered by the first test";
const STORED = "unit-env-isolation";

describe("the unit setup isolates the tests in one file", () => {
  it("renders an element and stores a key", () => {
    render(<p>{RENDERED}</p>);
    localStorage.setItem(STORED, "first test");

    expect(screen.getByText(RENDERED)).toBeTruthy();
    expect(localStorage.getItem(STORED)).toBe("first test");
  });

  it("starts without the element the first test rendered", () => {
    expect(screen.queryByText(RENDERED)).toBeNull();
  });

  it("starts without the key the first test stored", () => {
    expect(localStorage.getItem(STORED)).toBeNull();
    expect(localStorage).toHaveLength(0);
  });
});
