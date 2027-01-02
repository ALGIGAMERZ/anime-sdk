
import { HttpClient } from "./transport/http.js";
import { FetchTransport } from "./transport/transport.js";
import { KitsuMeta } from "./meta/KitsuMeta.js";
import { MalMeta } from "./meta/MalMeta.js";
import type { BaseMetadataProvider } from "./meta/BaseMetadataProvider.js";
import { AnimeParadiseProvider } from "./providers/AnimeParadiseProvider.js";
import { AllmangaProvider } from "./providers/AllmangaProvider.js";

const http = new HttpClient({
  transport: new FetchTransport(),
  timeoutMs: 20000
});

const kitsu = new KitsuMeta(http);
const mal = new MalMeta(http);

const providers = [
  new AnimeParadiseProvider(http),
  new AllmangaProvider(http)
];

import { PROVIDER_ORDER, getNuvioStreams } from "./nuvio-bundle.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Vindra-Version",
  "Content-Type": "application/json; charset=utf-8"
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: CORS
  });
}

// Terjemahan teks (sinopsis) ke Bahasa Indonesia, hasilnya di-cache di Cloudflare.
const MAX_TRANSLATE_CHARS = 4000;

function splitText(text: string, max = 900): string[] {
  const parts: string[] = [];
  let current = "";
  for (const piece of text.split(/(?<=[.!?\n])/)) {
    if (current.length + piece.length > max && current.length > 0) {
      parts.push(current);
      current = "";
    }
    current += piece;
  }
  if (current) parts.push(current);
  return parts;
}

// Binding Workers AI (opsional, lihat wrangler.toml); diisi di setiap request.
let aiBinding: { run(model: string, input: unknown): Promise<unknown> } | undefined;

async function translateViaGoogle(part: string): Promise<string> {
  const api =
    "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=id&dt=t&q=" +
    encodeURIComponent(part);
  const res = await fetch(api, { headers: { "User-Agent": "Mozilla/5.0 (compatible; VindraSDK/1.0)" } });
  if (!res.ok) throw new Error(`Google Translate gagal (${res.status})`);
  const data = (await res.json()) as unknown[][][];
  return data[0].map(s => String(s[0] ?? "")).join("");
}

async function translateViaAI(part: string): Promise<string> {
  if (!aiBinding) throw new Error("Workers AI belum dipasang");
  const ai = aiBinding;
  // Model ini lebih lambat dan terbatas panjangnya: potong per baris, maksimal ~700 karakter, dikerjakan paralel.
  const groups: string[] = [];
  let current = "";
  for (const line of part.split("\n")) {
    if (current && current.length + line.length > 700) {
      groups.push(current);
      current = "";
    }
    current += (current ? "\n" : "") + line;
  }
  if (current) groups.push(current);
  const out = await Promise.all(groups.map(async group => {
    const r = (await ai.run("@cf/meta/m2m100-1.2b", {
      text: group,
      source_lang: "english",
      target_lang: "indonesian"
    })) as { translated_text?: string };
    if (!r?.translated_text) throw new Error("Workers AI tidak mengembalikan terjemahan");
    return r.translated_text;
  }));
  return out.join("\n");
}

/** Coba Google dulu (kualitas lebih baik), lalu Workers AI bila ada. Gagal total = error (tidak pernah mengembalikan teks asli). */
async function translatePart(part: string): Promise<string> {
  const errors: string[] = [];
  for (const run of [translateViaGoogle, translateViaAI]) {
    try {
      const result = (await run(part)).trim();
      if (result) return result;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(errors.join(" | "));
}

async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function translateToIndonesian(text: string): Promise<string> {
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`https://translate.cache.invalid/v2/${await sha256(text)}`);
  const hit = await cache.match(key);
  if (hit) return hit.text();

  const out: string[] = [];
  for (const part of splitText(text)) out.push(await translatePart(part));
  const result = out.join("").trim();

  await cache.put(
    key,
    new Response(result, { headers: { "Cache-Control": "public, max-age=2592000" } })
  );
  return result;
}

// Subtitle: ambil VTT/SRT, terjemahkan teksnya ke Indonesia, kembalikan sebagai VTT.
const MAX_SUBTITLE_BYTES = 1_500_000;

function toTimestamp(line: string): string {
  return line.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
}

async function translateSubtitle(source: string): Promise<string> {
  const blocks = source.replace(/^\uFEFF/, "").replace(/\r/g, "").split(/\n{2,}/);
  const cues: { time: string; text: string }[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const at = lines.findIndex(l => l.includes("-->"));
    if (at < 0) continue;
    const text = lines
      .slice(at + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\{[^}]*\}/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text) cues.push({ time: toTimestamp(lines[at]), text });
  }

  // Kelompokkan cue menjadi beberapa potongan, lalu terjemahkan beberapa potongan sekaligus.
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let size = 0;
  for (const cue of cues) {
    if (size + cue.text.length > 1800 && chunk.length > 0) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(cue.text);
    size += cue.text.length + 1;
  }
  if (chunk.length > 0) chunks.push(chunk);

  const results: string[][] = new Array(chunks.length);
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const at = next++;
      const lines = (await translatePart(chunks[at].join("\n"))).split("\n");
      // Jumlah baris tidak cocok: pakai teks asli untuk potongan itu agar waktu tampil tetap pas.
      results[at] = lines.length === chunks[at].length ? lines : chunks[at];
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, chunks.length) }, worker));
  const translated = results.flat();

  return "WEBVTT\n\n" + cues.map((c, i) => `${c.time}\n${translated[i].trim()}`).join("\n\n") + "\n";
}

