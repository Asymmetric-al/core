import { readFileSync, readdirSync } from "node:fs";
import nodePath from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const sourceRoot = process.cwd();

function read(file: string) {
  return readFileSync(nodePath.resolve(sourceRoot, file), "utf-8");
}

function parse(file: string, text = read(file)) {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
}

function walkFiles(directory: string): string[] {
  return readdirSync(nodePath.resolve(sourceRoot, directory), {
    withFileTypes: true,
  }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") {
      return [];
    }

    const path = `${directory}/${entry.name}`;

    if (entry.isDirectory()) {
      return walkFiles(path);
    }

    return path.endsWith(".tsx") ? [path] : [];
  });
}

function openingFor(node: ts.Node) {
  if (ts.isJsxElement(node)) {
    return node.openingElement;
  }

  return ts.isJsxSelfClosingElement(node) ? node : null;
}

describe("Base UI overlay consumer semantics", () => {
  it.each([".agents", ".cursor", ".claude"])(
    "keeps the %s copied data-table triggers on Base UI render composition",
    (directory) => {
      const source = parse(
        `${directory}/skills/shadcn-ui/examples/data-table.tsx`,
      );

      const invalid: number[] = [];

      function visit(node: ts.Node) {
        const opening = openingFor(node);

        if (opening?.tagName.getText(source) === "DropdownMenuTrigger") {
          const names = new Set(
            opening.attributes.properties.flatMap((property) =>
              ts.isJsxAttribute(property)
                ? [property.name.getText(source)]
                : [],
            ),
          );

          if (!names.has("render") || names.has("asChild")) {
            invalid.push(
              source.getLineAndCharacterOfPosition(opening.getStart()).line + 1,
            );
          }
        }

        ts.forEachChild(node, visit);
      }

      visit(source);
      expect(invalid).toEqual([]);
    },
  );

  it("keeps every menu label in the group that owns its section", () => {
    const invalid: string[] = [];

    for (const file of [
      ...walkFiles("apps"),
      ...walkFiles("packages"),
      ".agents/skills/shadcn-ui/examples/data-table.tsx",
      ".cursor/skills/shadcn-ui/examples/data-table.tsx",
      ".claude/skills/shadcn-ui/examples/data-table.tsx",
    ]) {
      if (file === "packages/ui/components/shadcn/menubar.tsx") {
        continue;
      }

      const text = read(file);

      if (!/(?:DropdownMenu|ContextMenu|Menubar)Label/.test(text)) {
        continue;
      }

      const source = parse(file, text);

      const visit = (node: ts.Node) => {
        const opening = openingFor(node);

        const family = opening
          ? /^(DropdownMenu|ContextMenu|Menubar)Label$/.exec(
              opening.tagName.getText(source),
            )?.[1]
          : undefined;

        if (family) {
          let parent: ts.Node | undefined = node.parent;

          while (
            parent !== undefined &&
            !(
              ts.isJsxElement(parent) &&
              [`${family}Group`, `${family}RadioGroup`].includes(
                parent.openingElement.tagName.getText(source),
              )
            )
          ) {
            parent = parent.parent;
          }

          if (
            parent === undefined ||
            !new RegExp(
              `<${family}(?:Item|CheckboxItem|RadioItem|SubTrigger)\\b`,
            ).test(parent.getText(source))
          ) {
            invalid.push(
              `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
            );
          }
        }

        ts.forEachChild(node, visit);
      };

      visit(source);
    }

    expect(invalid).toEqual([]);
  });

  it("names icon-only popup triggers throughout product sources", () => {
    const invalid: string[] = [];

    for (const file of [...walkFiles("apps"), ...walkFiles("packages")]) {
      const text = read(file);

      if (
        !/(?:DropdownMenu|Dialog|Sheet|Popover|Drawer|Tooltip)Trigger/.test(
          text,
        )
      ) {
        continue;
      }

      const source = parse(file, text);

      const visit = (node: ts.Node) => {
        const opening = openingFor(node);

        if (
          opening &&
          /^(DropdownMenu|Dialog|Sheet|Popover|Drawer|Tooltip)Trigger$/.test(
            opening.tagName.getText(source),
          )
        ) {
          const render = opening.attributes.properties.find(
            (attribute): attribute is ts.JsxAttribute =>
              ts.isJsxAttribute(attribute) &&
              attribute.name.getText(source) === "render",
          );

          const target =
            render?.initializer && ts.isJsxExpression(render.initializer)
              ? render.initializer.expression
              : null;

          if (target && ts.isJsxElement(target)) {
            const children = target.children.filter(
              (child) => !ts.isJsxText(child) || child.text.trim(),
            );

            if (
              ((children.length === 1 &&
                children[0] !== undefined &&
                ts.isJsxSelfClosingElement(children[0]) &&
                /^(MoreHorizontal(?:Icon)?|ArrowDownUp|Filter)$/.test(
                  children[0].tagName.getText(source),
                )) ||
                target
                  .getText(source)
                  .includes('className="hidden sm:inline capitalize"')) &&
              !/aria-label(?:ledby)?=/.test(opening.getText(source))
            ) {
              invalid.push(
                `${file}:${source.getLineAndCharacterOfPosition(opening.getStart()).line + 1}`,
              );
            }
          }
        }

        ts.forEachChild(node, visit);
      };

      visit(source);
    }

    expect(invalid).toEqual([]);
  });

  it.each([
    "apps/admin/app/(app)/pdf/page-client.tsx",
    "apps/missionary/app/profile/profile-primitives.tsx",
  ])("names tooltip controls independently of visual hints in %s", (file) => {
    const source = parse(file);
    const unnamed: number[] = [];

    function visit(node: ts.Node) {
      const opening = openingFor(node);

      if (
        opening?.tagName.getText(source) === "TooltipTrigger" &&
        !/aria-label(?:ledby)?=/.test(opening.getText(source))
      ) {
        unnamed.push(
          source.getLineAndCharacterOfPosition(opening.getStart()).line + 1,
        );
      }

      ts.forEachChild(node, visit);
    }

    visit(source);
    expect(unnamed).toEqual([]);
  });
});
