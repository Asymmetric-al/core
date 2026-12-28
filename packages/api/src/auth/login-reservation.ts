import {
  extendLinkIssuanceLease,
  releaseLinkIssuanceLease,
  takeLinkIssuanceLease,
} from "../identity/protected-links";

const RESERVED_SECONDS = 30;

export interface LoginReservation {
  keep: () => Promise<boolean>;
  release: () => Promise<void>;
}

export async function reserveLogin(
  userId: string,
): Promise<LoginReservation | null> {
  const key = `login-password:${userId}`;
  const token = await takeLinkIssuanceLease(key);

  if (!token) {
    return null;
  }

  const reservation: LoginReservation = {
    async keep() {
      try {
        return await extendLinkIssuanceLease(key, token, RESERVED_SECONDS);
      } catch {
        return false;
      }
    },
    async release() {
      try {
        await releaseLinkIssuanceLease(key, token);
      } catch {
        console.error("[auth] login_reservation_not_released");
      }
    },
  };

  if (await reservation.keep()) {
    return reservation;
  }

  await reservation.release();

  return null;
}
