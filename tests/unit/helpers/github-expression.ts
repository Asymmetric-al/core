/**
 * Minimal GitHub Actions expression parser and evaluator for workflow tests.
 *
 * Covers the expression language actually used by this repo's workflows:
 * literals, context property access (`a.b`, `a['b']`), `!`, `==`, `!=`, `<`,
 * `<=`, `>`, `>=`, `&&`, `||`, parentheses, and the functions listed in
 * {@link FUNCTIONS}. Semantics follow the GitHub docs and actions/runner
 * `EvaluationResult.cs`: `&&` / `||` return an operand; two strings compare
 * (including `<`, `>`, `<=`, `>=`) with case-insensitive ordinal comparison;
 * only mismatched types coerce to numbers, and arrays/objects never coerce.
 * Unknown functions and unknown context roots throw, so a test can
 * never silently evaluate an expression it does not understand.
 */

import { isBoolean, isNumber, isObject, isString } from "./workflow-values";

export type ExprValue =
  | string
  | number
  | boolean
  | null
  | ExprValue[]
  | { [key: string]: ExprValue };

export type ExprNode =
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "ident"; name: string }
  | { kind: "member"; object: ExprNode; property: string }
  | { kind: "index"; object: ExprNode; index: ExprNode }
  | { kind: "call"; name: string; args: ExprNode[] }
  | { kind: "not"; operand: ExprNode }
  | {
      kind: "binary";
      op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||";
      left: ExprNode;
      right: ExprNode;
    };

type Token =
  | { type: "str"; value: string }
  | { type: "num"; value: number }
  | { type: "word"; value: string }
  | { type: "op"; value: string }
  | { type: "end" };

const OPERATORS = [
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "<",
  ">",
  "!",
  "(",
  ")",
  "[",
  "]",
  ".",
  ",",
];

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source.charAt(i);

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === "'") {
      let value = "";
      i += 1;

      for (;;) {
        if (i >= source.length) {
          throw new Error("Unterminated string literal");
        }

        if (source[i] === "'") {
          if (source[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }

          i += 1;
          break;
        }

        value += source[i];
        i += 1;
      }

      tokens.push({ type: "str", value });
      continue;
    }

    const num = /^(?:0x[0-9a-fA-F]+|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
      source.slice(i),
    );

    if (num && (tokens.length === 0 || tokens.at(-1)?.type === "op")) {
      tokens.push({ type: "num", value: Number(num[0]) });
      i += num[0].length;
      continue;
    }

    const word = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(source.slice(i));

    if (word) {
      tokens.push({ type: "word", value: word[0] });
      i += word[0].length;
      continue;
    }

    const start = i;

    const op = OPERATORS.find((candidate) =>
      source.startsWith(candidate, start),
    );

    if (op) {
      tokens.push({ type: "op", value: op });
      i += op.length;
      continue;
    }

    throw new Error(`Unexpected character ${JSON.stringify(ch)} at ${i}`);
  }

  return tokens;
}

/** Strip a single surrounding `${{ ... }}` (whole-string) wrapper, if present. */
export function unwrapExpression(source: string): string {
  const trimmed = source.trim();
  const match = /^\$\{\{([\s\S]*)\}\}$/.exec(trimmed);

  const inner = match?.[1];

  if (inner !== undefined && !inner.includes("${{")) {
    return inner.trim();
  }

  return trimmed;
}

