import { Fragment, isValidElement, Suspense } from "react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { isNumber, isString } from "./workflow-values";
import { resolveAsyncElement } from "./resolve-async-element";

async function Greeting({ name }: { name: string }) {
  await Promise.resolve();

  return <p>Hello {name}</p>;
}

async function Nested({ children }: { children: ReactNode }) {
  await Promise.resolve();

  return (
    <Suspense fallback={<p>Loading</p>}>
      <Fragment key="children">{children}</Fragment>
    </Suspense>
  );
}

async function Refuses(): Promise<never> {
  await Promise.resolve();
  throw new Error("NEXT_REDIRECT /no-access");
}

function textOf(node: ReactNode): string {
  if (Array.isArray(node)) {
    return node.map(textOf).join("");
  }

  if (isString(node) || isNumber(node)) {
    return `${node}`;
  }

  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return "";
  }

  return textOf(node.props.children);
}

describe("resolveAsyncElement", () => {
  it("awaits an async component inside a Suspense boundary with its props", async () => {
    const resolved = await resolveAsyncElement(
      <Suspense fallback={<p>Loading</p>}>
        <Greeting name="Mina" />
      </Suspense>,
    );

    expect(isValidElement(resolved) && resolved.type).toBe("p");
    expect(textOf(resolved)).toBe("Hello Mina");
  });

  it("sees through fragments, arrays and nested boundaries the same way", async () => {
    const direct = await resolveAsyncElement(<Greeting name="Mina" />);

    const wrapped = await resolveAsyncElement(
      <Suspense fallback={null}>
        <Fragment key="nested">
          <Nested>
            <Greeting name="Mina" />
          </Nested>
        </Fragment>
      </Suspense>,
    );

    expect(textOf(wrapped)).toBe(textOf(direct));

    const list = await resolveAsyncElement([
      <Greeting key="a" name="A" />,
      "and",
      <Fragment key="b">
        <Greeting name="B" />
      </Fragment>,
    ]);

    expect(textOf(list)).toBe("Hello AandHello B");
  });

  it("leaves synchronous components and plain values for render to handle", async () => {
    const Sync = vi.fn(() => <p>sync</p>);
    const element = <Sync />;
    await expect(resolveAsyncElement(element)).resolves.toBe(element);
    expect(Sync).not.toHaveBeenCalled();
    await expect(resolveAsyncElement(null)).resolves.toBeNull();
    await expect(resolveAsyncElement("text")).resolves.toBe("text");
  });

  it("rejects with what an async component throws", async () => {
    await expect(
      resolveAsyncElement(
        <Suspense fallback={null}>
          <Refuses />
        </Suspense>,
      ),
    ).rejects.toThrow("NEXT_REDIRECT /no-access");
  });
});
