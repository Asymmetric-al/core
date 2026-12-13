import type {
  DonorFeedPost,
  DonorFeedPostsOptions,
} from "../hooks/donor-feed-posts";
import type { Post, PostWithAuthor } from "../types/database";

type Assert<T extends true> = T;

type Same<A, B> = [A, B] extends [B, A] ? true : false;

export type PostAssignmentContract = [
  Assert<"missionary_id" extends keyof Post ? false : true>,
  Assert<"missionary_id" extends keyof PostWithAuthor ? false : true>,
  Assert<"missionary_id" extends keyof DonorFeedPost ? false : true>,
  Assert<"missionaryId" extends keyof DonorFeedPostsOptions ? false : true>,
  Assert<
    Same<
      Pick<Post, "ministry_assignment_id">,
      { ministry_assignment_id: string | null }
    >
  >,
  Assert<DonorFeedPost extends PostWithAuthor ? true : false>,
  Assert<Same<NonNullable<DonorFeedPost["author"]>["id"], string>>,
  Assert<
    Same<
      Pick<DonorFeedPost, "title" | "post_type">,
      { title?: string | null; post_type?: string | null }
    >
  >,
];
