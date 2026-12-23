import { act, render } from "@testing-library/react";

import type { ReactElement } from "react";

export async function renderSettled(page: ReactElement) {
  await act(async () => {
    render(page);
  });
}
