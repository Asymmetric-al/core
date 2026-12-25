import { signInCallback } from "@asym/api/auth/callback";

import { callbackWithClipboardReset } from "@/src/cms/clipboard-reset";

export const GET = callbackWithClipboardReset(signInCallback);
