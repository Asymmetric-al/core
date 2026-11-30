import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { renderDoorway } from "../../../packages/api/src/auth/doorway-page";

const TOKENS = [
  "background",
  "foreground",
  "muted-foreground",
  "border",
  "input",
  "ring",
  "primary",
  "primary-foreground",
  "destructive",
  "radius",
];

function tokensOf(block: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, name, value] of block.matchAll(/--([a-z-]+):\s*([^;}]+)/g))
    found[name!] = value!.trim();
  return Object.fromEntries(TOKENS.map((name) => [name, found[name] ?? ""]));
}

function shared(selector: string): Record<string, string> {
  const css = readFileSync(
    new URL("../../../packages/ui/styles/globals.css", import.meta.url),
    "utf8",
  );
  const blocks = [...css.matchAll(/^([^\s{][^{]*)\{([\s\S]*?)^\}/gm)].filter(
    ([, head, body]) =>
      head!.trim() === selector && body!.includes("--background:"),
  );
  expect(blocks).toHaveLength(1);
  return tokensOf(blocks[0]![2]!);
}

const page = (error?: string) =>
  renderDoorway(
    {
      title: "Choose a new password",
      message: "Enter the new password for your account.",
      form: {
        action: "/auth/link/selector",
        csrf: "csrf",
        step: "password",
        button: "Save new password",
        password: { label: "New password", hint: "At least 8 characters." },
        error,
      },
    },
    "nonce",
  );

const style = (html: string) =>
  /<style nonce="nonce">([\s\S]*?)<\/style>/.exec(html)![1]!;

describe("AL-2671 N4 2b (issue 2877 item 25): the link page", () => {
  it("ties an error to the password field: the field is marked invalid and described by the hint and the error", () => {
    const html = page("That password can’t be used.");
    const input = /<input type="password"[^>]*>/.exec(html)![0];
    expect(input).toContain('aria-invalid="true"');
    const described = /aria-describedby="([^"]+)"/.exec(input)![1]!.split(" ");
    expect(described).toHaveLength(2);
    for (const id of described) expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(
      new RegExp(`<p id="${described[1]}" class="error" role="alert">`),
    );
  });

  it("describes a password field without an error by its hint alone, and never marks it invalid", () => {
    const html = page();
    const input = /<input type="password"[^>]*>/.exec(html)![0];
    expect(input).not.toContain("aria-invalid");
    const described = /aria-describedby="([^"]+)"/.exec(input)![1]!;
    expect(described.split(" ")).toHaveLength(1);
    expect(html).toContain(`<p id="${described}">At least 8 characters.</p>`);
  });

  it("uses the shared Maia semantic tokens of packages/ui for light and dark, and shows keyboard focus with the ring token", () => {
    const css = style(page());
    const light = /^:root\{([^}]*)\}/.exec(css)![1]!;
    const dark =
      /@media \(prefers-color-scheme:dark\)\{:root\{([^}]*)\}\}/.exec(css)![1]!;
    expect(tokensOf(light)).toEqual(shared(":root"));
    expect(tokensOf(dark)).toEqual({
      ...shared(".dark"),
      radius: shared(":root").radius,
    });
    expect(css).toContain(":focus-visible{outline:2px solid var(--ring)");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