export function parseExpression(source: string): ExprNode {
  const tokens = tokenize(unwrapExpression(source));
  let pos = 0;
  const peek = (): Token => tokens[pos] ?? { type: "end" };

  const isOp = (value: string): boolean => {
    const token = peek();

    return token.type === "op" && token.value === value;
  };

  const expectOp = (value: string): void => {
    if (!isOp(value)) {
      throw new Error(`Expected '${value}' in expression: ${source}`);
    }

    pos += 1;
  };

  const parseOr = (): ExprNode => {
    let left = parseAnd();

    while (isOp("||")) {
      pos += 1;
      left = { kind: "binary", op: "||", left, right: parseAnd() };
    }

    return left;
  };

  const parseAnd = (): ExprNode => {
    let left = parseEquality();

    while (isOp("&&")) {
      pos += 1;
      left = { kind: "binary", op: "&&", left, right: parseEquality() };
    }

    return left;
  };

  const parseEquality = (): ExprNode => {
    let left = parseComparison();

    for (;;) {
      const token = peek();

      if (
        token.type !== "op" ||
        (token.value !== "==" && token.value !== "!=")
      ) {
        return left;
      }

      pos += 1;
      left = {
        kind: "binary",
        op: token.value,
        left,
        right: parseComparison(),
      };
    }
  };

  const parseComparison = (): ExprNode => {
    let left = parseUnary();

    for (;;) {
      const token = peek();

      if (
        token.type !== "op" ||
        (token.value !== "<" &&
          token.value !== "<=" &&
          token.value !== ">" &&
          token.value !== ">=")
      ) {
        return left;
      }

      pos += 1;
      left = { kind: "binary", op: token.value, left, right: parseUnary() };
    }
  };

  const parseUnary = (): ExprNode => {
    if (isOp("!")) {
      pos += 1;

      return { kind: "not", operand: parseUnary() };
    }

    return parsePostfix();
  };

  const parsePostfix = (): ExprNode => {
    let node = parsePrimary();

    for (;;) {
      if (isOp(".")) {
        pos += 1;
        const token = peek();

        if (
          token.type !== "word" &&
          !(token.type === "op" && token.value === "*")
        ) {
          throw new Error(`Expected property name in expression: ${source}`);
        }

        pos += 1;
        node = { kind: "member", object: node, property: token.value };
        continue;
      }

      if (isOp("[")) {
        pos += 1;
        const index = parseOr();
        expectOp("]");
        node = { kind: "index", object: node, index };
        continue;
      }

      return node;
    }
  };

  const parsePrimary = (): ExprNode => {
    const token = peek();

    if (token.type === "str" || token.type === "num") {
      pos += 1;

      return { kind: "literal", value: token.value };
    }

    if (token.type === "op" && token.value === "(") {
      pos += 1;
      const inner = parseOr();
      expectOp(")");

      return inner;
    }

    if (token.type === "word") {
      pos += 1;

      if (token.value === "true") {
        return { kind: "literal", value: true };
      }

      if (token.value === "false") {
        return { kind: "literal", value: false };
      }

      if (token.value === "null") {
        return { kind: "literal", value: null };
      }

      if (isOp("(")) {
        pos += 1;
        const args: ExprNode[] = [];

        if (!isOp(")")) {
          args.push(parseOr());

          while (isOp(",")) {
            pos += 1;
            args.push(parseOr());
          }
        }

        expectOp(")");

        return { kind: "call", name: token.value.toLowerCase(), args };
      }

      return { kind: "ident", name: token.value };
    }

    throw new Error(`Unexpected token in expression: ${source}`);
  };

  const ast = parseOr();

  if (peek().type !== "end") {
    throw new Error(`Trailing tokens in expression: ${source}`);
  }

  return ast;
}

/** Structural AST equality; `==` / `!=` operands compare order-insensitively. */
export function exprEquals(a: ExprNode, b: ExprNode): boolean {
  switch (a.kind) {
    case "literal": {
      return b.kind === "literal" && a.value === b.value;
    }

    case "ident": {
      return b.kind === "ident" && a.name === b.name;
    }

    case "member": {
      return (
        b.kind === "member" &&
        a.property === b.property &&
        exprEquals(a.object, b.object)
      );
    }

    case "index": {
      return (
        b.kind === "index" &&
        exprEquals(a.object, b.object) &&
        exprEquals(a.index, b.index)
      );
    }

    case "call": {
      return (
        b.kind === "call" &&
        a.name === b.name &&
        a.args.length === b.args.length &&
        a.args.every((arg, i) => {
          const other = b.args[i];

          return other !== undefined && exprEquals(arg, other);
        })
      );
    }

    case "not": {
      return b.kind === "not" && exprEquals(a.operand, b.operand);
    }

    case "binary": {
      if (b.kind !== "binary" || a.op !== b.op) {
        return false;
      }

      const direct = exprEquals(a.left, b.left) && exprEquals(a.right, b.right);

      if (direct) {
        return true;
      }

      return (
        (a.op === "==" || a.op === "!=") &&
        exprEquals(a.left, b.right) &&
        exprEquals(a.right, b.left)
      );
    }

    default: {
      return false;
    }
  }
}

