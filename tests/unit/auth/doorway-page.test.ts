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

  for (const [, name, value] of block.matchAll(/--([a-z-]+):\s*([^;}]+)/g)) {
    found[name!] = value!.trim();
  }

  return Object.fromEntries(TOKENS.map((name) => [name, found[name] ?? ""]));
}

function shared(selector: string): Record<string, string> {
  const css = readFileSync(
    new URL("../../../packages/ui/styles/globals.css", import.meta.url),
    "utf-8",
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

function linear(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function luminance(oklch: string): number {
  const [l, c, h] = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/
    .exec(oklch)!
    .slice(1)
    .map(Number) as [number, number, number];

  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);

  const lms = [
    (l + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    (l - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    (l - 0.0894841775 * a - 1.291485548 * b) ** 3,
  ] as const;

  const rgb = [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2],
  ].map((value) => Math.min(1, Math.max(0, value)));

  const srgb = rgb.map((value) =>
    value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055,
  );

  return (
    0.2126 * linear(srgb[0]!) +
    0.7152 * linear(srgb[1]!) +
    0.0722 * linear(srgb[2]!)
  );
}

function contrast(left: string, right: string): number {
  const [high, low] = [luminance(left), luminance(right)].sort((x, y) => y - x);

  return (high! + 0.05) / (low! + 0.05);
}

describe("AL-2671 N4 2b (issue 2877 item 25): the link page", () => {
  it("ties an error to the password field: the field is marked invalid and described by the hint and the error", () => {
    const html = page("That password can’t be used.");
    const input = /<input type="password"[^>]*>/.exec(html)![0];
    expect(input).toContain('aria-invalid="true"');
    const described = /aria-describedby="([^"]+)"/.exec(input)![1]!.split(" ");
    expect(described).toHaveLength(2);

    for (const id of described) {
      expect(html).toContain(`id="${id}"`);
    }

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

describe("AL-2671 N4 2c item zero: the link page's contrast and focus", () => {
  const rule = (css: string, selector: string) => {
    const start = css.indexOf(`${selector}{`);

    if (start === -1) {
      return "";
    }

    const open = start + selector.length + 1;

    return css.slice(open, css.indexOf("}", open));
  };

  const tokenOf = (declarations: string, property: string) =>
    /var\(--([a-z-]+)\)/.exec(
      declarations.split(";").find((d) => d.startsWith(`${property}:`)) ?? "",
    )?.[1];

  it("draws the password field's border at 3:1 or more and the error text at 4.5:1 or more against the page in both themes, from Core's semantic tokens (item 36)", () => {
    const css = style(page("That password can’t be used."));

    const border = tokenOf(
      rule(css, "input[type=password],input[type=text]"),
      "border",
    );

    const text = tokenOf(rule(css, ".error"), "color");
    expect(border).toBeTruthy();
    expect(text).toBeTruthy();
    const light = tokensOf(/^:root\{([^}]*)\}/.exec(css)![1]!);

    const dark = tokensOf(
      /@media \(prefers-color-scheme:dark\)\{:root\{([^}]*)\}\}/.exec(css)![1]!,
    );

    for (const theme of [light, dark]) {
      expect(
        contrast(theme[border!]!, theme.background!),
        border,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrast(theme[text!]!, theme.background!),
        text,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("puts focus on the password field when the page carries an error, and only then (item 37)", () => {
    const refusedInput = /<input type="password"[^>]*>/.exec(
      page("That password can’t be used."),
    )![0];

    expect(refusedInput).toMatch(/ autofocus(?=[ >])/);
    const cleanInput = /<input type="password"[^>]*>/.exec(page())![0];
    expect(cleanInput).not.toContain("autofocus");
  });
});
