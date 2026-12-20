import { staffRefusalError } from "../../identity/staff-refusal";
import { ApiHttpError } from "../../shared/api-http-error";

import type { CommandRefusal } from "../../posts/command-client";

export function launchRefusal(error: CommandRefusal | null): never {
  const staff = error ? staffRefusalError(error) : null;

  if (staff) {
    throw staff;
  }

  switch (error?.code ?? "") {
    case "42501": {
      throw new ApiHttpError(
        403,
        "A dedicated Eve launch permission is required.",
      );
    }

    case "P0002": {
      throw new ApiHttpError(404, "Required Eve launch state was not found.");
    }

    case "40001": {
      throw new ApiHttpError(
        409,
        "Eve launch state changed. Refresh and review the target again.",
      );
    }

    case "55000": {
      throw new ApiHttpError(409, "Eve launch readiness is not satisfied.");
    }

    case "22023": {
      throw new ApiHttpError(400, "The Eve launch request is invalid.");
    }

    case "23505": {
      throw new ApiHttpError(409, "This Eve launch record already exists.");
    }

    default: {
      throw new Error(error?.message ?? "eve_launch_mutation_failed");
    }
  }
}
