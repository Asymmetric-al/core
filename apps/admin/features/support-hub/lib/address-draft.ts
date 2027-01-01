import type {
  SupportAddressDesk,
  SupportAddressPath,
  SupportAddressSetup,
  SupportMailService,
} from "@asym/api/admin/support-hub/address-setup-answers";

import type { AddressRefusal } from "./address-refusal";

export type OpenAddressDesk = Extract<SupportAddressDesk, { allowed: true }>;

export type AddressInbox = OpenAddressDesk["inboxes"][number];

export interface AddressDraft {
  readonly inboxId: string | null;
  readonly existing: string;
  readonly new: string;
  readonly mailService: SupportMailService | null;
}

export type SaveAddressSetup = {
  setupId: string | null;
  expectedRevision: number | null;
  inboxId: string | null;
  path: SupportAddressPath;
  publicAddress: string | null;
  mailService: SupportMailService | null;
};

export type AddressField = "inbox" | "address" | "mailService";

export type AddressProblems = Partial<Record<AddressField, string>>;

export const MAIL_SERVICES: Record<SupportMailService, string> = {
  google: "Google Workspace or Gmail",
  microsoft: "Microsoft 365 or Outlook",
  other: "Another mail service",
};

export const emptyDraft = (inboxId: string | null): AddressDraft => ({
  inboxId,
  existing: "",
  new: "",
  mailService: null,
});

const draftOf = (setup: SupportAddressSetup): AddressDraft => ({
  inboxId: setup.inboxId,
  existing: setup.addresses.existing ?? "",
  new: setup.addresses.new ?? "",
  mailService: setup.mailService,
});

export const sameDraft = (one: AddressDraft, other: AddressDraft) =>
  one.inboxId === other.inboxId &&
  one.existing.trim() === other.existing.trim() &&
  one.new.trim() === other.new.trim() &&
  one.mailService === other.mailService;

export interface SetupChoices {
  readonly draft: AddressDraft;
  readonly path: SupportAddressPath;
}

export const choicesOf = (setup: SupportAddressSetup): SetupChoices => ({
  draft: draftOf(setup),
  path: setup.path ?? "existing",
});

export const sameChoices = (one: SetupChoices, other: SetupChoices) =>
  one.path === other.path && sameDraft(one.draft, other.draft);

export const otherPath = (path: SupportAddressPath): SupportAddressPath =>
  path === "existing" ? "new" : "existing";

export const inboxesFor = (
  path: SupportAddressPath,
  inboxes: readonly AddressInbox[],
) =>
  inboxes.filter(
    ({ activeSetupId, address }) =>
      activeSetupId === null && (path === "existing" || address === null),
  );

export function calledInbox(
  inboxes: readonly AddressInbox[],
  inboxId: string | null,
  otherwise: string,
) {
  const inbox = inboxes.find(({ id }) => id === inboxId);

  return inbox ? `the ${inbox.name} inbox` : otherwise;
}

export function withInbox(
  draft: AddressDraft,
  inboxes: readonly AddressInbox[],
  inboxId: string,
): Partial<AddressDraft> {
  const addressOf = (id: string | null) =>
    inboxes.find((inbox) => inbox.id === id)?.address ?? null;

  const kept = addressOf(inboxId);
  const typed = draft.existing === addressOf(draft.inboxId) ? "" : null;

  return { inboxId, existing: kept ?? typed ?? draft.existing };
}

export function missingParts(
  { path, inboxId, publicAddress, mailService }: SaveAddressSetup,
  asksMailService: boolean,
): AddressProblems {
  return {
    ...(inboxId === null && { inbox: "Choose an inbox." }),
    ...(publicAddress === null && { address: "Enter the address." }),
    ...(asksMailService &&
      path === "existing" &&
      mailService === null && {
        mailService: "Choose one. The instructions depend on it.",
      }),
  };
}

const FIELD_OF: Partial<Record<AddressRefusal["name"], AddressField>> = {
  inbox_gone: "inbox",
  inbox_has_address: "inbox",
  inbox_in_setup: "inbox",
  address_forwards: "address",
  address_in_setup: "address",
  address_in_use: "address",
  address_signs_in: "address",
  address_unavailable: "address",
};

export const refusedField = (refusal: AddressRefusal | null) =>
  refusal === null ? null : (FIELD_OF[refusal.name] ?? null);
