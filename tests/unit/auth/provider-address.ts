import { assert } from "vitest";

import { providerAddressOf } from "../../../packages/auth/login-mailbox";
import type { ProviderAddress } from "../../../packages/auth/login-mailbox";

export function providerAddress(email: string): ProviderAddress {
  const address = providerAddressOf({ email });
  assert.isNotNull(address);

  return address;
}
