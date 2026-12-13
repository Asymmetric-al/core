import { Fragment, isValidElement, Suspense } from "react";
import type { ReactNode } from "react";

type AsyncComponent = (props: unknown) => Promise<ReactNode>;

function isAsyncComponent(type: unknown): type is AsyncComponent {
  return (
    typeof type === "function" && type.constructor.name === "AsyncFunction"
  );
}

export async function resolveAsyncElement(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) {
    return Promise.all(node.map((child) => resolveAsyncElement(child)));
  }

  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return node;
  }

  if (node.type === Suspense || node.type === Fragment) {
    return resolveAsyncElement(node.props.children);
  }

  if (isAsyncComponent(node.type)) {
    return resolveAsyncElement(await node.type(node.props));
  }

  return node;
}
