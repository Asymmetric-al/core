import { isValidElement } from "react";
import type { ReactNode } from "react";

import { isTruthValue } from "./guards";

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
  children: ReactNode,
  prefix: string,
  out: FlatReactChild[],
): void {
  if (children === null || children === undefined || isTruthValue(children)) {
    return;
  }

  if (isIterableNode(children)) {
    let index = 0;

    for (const child of children) {
      collectReactNodes(child, `${prefix}.${index}`, out);
      index += 1;
    }

    return;
  }

  const key =
    isValidElement(children) && children.key !== null
      ? `${prefix}:$key:${children.key}`
      : prefix;

  out.push({ key, node: children });
}

export function flattenReactNodes(children: ReactNode): FlatReactChild[] {
  const out: FlatReactChild[] = [];
  collectReactNodes(children, "child", out);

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
