import { appBasePath } from "@asym/database/app-base-path";

import { finishSignIn, proveMailbox } from "./account-sign-in";
import {
  busyView,
  doorwayRedirect,
  doorwayRefused,
  doorwayResponse,
  doorwayUnavailable,
  otherAccountView,
  unfinishedView,
} from "./doorway-page";
import { sharedOriginChanged, signInPath } from "./doorway-password";
import { verifierDigest } from "./link-seal";
import { noticeOfSignIn, requestOfLink } from "./sign-in-ask-cookie";

export async function pressSignIn(press: {
  request: Request;
  tenantId: string;
  selector: string;
  verifier: string;
  path: string;
  csrf: string;
}): Promise<Response | null> {
  const { request, tenantId, selector, verifier, path, csrf } = press;
  const recoveryPath = signInPath();

  const attempt = await proveMailbox({
    tenantId,
    selector,
    proof: { kind: "link", digest: verifierDigest(selector, verifier) },
  });

  if (attempt.status === "refused") {
    return null;
  }

  if (attempt.status === "ended") {
    return doorwayRefused({ path, recoveryPath });
  }

  if (attempt.status === "unavailable") {
    return doorwayUnavailable(recoveryPath);
  }

  if (attempt.status === "unfinished") {
    return doorwayResponse(unfinishedView(recoveryPath), { status: 503 });
  }

  if (attempt.status !== "proven") {
    return doorwayResponse(
      otherAccountView(
        { path, csrf },
        "This link signs in another account. Sign out, then open the link in your email again.",
      ),
      { status: 401 },
    );
  }

  const asked = requestOfLink(request, selector);
  const finish = await finishSignIn(request, attempt, asked);

  if (finish.status === "signed-in") {
    return doorwayRedirect(`${appBasePath()}${finish.to}`, [
      ...finish.cookies,
      sharedOriginChanged(),
      ...(asked ? [] : [noticeOfSignIn(request)]),
    ]);
  }

  if (finish.status === "unavailable") {
    return doorwayUnavailable(recoveryPath);
  }

  return doorwayResponse(
    finish.status === "busy" ? busyView : unfinishedView(recoveryPath),
    { status: 503 },
  );
}
