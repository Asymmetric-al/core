import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { compile } from "tailwindcss";
import { z } from "zod";

const cssNode = z.object({
  type: z.string(),
  selector: z.string().optional(),
  name: z.string().optional(),
  params: z.string().optional(),
  prop: z.string().optional(),
  value: z.string().optional(),
  get parent(): z.ZodOptional<typeof cssNode> {
    return cssNode.optional();
  },
});

type CssNode = z.infer<typeof cssNode>;

export interface TouchTargetSizes {
  minWidth: number;
  minHeight: number;
}

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const rootRequire = createRequire(path.join(repoRoot, "package.json"));

const postcss: unknown = createRequire(
  rootRequire.resolve("@tailwindcss/postcss"),
)("postcss");

const parse = z
  .function({ input: [z.string()] })
  .parse(Object.getOwnPropertyDescriptor(postcss, "parse")?.value);

const declarationVisitor = z.function({
  input: [cssNode, z.number().optional()],
});

const sheetSchema = z.object({
  walkDecls: z.function({ input: [declarationVisitor] }),
});

function declarations(css: string) {
  const sheet = parse(css);
  const { walkDecls } = sheetSchema.parse(sheet);
  const result: CssNode[] = [];

  walkDecls.call(sheet, (node) => {
    result.push(node);
  });

  return result;
}

const globals = declarations(
  readFileSync(path.join(repoRoot, "packages/ui/styles/globals.css"), "utf-8"),
);

let compiler: ReturnType<typeof compile> | undefined;

function tailwind() {
  compiler ??= compile('@import "tailwindcss";', {
    base: repoRoot,
    loadStylesheet: async (id, base) => {
      const file = id.startsWith(".")
        ? path.resolve(base, id)
        : rootRequire.resolve(
            id === "tailwindcss" ? "tailwindcss/index.css" : id,
          );

      return {
        path: file,
        base: path.dirname(file),
        content: readFileSync(file, "utf-8"),
      };
    },
  });

  return compiler;
}

function context(decl: CssNode) {
  const media: string[] = [];
  const selectors: string[] = [];

  for (let node = decl.parent; node && node.type !== "root";) {
    if (node.type === "atrule" && node.name === "media") {
      media.push(node.params ?? "");
    }

    if (node.type === "rule") {
      selectors.unshift(node.selector ?? "");
    }

    node = node.parent;
  }

  let selector = "";

  for (const part of selectors) {
    if (!selector) {
      selector = part;
    } else if (part.includes("&")) {
      selector = part.replaceAll("&", `:is(${selector})`);
    } else {
      selector = `${selector} ${part}`;
    }
  }

  return { selector, coarse: media.some((m) => m.includes("pointer: coarse")) };
}

function matches(element: Element, selector: string) {
  try {
    return element.matches(selector);
  } catch {
    // Pseudo-element selectors (scrollbars, file buttons) never match an element.
    return false;
  }
}

/**
 * The largest min-width and min-height declared for `target` by the shared
 * stylesheet and the Tailwind classes on it and its ancestors (up to
 * `scope`): `coarse` counts rules inside a `pointer: coarse` query, `fine`
 * every other rule. It does not model the cascade, so a later, smaller
 * declaration is not seen; the Base UI compliance suite measures the real box.
 */
export async function touchTargetSizes(
  target: Element,
  scope: Element,
): Promise<{ coarse: TouchTargetSizes; fine: TouchTargetSizes }> {
  const classes = new Set<string>();

  for (let node: Element | null = target; node; node = node.parentElement) {
    node.classList.forEach((name) => {
      classes.add(name);
    });

    if (node === scope) {
      break;
    }
  }

  const utilities = declarations((await tailwind()).build([...classes]));
  const tokens = new Map<string, string>();

  for (const sheet of [globals, utilities]) {
    sheet.forEach((decl) => {
      if (decl.prop?.startsWith("--")) {
        tokens.set(decl.prop, decl.value ?? "");
      }
    });
  }

  const toPx = (raw: string): number => {
    const value = raw.trim();
    const token = /^var\((--[\w-]+)\)$/.exec(value);

    if (token?.[1] !== undefined) {
      return toPx(tokens.get(token[1]) ?? "");
    }

    const spacing = /^calc\(var\(--spacing\) \* ([\d.]+)\)$/.exec(value);

    if (spacing) {
      return toPx(tokens.get("--spacing") ?? "") * Number(spacing[1]);
    }

    const length = /^([\d.]+)(px|rem)$/.exec(value);

    if (length) {
      return Number(length[1]) * (length[2] === "rem" ? 16 : 1);
    }

    if (value === "0") {
      return 0;
    }

    throw new Error(`Unsupported length: "${raw}"`);
  };

  const sizes = {
    coarse: { minWidth: 0, minHeight: 0 },
    fine: { minWidth: 0, minHeight: 0 },
  };

  for (const sheet of [globals, utilities]) {
    sheet.forEach((decl) => {
      if (decl.prop !== "min-width" && decl.prop !== "min-height") {
        return;
      }

      const key = decl.prop === "min-width" ? "minWidth" : "minHeight";
      const { selector, coarse } = context(decl);

      if (!selector || !matches(target, selector)) {
        return;
      }

      const bucket = coarse ? sizes.coarse : sizes.fine;
      bucket[key] = Math.max(bucket[key], toPx(decl.value ?? ""));
    });
  }

  return sizes;
}
