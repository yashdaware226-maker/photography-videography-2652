import type { Config } from "@netlify/functions";
import { getStore } from "@netlify/blobs";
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

// Last good feed, kept in Blobs so the site still shows real work if Instagram
// errors or is slow (instead of falling back to the sample stock photos).
const lastGood = async () => {
  try { return ((await getStore("instagram").get("last-feed", { type: "json" })) as { posts?: unknown[] } | null)?.posts ?? []; } catch { return []; }
};
const fromBackup = async (error: string) => {
  const posts = await lastGood();
  return Response.json({ posts, error, backup: true }, { status: posts.length ? 200 : 502, headers: { "Cache-Control": "no-store" } });
};

export default async (req: Request) => {
  try {
    return await live(new URL(req.url).searchParams.get("debug") === "bts");
  } catch (e) {
    console.error("Instagram feed failed", e);
    return fromBackup(String(e));
  }
};

const live = async (debug = false) => {
  const token = await getToken();
  if (!token) return fromBackup("No INSTAGRAM_ACCESS_TOKEN set");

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
  first.searchParams.set("limit", "50");
  first.searchParams.set("access_token", token);
  let next: string | undefined = debug ? undefined : first.toString();

  // Stay well inside Netlify's function time limit: stop paging after ~6s.
  const started = Date.now();
  while (next && data.length < MAX_POSTS && (data.length === 0 || Date.now() - started < 6000)) {
    const res = await fetch(next, { signal: AbortSignal.timeout(7000) });
    if (!res.ok) {
      const body = await res.text();
      console.error("Instagram API error", res.status, body);
      if (data.length) break;
      let error = `Instagram API ${res.status}`;
      try { error += ": " + (JSON.parse(body)?.error?.message ?? ""); } catch {}
      return fromBackup(error);
    }
    const page = (await res.json()) as { data?: Media[]; paging?: { next?: string } };
    data.push(...(page.data ?? []));
    next = page.paging?.next;
  }

  // TEMP diagnostics (remove before merge): what Instagram returned for BTS-looking posts.
  if (debug) {
    // Full scan with light fields only, so it is quick.
    const all: Media[] = [];
    const u = new URL(first.toString());
    u.searchParams.set("fields", "id,caption,media_type,permalink,timestamp,is_shared_to_feed");
    u.searchParams.set("limit", "100");
    let n: string | undefined = u.toString();
    const t0 = Date.now();
    while (n && Date.now() - t0 < 20000) {
      const r = await fetch(n);
      if (!r.ok) { return Response.json({ error: r.status, body: await r.text() }); }
      const pg = (await r.json()) as { data?: Media[]; paging?: { next?: string } };
      all.push(...(pg.data ?? []));
      n = pg.paging?.next;
    }
    return Response.json({
      fullScan: all.length, fullScanDone: !n, fullMs: Date.now() - t0,
      bts: all.filter((m) => /bts|behind/i.test(m.caption ?? "")).map((m) => ({ ...m, caption: (m.caption ?? "").slice(-150) })),
      oldest: all.slice(-2),
    }, { headers: { "Cache-Control": "no-store" } });
  }
  if (false) {
    return Response.json({
      raw: data.length,
      pagingStoppedEarly: Boolean(next),
      ms: Date.now() - started,
      types: data.reduce((a: Record<string, number>, m) => ({ ...a, [m.media_type]: (a[m.media_type] || 0) + 1 }), {}),
      noImage: data.filter((m) => !(m.media_type === "VIDEO" ? m.thumbnail_url : m.media_type === "CAROUSEL_ALBUM" ? albumImage(m) : m.media_url)).map((m) => ({ type: m.media_type, link: m.permalink, cap: (m.caption ?? "").slice(-120) })),
      btsLike: data.filter((m) => /bts|behind/i.test(m.caption ?? "")).map((m) => ({ type: m.media_type, media: Boolean(m.media_url), thumb: Boolean(m.thumbnail_url), link: m.permalink, cap: (m.caption ?? "").slice(-120) })),
    }, { headers: { "Cache-Control": "no-store" } });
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

  if (!posts.length) return fromBackup("Instagram returned no posts");
  try { await getStore("instagram").setJSON("last-feed", { posts, savedAt: new Date().toISOString() }); } catch (e) { console.error("Could not save backup feed", e); }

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
