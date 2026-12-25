import ts from "typescript";

import { calledName, parse } from "../shared/phase-30-sources";

const PATTERNS = {
  "a date or an identifier": /(?:\\d|\[0-9\]).*(?:\\d|\[0-9\])/,
  "a shortened number": /\[?e\]?[^a-z]{0,3}\\?\+/i,
  "leading zeros": /^\/\^0[+*]/,
} as const;

const WORDS = {
  "blank tokens": /^(?:#?n\/a|n\.a\.|\?)$/i,
  "months or date formats":
    /^(?:january|february|jan|feb|(?:dd|mm?|yyyy)[-/. ](?:dd|mm?|yyyy).*)$/i,
  "refused identifiers":
    /(?:^|[^a-z])(?:ssn|social.security|cvv|cvc|iban|routing.number|passport.number|card.number|luhn)(?:$|[^a-z])/i,
} as const;

function patternIn(node: ts.Node): string | undefined {
  if (ts.isRegularExpressionLiteral(node)) {
    return node.text;
  }

  const [given] =
    (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
    calledName(node.expression) === "RegExp"
      ? (node.arguments ?? [])
      : [];

  return given !== undefined && ts.isStringLiteralLike(given)
    ? `/${given.text}/`
    : undefined;
}

export function ownRules(file: string, text: string): string[] {
  const found = new Set<string>();

  const look = (
    given: string,
    rules: Readonly<Record<string, RegExp>>,
  ): void => {
    for (const [name, rule] of Object.entries(rules)) {
      if (rule.test(given)) {
        found.add(name);
      }
    }
  };

  const visit = (node: ts.Node) => {
    const pattern = patternIn(node);

    if (pattern !== undefined) {
      look(pattern, { ...PATTERNS, ...WORDS });
    } else if (
      ts.isStringLiteralLike(node) &&
      !ts.isImportDeclaration(node.parent)
    ) {
      look(node.text, WORDS);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.getText() === "Date.parse"
    ) {
      found.add("a date read by the runtime");
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return [...found].sort();
}
