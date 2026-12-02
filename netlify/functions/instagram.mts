import type { Config } from "@netlify/functions";
import { fetchPosts, savedPosts, savePosts } from "../lib/feed.mts";

const fromBackup = async (error: string) => {
  const posts = await savedPosts();
  return Response.json({ posts, error, backup: true }, { status: posts.length ? 200 : 502, headers: { "Cache-Control": "no-store" } });
};

export default async () => {
  try {
    return await live();
  } catch (e) {
    console.error("Instagram feed failed", e);
    return fromBackup(String(e));
  }
};

const live = async () => {
  // Stay well inside Netlify's function time limit: stop paging after ~6s.
  const { posts: fresh, complete, error } = await fetchPosts(6000);
  if (error) return fromBackup(error);
  if (!fresh.length) return fromBackup("Instagram returned no posts");

  let posts = fresh;
  if (complete) {
    await savePosts(posts);
  } else {
    // Ran out of time: newest posts come from Instagram now, older ones from the last
    // full sync (instagram-sync runs hourly), so old #bts / #drone posts never drop off.
    const seen = new Set(fresh.map((p) => p.id));
    posts = [...fresh, ...(await savedPosts()).filter((p) => !seen.has(p.id))];
  }

  return Response.json(
    { posts },
    {
      headers: {
        "Cache-Control": "public, max-age=60",
        // Short CDN cache so new Instagram posts show on the site within a few minutes.
        "Netlify-CDN-Cache-Control": "public, durable, s-maxage=300, stale-while-revalidate=60",
      },
    }
  );
};

export const config: Config = { path: "/api/instagram" };
