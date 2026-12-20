import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { documentScopeHeaders } from "./request-scope-reads";

export async function proveStaffPassword(page: Page, password: string) {
  const response = await page.request.post(
    "/api/admin/staff-session/password",
    {
      headers: {
        ...(await documentScopeHeaders(page)),
        Origin: new URL(page.url()).origin,
      },
      data: { password },
    },
  );

  expect(response.status()).toBe(200);
}
