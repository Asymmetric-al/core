export class EveNotificationDeliveredUnrecordedError extends Error {
  constructor() {
    super(
      "The provider accepted the notification; its delivery is unrecorded.",
    );
    this.name = "EveNotificationDeliveredUnrecordedError";
  }
}
