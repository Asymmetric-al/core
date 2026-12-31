import { readRequestOrganization } from "@/lib/auth/address-organization";

export async function RequestOrganizationName({
  otherwise,
}: {
  otherwise: string;
}) {
  return (await readRequestOrganization()) ?? otherwise;
}
