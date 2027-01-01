export const SETUP_REFUSALS = {
  changed:
    "Somebody else changed this setup while you were working. Compare what they saved with what you entered.",
  ended: "Somebody already activated or canceled this setup.",
  not_live: "This address isn’t live yet. Activate it first.",
  older_mail_changed:
    "The older mail that waits has changed since you looked. Check it again before you let it in.",
  too_many:
    "Your organization already has 20 unfinished setups. Finish or cancel one first.",
  inbox_gone: "This inbox isn’t there any more. Choose another one.",
  inbox_has_address:
    "This inbox already has an email address. Changing it isn’t possible here yet.",
  inbox_in_setup: "Somebody is already setting up an address for this inbox.",
  address_in_use: "One of your inboxes already uses this address.",
  address_in_setup: "Somebody is already setting up this address.",
  address_forwards:
    "Asym gave this address to another mailbox to forward to. Enter the address that people write to.",
  address_signs_in:
    "Somebody in your organization signs in to Asym with this address. Everyone in this inbox could read their sign-in mail. Use another address.",
  address_unavailable: "This address can’t be used here. Choose another one.",
  incomplete: "Something is still missing. Fill it in first.",
  takes_from:
    "Mail to this address goes to another inbox today. Confirm that it should stop going there.",
  connection_not_ready:
    "Your organization can’t receive mail in Support yet. Finish the email connection first.",
  domain_unknown:
    "This domain isn’t part of your email connection yet. Add it there first.",
  domain_unchecked:
    "The last check of this domain is too old. Check it again first.",
  domain_not_moved:
    "Mail to this domain still takes the old way into Asym. Move the domain first.",
  domain_not_ready:
    "No domain is ready to receive this mail yet. Finish one first.",
  mailbox_unproved:
    "Show that you can read this mailbox first. Then you get the forwarding address.",
  not_registered:
    "Mail to this address isn’t kept yet. Go through the connection step first.",
  route_unproved:
    "Nobody has shown yet that mail to this address arrives here. Test it first.",
  test_unused:
    "A newer test has passed, but this address doesn’t count on it yet. Use it first.",
  inbox_not_covered:
    "Nobody covers this inbox yet. Choose who takes care of its mail first.",
  sender_missing:
    "Your organization has no sender for its email yet. Add one first.",
  not_ready:
    "This address isn’t ready for that. Something still has to be put right first.",
  not_available: "This step isn’t available here yet.",
} as const;

export const LIVE_ADDRESS_STAYS =
  "Changing this address, pausing it or taking it out of use isn’t possible here yet.";

export type SetupRefusal = keyof typeof SETUP_REFUSALS;
