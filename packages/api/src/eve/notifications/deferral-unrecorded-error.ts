export class EveNotificationDeferralUnrecordedError extends Error {
  constructor() {
    super("The notification deferral was not recorded.");
    this.name = "EveNotificationDeferralUnrecordedError";
  }
}
