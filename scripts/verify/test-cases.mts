import ts from "typescript";

import { SourceTree } from "./source-tree.mts";
import type { ReadFile } from "./source-tree.mts";
import { Evaluator, isFunction, truth, unwrap } from "./static-values.mts";
import type { ReadSetting } from "./static-values.mts";

type Condition = (setting: ReadSetting) => boolean | undefined;

type Skip = { line: number; applies: Condition };

export type TestCase = { title: string; skips: readonly Skip[] };

type Runner = { kind: "case" | "suite" | "hook" | "todo"; when: Condition[] };

type Group = {
  title: string;
  skips: readonly (readonly Skip[])[];
  own: Skip[];
};

const always: Condition = () => true;
const maybe: Condition = () => undefined;

const not =
  (condition: Condition): Condition =>
  (setting) => {
    const answer = condition(setting);

    return answer === undefined ? undefined : !answer;
  };

const all =
  (conditions: readonly Condition[]): Condition =>
  (setting) => {
    let answer: boolean | undefined = true;

    for (const condition of conditions) {
      const next = condition(setting);

      if (next === false) {
        return false;
      }

      answer = next === undefined ? undefined : answer;
    }

    return answer;
  };

const any = (conditions: readonly Condition[]) => not(all(conditions.map(not)));

const CASES = new Set(["test", "it"]);
const SUITES = new Set(["describe", "suite"]);
const HOOKS = new Set(["beforeEach", "beforeAll"]);
const SKIPS = ["skip", "fixme"];
const CONDITIONAL = new Set(["skipIf", "runIf"]);
const TABLES = new Set(["each", "for", "extend"]);

const MODIFIERS = new Set([
  "only",
  "serial",
  "parallel",
  "concurrent",
  "sequential",
  "shuffle",
  "fails",
  "fail",
  "slow",
]);

const MARKS = new Set(["fail", "slow"]);

const isTitle = (node: ts.Expression | undefined) =>
  node !== undefined &&
  (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node));

const callbackOf = (node: ts.CallExpression) =>
  node.arguments.find(
    (argument) =>
      ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
  );

function declares({ arguments: [first, second, ...rest] }: ts.CallExpression) {
  return (
    first !== undefined &&
    second !== undefined &&
    !isFunction(first) &&
    ([second, ...rest].some(isFunction) || (isTitle(first) && !isTitle(second)))
  );
}

const isMark = (node: ts.CallExpression) =>
  ts.isPropertyAccessExpression(node.expression) &&
  MARKS.has(node.expression.name.text) &&
  !declares(node);

const mayLeave = (node: ts.Node): boolean =>
  ts.isReturnStatement(node) ||
  ts.isThrowStatement(node) ||
  (!ts.isFunctionLike(node) && (node.forEachChild(mayLeave) ?? false));

const mayNotRun = (node: ts.Node) =>
  ts.isIterationStatement(node, false) ||
  ts.isSwitchStatement(node) ||
  ts.isBinaryExpression(node) ||
  ts.isConditionalExpression(node) ||
  (ts.isTryStatement(node) && node.catchClause !== undefined);

const lineOf = (node: ts.Node) => {
  const source = node.getSourceFile();

  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
};

const inner = ({ title, skips, own }: Group, added = ""): Group => ({
  title: [title, added].filter(Boolean).join(" "),
  skips: [...skips, own],
  own: [],
});

const only = (node: ts.Statement, group: Group, applies: Condition): Group => ({
  ...group,
  skips: [...group.skips, [{ line: lineOf(node), applies }]],
});

class CaseReader {
  readonly #tree: SourceTree;
  readonly #cases: { title: string; skips: (readonly Skip[])[] }[] = [];

  constructor(tree: SourceTree) {
    this.#tree = tree;
  }

