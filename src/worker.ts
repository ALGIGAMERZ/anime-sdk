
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
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8"
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: CORS
  });
}

function getMetaId(id: string) {
  const decoded = decodeURIComponent(id);
  return decoded.startsWith("kitsu:")
    ? decoded
    : `kitsu:${decoded}`;
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    if (request.method !== "GET") {
      return json({ success: false, error: "Method tidak diizinkan" }, 405);
    }

    const url = new URL(request.url);
    const path = url.pathname;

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
