import type { ReceivingStatus } from "@asym/api/email/receiving/answers";

export const RECEIVING_NOT_SET_UP: ReceivingStatus = {
  isOn: true,
  isConnected: true,
  isOtherEnvironment: false,
  revision: 0,
  state: "unproved",
  reason: "no_key",
  pausedReason: null,
  keyHint: null,
  waitingKeyHint: null,
  hasRecentMessage: false,
  account: null,
  signedAddress: null,
  address: null,
  domains: null,
  movedDomains: [],
  lookupSince: null,
  heldMessages: 0,
  waitingMessages: 0,
  lastMessageAt: null,
  lastRefusedAt: null,
};
