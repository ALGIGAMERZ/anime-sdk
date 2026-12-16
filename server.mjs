
import {
  HttpClient,
  startServer,
  AllmangaProvider,
  GogoanimeProvider,
  AnimeParadiseProvider,
  AnilistMeta,
  MappingClient
} from './dist/index.js';

const http = new HttpClient({
  timeoutMs: 25000
});

const mapping = new MappingClient(http);

const server = startServer({
  providers: [
    new AllmangaProvider(http),
    new GogoanimeProvider(http),
    new AnimeParadiseProvider(http)
  ],
  metaProviders: [
    new AnilistMeta(http, {
      mappingClient: mapping
    })
  ],
  port: Number(process.env.PORT || 3000)
});

console.log('Vindra Anime API is running');
