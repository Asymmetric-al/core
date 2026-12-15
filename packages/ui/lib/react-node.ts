import type { ReactNode } from "react";

import { isObjectValue, isTruthValue } from "./guards";

export type FlatReactChild = {
  key: string;
  node: ReactNode;
};

function isIterableNode(value: ReactNode): value is Iterable<ReactNode> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.iterator in value &&
    typeof value[Symbol.iterator] === "function"
  );
}

function collectReactNodes(
  children: Iterable<ReactNode>,
  prefix: string,
  out: FlatReactChild[],
): void {
  let index = 0;

  for (const node of children) {
    const position = `${prefix}${index}`;
    index += 1;

    if (node === null || node === undefined || isTruthValue(node)) {
      continue;
    }

    if (isIterableNode(node)) {
      collectReactNodes(node, `${position}.`, out);
      continue;
    }

    const key =
      isObjectValue(node) && "key" in node && node.key !== null
        ? `${prefix}$${node.key}`
        : position;

    out.push({ key, node });
  }
}

export function flattenReactNodes(children: ReactNode): FlatReactChild[] {
  const out: FlatReactChild[] = [];
  collectReactNodes(isIterableNode(children) ? children : [children], "", out);

  return out;
}

export function isEmptyNode(node: ReactNode): boolean {
  return (
    node === null ||
    node === undefined ||
    node === false ||
    node === "" ||
    node === 0 ||
    node === 0n ||
    Number.isNaN(node)
  );
}
