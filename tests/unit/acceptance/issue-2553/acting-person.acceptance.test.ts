import { memoryWorld } from "../issue-2547/memory-world";
import {
  describeActingPerson,
  describeAuthorityAnswers,
} from "./acting-scenarios";

describeActingPerson("in memory", memoryWorld);

describeAuthorityAnswers();
