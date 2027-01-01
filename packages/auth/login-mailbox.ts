import { isDonorLoginAddress } from "@asym/env/donor-login-address";

import { isText } from "./guards";
import { SessionUnavailableError } from "./provider-answer";

export interface LoginMailboxClient {
  readonly rpc: (
    name: "own_login_mailbox",
  ) => PromiseLike<{ readonly data: unknown; readonly error: unknown }>;
}

interface LoginAddress {
  readonly email?: string;
}

export const isDonorLogin = ({ email }: LoginAddress): boolean =>
  isDonorLoginAddress(email ?? "");

export const providerAddressOf = ({ email }: LoginAddress): string | null =>
  isText(email) && email !== "" ? email : null;

async function readOwnMailbox(
  client: LoginMailboxClient,
): Promise<string | null> {
  try {
    const { data, error } = await client.rpc("own_login_mailbox");

    const failed = Boolean(error);

    return !failed && isText(data) && data !== "" && !isDonorLoginAddress(data)
      ? data
      : null;
  } catch {
    return null;
  }
}

export async function loginMailbox(
  client: LoginMailboxClient,
  user: LoginAddress,
): Promise<string | null> {
  if (!isDonorLogin(user)) {
    return providerAddressOf(user);
  }

  const mailbox = await readOwnMailbox(client);

  if (mailbox === null) {
    throw new SessionUnavailableError();
  }

  return mailbox;
}