// ---------- Provider Nuvio (judul dari Kitsu, bukan TMDB) ----------
interface KitsuAnime {
  titles: string[];
  name: string;
  episodeCount: number | null;
  startDate: string;
  status: string;
}

async function loadKitsuAnime(id: string): Promise<KitsuAnime | null> {
  const res = await fetch(`https://kitsu.io/api/edge/anime/${encodeURIComponent(id)}`, {
    headers: { Accept: "application/vnd.api+json" },
    signal: AbortSignal.timeout(8000)
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Kitsu HTTP ${res.status}`);
  const a = ((await res.json()) as { data?: { attributes?: Record<string, any> } }).data?.attributes;
  if (!a) return null;
  const titles: string[] = [];
  const add = (t: unknown) => {
    const text = typeof t === "string" ? t.trim() : "";
    if (text && !titles.some(x => x.toLowerCase() === text.toLowerCase())) titles.push(text);
  };
  // Situs sumber umumnya memakai judul romaji, jadi didahulukan.
  add(a.titles?.en_jp);
  add(a.canonicalTitle);
  add(a.titles?.en);
  add(a.titles?.ja_jp);
  for (const t of a.abbreviatedTitles ?? []) add(t);
  return {
    titles,
    name: a.canonicalTitle ?? titles[0] ?? "",
    episodeCount: airedCount(a.status, "finished", ["upcoming", "unreleased", "tba"], a.episodeCount),
    startDate: a.startDate ?? "",
    status: a.status ?? ""
  };
}

// ---------- Info anime dari MAL ID ----------
// Utama: aplikasi mengirim judul + jumlah episode sendiri (?titles=...&eps=...), karena IP Worker
// sering ditolak AniList/Jikan. Bila tidak dikirim, Worker mencoba AniList lalu Jikan.
function animeFromParams(sp: URLSearchParams): KitsuAnime | null {
  const raw = sp.get("titles");
  if (!raw) return null;
  let list: unknown;
  try { list = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const eps = Number(sp.get("eps"));
  return buildAnime(
    list.slice(0, 12).map(t => (typeof t === "string" ? t.slice(0, 200) : "")),
    (sp.get("name") ?? "").slice(0, 200),
    Number.isInteger(eps) && eps > 0 && eps <= 3000 ? eps : null,
    (sp.get("start") ?? "").slice(0, 10),
    ""
  );
}

const SOURCE_UA = "Mozilla/5.0 (compatible; VindraSDK/1.0; +https://vindra-sdk.arthurmavindra01.workers.dev)";
const ANILIST_QUERY =
  "query($id:Int){Media(idMal:$id,type:ANIME){title{romaji english native} synonyms episodes status " +
  "startDate{year month day} nextAiringEpisode{episode}}}";

function buildAnime(titleList: unknown[], name: string, episodeCount: number | null, startDate: string, status: string): KitsuAnime | null {
  const titles: string[] = [];
  for (const t of titleList) {
    const text = typeof t === "string" ? t.trim() : "";
    if (text && !titles.some(x => x.toLowerCase() === text.toLowerCase())) titles.push(text);
  }
  if (titles.length === 0) return null;
  return { titles, name: name || titles[0], episodeCount, startDate, status };
}

async function loadAnilistAnime(malId: string): Promise<KitsuAnime | null> {
  const res = await fetch("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": SOURCE_UA },
    body: JSON.stringify({ query: ANILIST_QUERY, variables: { id: Number(malId) } }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const m = ((await res.json()) as { data?: { Media?: Record<string, any> | null } }).data?.Media;
  if (!m) throw new Error("tidak ada di AniList");
  const d = m.startDate ?? {};
  const startDate = d.year ? `${d.year}-${String(d.month ?? 1).padStart(2, "0")}-${String(d.day ?? 1).padStart(2, "0")}` : "";
  // Anime yang masih tayang: hanya episode yang sudah tayang (episode berikutnya - 1).
  const next = typeof m.nextAiringEpisode?.episode === "number" ? m.nextAiringEpisode.episode : 0;
  const total = typeof m.episodes === "number" && m.episodes > 0 ? m.episodes : null;
  const episodeCount = next > 0 ? next - 1 : airedCount(m.status, "FINISHED", ["NOT_YET_RELEASED"], total);
  return buildAnime(
    [m.title?.romaji, m.title?.english, m.title?.native, ...(m.synonyms ?? [])],
    m.title?.romaji ?? m.title?.english ?? "",
    episodeCount,
    startDate,
    m.status ?? ""
  );
}

async function loadJikanAnime(malId: string): Promise<KitsuAnime | null> {
  const res = await fetch(`https://api.jikan.moe/v4/anime/${encodeURIComponent(malId)}`, {
    headers: { Accept: "application/json", "User-Agent": SOURCE_UA },
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const a = ((await res.json()) as { data?: Record<string, any> }).data;
  if (!a) throw new Error("data kosong");
  return buildAnime(
    [a.title, a.title_english, a.title_japanese, ...(a.title_synonyms ?? [])],
    a.title ?? "",
    airedCount(a.status, "Finished Airing", ["Not yet aired"], a.episodes),
    a.aired?.from ?? "",
    a.status ?? ""
  );
}

/** Judul + jumlah episode dari MAL ID, plus alasan gagal tiap sumber. Hasil sukses di-cache 1 jam. */
async function loadMalAnimeDetailed(malId: string): Promise<{ anime: KitsuAnime | null; reasons: string[] }> {
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`https://anime-info.cache.invalid/v2/mal/${encodeURIComponent(malId)}`);
  try {
    const hit = await cache.match(key);
    if (hit) return { anime: (await hit.json()) as KitsuAnime, reasons: [] };
  } catch { /* cache gagal: lanjut ambil langsung */ }
  const reasons: string[] = [];
  let anime: KitsuAnime | null = null;
  try { anime = await loadAnilistAnime(malId); }
  catch (e) { reasons.push("AniList: " + (e instanceof Error ? e.message : "gagal")); }
  if (!anime) {
    try { anime = await loadJikanAnime(malId); }
    catch (e) { reasons.push("Jikan: " + (e instanceof Error ? e.message : "gagal")); }
  }
  if (anime) {
    try {
      await cache.put(key, new Response(JSON.stringify(anime), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }
      }));
    } catch { /* abaikan */ }
  }
  return { anime, reasons };
}

