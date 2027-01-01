import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { providerAddressOf } from "@asym/auth/login-mailbox";
import { admitApiMutation } from "@asym/auth/mutation-admission";
import { isCoreSessionHost, readStaffSession } from "@asym/auth/staff-session";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { checkCurrentPassword } from "./password";
import { noStoreJson, SIGN_IN_PASSWORD_MAX_LENGTH } from "./sign-in-answers";
import { recordStaffProof } from "../identity/record-staff-proof";
import { createRequestSessionClient } from "../shared/request-session-client";

import type { StaffPasswordProofAnswer } from "./staff-password-proof-answers";

const staffPasswordBodySchema = z.object({
  password: z.string().min(1).max(SIGN_IN_PASSWORD_MAX_LENGTH),
});

export async function passwordPOST(request: NextRequest) {
  if (!isCoreSessionHost(request.headers.get("host") ?? request.nextUrl.host)) {
    return noStoreJson({ error: "Not found." }, 404);
  }

  const refused = await admitApiMutation(
    request,
    "/api/admin/staff-session/password",
    "staff",
  );

  if (refused) {
    return refused;
  }

  try {
    const auth = await getAuthContext(request, { roleClass: "staff" });

    const loginAddress = providerAddressOf({ email: auth.email ?? "" });

    if (!auth.isAuthenticated || !auth.userId || !auth.email || !loginAddress) {
      return noStoreJson({ error: "Sign in again." }, 401);
    }

    const scope = requestScopeOf(auth);

    if (
      !auth.tenantId ||
      auth.assignment?.membershipRole !== "staff" ||
      !scope
    ) {
      return noStoreJson({ error: "Staff access required." }, 403);
    }

    const parsedBody = staffPasswordBodySchema.safeParse(
      await request.json().catch(() => null),
    );

    if (!parsedBody.success) {
      return noStoreJson({ error: "Enter your current password." }, 400);
    }

    const client = await createRequestSessionClient(request, scope);
    const state = await readStaffSession(client, auth.tenantId);

    if (state.state === "unavailable") {
      return noStoreJson(
        { error: "Identity verification is unavailable." },
        503,
      );
    }

    if (state.state === "expired") {
      return noStoreJson({ error: "Sign in again." }, 401);
    }

    if (state.state !== "active" || state.userId !== auth.userId) {
      return noStoreJson({ error: "Staff access required." }, 403);
    }

    const result = await checkCurrentPassword(request, {
      subject: state.userId,
      mailbox: auth.email,
      current: parsedBody.data.password,
      loginAddress,
    });

    if (result) {
      return noStoreJson(
        { code: result.code, error: result.error },
        result.status,
      );
    }

    if (
      !(await recordStaffProof(state.userId, state.sessionId, auth.tenantId))
    ) {
      return noStoreJson(
        { error: "Staff session changed. Sign in again." },
        403,
      );
    }

    return noStoreJson({ ok: true } satisfies StaffPasswordProofAnswer);
  } catch {
    return noStoreJson({ error: "Identity verification is unavailable." }, 503);
  }
}
