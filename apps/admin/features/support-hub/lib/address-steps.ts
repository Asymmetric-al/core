import type {
  SupportAddressDetails,
  SupportAddressSetup,
} from "@asym/api/admin/support-hub/address-setup-answers";
import type { StepperStep } from "@asym/ui/components/primitives/stepper";

export type OpenAddressDetails = Extract<
  SupportAddressDetails,
  { allowed: true }
>;

type RouteProof = OpenAddressDetails["route"];

export const ADDRESS_STEPS = [
  "address",
  "connection",
  "verify",
  "review",
] as const;

export type AddressStep = (typeof ADDRESS_STEPS)[number];

const TITLES: Record<AddressStep, string> = {
  address: "Address",
  connection: "Connection",
  verify: "Verify",
  review: "Review",
};

const WORDS = {
  complete: "Done",
  open: "To do",
  attention: "Needs attention",
} as const;

const ADDRESS_FIRST = "Fill in the address first.";
const CONNECTION_FIRST = "Finish the connection first.";
const SAVE_FIRST = "Save or discard your changes first.";

type Reached = keyof typeof WORDS;

const reached = (
  key: AddressStep,
  state: Reached,
  stateText: string = WORDS[state],
): StepperStep => ({ key, title: TITLES[key], state, stateText });

const notYet = (key: AddressStep, reason: string): StepperStep => ({
  key,
  title: TITLES[key],
  state: "unavailable",
  stateText: "Not yet",
  reason,
});

function hasAddress({ setup, forwards }: OpenAddressDetails) {
  const needsMailService = setup.path === "existing" && forwards !== false;

  return (
    setup.inboxId !== null &&
    setup.publicAddress !== null &&
    (setup.mailService !== null || !needsMailService)
  );
}

const DOMAIN_STEP: Record<
  OpenAddressDetails["connection"]["domains"][number]["state"],
  Reached
> = {
  ready: "complete",
  pending: "open",
  unknown: "open",
  failed: "attention",
  not_moved: "attention",
  unqualified: "attention",
};

export const domainOf = (address: string) =>
  address.slice(address.lastIndexOf("@") + 1);

function connectionState({ setup, connection }: OpenAddressDetails): Reached {
  if (connection.state !== "ready") {
    return "attention";
  }

  if (setup.receivingAddress === null) {
    return "open";
  }

  const keepsMail = domainOf(setup.receivingAddress);
  const domain = connection.domains.find(({ name }) => name === keepsMail);

  return domain ? DOMAIN_STEP[domain.state] : "attention";
}

const VERIFY_STATE: Record<NonNullable<RouteProof>["state"], Reached | null> = {
  missing: null,
  checking: "open",
  proved: "complete",
  expired: "attention",
  refused: "attention",
  unavailable: "attention",
  unknown: "attention",
};

function verifyStep(route: RouteProof, isConnected: boolean): StepperStep {
  const state = VERIFY_STATE[route?.state ?? "missing"];

  if (state === null) {
    return isConnected
      ? reached("verify", "open")
      : notYet("verify", CONNECTION_FIRST);
  }

  return route?.state === "checking"
    ? reached("verify", state, "Checking")
    : reached("verify", state);
}

export function addressSteps(details: OpenAddressDetails | null) {
  if (details === null || !hasAddress(details)) {
    return [
      reached("address", "open"),
      notYet("connection", ADDRESS_FIRST),
      notYet("verify", ADDRESS_FIRST),
      notYet("review", ADDRESS_FIRST),
    ];
  }

  const connection = connectionState(details);
  const isRegistered = details.setup.receivingAddress !== null;

  return [
    reached("address", "complete"),
    reached("connection", connection),
    isRegistered
      ? verifyStep(details.route, connection === "complete")
      : notYet("verify", CONNECTION_FIRST),
    isRegistered
      ? reached("review", "open")
      : notYet("review", CONNECTION_FIRST),
  ];
}

export const whileUnsaved = () => [
  reached("address", "open", "Not saved"),
  notYet("connection", SAVE_FIRST),
  notYet("verify", SAVE_FIRST),
  notYet("review", SAVE_FIRST),
];

export function shownStep(
  asked: string | null,
  steps: readonly StepperStep[],
): AddressStep {
  const reachable = new Map(steps.map(({ key, state }) => [key, state]));

  const canShow = (step: AddressStep) =>
    reachable.get(step) !== "unavailable" && reachable.has(step);

  return (
    ADDRESS_STEPS.find((step) => step === asked && canShow(step)) ??
    ADDRESS_STEPS.find(
      (step) => canShow(step) && reachable.get(step) !== "complete",
    ) ??
    "review"
  );
}

export type SetupStatus =
  | "Not saved"
  | "Saved draft"
  | "Checking"
  | "Active"
  | "Canceled";

const STAGE_STATUS: Record<SupportAddressSetup["stage"], SetupStatus> = {
  draft: "Saved draft",
  capturing: "Saved draft",
  active: "Active",
  canceled: "Canceled",
};

export function setupStatus(
  setup: Pick<SupportAddressSetup, "stage"> | null,
  route: RouteProof,
): SetupStatus {
  if (setup === null) {
    return "Not saved";
  }

  const status = STAGE_STATUS[setup.stage];

  return status === "Saved draft" && route?.state === "checking"
    ? "Checking"
    : status;
}
