import { getStore } from "@netlify/blobs";
import { getToken } from "./instagram.mts";

type Media = {
  id: string;
  caption?: string;
  media_type: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  media_url?: string;
  thumbnail_url?: string;
  permalink: string;
  children?: { data?: { media_type: string; media_url?: string; thumbnail_url?: string }[] };
};

export type Post = { id: string; caption: string; image?: string; video: boolean; videoUrl?: string; permalink: string };

// Carousel posts: use the first photo inside the album (the album's own media_url
// can be a video file when the first slide is a video).
const albumImage = (m: Media) => {
  const kids = m.children?.data ?? [];
  const photo = kids.find((k) => k.media_type === "IMAGE")?.media_url;
  return photo ?? kids[0]?.thumbnail_url ?? m.media_url;
};

const STORE = "instagram";
const FEED_KEY = "last-feed";

// Last saved feed, kept in Blobs. Used when Instagram errors, and to fill in the older
// posts when a live request runs out of time before paging through the whole account.
export const savedPosts = async (): Promise<Post[]> => {
  try { return ((await getStore(STORE).get(FEED_KEY, { type: "json" })) as { posts?: Post[] } | null)?.posts ?? []; } catch { return []; }
};
export const savePosts = async (posts: Post[]) => {
  try { await getStore(STORE).setJSON(FEED_KEY, { posts, savedAt: new Date().toISOString() }); } catch (e) { console.error("Could not save feed", e); }
};

// Page through the account's posts, newest first, until done or the time budget runs out.
// The Instagram API is slow (~2s per page), so a big account may not finish in one request.
export async function fetchPosts(budgetMs: number): Promise<{ posts: Post[]; complete: boolean; error?: string }> {
  const token = await getToken();
  if (!token) return { posts: [], complete: false, error: "No INSTAGRAM_ACCESS_TOKEN set" };

  const MAX_POSTS = 2000;
  const data: Media[] = [];
  // Instagram-login tokens (IGAA…) use graph.instagram.com/me; Meta business /
  // system-user tokens (EA…) use graph.facebook.com with the Instagram account ID.
  const igUserId = Netlify.env.get("INSTAGRAM_USER_ID") || "17841404534216952";
  const first = token.startsWith("EA")
    ? new URL(`https://graph.facebook.com/v23.0/${igUserId}/media`)
    : new URL("https://graph.instagram.com/me/media");
  first.searchParams.set("fields", "id,caption,media_type,media_url,thumbnail_url,permalink,children{media_type,media_url,thumbnail_url}");
  first.searchParams.set("limit", "100");
  first.searchParams.set("access_token", token);
  let next: string | undefined = first.toString();

  const started = Date.now();
  while (next && data.length < MAX_POSTS && (data.length === 0 || Date.now() - started < budgetMs)) {
    const res = await fetch(next, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      const body = await res.text();
      console.error("Instagram API error", res.status, body);
      if (data.length) break;
      let error = `Instagram API ${res.status}`;
      try { error += ": " + (JSON.parse(body)?.error?.message ?? ""); } catch {}
      return { posts: [], complete: false, error };
    }
    const page = (await res.json()) as { data?: Media[]; paging?: { next?: string } };
    data.push(...(page.data ?? []));
    next = page.paging?.next;
  }

  const posts = data
    .map((m) => ({
      id: m.id,
      caption: m.caption ?? "",
      image: m.media_type === "VIDEO" ? m.thumbnail_url : m.media_type === "CAROUSEL_ALBUM" ? albumImage(m) : m.media_url,
      video: m.media_type === "VIDEO",
      videoUrl: m.media_type === "VIDEO" ? m.media_url : undefined,
      permalink: m.permalink,
    }))
    .filter((p) => p.image);
  return { posts, complete: !next };
}
