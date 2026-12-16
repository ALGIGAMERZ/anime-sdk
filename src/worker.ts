
import { HttpClient } from "./transport/http.js";
import { FetchTransport } from "./transport/transport.js";
import { AnilistMeta } from "./meta/AnilistMeta.js";
import { AnimeParadiseProvider } from "./providers/AnimeParadiseProvider.js";
import { AllmangaProvider } from "./providers/AllmangaProvider.js";

const http = new HttpClient({
  transport: new FetchTransport(),
  timeoutMs: 20000
});

const anilist = new AnilistMeta(http);
const providers = [
  new AnimeParadiseProvider(http),
  new AllmangaProvider(http)
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: CORS });
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    if (request.method !== "GET") {
      return json({ error: "Method tidak diizinkan" }, 405);
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/sdk/search") {
        const q = url.searchParams.get("q");
        if (!q) return json({ error: "Masukkan kata pencarian" }, 400);

        return json({
          success: true,
          results: await anilist.search(q)
        });
      }

      const episodeMatch = path.match(/^\/sdk\/episodes\/(\d+)$/);

      if (episodeMatch) {
        const id = `anilist:${episodeMatch[1]}`;
        const results = [];

        for (const provider of providers) {
          try {
            const episodes = await anilist.fetchContentUnits(id, provider);
            if (episodes.length) {
              results.push({
                provider: provider.id,
                episodes
              });
            }
          } catch {
            // Lanjut ke provider berikutnya
          }
        }

        return json({ success: true, results });
      }

      const streamMatch = path.match(
        /^\/sdk\/stream\/(\d+)\/(\d+)$/
      );

      if (streamMatch) {
        const id = `anilist:${streamMatch[1]}`;
        const episode = Number(streamMatch[2]);
        const providerId = url.searchParams.get("provider");

        const provider = providers.find(p => p.id === providerId);

        if (!provider) {
          return json({ error: "Provider tidak ditemukan" }, 400);
        }

        const result = await anilist.resolveStream(
          id,
          episode,
          provider,
          "sub"
        );

        return json({ success: true, result });
      }

      return json({ error: "Endpoint tidak ditemukan" }, 404);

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