/** Flatten a top-level `&&` chain into its conjuncts (parentheses are already gone). */
export function conjuncts(node: ExprNode): ExprNode[] {
  if (node.kind === "binary" && node.op === "&&") {
    return [...conjuncts(node.left), ...conjuncts(node.right)];
  }

  return [node];
}

export function walkExpression(
  node: ExprNode,
  visit: (n: ExprNode) => void,
): void {
  visit(node);

  if (node.kind === "member" || node.kind === "index") {
    walkExpression(node.object, visit);

    if (node.kind === "index") {
      walkExpression(node.index, visit);
    }
  } else if (node.kind === "call") {
    node.args.forEach((arg) => walkExpression(arg, visit));
  } else if (node.kind === "not") {
    walkExpression(node.operand, visit);
  } else if (node.kind === "binary") {
    walkExpression(node.left, visit);
    walkExpression(node.right, visit);
  }
}

export const STATUS_FUNCTIONS = ["always", "success", "failure", "cancelled"];

export function usesStatusFunction(node: ExprNode): boolean {
  let found = false;
  walkExpression(node, (n) => {
    if (n.kind === "call" && STATUS_FUNCTIONS.includes(n.name)) {
      found = true;
    }
  });

  return found;
}

export type EvalContext = {
  contexts: Record<string, ExprValue>;
  /** Result for `success()` / `failure()` / `cancelled()`. */
  status?: { success: boolean; failure: boolean; cancelled: boolean };
};

export function truthy(value: ExprValue): boolean {
  if (value === null || value === false || value === "" || value === 0) {
    return false;
  }

  if (isNumber(value) && Number.isNaN(value)) {
    return false;
  }

  return true;
}

function toNumber(value: ExprValue): number {
  if (value === null) {
    return 0;
  }

  if (isBoolean(value)) {
    return value ? 1 : 0;
  }

  if (isNumber(value)) {
    return value;
  }

  if (isString(value)) {
    if (value.trim() === "") {
      return 0;
    }

    const n = Number(value);

    return Number.isNaN(n) ? Number.NaN : n;
  }

  return Number.NaN;
}

type ValueKind = "null" | "boolean" | "number" | "string" | "object";

function kindOf(value: ExprValue): ValueKind {
  if (value === null) {
    return "null";
  }

  if (isBoolean(value)) {
    return "boolean";
  }

  if (isNumber(value)) {
    return "number";
  }

  return isString(value) ? "string" : "object";
}

/**
 * actions/runner `EvaluationResult.CoerceTypes`: values of the same kind are
 * left alone; number/string pairs convert the string; a boolean or null side
 * converts to a number and coercion repeats. Arrays and objects never coerce,
 * so they only ever compare against their own kind.
 */
function coerceTypes(
  left: ExprValue,
  right: ExprValue,
): [ExprValue, ExprValue] {
  const leftKind = kindOf(left);
  const rightKind = kindOf(right);

  if (leftKind === rightKind) {
    return [left, right];
  }

  if (leftKind === "number" && rightKind === "string") {
    return [left, toNumber(right)];
  }

  if (leftKind === "string" && rightKind === "number") {
    return [toNumber(left), right];
  }

  if (leftKind === "boolean" || leftKind === "null") {
    return coerceTypes(toNumber(left), right);
  }

  if (rightKind === "boolean" || rightKind === "null") {
    return coerceTypes(left, toNumber(right));
  }

  return [left, right];
}

/**
 * .NET `OrdinalIgnoreCase`, ASCII only: compare UTF-16 code units after
 * folding `a`-`z` to `A`-`Z`. Outside ASCII, JS case mapping differs from
 * .NET's invariant ordinal casing (JS maps `ı` U+0131 to `I` and `ſ` U+017F
 * to `S`; .NET keeps them distinct), so any non-ASCII code unit throws and
 * callers that prove safety treat the expression as unproven (fail closed).
 */
function foldOrdinalIgnoreCase(value: string): string {
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charAt(i);

    if (unit > "\u007F") {
      const code = unit
        .codePointAt(0)
        ?.toString(16)
        .toUpperCase()
        .padStart(4, "0");

      throw new Error(
        `Non-ASCII string comparison is not modeled (U+${code} in ${JSON.stringify(value)})`,
      );
    }
  }

  return value.toUpperCase();
}

