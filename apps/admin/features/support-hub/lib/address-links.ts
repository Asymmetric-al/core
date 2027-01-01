import type { SupportAddressPath } from "@asym/api/admin/support-hub/address-setup-answers";

import { SUPPORT_INBOX_SEARCH_PARAM_KEYS } from "./route-state";

export const INBOX_SETTINGS = "/support/settings/inbox";

export const EMAIL_DELIVERY = "/settings/integrations/resend";

export const ADDRESS_START = `${INBOX_SETTINGS}/address`;

export const setupHref = (setupId: string, part?: "settings") =>
  [ADDRESS_START, encodeURIComponent(setupId), part].filter(Boolean).join("/");

export const inboxHref = (inboxId: string) =>
  `/support?${new URLSearchParams({ [SUPPORT_INBOX_SEARCH_PARAM_KEYS.inboxId]: inboxId }).toString()}`;

export const startHref = (from: { way?: SupportAddressPath; inbox: string }) =>
  `${ADDRESS_START}?${new URLSearchParams(from).toString()}`;
