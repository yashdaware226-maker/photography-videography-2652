import type { Config } from "@netlify/functions";
import { fetchPosts, savedPosts, savePosts } from "../lib/feed.mts";

// Hourly: page through every post (no visitor is waiting, so it can take longer than
// /api/instagram may) and save the full feed. /api/instagram uses it for older posts.
// Budget stays under the 30s scheduled-function limit (each page can take up to 8s).
export default async () => {
  const { posts, complete, error } = await fetchPosts(20000);
  if (error) return console.error("Instagram sync failed", error);
  if (complete) {
    await savePosts(posts);
    return console.log(`Instagram sync saved all ${posts.length} posts`);
  }
  // Didn't reach the oldest posts this time: keep the older ones from the last save.
  const seen = new Set(posts.map((p) => p.id));
  const merged = [...posts, ...(await savedPosts()).filter((p) => !seen.has(p.id))];
  await savePosts(merged);
  console.warn(`Instagram sync ran out of time after ${posts.length} posts; saved ${merged.length} with older ones kept`);
};

export const config: Config = { schedule: "@hourly" };