function compareOrdinalIgnoreCase(a: string, b: string): number {
  const left = foldOrdinalIgnoreCase(a);
  const right = foldOrdinalIgnoreCase(b);

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

/** actions/runner `EvaluationResult.AbstractEqual`. */
function looseEquals(a: ExprValue, b: ExprValue): boolean {
  const [left, right] = coerceTypes(a, b);

  if (isString(left) && isString(right)) {
    return compareOrdinalIgnoreCase(left, right) === 0;
  }

  return left === right;
}

/** actions/runner `EvaluationResult.AbstractGreaterThan`. */
function looseGreaterThan(a: ExprValue, b: ExprValue): boolean {
  const [left, right] = coerceTypes(a, b);

  if (isNumber(left) && isNumber(right)) {
    return left > right;
  }

  if (isString(left) && isString(right)) {
    return compareOrdinalIgnoreCase(left, right) > 0;
  }

  return left === true && right === false;
}

/** actions/runner `EvaluationResult.AbstractLessThan`. */
function looseLessThan(a: ExprValue, b: ExprValue): boolean {
  return looseGreaterThan(b, a);
}

function stringify(value: ExprValue): string {
  if (value === null) {
    return "";
  }

  if (isObject(value)) {
    return JSON.stringify(value);
  }

  return String(value);
}

/** Render a member/index chain such as `github.event.pull_request.head` for errors. */
function describeMember(node: ExprNode): string {
  if (node.kind === "ident") {
    return node.name;
  }

  if (node.kind === "member") {
    return `${describeMember(node.object)}.${node.property}`;
  }

  if (node.kind === "index") {
    return `${describeMember(node.object)}[${
      node.index.kind === "literal" ? JSON.stringify(node.index.value) : "…"
    }]`;
  }

  return "(expression)";
}

/**
 * Member lookup, fail closed. Keys match case-insensitively (GitHub contexts
 * are) through the ASCII-only {@link foldOrdinalIgnoreCase}. A key missing from
 * a modelled object throws "... is not modelled" instead of defaulting to null,
 * because GitHub may well define it (`github.job`, `head.repo.fork`, ...). A
 * member of a modelled null or primitive, or of an array, is null as on GitHub.
 */
function lookup(object: ExprValue, key: string, node: ExprNode): ExprValue {
  if (!isObject(object) || Array.isArray(object)) {
    return null;
  }

  const folded = foldOrdinalIgnoreCase(key);

  const match = Object.entries(object).find(
    ([candidate]) => foldOrdinalIgnoreCase(candidate) === folded,
  );

  if (match === undefined) {
    throw new Error(
      `Expression member '${describeMember(node)}' is not modelled (no '${key}' in the scenario context)`,
    );
  }

  return match[1];
}

const contextObjectCache = new WeakMap<EvalContext, WeakSet<object>>();

/**
 * Every object and array reachable from the evaluation contexts. A function
 * argument in this set is a whole (non-leaf) context value: `toJSON(github)`,
 * `contains(toJSON(github.event), …)`, `startsWith(github.event, …)` and so
 * on would read members the scenario does not model (they would be present on
 * GitHub), so every function throws "not modelled" on such an argument.
 * Leaf values (strings, numbers, booleans, null) and values built inside the
 * expression (for example `fromJSON('[...]')`) are unaffected.
 */
function contextObjects(ctx: EvalContext): WeakSet<object> {
  const cached = contextObjectCache.get(ctx);

  if (cached) {
    return cached;
  }

  const seen = new WeakSet();

  const visit = (value: ExprValue) => {
    if (!isObject(value) || seen.has(value)) {
      return;
    }

    seen.add(value);
    Object.values(value).forEach(visit);
  };

  Object.values(ctx.contexts).forEach(visit);
  contextObjectCache.set(ctx, seen);

  return seen;
}

type ExpressionFunction = (args: ExprValue[], ctx: EvalContext) => ExprValue;

function isExpressionValue(value: unknown): value is ExprValue {
  if (
    value === null ||
    isString(value) ||
    isNumber(value) ||
    isBoolean(value)
  ) {
    return true;
  }

  return isObject(value) && Object.values(value).every(isExpressionValue);
}

function fromJson(text: string): ExprValue {
  const value: unknown = JSON.parse(text);

  if (!isExpressionValue(value)) {
    throw new Error("Unsupported expression JSON");
  }

  return value;
}

const FUNCTIONS = {
  always: () => true,
  success: (_args, ctx) => ctx.status?.success ?? true,
  failure: (_args, ctx) => ctx.status?.failure ?? false,
  cancelled: (_args, ctx) => ctx.status?.cancelled ?? false,
  fromjson: ([value]) => fromJson(stringify(value ?? null)),
  tojson: ([value]) => JSON.stringify(value ?? null),
  contains: ([haystack, needle]) =>
    Array.isArray(haystack)
      ? haystack.some((item) => looseEquals(item, needle ?? null))
      : foldOrdinalIgnoreCase(stringify(haystack ?? null)).includes(
          foldOrdinalIgnoreCase(stringify(needle ?? null)),
        ),
  startswith: ([s, p]) =>
    foldOrdinalIgnoreCase(stringify(s ?? null)).startsWith(
      foldOrdinalIgnoreCase(stringify(p ?? null)),
    ),
  endswith: ([s, p]) =>
    foldOrdinalIgnoreCase(stringify(s ?? null)).endsWith(
      foldOrdinalIgnoreCase(stringify(p ?? null)),
    ),
} satisfies Record<string, ExpressionFunction>;

const functionsByName = new Map<string, ExpressionFunction>(
  Object.entries(FUNCTIONS),
);

export function evaluateExpression(
  node: ExprNode,
  ctx: EvalContext,
): ExprValue {
  switch (node.kind) {
    case "literal": {
      return node.value;
    }

    case "ident": {
      const name = foldOrdinalIgnoreCase(node.name);

      const root = Object.entries(ctx.contexts).find(
        ([key]) => foldOrdinalIgnoreCase(key) === name,
      );

      if (root === undefined) {
        throw new Error(
          `Unknown context '${node.name}' in expression is not modelled`,
        );
      }

      return root[1];
    }

    case "member": {
      return lookup(evaluateExpression(node.object, ctx), node.property, node);
    }

    case "index": {
      const object = evaluateExpression(node.object, ctx);
      const index = evaluateExpression(node.index, ctx);

      if (Array.isArray(object) && isNumber(index)) {
        return object[index] ?? null;
      }

      return lookup(object, stringify(index), node);
    }

    case "call": {
      const fn = functionsByName.get(node.name);

      if (!fn) {
        throw new Error(
          `Unsupported function '${node.name}()' is not modelled`,
        );
      }

      const args = node.args.map((arg) => evaluateExpression(arg, ctx));

      for (const [i, argument] of node.args.entries()) {
        const value = args[i];

        if (isObject(value) && contextObjects(ctx).has(value)) {
          throw new Error(
            `Function '${node.name}()' on the non-leaf context value '${describeMember(argument)}' is not modelled`,
          );
        }
      }

      return fn(args, ctx);
    }

    case "not": {
      return !truthy(evaluateExpression(node.operand, ctx));
    }

    case "binary": {
      if (node.op === "&&") {
        const left = evaluateExpression(node.left, ctx);

        return truthy(left) ? evaluateExpression(node.right, ctx) : left;
      }

      if (node.op === "||") {
        const left = evaluateExpression(node.left, ctx);

        return truthy(left) ? left : evaluateExpression(node.right, ctx);
      }

      const left = evaluateExpression(node.left, ctx);
      const right = evaluateExpression(node.right, ctx);

      switch (node.op) {
        case "==": {
          return looseEquals(left, right);
        }

        case "!=": {
          return !looseEquals(left, right);
        }

        case "<": {
          return looseLessThan(left, right);
        }

        case "<=": {
          return looseLessThan(left, right) || looseEquals(left, right);
        }

        case ">": {
          return looseGreaterThan(left, right);
        }

        case ">=": {
          return looseGreaterThan(left, right) || looseEquals(left, right);
        }

        default: {
          throw new Error("Unreachable expression node");
        }
      }
    }

    default: {
      throw new Error("Unreachable expression node");
    }
  }
}
