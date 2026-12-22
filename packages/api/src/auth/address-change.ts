import { createClient } from "@asym/database/supabase/server";
import { after } from "next/server";

import { setLoginAddress } from "./auth-links";
import { addressChangedMail, readAuthSender } from "./auth-mail";
import {
  clearLanding,
  doorwayRefused,
  doorwayResponse,
  doorwayUnavailable,
} from "./doorway-page";
import type {
  DoorwayContext,
  DoorwayProducer,
  DoorwayView,
} from "./doorway-page";
import { defaultHome, landingKey, signInPath } from "./doorway-password";
import { providerUnavailable } from "./sign-in-answers";
import type { MailOutcome } from "../email/gateway";
import { deliverAuthMail } from "../identity/auth-mail-store";
import type { AuthMailRequest } from "../identity/auth-mail-store";
import {
  advanceLoginLinkEpoch,
  finishAddressChange,
  recordAddressChange,
} from "../identity/protected-links";
import type {
  AddressChangeKind,
  LandingKey,
} from "../identity/protected-links";

const ATTEMPTS = 3;

type Person = { id: string; email: string };

type Ready = {
  status: "ready";
  requestId: string;
  newEmail: string;
  oldEmail: string;
};

const VIEWS: Record<AddressChangeKind, { title: string; message: string }> = {
  address_change_current: {
    title: "Confirm the change of your sign-in e-mail",
    message:
      "Press Confirm to let your sign-in e-mail move to the new address. It changes once both links we sent are confirmed.",
  },
  address_change_new: {
    title: "Confirm your new sign-in e-mail",
    message:
      "Press Confirm to use this address to sign in. It changes once both links we sent are confirmed.",
  },
};

const signInView = (): DoorwayView => ({
  title: "Sign in to continue",
  message:
    "Sign in, in this browser, with the account this link is for. Then open the link from your e-mail again.",
  link: { href: signInPath(), label: "Sign in" },
});

const waitingView = (): DoorwayView => ({
  title: "One more step",
  message:
    "Now open the link we sent to your other address. Your sign-in e-mail changes once both are confirmed.",
});

const unchangedView = (surface: string): DoorwayView => ({
  title: "Your sign-in e-mail wasn’t changed",
  message:
    "We couldn’t change your sign-in e-mail to that address, so it stays as it was.",
  link: { href: defaultHome(surface), label: "Continue" },
});

const changedView = (newEmail: string, surface: string): DoorwayView => ({
  title: "Your sign-in e-mail is changed",
  message: `From now on, sign in with ${newEmail}.`,
  link: { href: defaultHome(surface), label: "Continue" },
});

async function signedInPerson(): Promise<Person | null | "unavailable"> {
  try {
    const supabase = await createClient(null);
    const { data, error } = await supabase.auth.getUser();

    if (error && providerUnavailable(error)) {
      return "unavailable";
    }

    const user = data.user;

    return user?.id && user.email ? { id: user.id, email: user.email } : null;
  } catch {
    return "unavailable";
  }
}

async function ensureEarlierLinksEnded(userId: string): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      await advanceLoginLinkEpoch(userId);

      return true;
    } catch {
      continue;
    }
  }

  return false;
}

async function applyLoginAddressChange(
  key: LandingKey,
  kind: AddressChangeKind,
  person: Person,
  ready: Ready,
): Promise<"applied" | "declined" | "unavailable" | "unfinished"> {
  const set = await setLoginAddress(person.id, ready.newEmail);

  if (set === "unavailable") {
    return "unavailable";
  }

  const applied = set === "changed";
  let finished: "applied" | "declined" | "refused";

  try {
    finished = await finishAddressChange(
      key,
      kind,
      person.id,
      ready.requestId,
      applied,
    );
  } catch {
    return applied ? "unfinished" : "declined";
  }

  if (!applied) {
    return "declined";
  }

  if (finished !== "applied" && !(await ensureEarlierLinksEnded(person.id))) {
    return "unfinished";
  }

  return "applied";
}

type AddressNotice = (
  request: AuthMailRequest<"auth_address_changed">,
  mail: Parameters<typeof deliverAuthMail>[1],
) => Promise<Pick<MailOutcome, "status">>;

async function tellOldAddress(
  notify: AddressNotice,
  tenantId: string,
  userId: string,
  oldEmail: string,
  requestId: string,
): Promise<void> {
  try {
    const sender = await readAuthSender(tenantId);

    if (!sender) {
      return;
    }

    const told = await notify(
      {
        tenantId,
        purpose: "auth_address_changed",
        requestId,
        recipient: { kind: "login", id: userId, email: oldEmail },
      },
      addressChangedMail(sender.fromName),
    );

    if (told.status !== "sent" && told.status !== "suppressed") {
      console.error("[auth] address_change_notice_not_sent");
    }
  } catch {
    console.error("[auth] address_change_notice_not_sent");
  }
}

export function addressChangeProducer(
  kind: AddressChangeKind,
  notify: AddressNotice,
): DoorwayProducer {
  function landing(context: DoorwayContext, error?: string): DoorwayView {
    return {
      ...VIEWS[kind],
      form: {
        action: context.path,
        csrf: context.csrf,
        step: "confirm",
        button: "Confirm",
        error,
      },
    };
  }

  const done = (context: DoorwayContext, view: DoorwayView) =>
    doorwayResponse(view, { cookies: [clearLanding(context.path)] });

  async function admit(recipientUserId: string | null, recoveryPath: string) {
    const person = await signedInPerson();

    if (person === "unavailable") {
      return doorwayUnavailable(recoveryPath);
    }

    if (!person || !recipientUserId || person.id !== recipientUserId) {
      return doorwayResponse(signInView(), { status: 401 });
    }

    return null;
  }

  async function act(context: DoorwayContext, form: URLSearchParams) {
    if (form.get("step") !== "confirm") {
      return doorwayRefused(context);
    }

    const person = await signedInPerson();

    if (person === "unavailable") {
      return doorwayUnavailable(context.recoveryPath);
    }

    if (!person) {
      return doorwayResponse(signInView(), { status: 401 });
    }

    const key = landingKey(context);
    const recorded = await recordAddressChange(key, kind, person.id);

    if (recorded.status === "refused") {
      return doorwayRefused(context, "confirm");
    }

    if (recorded.status === "waiting") {
      return done(context, waitingView());
    }

    if (recorded.status === "declined") {
      return done(context, unchangedView(context.surface));
    }

    const outcome = await applyLoginAddressChange(key, kind, person, recorded);

    if (outcome === "declined") {
      return done(context, unchangedView(context.surface));
    }

    if (outcome !== "unavailable") {
      after(() =>
        tellOldAddress(
          notify,
          context.tenantId,
          person.id,
          recorded.oldEmail,
          recorded.requestId,
        ),
      );
    }

    if (outcome === "applied") {
      return done(context, changedView(recorded.newEmail, context.surface));
    }

    return doorwayResponse(
      landing(
        context,
        "We couldn’t finish the change. Press Confirm to try again.",
      ),
      { status: 503 },
    );
  }

  return { kind, admit, landing, act };
}

export const addressChangeCurrentProducer = addressChangeProducer(
  "address_change_current",
  deliverAuthMail,
);

export const addressChangeNewProducer = addressChangeProducer(
  "address_change_new",
  deliverAuthMail,
);
