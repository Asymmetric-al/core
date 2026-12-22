import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import parser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import { assert, afterAll, describe, expect, it } from "vitest";

import { fixtureConfig } from "./support/design-system-config";

function compareRuleIds(a: string | null, b: string | null) {
  const left = String(a);
  const right = String(b);

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

const PLUGIN_FILE_CACHE_MS = 1000;
const outliveFileCache = () => delay(PLUGIN_FILE_CACHE_MS + 100);

const root = process.cwd();
const uiConfig = path.join(root, "tooling/quality/eslint-ui.config.mjs");

const workspaces = [
  "apps/admin",
  "apps/donor",
  "apps/missionary",
  "apps/factory-console",
  "packages/ui",
  "packages/missionary",
];

// The operator Console keeps its App Router under src/app.
const appRouterRoot = (workspace: string) =>
  workspace === "apps/factory-console" ? "src/app" : "app";

const linters = new Map<string, ESLint>();

function actualLinter(workspace?: string) {
  const cwd = workspace ? path.join(root, workspace) : root;
  let eslint = linters.get(cwd);

  if (!eslint) {
    eslint = new ESLint({
      cwd,
      overrideConfigFile: uiConfig,
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false } },
      },
    });
    linters.set(cwd, eslint);
  }

  return eslint;
}

function consumerPath(workspace: string) {
  return path.join(
    root,
    workspace,
    workspace.startsWith("apps/")
      ? `${appRouterRoot(workspace)}/design-system-resolution-probe.tsx`
      : "components/consumer/design-system-resolution-probe.tsx",
  );
}

function messagesFor(result: ESLint.LintResult, rule = "shadcn/no-restyle") {
  return result.messages.filter((message) => message.ruleId === rule);
}

const fixture = mkdtempSync(
  path.join(os.tmpdir(), "core-design-system-resolution-"),
);

function write(relative: string, source: string) {
  const filename = path.join(fixture, relative);
  mkdirSync(path.dirname(filename), { recursive: true });
  writeFileSync(filename, source);

  return filename;
}

function copy(relative: string) {
  const target = path.join(fixture, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(path.join(root, relative), target, { recursive: true });
}

for (const relative of [
  "package.json",
  "apps/donor/package.json",
  "apps/donor/tsconfig.json",
  "apps/donor/app/globals.css",
  "packages/ui/package.json",
  "packages/ui/tsconfig.json",
  "packages/ui/components.json",
  "packages/ui/index.ts",
  "packages/ui/components/shadcn/index.ts",
  "packages/ui/components/shadcn/button.ts",
  "packages/ui/components/shadcn/button-component.tsx",
  "packages/ui/components/shadcn/button-variants.ts",
  "packages/ui/components/shadcn/card.tsx",
  "packages/ui/components/shadcn/tooltip.tsx",
  "packages/ui/components/shadcn/dialog.tsx",
  "packages/ui/components/shadcn/collapsible.tsx",
  "packages/ui/components/shadcn/field.tsx",
  "packages/ui/components/shadcn/label.tsx",
  "packages/ui/components/shadcn/separator.tsx",
  "packages/ui/lib/utils.ts",
  "packages/ui/styles/globals.css",
]) {
  copy(relative);
}

function linkPackage(name: string, target: string) {
  const destination = path.join(fixture, "node_modules", name);
  mkdirSync(path.dirname(destination), { recursive: true });
  symlinkSync(target, destination, "junction");
}

linkPackage("@asym/ui", path.join(fixture, "packages/ui"));

for (const name of [
  "tailwindcss",
  "tw-animate-css",
  "@tailwindcss/typography",
  "@react-email/editor",
  "@base-ui/react",
  "@asym/typescript-config",
]) {
  const candidate = [
    path.join(root, "node_modules", name),
    path.join(root, "packages/ui/node_modules", name),
  ].find(existsSync);

  if (!candidate) {
    throw new Error(
      `Cannot construct the installed Core fixture: ${name} is missing`,
    );
  }

  linkPackage(name, realpathSync(candidate));
}

write(
  "apps/donor/components/ordinary.tsx",
  "export function Button({ className }: { className?: string }) { return <button className={className} />; }",
);

write(
  "apps/donor/components/forwarded.tsx",
  'import { Button } from "@asym/ui/components/shadcn/button"; export function Forwarded({ className, ...props }) { return <Button className={className} {...props} />; }',
);

write(
  "apps/donor/components/reexport.ts",
  'export { Button as Action } from "@asym/ui/components/shadcn/button"; export { Button as Ordinary } from "./ordinary";',
);

write(
  "apps/donor/components/commented-reexport.ts",
  `export {
    /* Shared control */ Button as Action,
    // Another public name for the same control.
    Button as SecondaryAction,
  } from "@asym/ui/components/shadcn/button";
  export { /* Unrelated component */ Button as Ordinary } from "./ordinary";
  export { /* Content typography */ CardTitle as Heading } from "@asym/ui/components/shadcn/card";`,
);

const fixtureLinter = new ESLint({
  cwd: fixture,
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ["**/*.tsx"],
      languageOptions: {
        parser,
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
    },
    ...fixtureConfig(fixture),
  ],
});

