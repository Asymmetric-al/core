import {
  extendLinkIssuanceLease,
  releaseLinkIssuanceLease,
  reserveLoginFinish,
} from "../identity/protected-links";

const RESERVED_SECONDS = 30;

export interface LoginReservation {
  keep: () => Promise<boolean>;
  release: () => Promise<void>;
}

export async function reserveLogin(
  userId: string,
): Promise<LoginReservation | null> {
  const lease = await reserveLoginFinish(userId);

  if (!lease) {
    return null;
  }

  const { account, token } = lease;

  return {
    async keep() {
      try {
        return await extendLinkIssuanceLease(account, token, RESERVED_SECONDS);
      } catch {
        return false;
      }
    },
    async release() {
      try {
        await releaseLinkIssuanceLease(account, token);
      } catch {
        console.error("[auth] login_reservation_not_released");
      }
    },
  };
}
