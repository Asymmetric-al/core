import { withDoorwayName } from "./doorway-name";
import { handOffGET } from "./website-hand-off";

export const GET = (request: Request): Promise<Response> =>
  withDoorwayName(request, () => handOffGET(request));
