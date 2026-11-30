import type { Config } from "@netlify/functions";
import { getToken } from "../lib/instagram.mts";

type Media = {
  id: string;
  caption?: string;
  media_type: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  media_url?: string;
  thumbnail_url?: string;
  permalink: string;
  children?: { data?: { media_type: string; media_url?: string; thumbnail_url?: string }[] };
};

// Carousel posts: use the first photo inside the album (the album's own media_url
// can be a video file when the first slide is a video).
const albumImage = (m: Media) => {
  const kids = m.children?.data ?? [];
  const photo = kids.find((k) => k.media_type === "IMAGE")?.media_url;
  return photo ?? kids[0]?.thumbnail_url ?? m.media_url;
};

export default async () => {
  const token = await getToken();
  if (!token) return Response.json({ posts: [], error: "No INSTAGRAM_ACCESS_TOKEN set" }, { headers: { "Cache-Control": "no-store" } });

  // Fetch every post (page through the API), capped as a safety limit.
  const MAX_POSTS = 500;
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

  while (next && data.length < MAX_POSTS) {
    const res = await fetch(next);
    if (!res.ok) {
      const body = await res.text();
      console.error("Instagram API error", res.status, body);
      if (data.length) break;
      let error = `Instagram API ${res.status}`;
      try { error += ": " + (JSON.parse(body)?.error?.message ?? ""); } catch {}
      const kind = token.slice(0, 4);
      return Response.json({ posts: [], error, tokenType: kind }, { status: 502, headers: { "Cache-Control": "no-store" } });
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
