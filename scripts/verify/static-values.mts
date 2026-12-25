import ts from "typescript";

import { SourceTree } from "./source-tree.mts";

export type Known = string | number | boolean | null | undefined;

export type Value =
  | { kind: "known"; value: Known }
  | { kind: "list"; items: readonly Value[] }
  | { kind: "settings" }
  | { kind: "truth"; value: boolean }
  | { kind: "unknown" };

type Bindings = ReadonlyMap<ts.Node, Value>;

export type ReadSetting = (name: string) => Value;

export const UNKNOWN: Value = { kind: "unknown" };

export const known = (value: Known): Value => ({ kind: "known", value });

const isNothing = (value: Value) =>
  value.kind === "known" && (value.value ?? null) === null;

const isConstant = (declaration: ts.VariableDeclaration) =>
  Boolean(declaration.parent.flags & ts.NodeFlags.Const);

const LITERALS = new Map<ts.SyntaxKind, Known>([
  [ts.SyntaxKind.TrueKeyword, true],
  [ts.SyntaxKind.FalseKeyword, false],
  [ts.SyntaxKind.NullKeyword, null],
]);

export function truth(value: Value): boolean | undefined {
  if (value.kind === "known" || value.kind === "truth") {
    return Boolean(value.value);
  }

  return value.kind === "unknown" ? undefined : true;
}

export function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node)
    ? unwrap(node.expression)
    : node;
}

export const isFunction = (
  node: ts.Node | undefined,
): node is ts.ArrowFunction | ts.FunctionExpression =>
  node !== undefined &&
  (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

type Comparison = (left: Known, right: Known) => boolean;

const same: Comparison = (left, right) => left === right;

const alike: Comparison = (left, right) => (left ?? null) === (right ?? null);

const LOOSE = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

const isMixed: Comparison = (left, right) =>
  (left ?? null) !== null &&
  (right ?? null) !== null &&
  ![String, Number, Boolean].some(
    (type) => type(left) === left && type(right) === right,
  );

const COMPARISONS = new Map<ts.SyntaxKind, Comparison>([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, same],
  [ts.SyntaxKind.EqualsEqualsToken, alike],
  [
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    (left, right) => !same(left, right),
  ],
  [ts.SyntaxKind.ExclamationEqualsToken, (left, right) => !alike(left, right)],
  [
    ts.SyntaxKind.GreaterThanToken,
    (left, right) => Number(left) > Number(right),
  ],
  [ts.SyntaxKind.LessThanToken, (left, right) => Number(left) < Number(right)],
]);

export class Evaluator {
  readonly #tree: SourceTree;
  readonly #setting: ReadSetting;
  #depth = 0;

  constructor(tree: SourceTree, setting: ReadSetting) {
    this.#tree = tree;
    this.#setting = setting;
  }

  #property(owner: Value, name: string): Value {
    if (owner.kind === "settings") {
      return this.#setting(name);
    }

    if (owner.kind === "list" && name === "length") {
      return known(owner.items.length);
    }