/** Total rencana hanya dipakai bila anime sudah tamat; belum rilis = 0; selain itu tidak diketahui (null). */
function airedCount(status: unknown, finished: string, upcoming: string[], total: unknown): number | null {
  if (typeof status === "string" && upcoming.includes(status)) return 0;
  return status === finished && typeof total === "number" && total > 0 ? total : null;
}

/** Jumlah episode yang diketahui sudah tayang. Tidak pernah menebak. */
function episodeTotal(anime: KitsuAnime): number {
  return anime.episodeCount ?? 0;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("waktu habis")), ms);
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

function subtitleFormat(url: string): string {
  const u = url.toLowerCase();
  return u.includes(".srt") ? "srt" : u.includes(".ass") || u.includes(".ssa") ? "ass" : "vtt";
}

/** "mal:anime:123" memakai MyAnimeList; selain itu Kitsu (angka polos = Kitsu, seperti aplikasi lama). */
function pickMeta(raw: string): { meta: BaseMetadataProvider; id: string } {
  const decoded = decodeURIComponent(raw);
  if (decoded.startsWith("mal:")) return { meta: mal, id: decoded };
  return { meta: kitsu, id: decoded.startsWith("kitsu:") ? decoded : `kitsu:${decoded}` };
}

/** true bila versi aplikasi di bawah minimum (atau tidak mengirim versi). */
function outdated(version: string | null, minimum?: string): boolean {
  if (!minimum) return false;
  const a = (version ?? "").split(".").map(Number);
  const b = minimum.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

export default {
  async fetch(request: Request, env?: { AI?: typeof aiBinding; MIN_VERSION?: string }): Promise<Response> {
    aiBinding = env?.AI;
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    if (outdated(request.headers.get("X-Vindra-Version"), env?.MIN_VERSION)) {
      return json({ success: false, error: "Versi Vindra ini sudah tidak didukung. Silakan update." }, 426);
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // TES: buka di browser /sdk/translate?q=hello untuk melihat terjemahan atau penyebab gagalnya.
    if (path === "/sdk/translate" && request.method === "GET") {
      const q = url.searchParams.get("q") || "Hello, my friend.";
      if (q.length > 200) {
        return json({ success: false, error: "Teks terlalu panjang" }, 413);
      }
      try {
        const text = await translatePart(q);
        return json({ success: true, text, ai: Boolean(aiBinding) });
      } catch (error) {
        return json({
          success: false,
          ai: Boolean(aiBinding),
          error: error instanceof Error ? error.message : "Terjemahan gagal"
        }, 502);
      }
    }

    // TERJEMAHAN: POST /sdk/translate  body {"text": "..."}
    if (path === "/sdk/translate") {
      if (request.method !== "POST") {
        return json({ success: false, error: "Gunakan POST" }, 405);
      }
      try {
        const body = (await request.json()) as { text?: unknown };
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) {
          return json({ success: false, error: "Teks kosong" }, 400);
        }
        if (text.length > MAX_TRANSLATE_CHARS) {
          return json({ success: false, error: "Teks terlalu panjang" }, 413);
        }
        return json({ success: true, text: await translateToIndonesian(text) });
      } catch (error) {
        return json({
          success: false,
          error: error instanceof Error ? error.message : "Terjemahan gagal"
        }, 502);
      }
    }

    if (request.method !== "GET") {
      return json({ success: false, error: "Method tidak diizinkan" }, 405);
    }

    // DAFTAR EPISODE: GET /sdk/nuvio/mal/episodes/{malId} (baru) atau /sdk/nuvio/episodes/{kitsuId} (aplikasi lama)
    const nuvioEpisodes = path.match(/^\/sdk\/nuvio\/(mal\/)?episodes\/(\d+)$/);
    if (nuvioEpisodes) {
      const byMal = Boolean(nuvioEpisodes[1]);
      try {
        const given = byMal ? animeFromParams(url.searchParams) : null;
        let anime = given;
        let reasons: string[] = [];
        // Tanpa ?eps= dari aplikasi, cari jumlah episode di sumber metadata.
        if (!given || given.episodeCount === null) {
          if (byMal) {
            const loaded = await loadMalAnimeDetailed(nuvioEpisodes[2]);
            anime = loaded.anime ?? given;
            reasons = loaded.reasons;
          } else {
            anime = await loadKitsuAnime(nuvioEpisodes[2]);
          }
        }
        if (!anime) return json({ success: false, error: (byMal ? "Anime tidak ditemukan di AniList/MAL" : "Anime tidak ditemukan di Kitsu") + (reasons.length ? " (" + reasons.join("; ") + ")" : "") }, 404);
        return json({
          success: true,
          episodes: Array.from({ length: episodeTotal(anime) }, (_, i) => ({ number: i + 1, title: `Episode ${i + 1}` }))
        });
      } catch (error) {
        return json({ success: false, error: error instanceof Error ? error.message : "Gagal memuat episode" }, 502);
      }
    }

    // STREAM: GET /sdk/nuvio/mal/stream/{malId}/{episode} (baru) atau /sdk/nuvio/stream/{kitsuId}/{episode} (lama)
    // ?provider=otakudesu memilih satu sumber; tanpa itu sumber dicoba berurutan
    const nuvioStream = path.match(/^\/sdk\/nuvio\/(mal\/)?stream\/(\d+)\/(\d+)$/);
    if (nuvioStream) {
      const byMal = Boolean(nuvioStream[1]);
      const episode = Number(nuvioStream[3]);
      const given = byMal ? animeFromParams(url.searchParams) : null;
      const found = given ? { anime: given, reasons: [] as string[] }
        : byMal ? await loadMalAnimeDetailed(nuvioStream[2]) : { anime: await loadKitsuAnime(nuvioStream[2]).catch(() => null), reasons: [] as string[] };
      const anime = found.anime;
      if (!anime || anime.titles.length === 0) {
        return json({ success: false, error: (byMal ? "Judul anime tidak ditemukan di AniList/MAL" : "Judul anime tidak ditemukan di Kitsu") + (found.reasons.length ? " (" + found.reasons.join("; ") + ")" : "") }, 404);
      }
      const contentId = "titles:" + encodeURIComponent(JSON.stringify({ name: anime.name, titles: anime.titles }));
      const wanted = url.searchParams.get("provider");
      const order = wanted && PROVIDER_ORDER.includes(wanted) ? [wanted] : PROVIDER_ORDER;
      const tried: string[] = [];

      const startedAt = Date.now();
      for (const provider of order) {
        if (Date.now() - startedAt > 35_000) { tried.push("waktu habis"); break; }
        try {
          const found = await withTimeout(getNuvioStreams(provider, contentId, null, episode), 25000);
          if (!found.length) { tried.push(`${provider}: kosong`); continue; }
          const streams = found.map(st => {
            const headers: Record<string, string> = st.headers ?? {};
            return {
              sourceUrl: st.url,
              provider,
              quality: st.quality,
              language: st.language,
              headers: { ...headers, Referer: headers.Referer ?? headers.referer ?? "" },
              subtitles: (st.subtitles ?? []).map((t: { url: string; language?: string; name?: string }) => ({
                url: t.url,
                language: t.language ?? "",
                label: t.name ?? t.language ?? "Subtitle",
                format: subtitleFormat(t.url)
              }))
            };
          });
          return json({ success: true, result: { provider, streams } });
        } catch (error) {
          tried.push(`${provider}: ${error instanceof Error ? error.message : "gagal"}`);
        }
      }
      return json({ success: false, error: "Stream tidak ditemukan (" + tried.join("; ") + ")" }, 404);
    }

    // SUBTITLE TERJEMAHAN: GET /sdk/subtitle?url=...
    if (path === "/sdk/subtitle") {
      const target = url.searchParams.get("url") ?? "";
      if (!/^https?:\/\//i.test(target)) {
        return json({ success: false, error: "URL subtitle tidak valid" }, 400);
      }
      const vttHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "text/vtt; charset=utf-8",
        "Cache-Control": "public, max-age=2592000"
      };
      try {
        const cache = (caches as unknown as { default: Cache }).default;
        const key = new Request(`https://subtitle.cache.invalid/v2/${await sha256(target)}`);
        const hit = await cache.match(key);
        if (hit) return new Response(await hit.text(), { headers: vttHeaders });

        const res = await fetch(target);
        if (!res.ok) return json({ success: false, error: `Subtitle gagal diambil (${res.status})` }, 502);
        const raw = await res.text();
        if (raw.length > MAX_SUBTITLE_BYTES) {
          return json({ success: false, error: "Subtitle terlalu besar" }, 413);
        }
        const vtt = await translateSubtitle(raw);
        await cache.put(key, new Response(vtt, { headers: vttHeaders }));
        return new Response(vtt, { headers: vttHeaders });
      } catch (error) {
        return json({
          success: false,
          error: error instanceof Error ? error.message : "Terjemahan subtitle gagal"
        }, 502);
      }
    }

    try {
      // SEARCH ANIME
      if (path === "/sdk/search") {
        const q = url.searchParams.get("q");

        if (!q) {
          return json({
            success: false,
            error: "Masukkan kata pencarian"
          }, 400);
        }

        const results = await kitsu.search(q);

        return json({
          success: true,
          source: "kitsu",
          results
        });
      }

      // ANIME EPISODES
      const episodeMatch = path.match(/^\/sdk\/episodes\/(.+)$/);

      if (episodeMatch) {
        const { meta, id } = pickMeta(episodeMatch[1]);
        const results = [];

        for (const provider of providers) {
          try {
            const episodes = await meta.fetchContentUnits(
              id,
              provider
            );

            if (episodes.length > 0) {
              results.push({
                provider: provider.id,
                episodes
              });
            }
          } catch (error) {
            results.push({
              provider: provider.id,
              episodes: [],
              error: error instanceof Error
                ? error.message
                : "Provider gagal"
            });
          }
        }

        return json({
          success: true,
          results
        });
      }

      // STREAM EPISODE
      const streamMatch = path.match(
        /^\/sdk\/stream\/(.+)\/(\d+)$/
      );

      if (streamMatch) {
        const { meta, id } = pickMeta(streamMatch[1]);
        const episode = Number(streamMatch[2]);
        const providerId = url.searchParams.get("provider");

        const provider = providers.find(
          p => p.id === providerId
        );

        if (!provider) {
          return json({
            success: false,
            error: "Provider tidak ditemukan"
          }, 400);
        }

        const result = await meta.resolveStream(
          id,
          episode,
          provider,
          "sub"
        );

        return json({
          success: true,
          result
        });
      }

      return json({
        success: false,
        error: "Endpoint tidak ditemukan"
      }, 404);

    } catch (error) {
      return json({
        success: false,
        error: error instanceof Error
          ? error.message
          : "Terjadi kesalahan"
      }, 502);
    }
  }
};
