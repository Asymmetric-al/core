import { readAuthSender, readSenderName } from "./auth-mail";
import type { AuthSender } from "./auth-mail";
import { readTenantName } from "../identity/protected-links";

type ReadName = (
  senderName: string | null,
  tenantId: string,
) => Promise<string | null>;

const readName: ReadName = async (senderName, tenantId) =>
  senderName?.trim() || (await readTenantName(tenantId));

const readNameIfPossible: ReadName = async (senderName, tenantId) => {
  try {
    return await readName(senderName, tenantId);
  } catch {
    console.error("[auth] organization_name_not_read");

    return null;
  }
};

export interface NamedSender extends AuthSender {
  organization: string | null;
}

const namedSenderBy =
  (read: ReadName) =>
  async (tenantId: string): Promise<NamedSender | null> => {
    const sender = await readAuthSender(tenantId);

    return (
      sender && {
        ...sender,
        organization: await read(sender.fromName, tenantId),
      }
    );
  };

export const readNamedSender = namedSenderBy(readNameIfPossible);

export const readSenderWithReadName = namedSenderBy(readName);

export async function readOrganizationName(
  tenantId: string,
): Promise<string | null> {
  try {
    return await readNameIfPossible(await readSenderName(tenantId), tenantId);
  } catch {
    return null;
  }
}
