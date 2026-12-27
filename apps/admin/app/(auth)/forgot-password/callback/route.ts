import { passwordRecoveryCallback } from "@asym/api/auth/password-recovery";

import { callbackWithClipboardReset } from "@/src/cms/clipboard-reset";

export const GET = callbackWithClipboardReset(passwordRecoveryCallback);
