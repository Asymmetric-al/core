import { act } from "@testing-library/react";

import { LEAVE_LINK, pass } from "./web-studio-payload-editor";

const { setImmediate } = globalThis;

const realTurn = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

export async function traverse(steps: number, settle = () => pass(300)) {
  window.history.go(steps);

  for (let turn = 0; turn < 8; turn += 1) {
    await act(async () => {
      await realTurn();
    });
  }

  await settle();
}

export async function standBetween(before: string) {
  const here = window.location.pathname;
  window.history.replaceState({}, "", before);
  window.history.pushState({}, "", here);
  window.history.pushState({}, "", LEAVE_LINK);
  await traverse(-1);
}
