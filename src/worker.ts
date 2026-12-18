
import { HttpClient } from "./transport/http.js";
import { FetchTransport } from "./transport/transport.js";
import { KitsuMeta } from "./meta/KitsuMeta.js";
import { AnimeParadiseProvider } from "./providers/AnimeParadiseProvider.js";
import { AllmangaProvider } from "./providers/AllmangaProvider.js";

const http = new HttpClient({
  transport: new FetchTransport(),
  timeoutMs: 20000
});

const kitsu = new KitsuMeta(http);

const providers = [
  new AnimeParadiseProvider(http),
  new AllmangaProvider(http)
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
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
  const out = (await aiBinding.run("@cf/meta/m2m100-1.2b", {
    text: part,
    source_lang: "english",
    target_lang: "indonesian"
  })) as { translated_text?: string };
  if (!out?.translated_text) throw new Error("Workers AI tidak mengembalikan terjemahan");
  return out.translated_text;
}

/** Coba Workers AI dulu bila ada, lalu Google. Gagal total = error (tidak pernah mengembalikan teks asli). */
async function translatePart(part: string): Promise<string> {
  const errors: string[] = [];
  for (const run of [translateViaAI, translateViaGoogle]) {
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

  // Terjemahkan bertahap, satu baris per cue; bila jumlah baris tidak cocok, pakai teks asli.
  const translated: string[] = [];
  let chunk: string[] = [];
  let size = 0;
  const flush = async () => {
    if (chunk.length === 0) return;
    const lines = (await translatePart(chunk.join("\n"))).split("\n");
    // jumlah baris tidak cocok: terjemahkan baris satu per satu agar waktu tampil tetap pas
    if (lines.length === chunk.length) translated.push(...lines);
    else for (const line of chunk) translated.push(await translatePart(line));
    chunk = [];
    size = 0;
  };
  for (const cue of cues) {
    if (size + cue.text.length > 1500) await flush();
    chunk.push(cue.text);
    size += cue.text.length + 1;
  }
  await flush();

  return "WEBVTT\n\n" + cues.map((c, i) => `${c.time}\n${translated[i].trim()}`).join("\n\n") + "\n";
}

function getMetaId(id: string) {
  const decoded = decodeURIComponent(id);
  return decoded.startsWith("kitsu:")
    ? decoded
    : `kitsu:${decoded}`;
}

export default {
  async fetch(request: Request, env?: { AI?: typeof aiBinding }): Promise<Response> {
    aiBinding = env?.AI;
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // TES: buka di browser /sdk/translate?q=hello untuk melihat terjemahan atau penyebab gagalnya.
    if (path === "/sdk/translate" && request.method === "GET") {
      try {
        const text = await translatePart(url.searchParams.get("q") || "Hello, my friend.");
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
        const id = getMetaId(episodeMatch[1]);
        const results = [];

        for (const provider of providers) {
          try {
            const episodes = await kitsu.fetchContentUnits(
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
        const id = getMetaId(streamMatch[1]);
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

        const result = await kitsu.resolveStream(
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