afterAll(() => rmSync(fixture, { recursive: true, force: true }));

let sequence = 0;

async function lintFixture(source: string, workspace = "apps/donor") {
  const filename = write(
    `${workspace}/components/consumer/probe-${sequence++}.tsx`,
    source,
  );

  const [result] = await fixtureLinter.lintFiles([filename]);
  assert.isDefined(result, filename);

  return result;
}

describe("Core component resolution through actual ESLint configurations", () => {
  it.each(workspaces)(
    "protects deep, barrel and renamed imports equally from root and %s",
    async (workspace) => {
      for (const specifier of [
        "@asym/ui/components/shadcn/button",
        "@asym/ui/components/shadcn",
        "@asym/ui",
      ]) {
        const source = `import { Button as Action } from "${specifier}"; export const Probe = () => <Action className="p-8" />;`;
        const filePath = consumerPath(workspace);

        const [local] = await actualLinter(workspace).lintText(source, {
          filePath,
        });

        const [fromRoot] = await actualLinter().lintText(source, { filePath });
        assert.isDefined(local);
        assert.isDefined(fromRoot);
        expect(messagesFor(local), `${workspace}: ${specifier}`).toHaveLength(
          1,
        );

        const decision = ({
          ruleId,
          messageId,
          severity,
          line,
          column,
        }: ESLint.LintResult["messages"][number]) => ({
          ruleId,
          messageId,
          severity,
          line,
          column,
        });

        expect(messagesFor(fromRoot).map(decision)).toEqual(
          messagesFor(local).map(decision),
        );
        expect(messagesFor(local)[0]?.message).toContain("icon-xs");
      }
    },
  );

  it("does not label unrelated root auth exports as canonical shadcn primitives", async () => {
    const eslint = actualLinter("apps/donor");
    const filePath = consumerPath("apps/donor");

    const [auth] = await eslint.lintText(
      'import { AuthCardHeader } from "@asym/ui"; export const Probe = () => <AuthCardHeader className="p-4 bg-primary"/>;',
      { filePath },
    );

    assert.isDefined(auth);

    expect(
      auth.messages.filter((message) => message.ruleId?.startsWith("shadcn/")),
    ).toEqual([]);

    const [invalid] = await eslint.lintText(
      'import { AuthCardHeader } from "@asym/ui"; export const Probe = () => <AuthCardHeader className="bg-zinc-500 p-[13px] hovr:flex" style={{width:13}}/>;',
      { filePath },
    );

    assert.isDefined(invalid);

    expect(messagesFor(invalid)).toEqual([]);
    expect(
      invalid.messages
        .filter((message) => message.ruleId?.startsWith("shadcn/"))
        .map((message) => message.ruleId)
        .sort(compareRuleIds),
    ).toEqual([
      "shadcn/no-arbitrary-values",
      "shadcn/no-inline-styles",
      "shadcn/no-raw-colors",
      "shadcn/no-unknown-classes",
    ]);
  });

  it("allows the actual Button authoring focus, press and CVA implementation", async () => {
    const [result] = await actualLinter("packages/ui").lintFiles([
      path.join(root, "packages/ui/components/shadcn/button-component.tsx"),
    ]);

    assert.isDefined(result);
    expect(
      result.messages.filter((message) =>
        message.ruleId?.startsWith("shadcn/"),
      ),
    ).toEqual([]);
  });

  it("recognizes the real internal UI alias", async () => {
    const result = await lintFixture(
      'import { Button as Action } from "@/components/shadcn/button"; export const Probe = () => <Action className="p-8" />;',
      "packages/ui",
    );

    expect(messagesFor(result)).toHaveLength(1);
    expect(messagesFor(result)[0]?.message).toContain("<Button>");
  });

  it("follows shared bindings through a mixed physical barrel and className forwarding", async () => {
    const result = await lintFixture(
      'import { Forwarded } from "../forwarded"; import { Action, Ordinary } from "../reexport"; export const Probe = () => <><Forwarded className="p-8"/><Action className="p-8"/><Ordinary className="p-8"/></>;',
    );

    expect(messagesFor(result)).toHaveLength(2);
    expect(
      messagesFor(result).every((message) =>
        message.message.includes("icon-xs"),
      ),
    ).toBe(true);
    expect(messagesFor(result)[0]?.message).toContain(
      "forwards className to <Button>",
    );
  });

  it("does not identify an unrelated component by its familiar Button name", async () => {
    const result = await lintFixture(
      'import { Button } from "../ordinary"; export const Probe = () => <Button className="bg-primary p-8" />;',
    );

    expect(messagesFor(result)).toEqual([]);
  });

  it("retains component ownership through commented barrel export lists", async () => {
    const result = await lintFixture(
      'import { Action, SecondaryAction, Ordinary, Heading } from "../commented-reexport"; export const Probe = () => <><Action className="p-8"/><SecondaryAction className="p-8"/><Ordinary className="p-8"/><Heading className="text-xl"/></>;',
    );

    expect(messagesFor(result)).toHaveLength(2);
    expect(
      messagesFor(result).every(
        (message) =>
          message.message.includes("<Button>") &&
          message.message.includes("icon-xs"),
      ),
    ).toBe(true);
  });

  it("allows Core variants and compact sizes without consumer restyling", async () => {
    const result = await lintFixture(
      'import { Button } from "@asym/ui/components/shadcn/button"; export const Probe = () => <><Button variant="outline" size="xs"/><Button variant="maia" size="icon-xs" className="mt-4"/><Button variant="ghost" size="icon-sm"/></>;',
    );

    expect(result.messages).toEqual([]);
  });

  it("keeps owned control dimensions, focus and press behavior protected", async () => {
    for (const className of [
      "h-12",
      "size-12",
      "focus-visible:ring-0",
      "active:scale-95",
      "hover:translate-y-1",
    ]) {
      const result = await lintFixture(
        `import { Button } from "@asym/ui/components/shadcn/button"; export const Probe = () => <Button className="${className}"/>;`,
      );

      expect(messagesFor(result), className).toHaveLength(1);
    }
  });

  it("accepts complete conditionals, constants, cn and received className/style", async () => {
    const result = await lintFixture(
      'import { Button } from "@asym/ui/components/shadcn/button"; import { cn } from "@asym/ui/lib/utils"; const placement="mt-4"; export function Forwarded({wide,className,style,...props}){return <Button className={cn(placement,wide ? "w-full" : "max-w-full",className)} style={style} {...props}/>;}',
    );

    expect(result.messages).toEqual([]);
  });

  it("checks CVA definitions without pretending a produced variant function is a merge helper", async () => {
    const valid = await lintFixture(
      'import { cva } from "class-variance-authority"; import { buttonVariants } from "@asym/ui/components/shadcn/button"; const variants=cva("bg-primary",{variants:{tone:{muted:"text-muted-foreground"}}}); export const Probe=()=> <a className={buttonVariants({variant:"link"})}>Read</a>;',
    );

    expect(valid.messages).toEqual([]);

    const invalid = await lintFixture(
      'import { cva } from "class-variance-authority"; const variants=cva("bg-zinc-500"); export const Probe=()=> <div/>;',
    );

    expect(messagesFor(invalid, "shadcn/no-raw-colors")).toHaveLength(1);

    const opaque = await lintFixture(
      'import { Button,buttonVariants } from "@asym/ui/components/shadcn/button"; export const Probe=()=> <Button className={buttonVariants({variant:"outline"})}/>;',
    );

    expect(messagesFor(opaque, "shadcn/require-static-classes")).toHaveLength(
      1,
    );
  });

  it("checks safe Base UI composition on the rendered component", async () => {
    const valid = await lintFixture(
      'import { Button } from "@asym/ui/components/shadcn/button"; import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export const Probe=()=> <DialogTrigger render={<Button variant="outline" size="icon-xs"/>}/>;',
    );

    expect(valid.messages).toEqual([]);

    const invalid = await lintFixture(
      'import { Button } from "@asym/ui/components/shadcn/button"; import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export const Probe=()=> <DialogTrigger render={<Button className="p-8"/>}/>;',
    );

    expect(messagesFor(invalid)).toHaveLength(1);
    expect(messagesFor(invalid)[0]?.message).toContain("<Button>");
  });

  it("attributes caller classes to the actual Base UI rendered Button", async () => {
    // The trigger forwards these classes to Button. Diagnostics must name its
    // real owner and size API, rather than suggesting a new trigger contract.
    const result = await lintFixture(
      'import { Button } from "@asym/ui/components/shadcn/button"; import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export const Probe=()=> <DialogTrigger render={<Button/>} className="p-8"/>;',
    );

    expect(messagesFor(result)).toHaveLength(1);
    expect(messagesFor(result)[0]?.message).toContain("<Button>");
    expect(messagesFor(result)[0]?.message).toContain("icon-xs");
  });

  it("keeps native render presentation caller-owned only for proven classless Base UI wrappers", async () => {
    const result = await lintFixture(
      'import { TooltipTrigger } from "@asym/ui/components/shadcn/tooltip"; import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; import { buttonVariants } from "@asym/ui/components/shadcn/button"; export const Probe=()=> <><TooltipTrigger render={<a className={buttonVariants({variant:"link"})}/>}/><DialogTrigger render={<button className="px-2 text-sm bg-primary"/>}/></>;',
    );

    expect(result.messages).toEqual([]);

    const invalid = await lintFixture(
      'import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export const Probe=()=> <DialogTrigger render={<button className="bg-zinc-500 p-[13px] hovr:flex" style={{width:13}}/>}/>;',
    );

    expect(messagesFor(invalid)).toEqual([]);
    expect(
      invalid.messages.map((message) => message.ruleId).sort(compareRuleIds),
    ).toEqual([
      "shadcn/no-arbitrary-values",
      "shadcn/no-inline-styles",
      "shadcn/no-raw-colors",
      "shadcn/no-unknown-classes",
    ]);
  });

  it("recognizes the real parenthesized classless Collapsible trigger", async () => {
    const result = await lintFixture(
      'import { CollapsibleTrigger } from "@asym/ui/components/shadcn/collapsible"; export const View=()=> <CollapsibleTrigger render={<button className="px-2 py-4 text-sm bg-primary"/>}/>;',
    );

    expect(result.messages).toEqual([]);

    const opaque = await lintFixture(
      'import { CollapsibleTrigger } from "@asym/ui/components/shadcn/collapsible"; export const View=()=> <CollapsibleTrigger render={<Unknown className="p-8"/>}/>;',
    );

    expect(messagesFor(opaque)).toHaveLength(1);
  });

  it("protects styled ButtonLink composition while retaining its supported variant API", async () => {
    const valid = await lintFixture(
      'import { ButtonLink } from "@asym/ui/components/shadcn/button"; import { TooltipTrigger } from "@asym/ui/components/shadcn/tooltip"; export const View=()=> <TooltipTrigger render={<ButtonLink href="/pages" variant="ghost" size="icon-sm"/>}/>;',
    );

    expect(valid.messages).toEqual([]);

    const invalid = await lintFixture(
      'import { ButtonLink } from "@asym/ui/components/shadcn/button"; import { TooltipTrigger } from "@asym/ui/components/shadcn/tooltip"; export const View=()=> <TooltipTrigger render={<ButtonLink href="/pages" className="p-8"/>}/>;',
    );

    expect(messagesFor(invalid)).toHaveLength(1);
    expect(messagesFor(invalid)[0]?.message).toContain("<ButtonLink>");
  });

  it("retains a styled owner's protection on its native render target", async () => {
    const result = await lintFixture(
      'import { Button } from "@asym/ui/components/shadcn/button"; export const Probe=()=> <Button render={<a className="p-8"/>}/>;',
    );

    expect(messagesFor(result)).toHaveLength(1);
    expect(messagesFor(result)[0]?.message).toContain("<Button>");
  });

  it("invalidates classless-owner proof when its own implementation gains styling", async () => {
    const file = path.join(fixture, "packages/ui/components/shadcn/dialog.tsx");
    const source = readFileSync(file, "utf-8");

    const probe =
      'import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export const Probe=()=> <DialogTrigger render={<button className="p-8"/>}/>;';

    expect(messagesFor(await lintFixture(probe))).toEqual([]);

    try {
      writeFileSync(
        file,
        source.replace(
          'data-slot="dialog-trigger" {...props}',
          'data-slot="dialog-trigger" className="p-2" {...props}',
        ),
      );
      await outliveFileCache();
      const result = await lintFixture(probe);
      expect(messagesFor(result)).toHaveLength(1);
      expect(messagesFor(result)[0]?.message).toContain("<DialogTrigger>");
    } finally {
      writeFileSync(file, source);
      await outliveFileCache();
    }
  });

  it("retains conservative protection for an unresolved custom render component", async () => {
    const result = await lintFixture(
      'import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export const Probe=()=> <DialogTrigger render={<Unknown className="p-8"/>}/>;',
    );

    expect(messagesFor(result)).toHaveLength(1);
  });

  it("does not infer classless ownership through an unknown higher-order component", async () => {
    const file = path.join(fixture, "packages/ui/components/shadcn/dialog.tsx");
    const source = readFileSync(file, "utf-8");

    try {
      writeFileSync(
        file,
        source.replace(
          /function DialogTrigger\(\{ \.\.\.props \}: DialogPrimitive.Trigger.Props\) \{[\s\S]*?\n\}/,
          'const DialogTrigger = decorate(({ ...props }: DialogPrimitive.Trigger.Props) => { return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />; });',
        ),
      );
      await outliveFileCache();

      const result = await lintFixture(
        'import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export const Probe=()=> <DialogTrigger render={<button className="p-8"/>}/>;',
      );

      expect(messagesFor(result)).toHaveLength(1);
    } finally {
      writeFileSync(file, source);
      await outliveFileCache();
    }
  });

  it.each([
    'import { Dialog as props } from "@base-ui/react/dialog"; export function Probe({ ...props }) { return <props.Trigger data-slot="probe" {...props} />; }',
    'import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"; export const Probe = function DialogPrimitive({ ...props }) { return <DialogPrimitive.Trigger data-slot="probe" {...props} />; };',
  ])(
    "rejects lexical shadowing of the imported primitive: %s",
    async (source) => {
      const name = `shadow-${sequence++}`;
      write(`packages/ui/components/shadcn/${name}.tsx`, source);

      const result = await lintFixture(
        `import { Probe } from "@asym/ui/components/shadcn/${name}"; export const View=()=> <Probe render={<button className="p-8"/>}/>;`,
      );

      expect(messagesFor(result)).toHaveLength(1);
    },
  );

  it("preserves raw Base UI namespace provenance through aliased shared re-exports", async () => {
    write(
      "apps/donor/components/headless-field.ts",
      'export { FieldPrimitive as Raw } from "@asym/ui/components/shadcn/field";',
    );

    for (const [specifier, imported] of [
      ["@asym/ui/components/shadcn/field", "FieldPrimitive"],
      ["../headless-field", "Raw"],
    ]) {
      const result = await lintFixture(
        `import { ${imported} as Headless } from "${specifier}"; export const View=()=> <Headless.Label className="text-sm font-medium text-foreground"/>;`,
      );

      expect(result.messages).toEqual([]);
    }

    const styled = await lintFixture(
      'import { FieldLabel as Heading } from "@asym/ui/components/shadcn/field"; export const View=()=> <Heading className="text-xl"/>;',
    );

    expect(messagesFor(styled)).toHaveLength(1);
  });

  it("keeps local namespace members attached to their styled owner", async () => {
    write(
      "packages/ui/components/shadcn/local-controls.ts",
      'export * as Controls from "./button";',
    );

    const result = await lintFixture(
      'import { Controls } from "@asym/ui/components/shadcn/local-controls"; export const View=()=> <Controls.Button className="p-8"/>;',
    );

    expect(messagesFor(result)).toHaveLength(1);
    expect(messagesFor(result)[0]?.message).toContain("<Button>");
    expect(messagesFor(result)[0]?.message).toContain("icon-xs");
  });

  it("does not treat arbitrary external namespace re-exports as raw Base UI", async () => {
    write(
      "node_modules/@fixture/styled-controls/package.json",
      JSON.stringify({
        name: "@fixture/styled-controls",
        exports: "./index.tsx",
      }),
    );
    write(
      "node_modules/@fixture/styled-controls/index.tsx",
      "export function Trigger({className, ...props}) { return <button className={className} {...props}/>; }",
    );
    write(
      "packages/ui/components/shadcn/external-controls.ts",
      'export * as ExternalControls from "@fixture/styled-controls";',
    );

    const result = await lintFixture(
      'import { ExternalControls } from "@asym/ui/components/shadcn/external-controls"; export const View=()=> <ExternalControls.Trigger className="p-8"/>;',
    );

    expect(messagesFor(result)).toHaveLength(1);

    const rawInvalid = await lintFixture(
      'import { FieldPrimitive } from "@asym/ui/components/shadcn/field"; export const View=()=> <FieldPrimitive.Label className="bg-zinc-500 p-[13px] hovr:flex"/>;',
    );

    expect(messagesFor(rawInvalid)).toEqual([]);
    expect(
      rawInvalid.messages.map((message) => message.ruleId).sort(compareRuleIds),
    ).toEqual([
      "shadcn/no-arbitrary-values",
      "shadcn/no-raw-colors",
      "shadcn/no-unknown-classes",
    ]);
  });

  it("retains trigger protection when the render target is opaque", async () => {
    const result = await lintFixture(
      'import { DialogTrigger } from "@asym/ui/components/shadcn/dialog"; export function Probe({renderTarget}) { return <DialogTrigger render={renderTarget} className="p-8"/>; }',
    );

    expect(messagesFor(result)).toHaveLength(1);
    expect(messagesFor(result)[0]?.message).toContain("<DialogTrigger>");
  });
});