    return isNothing(owner) ? known(undefined) : UNKNOWN;
  }

  #variable(
    declaration: ts.VariableDeclaration,
    use: ts.Identifier,
    bindings: Bindings,
  ) {
    if (!(declaration.initializer && isConstant(declaration))) {
      return UNKNOWN;
    }

    const value = this.evaluate(declaration.initializer, bindings);

    if (ts.isIdentifier(declaration.name)) {
      return value.kind !== "list" || this.#tree.keepsItsItems(use, declaration)
        ? value
        : UNKNOWN;
    }

    const element = ts.isObjectBindingPattern(declaration.name)
      ? declaration.name.elements.find(
          (entry) =>
            ts.isIdentifier(entry.name) && entry.name.text === use.text,
        )
      : undefined;

    if (!element || element.dotDotDotToken) {
      return UNKNOWN;
    }

    const key = element.propertyName ?? element.name;

    const part = ts.isIdentifier(key)
      ? this.#property(value, key.text)
      : UNKNOWN;

    return part.kind === "known" &&
      part.value === undefined &&
      element.initializer
      ? this.evaluate(element.initializer, bindings)
      : part;
  }

  #identifier(node: ts.Identifier, bindings: Bindings) {
    if (node.text === "undefined") {
      return known(undefined);
    }

    const declaration = this.#tree.declarationOf(node);

    if (declaration && ts.isVariableDeclaration(declaration)) {
      return this.#variable(declaration, node, bindings);
    }

    const value = declaration && bindings.get(declaration);

    return value &&
      ts.isParameter(declaration) &&
      this.#tree.keepsItsValue(node, declaration) &&
      (value.kind !== "list" || this.#tree.keepsItsItems(node, declaration))
      ? value
      : UNKNOWN;
  }

  #outcomeOf(statement: ts.Statement, bindings: Bindings): Value | undefined {
    if (ts.isReturnStatement(statement)) {
      return statement.expression
        ? this.evaluate(statement.expression, bindings)
        : known(undefined);
    }

    if (ts.isIfStatement(statement)) {
      const answer = truth(this.evaluate(statement.expression, bindings));

      if (answer === undefined) {
        return UNKNOWN;
      }

      const branch = answer ? statement.thenStatement : statement.elseStatement;

      return branch
        ? this.#returned(
            ts.isBlock(branch) ? branch.statements : [branch],
            bindings,
          )
        : undefined;
    }

    return ts.isVariableStatement(statement) ||
      ts.isExpressionStatement(statement)
      ? undefined
      : UNKNOWN;
  }

  #returned(
    statements: readonly ts.Statement[],
    bindings: Bindings,
  ): Value | undefined {
    let value: Value | undefined;

    for (const statement of statements) {
      value ??= this.#outcomeOf(statement, bindings);
    }

    return value;
  }

  answerOf(
    callback: ts.Node | undefined,
    given: readonly Value[],
    bindings: Bindings,
  ): Value {
    if (!(
      callback &&
      (ts.isArrowFunction(callback) ||
        ts.isFunctionExpression(callback) ||
        ts.isFunctionDeclaration(callback)) &&
      callback.body
    )) {
      return UNKNOWN;
    }

    const inside = new Map(bindings);

    callback.parameters.forEach((parameter, index) => {
      const value = given[index];

      if (
        value &&
        ts.isIdentifier(parameter.name) &&
        !parameter.initializer &&
        !parameter.dotDotDotToken
      ) {
        inside.set(parameter, value);
      }
    });

    return ts.isBlock(callback.body)
      ? (this.#returned(callback.body.statements, inside) ?? known(undefined))
      : this.evaluate(callback.body, inside);
  }

  #method(
    owner: Value,
    name: string,
    node: ts.CallExpression,
    bindings: Bindings,
  ): Value {
    const [argument] = node.arguments;

    if (owner.kind === "known") {
      if (isNothing(owner)) {
        return known(undefined);
      }

      return name === "trim" ? known(String(owner.value).trim()) : UNKNOWN;
    }

    if (owner.kind !== "list" || !argument) {
      return UNKNOWN;
    }

    const answers = () =>
      owner.items.map((item) =>
        truth(
          ts.isIdentifier(argument) && argument.text === "Boolean"
            ? item
            : this.answerOf(argument, [item], bindings),
        ),
      );

    switch (name) {
      case "some":
      case "every": {
        const decides = name === "some";
        const list = answers();

        if (list.includes(decides)) {
          return known(decides);
        }

        return list.includes(undefined) ? UNKNOWN : known(!decides);
      }

      case "filter": {
        const list = answers();

        return list.includes(undefined)
          ? UNKNOWN
          : {
              kind: "list",
              items: owner.items.filter((_item, index) => list[index]),
            };
      }

      case "includes": {
        const wanted = this.evaluate(argument, bindings);

        return node.arguments.length === 1 &&
          wanted.kind === "known" &&
          owner.items.every((item) => item.kind === "known")
          ? known(owner.items.some((item) => item.value === wanted.value))
          : UNKNOWN;
      }

      default: {
        return UNKNOWN;
      }
    }
  }

  #call(node: ts.CallExpression, bindings: Bindings): Value {
    const callee = unwrap(node.expression);

    if (ts.isPropertyAccessExpression(callee)) {
      return this.#method(
        this.evaluate(callee.expression, bindings),
        callee.name.text,
        node,
        bindings,
      );
    }

    if (!ts.isIdentifier(callee)) {
      return UNKNOWN;
    }

    const given = node.arguments.map((argument) =>
      this.evaluate(argument, bindings),
    );

    if (callee.text === "Boolean" && given[0]) {
      const answer = truth(given[0]);

      return answer === undefined ? UNKNOWN : known(answer);
    }

    const declaration = this.#tree.declarationOf(callee);

    if (!(declaration && ts.isVariableDeclaration(declaration))) {
      return this.answerOf(declaration, given, bindings);
    }

    return isConstant(declaration)
      ? this.answerOf(declaration.initializer, given, bindings)
      : UNKNOWN;
  }

  #binary(node: ts.BinaryExpression, bindings: Bindings): Value {
    const left = this.evaluate(node.left, bindings);
    const right = () => this.evaluate(node.right, bindings);
    const operator = node.operatorToken.kind;

    if (
      operator === ts.SyntaxKind.AmpersandAmpersandToken ||
      operator === ts.SyntaxKind.BarBarToken
    ) {
      const decides = operator === ts.SyntaxKind.BarBarToken;
      const answer = truth(left);

      if (answer !== undefined) {
        return answer === decides ? left : right();
      }

      const other = right();

      return truth(other) === decides
        ? { kind: "truth", value: decides }
        : UNKNOWN;
    }

    if (operator === ts.SyntaxKind.QuestionQuestionToken) {
      if (left.kind === "unknown" || (left.kind === "truth" && !left.value)) {
        return UNKNOWN;
      }

      return isNothing(left) ? right() : left;
    }

    const other = right();
    const comparison = COMPARISONS.get(operator);

    return comparison &&
      left.kind === "known" &&
      other.kind === "known" &&
      !(LOOSE.has(operator) && isMixed(left.value, other.value))
      ? known(comparison(left.value, other.value))
      : UNKNOWN;
  }

  #expression(node: ts.Expression, bindings: Bindings): Value {
    if (ts.isStringLiteralLike(node)) {
      return known(node.text);
    }

    if (ts.isNumericLiteral(node)) {
      return known(Number(node.text));
    }

    if (LITERALS.has(node.kind)) {
      return known(LITERALS.get(node.kind));
    }

    if (ts.isIdentifier(node)) {
      return this.#identifier(node, bindings);
    }

    if (ts.isPropertyAccessExpression(node)) {
      return ts.isIdentifier(node.expression) &&
        node.expression.text === "process" &&
        node.name.text === "env"
        ? { kind: "settings" }
        : this.#property(
            this.evaluate(node.expression, bindings),
            node.name.text,
          );
    }

    if (ts.isElementAccessExpression(node)) {
      const key = this.evaluate(node.argumentExpression, bindings);

      return key.kind === "known"
        ? this.#property(
            this.evaluate(node.expression, bindings),
            String(key.value),
          )
        : UNKNOWN;
    }

    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.ExclamationToken
    ) {
      const answer = truth(this.evaluate(node.operand, bindings));

      return answer === undefined ? UNKNOWN : known(!answer);
    }

    if (ts.isBinaryExpression(node)) {
      return this.#binary(node, bindings);
    }

    if (ts.isConditionalExpression(node)) {
      const answer = truth(this.evaluate(node.condition, bindings));

      return answer === undefined
        ? UNKNOWN
        : this.evaluate(answer ? node.whenTrue : node.whenFalse, bindings);
    }

    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.some(ts.isSpreadElement)
        ? UNKNOWN
        : {
            kind: "list",
            items: node.elements.map((element) =>
              this.evaluate(element, bindings),
            ),
          };
    }

    return ts.isCallExpression(node) ? this.#call(node, bindings) : UNKNOWN;
  }

  evaluate(node: ts.Expression, bindings: Bindings): Value {
    if (this.#depth > 40) {
      return UNKNOWN;
    }

    this.#depth += 1;

    const value = this.#expression(unwrap(node), bindings);

    this.#depth -= 1;

    return value;
  }
}

export function truthOf(expression: string): boolean | undefined {
  const tree = new SourceTree(new Set(), () => expression);
  const [first, ...others] = tree.parse("expression.ts").statements;

  return first && ts.isExpressionStatement(first) && others.length === 0
    ? truth(
        new Evaluator(tree, () => UNKNOWN).evaluate(
          first.expression,
          new Map(),
        ),
      )
    : undefined;
}
