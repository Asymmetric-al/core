import { isIdentityProtected } from "../projection/security-level";

export type StaffWorkerParty = {
  display_name: string | null;
  public_alias: string | null;
  security_level: string | null;
};

export function staffWorkerName(
  party: StaffWorkerParty | null | undefined,
): string {
  if (party && !isIdentityProtected(party.security_level)) {
    return party.display_name?.trim() || "Name not set";
  }

  return party?.public_alias?.trim() || "Name withheld";
}
