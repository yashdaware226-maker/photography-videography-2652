import type { Config } from "@netlify/functions";
import { fetchPosts, savePosts } from "../lib/feed.mts";

// Hourly: page through every post (no visitor is waiting, so it can take longer than
// /api/instagram may) and save the full feed. /api/instagram uses it for older posts.
export default async () => {
  const { posts, complete, error } = await fetchPosts(25000);
  if (error) return console.error("Instagram sync failed", error);
  if (!complete) return console.error(`Instagram sync ran out of time after ${posts.length} posts`);
  await savePosts(posts);
  console.log(`Instagram sync saved ${posts.length} posts`);
};

export const config: Config = { schedule: "@hourly" };
