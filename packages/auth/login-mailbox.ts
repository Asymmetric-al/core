import { isDonorLoginAddress } from "@asym/env/donor-login-address";

import { isText } from "./guards";
import { SessionUnavailableError } from "./provider-answer";

export interface LoginMailboxClient {
  readonly rpc: (
    name: "own_login_mailbox",
  ) => PromiseLike<{ readonly data: unknown; readonly error: unknown }>;
}

declare const PROVIDER_ADDRESS: unique symbol;

export type ProviderAddress = string & { readonly [PROVIDER_ADDRESS]: true };

export type MailAddress = string & { readonly [PROVIDER_ADDRESS]?: never };

interface LoginAddress {
  readonly email?: string;
}

export const isDonorLogin = ({ email }: LoginAddress): boolean =>
  isDonorLoginAddress(email ?? "");

const isProviderAddress = (email: unknown): email is ProviderAddress =>
  isText(email) && email !== "";

export const providerAddressOf = ({
  email,
}: LoginAddress): ProviderAddress | null =>
  isProviderAddress(email) ? email : null;

async function readOwnMailbox(
  client: LoginMailboxClient,
): Promise<MailAddress | null> {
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
): Promise<MailAddress | null> {
  if (!isDonorLogin(user)) {
    return isText(user.email) && user.email !== "" ? user.email : null;
  }

  const mailbox = await readOwnMailbox(client);

  if (mailbox === null) {
    throw new SessionUnavailableError();
  }

  return mailbox;
}