  casesIn(source: ts.SourceFile): TestCase[] {
    this.#visit(source, { title: "", skips: [], own: [] }, always);

    return this.#cases.map(({ title, skips }) => ({
      title,
      skips: skips.flat(),
    }));
  }

  #holds(node: ts.Expression): Condition {
    return (setting) =>
      truth(new Evaluator(this.#tree, setting).evaluate(node, new Map()));
  }

  #leaves(node: ts.Statement): Condition {
    if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) {
      return always;
    }

    if (ts.isBlock(node)) {
      return any(
        node.statements
          .filter(mayLeave)
          .map((statement) => this.#leaves(statement)),
      );
    }

    if (!ts.isIfStatement(node)) {
      return maybe;
    }

    const condition = this.#holds(node.expression);
    const { thenStatement, elseStatement } = node;

    return any([
      ...(mayLeave(thenStatement)
        ? [all([condition, this.#leaves(thenStatement)])]
        : []),
      ...(elseStatement && mayLeave(elseStatement)
        ? [all([not(condition), this.#leaves(elseStatement)])]
        : []),
    ]);
  }

  #skipsWhen(argument: ts.Expression | undefined): Condition {
    if (!argument || isTitle(argument)) {
      return always;
    }

    return isFunction(argument)
      ? (setting) =>
          truth(
            new Evaluator(this.#tree, setting).answerOf(
              argument,
              [],
              new Map(),
            ),
          )
      : this.#holds(argument);
  }

  #runnerOf(expression: ts.Expression): Runner | undefined {
    const node = unwrap(expression);

    if (ts.isIdentifier(node)) {
      const declaration = this.#tree.declarationOf(node);

      const chosen =
        declaration &&
        ts.isVariableDeclaration(declaration) &&
        declaration.initializer &&
        this.#tree.keepsItsValue(node, declaration)
          ? this.#runnerOf(declaration.initializer)
          : undefined;

      if (chosen) {
        return chosen;
      }

      if (CASES.has(node.text)) {
        return { kind: "case", when: [] };
      }

      if (SUITES.has(node.text)) {
        return { kind: "suite", when: [] };
      }

      return HOOKS.has(node.text) ? { kind: "hook", when: [] } : undefined;
    }

    if (ts.isPropertyAccessExpression(node)) {
      const base = this.#runnerOf(node.expression);
      const name = node.name.text;

      if (!base || MODIFIERS.has(name)) {
        return base;
      }

      if (SKIPS.includes(name)) {
        return { ...base, when: [...base.when, always] };
      }

      if (HOOKS.has(name)) {
        return { kind: "hook", when: [] };
      }

      if (name === "describe") {
        return { ...base, kind: "suite" };
      }

      return name === "todo" ? { kind: "todo", when: [] } : undefined;
    }

    if (ts.isConditionalExpression(node)) {
      const condition = this.#holds(node.condition);
      const first = this.#runnerOf(node.whenTrue);
      const second = this.#runnerOf(node.whenFalse);

      return first && second
        ? {
            kind: first.kind,
            when: [
              ...first.when.map((skip) => all([condition, skip])),
              ...second.when.map((skip) => all([not(condition), skip])),
            ],
          }
        : undefined;
    }

    return ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)
      ? this.#runnerFrom(node)
      : undefined;
  }

  #runnerFrom(node: ts.CallExpression | ts.TaggedTemplateExpression) {
    const callee = ts.isCallExpression(node)
      ? unwrap(node.expression)
      : node.tag;

    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : "";

    const base =
      ts.isPropertyAccessExpression(callee) &&
      (CONDITIONAL.has(name) || TABLES.has(name))
        ? this.#runnerOf(callee.expression)
        : undefined;

    const [argument] = ts.isCallExpression(node) ? node.arguments : [];

    if (!(base && argument && CONDITIONAL.has(name))) {
      return base;
    }

    const condition = this.#holds(argument);

    return {
      ...base,
      when: [...base.when, name === "skipIf" ? condition : not(condition)],
    };
  }

  #skipsItself(node: ts.CallExpression) {
    const callee = unwrap(node.expression);

    if (ts.isIdentifier(callee)) {
      const declaration = SKIPS.includes(callee.text)
        ? this.#tree.declarationOf(callee)
        : undefined;

      return declaration !== undefined && ts.isParameter(declaration);
    }

    if (
      !ts.isPropertyAccessExpression(callee) ||
      !SKIPS.includes(callee.name.text) ||
      declares(node)
    ) {
      return false;
    }

    const owner = unwrap(callee.expression);

    if (ts.isIdentifier(owner)) {
      const declaration = this.#tree.declarationOf(owner);

      return declaration && ts.isParameter(declaration)
        ? true
        : this.#runnerOf(owner)?.kind === "case";
    }

    return (
      ts.isCallExpression(owner) &&
      ts.isPropertyAccessExpression(owner.expression) &&
      owner.expression.name.text === "info"
    );
  }

  #skipAt(node: ts.CallExpression, reached: Condition): Skip {
    return {
      line: lineOf(node),
      applies: all([this.#skipsWhen(node.arguments[0]), reached]),
    };
  }

  #skipsInBody(body: ts.Node, outer: Condition) {
    const found: Skip[] = [];
    const text = body.getFullText();

    if (!text.includes("\\u") && !SKIPS.some((name) => text.includes(name))) {
      return found;
    }

    const visit = (node: ts.Node, reached: Condition) => {
      if (ts.isBlock(node)) {
        let here = reached;

        for (const statement of node.statements) {
          visit(statement, here);

          if (mayLeave(statement)) {
            here = all([here, not(this.#leaves(statement))]);
          }
        }
      } else if (ts.isIfStatement(node)) {
        const condition = this.#holds(node.expression);

        visit(node.thenStatement, all([reached, condition]));

        if (node.elseStatement) {
          visit(node.elseStatement, all([reached, not(condition)]));
        }
      } else if (ts.isCallExpression(node) && this.#skipsItself(node)) {
        found.push(this.#skipAt(node, reached));
      } else if (!(ts.isFunctionLike(node) || mayNotRun(node))) {
        node.forEachChild((child) => {
          visit(child, reached);
        });
      }
    };

    visit(body, outer);

    return found;
  }

  #visitCall(
    node: ts.CallExpression,
    group: Group,
    reached: Condition,
  ): boolean {
    const callback = callbackOf(node);

    if (
      isMark(node) ||
      (node.arguments.length < 2 && !callback && !isTitle(node.arguments[0]))
    ) {
      return false;
    }

    const runner = this.#runnerOf(node.expression);

    if (runner?.kind === "hook") {
      if (callback) {
        group.own.push(...this.#skipsInBody(callback.body, reached));
      }

      return true;
    }

    if (!runner) {
      return false;
    }

    const title = node.arguments
      .filter((argument) => !isFunction(argument))
      .map((argument) => argument.getText())
      .join(" ");

    const nested = inner(group, title);

    nested.own.push(
      ...runner.when.map((applies) => ({ line: lineOf(node), applies })),
    );

    if (runner.kind === "suite" && callback) {
      this.#visit(callback.body, nested, always);
    } else if (runner.kind === "case") {
      if (callback) {
        nested.own.push(...this.#skipsInBody(callback.body, always));
      }

      this.#cases.push({
        title: nested.title,
        skips: [...nested.skips, nested.own],
      });
    }

    return true;
  }

  #visit(node: ts.Node, group: Group, reached: Condition) {
    if (ts.isBlock(node) || ts.isSourceFile(node)) {
      let here = group;
      let still = reached;

      for (const statement of node.statements) {
        this.#visit(statement, here, still);

        if (mayLeave(statement)) {
          const left = this.#leaves(statement);

          here = only(statement, here, left);
          still = all([still, not(left)]);
        }
      }
    } else if (ts.isIfStatement(node)) {
      const condition = this.#holds(node.expression);

      this.#visit(
        node.thenStatement,
        only(node, group, not(condition)),
        all([reached, condition]),
      );

      if (node.elseStatement) {
        this.#visit(
          node.elseStatement,
          only(node, group, condition),
          all([reached, not(condition)]),
        );
      }
    } else if (ts.isFunctionLike(node)) {
      const nested = inner(group);

      node.forEachChild((child) => {
        this.#visit(child, nested, always);
      });
    } else if (ts.isCallExpression(node)) {
      if (this.#skipsItself(node)) {
        group.own.push(this.#skipAt(node, reached));
      } else if (!this.#visitCall(node, group, reached)) {
        node.forEachChild((child) => {
          this.#visit(child, group, reached);
        });
      }
    } else {
      const there = mayNotRun(node) ? maybe : reached;

      node.forEachChild((child) => {
        this.#visit(child, group, there);
      });
    }
  }
}

export function testCaseReader(files: ReadonlySet<string>, read: ReadFile) {
  const tree = new SourceTree(files, read);

  return (file: string) => new CaseReader(tree).casesIn(tree.parse(file));
}
