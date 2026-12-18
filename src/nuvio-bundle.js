// src/nuvio/shared/http.js
var HTML_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
var REQUEST_TIMEOUT_MS = 15e3;
function withTimeout(promise, ms) {
  if (typeof setTimeout !== "function" || !(ms > 0)) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`request timed out after ${ms}ms`)),
      ms
    );
    const clear = typeof clearTimeout === "function" ? clearTimeout : () => {
    };
    promise.then(
      (value) => {
        clear(timer);
        resolve(value);
      },
      (error) => {
        clear(timer);
        reject(error);
      }
    );
  });
}
function createHttpClient({
  userAgent,
  accept = HTML_ACCEPT,
  defaultHeaders = {},
  budgetMs = 5e4,
  startedAt = Date.now(),
  log
}) {
  const remaining = () => budgetMs - (Date.now() - startedAt);
  async function text(url, options = {}) {
    if (remaining() <= 0) {
      log.warn(`Time budget exhausted, skipping ${url}`);
      return null;
    }
    const headers = Object.assign(
      {
        Accept: accept,
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": userAgent
      },
      defaultHeaders,
      options.headers || {}
    );
    const init = { headers, method: options.method || "GET" };
    if (options.body !== void 0 && options.body !== null)
      init.body = options.body;
    try {
      const timeout = Math.min(REQUEST_TIMEOUT_MS, Math.max(1e3, remaining()));
      const response = await withTimeout(fetch(url, init), timeout);
      if (!response || response.status === 0 || !response.ok) {
        log.warn(
          `HTTP ${response ? response.status : "no-response"} for ${url}`
        );
        return null;
      }
      return await response.text() || "";
    } catch (error) {
      log.warn(
        `Request failed for ${url}: ${error?.message ? error.message : error}`
      );
      return null;
    }
  }
  async function json(url, options = {}) {
    const payload = await text(
      url,
      Object.assign({}, options, {
        headers: Object.assign(
          { Accept: "application/json" },
          options.headers || {}
        )
      })
    );
    if (!payload) return null;
    try {
      return JSON.parse(payload);
    } catch (_error) {
      log.warn(`Invalid JSON from ${url}`);
      return null;
    }
  }
  return { budgetMs, json, remaining, startedAt, text };
}

// src/nuvio/shared/log.js
function createLogger(tag) {
  const prefix = `[${tag}]`;
  function write(level, args) {
    const target = console[level] || console.log;
    target(prefix, ...args);
  }
  return {
    debug(...args) {
      write("log", args);
    },
    error(...args) {
      write("error", args);
    },
    info(...args) {
      write("info", args);
    },
    warn(...args) {
      write("warn", args);
    }
  };
}

// src/nuvio/shared/media.js
function originOf(url) {
  const match = String(url || "").match(/^(https?:\/\/[^/]+)/i);
  return match ? match[1] : "";
}
function isHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || ""));
}
function ensureTrailingSlash(url) {
  if (!url) return "";
  return url.endsWith("/") ? url : `${url}/`;
}
function absoluteUrl(url, baseUrl) {
  const value = String(url || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (value.indexOf("//") === 0) return `https:${value}`;
  if (value.charAt(0) === "/") return `${originOf(baseUrl)}${value}`;
  return `${ensureTrailingSlash(originOf(baseUrl) || baseUrl)}${value}`;
}
function streamTitle(value) {
  return String(value === null || value === void 0 ? "" : value).replace(/\s+/g, " ").trim().slice(0, 120);
}
function buildStream({
  name,
  provider,
  title,
  url,
  quality,
  type,
  language,
  referer,
  origin,
  subtitles,
  userAgent
}) {
  const headers = { "User-Agent": userAgent };
  if (referer) headers.Referer = ensureTrailingSlash(referer);
  if (origin) headers.Origin = origin;
  const stream = {
    headers,
    language,
    name,
    provider,
    quality: quality || "HD",
    title: streamTitle(title),
    type,
    url
  };
  if (Array.isArray(subtitles) && subtitles.length) {
    stream.subtitles = subtitles;
  }
  return stream;
}
async function probeHlsQuality(http, streamUrl, referer) {
  if (!streamUrl || streamUrl.indexOf(".m3u8") === -1) return null;
  if (http.remaining() < 2e4) return null;
  const headers = {};
  if (referer) headers.Referer = ensureTrailingSlash(referer);
  const playlist = await http.text(streamUrl, { headers });
  if (!playlist) return null;
  const pattern = /RESOLUTION=\d+x(\d+)/g;
  let best = 0;
  let match = pattern.exec(playlist);
  while (match) {
    const height = Number.parseInt(match[1], 10);
    if (height > best && height <= 4320) best = height;
    match = pattern.exec(playlist);
  }
  return best > 0 ? `${best}p` : null;
}

// src/nuvio/shared/text.js
function decodeEntities(value) {
  return String(value === null || value === void 0 ? "" : value).replace(
    /&#x([0-9a-f]+);/gi,
    (_match, hex) => String.fromCharCode(Number.parseInt(hex, 16))
  ).replace(
    /&#(\d+);/g,
    (_match, decimal) => String.fromCharCode(Number.parseInt(decimal, 10))
  ).replace(/&nbsp;/gi, " ").replace(/&quot;/gi, '"').replace(/&#0*39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&");
}
function cleanText(value) {
  return decodeEntities(value).replace(/\s+/g, " ").trim();
}
function normalize(value) {
  let text = String(
    value === null || value === void 0 ? "" : value
  ).toLowerCase();
  try {
    text = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  } catch (_error) {
  }
  text = text.replace(/&/g, " and ").replace(/['`\u2019]/g, "");
  return text.replace(/[^a-z0-9]+/g, " ").trim();
}
function cleanCandidate(value) {
  let text = String(value === null || value === void 0 ? "" : value);
  text = text.replace(/\([^)]*episode[^)]*\)/gi, " ");
  text = text.replace(
    /\([^)]*(?:sub|dub|batch|bd|bluray|movie|tv|ova|ona|special)[^)]*\)/gi,
    " "
  );
  text = text.replace(/subtitle\s+indonesia/gi, " ");
  text = text.replace(/\bsub\s*indo\b/gi, " ");
  text = text.replace(/\bdub\s*indo\b/gi, " ");
  return text.replace(/\s+/g, " ").trim();
}
function canonicalSeason(value) {
  let text = String(value === null || value === void 0 ? "" : value);
  text = text.replace(/\b(\d+)(?:st|nd|rd|th)\s+season\b/g, "season $1");
  text = text.replace(/\bs(\d+)\b/g, "season $1");
  return text;
}
function ordinal(value) {
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
  if (value % 10 === 1) return `${value}st`;
  if (value % 10 === 2) return `${value}nd`;
  if (value % 10 === 3) return `${value}rd`;
  return `${value}th`;
}
function toPositiveInt(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

// src/nuvio/shared/selection.js
function scoreTitle(candidate, query, season) {
  const c = canonicalSeason(normalize(cleanCandidate(candidate)));
  const q = canonicalSeason(normalize(query));
  if (!c || !q) return 0;
  let score = 0;
  if (c === q) {
    score = 100;
  } else if (c.indexOf(q) === 0) {
    score = 70 - Math.min(20, (c.length - q.length) / 4);
  } else if (q.indexOf(c) === 0) {
    score = 65;
  } else {
    const queryTokens = q.split(" ");
    const candidateTokens = c.split(" ");
    const tokens = {};
    for (const token of candidateTokens) tokens[token] = true;
    let hits = 0;
    for (const token of queryTokens) if (tokens[token]) hits += 1;
    const ratio = hits / Math.max(1, queryTokens.length);
    if (ratio >= 0.6) score = Math.round(ratio * 55);
  }
  if (!score) return 0;
  const seasonMatch = c.match(/(?:season|part)\s*(\d+)/) || c.match(/\bs(\d+)\b/);
  if (seasonMatch) {
    const candidateSeason = Number.parseInt(seasonMatch[1], 10);
    if (season && candidateSeason !== season) score -= 30;
    else score += 10;
  } else if (season && season > 1) {
    score -= 30;
  }
  return Math.max(0, score);
}
async function findBestMatch({
  titles,
  season,
  maxQueries = 4,
  search,
  log
}) {
  const queries = [];
  const seen = {};
  for (const title of titles) {
    const value = cleanText(title);
    if (!value) continue;
    const key = normalize(value);
    if (!key || seen[key]) continue;
    seen[key] = true;
    queries.push(value);
    if (queries.length >= maxQueries) break;
  }
  let best = null;
  for (let index = 0; index < queries.length; index += 1) {
    const results = await search(queries[index]);
    for (const result of results) {
      const score = Math.max(
        scoreTitle(result.title, queries[index], season),
        result.jname ? scoreTitle(result.jname, queries[index], season) : 0
      );
      if (score > 0 && (!best || score > best.score)) {
        best = { item: result, score };
      }
    }
    if (best && best.score >= 90) break;
    if (index >= 1 && best && best.score >= 75) break;
  }
  if (log && best) {
    log.debug(
      `Matched "${best.item.title}" with score ${best.score.toFixed(2)}`
    );
  }
  return best && best.score >= 55 ? best : null;
}

// src/nuvio/shared/tmdb.js
var TMDB_API_BASE = "https://api.themoviedb.org/3";
var ID_PREFIX = /^(?:tmdb|movie|series|show)[:/]/i;
var TRACKER_ID = /^(mal|anilist|kitsu|anidb|tvdb):(\d+)(?::(\d+))?$/i;
var IMDB_ID = /^(?:imdb:)?(tt\d+)$/i;
function readTmdbKey() {
  if (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) {
    return String(globalThis.TMDB_API_KEY);
  }
  return "";
}
function parseContentId(rawId) {
  const raw = cleanText(rawId);
  const tracker = raw.match(TRACKER_ID);
  if (tracker) {
    return {
      kind: tracker[1].toLowerCase(),
      seasonSuffix: tracker[3] ? Number.parseInt(tracker[3], 10) : null,
      value: tracker[2]
    };
  }
  const imdb = raw.match(IMDB_ID);
  if (imdb) return { kind: "imdb", seasonSuffix: null, value: imdb[1] };
  const numeric = raw.replace(ID_PREFIX, "");
  if (/^\d+$/.test(numeric))
    return { kind: "tmdb", seasonSuffix: null, value: numeric };
  return { kind: "unknown", seasonSuffix: null, value: raw };
}
async function resolveTitles({
  contentId,
  mediaType,
  season,
  http,
  log,
  locale = "en"
}) {
  const parsed = parseContentId(contentId);
  const result = {
    malId: null,
    name: "",
    seasonCounts: {},
    seasonSuffix: parsed.seasonSuffix,
    titles: []
  };
  if (String(contentId || "").startsWith("titles:")) {
    try {
      const payload = JSON.parse(decodeURIComponent(String(contentId).slice(7)));
      for (const title of payload.titles || []) addTitle(result.titles, title);
      result.name = cleanText(payload.name || result.titles[0] || "");
    } catch {
    }
    return result;
  }
  if (parsed.kind === "mal") {
    result.malId = parsed.value;
    return result;
  }
  if (parsed.kind !== "tmdb" && parsed.kind !== "imdb") {
    log.warn(
      `Unsupported content id "${contentId}": only TMDB/IMDb/mal ids can be resolved without third-party metadata.`
    );
    return result;
  }
  const apiKey = readTmdbKey();
  if (!apiKey) {
    log.error("TMDB_API_KEY is not available; Nuvio normally injects it.");
    return result;
  }
  const type = mediaType === "movie" ? "movie" : "tv";
  let tmdbId = parsed.value;
  if (parsed.kind === "imdb") {
    const found = await http.json(
      `${TMDB_API_BASE}/find/${encodeURIComponent(tmdbId)}?api_key=${apiKey}&external_source=imdb_id`
    );
    const list = found ? type === "movie" ? found.movie_results : found.tv_results : null;
    const first = list?.length ? list[0] : null;
    if (!first?.id) {
      log.warn(`IMDb id ${tmdbId} could not be resolved to a TMDB id.`);
      return result;
    }
    tmdbId = String(first.id);
  }
  const url = `${TMDB_API_BASE}/${type}/${encodeURIComponent(tmdbId)}?api_key=${apiKey}&language=en-US&append_to_response=alternative_titles,translations`;
  const details = await http.json(url);
  if (!details) {
    log.warn(`TMDB details are unavailable for ${tmdbId}.`);
    return result;
  }
  const name = type === "movie" ? details.title : details.name;
  const original = type === "movie" ? details.original_title : details.original_name;
  addTitle(result.titles, name);
  addTitle(result.titles, original);
  if (type === "tv" && Array.isArray(details.seasons)) {
    for (const entry of details.seasons) {
      if (entry && entry.season_number > 0 && entry.episode_count > 0) {
        result.seasonCounts[entry.season_number] = entry.episode_count;
      }
    }
  }
  const alternativeBlock = details.alternative_titles || {};
  const alternatives = type === "movie" ? alternativeBlock.titles : alternativeBlock.results;
  if (Array.isArray(alternatives)) {
    for (const entry of alternatives) {
      if (entry) addTitle(result.titles, entry.title);
    }
  }
  addSeasonVariants(result.titles, type, season);
  const localized = findTranslation(details.translations, locale);
  if (localized) prioritizeTitle(result.titles, 1, localized);
  result.name = cleanText(name || original);
  return result;
}
function addTitle(titles, value) {
  const text = cleanText(value);
  if (!text) return;
  const key = normalize(text);
  if (!key) return;
  for (const existing of titles) {
    if (normalize(existing) === key) return;
  }
  titles.push(text);
}
function prioritizeTitle(titles, index, value) {
  const text = cleanText(value);
  if (!text) return;
  const key = normalize(text);
  if (!key) return;
  let existingIndex = -1;
  for (let position = 0; position < titles.length; position += 1) {
    if (normalize(titles[position]) === key) {
      existingIndex = position;
      break;
    }
  }
  if (existingIndex !== -1) {
    if (existingIndex <= index) return;
    titles.splice(existingIndex, 1);
  }
  titles.splice(Math.min(index, titles.length), 0, text);
}
function findTranslation(block, locale) {
  const translations = block && Array.isArray(block.translations) ? block.translations : [];
  for (const entry of translations) {
    if (entry && entry.iso_639_1 === locale && entry.data) {
      return cleanText(entry.data.name || entry.data.title);
    }
  }
  return "";
}
function addSeasonVariants(titles, mediaType, season) {
  if (mediaType === "movie" || !season || season <= 1 || !titles.length) return;
  const base = titles[0];
  const variants = [
    `${base} Season ${season}`,
    `${base} ${ordinal(season)} Season`,
    `${base} S${season}`
  ];
  for (let index = variants.length - 1; index >= 0; index -= 1) {
    prioritizeTitle(titles, 1, variants[index]);
  }
}

// src/nuvio/shared/dom.js
import { load } from "cheerio/slim";
function loadHtml(html) {
  return load(html);
}

// src/nuvio/otakudesu/config.js
var OTAKUDESU = {
  baseUrl: "https://otakudesu.blog",
  budgetMs: 5e4,
  label: "OtakuDesu",
  providerId: "otakudesu",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
};

// src/nuvio/otakudesu/client.js
function episodeNumberFromUrl(url) {
  const match = String(url || "").match(/\/episode\/([^/?#]+)/i);
  const slug = match ? match[1] : "";
  const number = slug.match(/episode[-_ ]?(\d+)/i);
  return number ? Number.parseInt(number[1], 10) : 0;
}
function episodeNumberFromText(text) {
  const match = String(text || "").match(/episode\s+(\d+)/i);
  return match ? Number.parseInt(match[1], 10) : 0;
}
function createOtakuDesuClient({ http, log }) {
  const baseUrl = OTAKUDESU.baseUrl;
  const siteReferer = `${baseUrl}/`;
  async function search(query) {
    const html = await http.text(
      `${baseUrl}/?s=${encodeURIComponent(query)}&post_type=anime`,
      {
        headers: { Referer: siteReferer }
      }
    );
    if (!html) return [];
    const $ = loadHtml(html);
    const results = [];
    $("ul.chivsrc li").each((_index, element) => {
      const item = $(element);
      const link = item.find("h2 a").first();
      if (!link?.length) return;
      const href = link.attr("href") || "";
      if (href.indexOf("/anime/") === -1) return;
      const title = cleanText(link.text());
      if (!title) return;
      results.push({ title, url: absoluteUrl(href, baseUrl) });
    });
    log.debug(`Search "${query}" returned ${results.length} result(s).`);
    return results;
  }
  async function getEpisodes(animeUrl) {
    const html = await http.text(animeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return null;
    const $ = loadHtml(html);
    const numbered = [];
    const unnumbered = [];
    const seen = {};
    $('a[href*="/episode/"]').each((_index, element) => {
      const anchor = $(element);
      const href = anchor.attr("href");
      if (!href) return;
      const url = absoluteUrl(href, baseUrl);
      if (!url || seen[url]) return;
      seen[url] = true;
      const number = episodeNumberFromUrl(url) || episodeNumberFromText(cleanText(anchor.text()));
      if (number > 0) numbered.push({ number, url });
      else unnumbered.push(url);
    });
    if (!numbered.length && !unnumbered.length) {
      log.warn(`No episode links found at ${animeUrl}`);
      return null;
    }
    log.debug(`Anime page exposes ${numbered.length} numbered episode(s).`);
    return { numbered, total: numbered.length, unnumbered };
  }
  async function getEmbedUrl(episodeUrl) {
    const html = await http.text(episodeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return null;
    const $ = loadHtml(html);
    let source = $("#pembed iframe").attr("src") || $(".responsive-embed-stream iframe").attr("src") || "";
    if (!source) {
      const match = html.match(
        /id=["']pembed["'][\s\S]{0,1200}?<iframe[^>]+src=["']([^"']+)["']/i
      );
      if (match) source = match[1];
    }
    if (!source) {
      log.debug(`No player iframe at ${episodeUrl}`);
      return null;
    }
    return absoluteUrl(cleanText(source), baseUrl);
  }
  return { getEmbedUrl, getEpisodes, search };
}

// src/nuvio/shared/packer.js
function readJsString(source, position) {
  const quote = source.charAt(position);
  if (quote !== "'" && quote !== '"') return null;
  let index = position + 1;
  let value = "";
  while (index < source.length) {
    const char = source.charAt(index);
    if (char === "\\") {
      const next = source.charAt(index + 1);
      if (next === "x") {
        value += String.fromCharCode(
          Number.parseInt(source.substr(index + 2, 2), 16)
        );
        index += 4;
        continue;
      }
      if (next === "u") {
        value += String.fromCharCode(
          Number.parseInt(source.substr(index + 2, 4), 16)
        );
        index += 6;
        continue;
      }
      const escapes = {
        0: "\0",
        b: "\b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "	",
        v: "\v"
      };
      value += escapes[next] !== void 0 ? escapes[next] : next;
      index += 2;
      continue;
    }
    if (char === quote) return { end: index + 1, value };
    value += char;
    index += 1;
  }
  return null;
}
function readInt(source, position) {
  const match = source.slice(position).match(/^\s*(\d+)/);
  if (!match) return null;
  return {
    end: position + match[0].length,
    value: Number.parseInt(match[1], 10)
  };
}
function replaceToken(source, token, replacement) {
  try {
    return source.replace(new RegExp(`\\b${token}\\b`, "g"), replacement);
  } catch (_error) {
    return source;
  }
}
function unpackPacker(input) {
  const source = String(input || "");
  const marker = source.indexOf("eval(function(p,a,c,k,e,d)");
  if (marker === -1) return source;
  const call = source.indexOf("}(", marker);
  if (call === -1) return source;
  let position = call + 2;
  const payload = readJsString(source, position);
  if (!payload) return source;
  position = payload.end;
  while (position < source.length && /[\s,]/.test(source.charAt(position)))
    position += 1;
  const radix = readInt(source, position);
  if (!radix) return source;
  position = radix.end;
  while (position < source.length && /[\s,]/.test(source.charAt(position)))
    position += 1;
  const count = readInt(source, position);
  if (!count) return source;
  position = count.end;
  while (position < source.length && /[\s,]/.test(source.charAt(position)))
    position += 1;
  const words = readJsString(source, position);
  if (!words) return source;
  const tokens = words.value.split("|");
  let result = payload.value;
  for (let index = count.value - 1; index >= 0; index -= 1) {
    if (!tokens[index]) continue;
    result = replaceToken(result, index.toString(radix.value), tokens[index]);
  }
  return result;
}

// src/nuvio/shared/player.js
var AD_HOST = /googleads|doubleclick|googletagmanager|googlesyndication|facebook|twitter|disqus|histats|analytics|adservice|popads|adsterra|propeller/i;
function findDirectMedia(html) {
  const match = String(html || "").match(
    /https?:\/\/[^"'\s\\]+\.(?:m3u8|mp4)(?:\?[^"'\s\\]*)?/i
  );
  return match ? match[0] : null;
}
function findIframe(html, baseUrl) {
  const pattern = /<iframe[^>]+src=["']([^"']+)["']/gi;
  const candidates = [];
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    const url = absoluteUrl(match[1], baseUrl);
    if (!isHttpUrl(url)) continue;
    if (AD_HOST.test(url)) continue;
    if (candidates.indexOf(url) === -1) candidates.push(url);
  }
  for (const url of candidates) {
    if (/blogger\.com|video\.g|drive\.google\.com|desustream|desudrive|mp4upload|vidhide|filemoon|streamtape/i.test(
      url
    )) {
      return url;
    }
  }
  return candidates.length ? candidates[0] : null;
}
function extractGooglevideo(html) {
  const decoded = String(html || "").replace(/\\u003d/g, "=").replace(/\\u0026/g, "&").replace(/\\u0025/g, "%").replace(/\\u002F/g, "/").replace(/\\\//g, "/").replace(/\\&quot;/g, '"').replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const match = decoded.match(
    /https?:\/\/[A-Za-z0-9.-]*googlevideo\.com\/videoplayback\?[^"'\s\\]*/i
  );
  if (!match) return null;
  const url = match[0].replace(/\\+$/, "");
  return isHttpUrl(url) ? url : null;
}
function isGoogleHost(url) {
  return /blogger\.com|video\.g\?token|googlevideo\.com/i.test(url);
}
async function resolveEmbeddedVideo(embedUrl, { http, log, referer }) {
  let current = embedUrl;
  let siteReferer = referer || `${originOf(embedUrl)}/`;
  const visited = {};
  for (let depth = 0; depth <= 3 && current; depth += 1) {
    if (visited[current]) return null;
    visited[current] = true;
    const html = await http.text(current, {
      headers: { Referer: siteReferer }
    });
    if (!html) return null;
    if (isGoogleHost(current) || html.indexOf("googlevideo.com/videoplayback") !== -1) {
      const url = extractGooglevideo(html);
      if (url) return { referer: "", subtitles: [], url };
    }
    let direct = null;
    if (html.indexOf("eval(function(p,a,c,k,e,d)") !== -1) {
      const unpacked = unpackPacker(html);
      if (unpacked !== html) direct = findDirectMedia(unpacked);
    }
    if (!direct) direct = findDirectMedia(html);
    if (direct) {
      const url = absoluteUrl(direct, current);
      return { referer: originOf(current), subtitles: [], url };
    }
    const next = findIframe(html, current);
    if (!next || next === current) {
      log.debug(`No playable url found at ${current}`);
      return null;
    }
    siteReferer = `${originOf(current)}/`;
    current = next;
  }
  return null;
}

// src/nuvio/otakudesu/player.js
function resolveVideo(embedUrl, { http, log }) {
  return resolveEmbeddedVideo(embedUrl, {
    http,
    log,
    referer: `${OTAKUDESU.baseUrl}/`
  });
}

// src/nuvio/otakudesu/provider.js
async function getStreams(contentId, mediaType, season, episode) {
  const log = createLogger(OTAKUDESU.label);
  const http = createHttpClient({
    budgetMs: OTAKUDESU.budgetMs,
    log,
    startedAt: Date.now(),
    userAgent: OTAKUDESU.userAgent
  });
  const client = createOtakuDesuClient({ http, log });
  const type = mediaType === "movie" ? "movie" : "tv";
  const seasonNumber = toPositiveInt(season);
  const episodeNumber = toPositiveInt(episode) || 1;
  log.info(
    `Request id=${contentId} type=${type} season=${seasonNumber} episode=${episodeNumber}`
  );
  const meta = await resolveTitles({
    contentId,
    http,
    locale: "id",
    log,
    mediaType: type,
    season: seasonNumber
  });
  if (!meta.titles.length) {
    log.warn("No title candidates available; cannot search the site.");
    return [];
  }
  const match = await findBestMatch({
    log,
    maxQueries: 5,
    search: client.search,
    season: seasonNumber,
    titles: meta.titles
  });
  if (!match) {
    log.warn("No matching anime found on OtakuDesu.");
    return [];
  }
  const episodeData = await client.getEpisodes(match.item.url);
  if (!episodeData) return [];
  const pickedEpisode = pickEpisode(
    episodeData,
    episodeNumber,
    seasonNumber,
    meta
  );
  if (!pickedEpisode) {
    log.warn(
      `Episode ${episodeNumber} is not available for "${match.item.title}".`
    );
    return [];
  }
  const embedUrl = await client.getEmbedUrl(pickedEpisode.url);
  if (!embedUrl) return [];
  const resolved = await resolveVideo(embedUrl, { http, log });
  if (!resolved) {
    log.warn("The embedded player did not expose a playable url.");
    return [];
  }
  const isHls = resolved.url.indexOf(".m3u8") !== -1;
  const quality = isHls ? await probeHlsQuality(
    http,
    resolved.url,
    resolved.referer || originOf(embedUrl)
  ) || "HD" : "360p";
  const displayTitle = cleanText(cleanCandidate(match.item.title)) || meta.name || OTAKUDESU.label;
  const label = type === "movie" ? "Movie" : `Episode ${pickedEpisode.number}`;
  return [
    buildStream({
      language: "id",
      name: OTAKUDESU.label,
      origin: resolved.referer,
      provider: OTAKUDESU.providerId,
      quality,
      referer: resolved.referer,
      title: `${displayTitle} \u2022 ${label} \u2022 ${quality}`,
      type: isHls ? "hls" : "mp4",
      url: resolved.url,
      userAgent: OTAKUDESU.userAgent
    })
  ];
}
function pickEpisode(episodeData, episode, season, meta) {
  const counts = meta.seasonCounts || {};
  const expected = season ? counts[season] : null;
  const isCollection = season && season > 1 && expected && episodeData.total > expected;
  if (isCollection) {
    let absolute = 0;
    let complete = true;
    for (let index = 1; index < season; index += 1) {
      const count = counts[index];
      if (!count) {
        complete = false;
        break;
      }
      absolute += count;
    }
    if (complete) {
      const number = absolute + episode;
      const candidate = episodeData.numbered.find(
        (entry) => entry.number === number
      );
      if (candidate) return { number, url: candidate.url };
    }
  }
  const direct = episodeData.numbered.find((entry) => entry.number === episode);
  if (direct) return { number: direct.number, url: direct.url };
  if (episode === 1 && episodeData.unnumbered.length === 1) {
    return { number: 1, url: episodeData.unnumbered[0] };
  }
  return null;
}

// src/nuvio/shared/episodes.js
function episodeNumberFromText2(value) {
  const text = String(value === null || value === void 0 ? "" : value);
  const match = text.match(/\b(?:episode|ep\.?)\s*0*(\d+)\b/i);
  return match ? toPositiveInt(match[1]) : null;
}
function episodeNumberFromUrl2(value) {
  const match = String(
    value === null || value === void 0 ? "" : value
  ).match(/(?:episode|ep)[-_/]?0*(\d+)/i);
  return match ? toPositiveInt(match[1]) : null;
}
function pickEpisode2(entries, episode, season, seasonCounts) {
  const list = (Array.isArray(entries) ? entries : []).filter(
    (entry) => entry?.url
  );
  if (!list.length) return null;
  const counts = seasonCounts || {};
  const expected = season ? counts[season] : null;
  const isCollection = Boolean(
    season && season > 1 && expected && list.length > expected
  );
  if (isCollection) {
    let absolute = 0;
    let complete = true;
    for (let index = 1; index < season; index += 1) {
      const count = counts[index];
      if (!count) {
        complete = false;
        break;
      }
      absolute += count;
    }
    if (complete) {
      const target = absolute + episode;
      const found = list.find((entry) => entry.number === target);
      if (found) return Object.assign({}, found, { number: target });
    }
  }
  const direct = list.find((entry) => entry.number === episode);
  if (direct) return direct;
  if (episode === 1 && list.length === 1) return list[0];
  return null;
}

// src/nuvio/shared/playback.js
async function collectStreams(candidates, {
  http,
  log,
  name,
  providerId,
  userAgent,
  language,
  siteReferer,
  mp4Quality = "360p",
  maxStreams = 2,
  resolve,
  title
}) {
  const streams = [];
  const seen = {};
  const list = Array.isArray(candidates) ? candidates : [];
  for (const candidate of list) {
    if (!candidate?.url) continue;
    if (streams.length >= maxStreams || http.remaining() < 18e3) break;
    let resolved = null;
    try {
      resolved = resolve ? await resolve(candidate) : await resolveEmbeddedVideo(candidate.url, {
        http,
        log,
        referer: siteReferer
      });
    } catch (error) {
      log.debug(
        `Player ${candidate.url} failed: ${error?.message ? error.message : error}`
      );
      continue;
    }
    if (!resolved?.url || seen[resolved.url]) continue;
    seen[resolved.url] = true;
    const isHls = /\.m3u8/i.test(resolved.url);
    let quality = resolved.quality || null;
    if (!quality && isHls) {
      quality = await probeHlsQuality(http, resolved.url, resolved.referer) || "HD";
    }
    if (!quality) quality = isHls ? "HD" : mp4Quality;
    streams.push(
      buildStream({
        language,
        name,
        origin: resolved.origin || resolved.referer,
        provider: providerId,
        quality,
        referer: resolved.referer,
        subtitles: resolved.subtitles,
        title: title ? title(candidate) : candidate.label || name,
        type: isHls ? "hls" : "mp4",
        url: resolved.url,
        userAgent
      })
    );
  }
  log.debug(`Resolved ${streams.length} stream(s).`);
  return streams;
}

// src/nuvio/oploverz/config.js
var OPLOVERZ = {
  baseUrl: "https://oploverz.ch",
  budgetMs: 5e4,
  label: "Oploverz",
  locale: "id",
  providerId: "oploverz",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
};

// src/nuvio/oploverz/client.js
function seriesSlug(seriesUrl) {
  const match = String(seriesUrl || "").match(/\/series\/([^/?#]+)/i);
  return match ? match[1] : "";
}
function createOploverzClient({ http, log }) {
  const baseUrl = OPLOVERZ.baseUrl;
  const siteReferer = `${baseUrl}/`;
  async function search(query) {
    const html = await http.text(`${baseUrl}/?s=${encodeURIComponent(query)}`, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const results = [];
    const seen = {};
    $("div.listupd article.bs").each((_index, element) => {
      const item = $(element);
      const link = item.find(".bsx a[title]").first();
      if (!link?.length) return;
      const url = absoluteUrl(link.attr("href"), baseUrl);
      if (!url || seen[url]) return;
      const title = cleanText(link.attr("title") || link.text());
      if (!title) return;
      seen[url] = true;
      results.push({ title, url });
    });
    log.debug(`Search "${query}" returned ${results.length} result(s).`);
    return results;
  }
  async function getEpisodes(animeUrl) {
    const html = await http.text(animeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const entries = [];
    const seen = {};
    $(".eplister li").each((_index, element) => {
      const item = $(element);
      const link = item.find("a").first();
      if (!link?.length) return;
      const url = absoluteUrl(link.attr("href"), baseUrl);
      if (!url || seen[url]) return;
      const number = toPositiveInt(cleanText(item.find(".epl-num").text())) || episodeNumberFromText2(link.text()) || episodeNumberFromUrl2(url);
      if (!number) return;
      seen[url] = true;
      entries.push({ number, title: cleanText(link.text()), url });
    });
    log.debug(`${animeUrl} exposes ${entries.length} episode(s).`);
    return entries;
  }
  async function getCandidates(episodeUrl) {
    const html = await http.text(episodeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const candidates = [];
    const seen = {};
    function add(url, label) {
      if (!url) return;
      const decoded = String(url).replace(/&amp;/g, "&").trim();
      if (!decoded || decoded.indexOf("url=none") !== -1) return;
      const absolute = absoluteUrl(decoded, baseUrl);
      if (!absolute || seen[absolute]) return;
      seen[absolute] = true;
      candidates.push({ label: cleanText(label) || "Player", url: absolute });
    }
    $("#pembed iframe").each((_index, element) => {
      add($(element).attr("src"), "Player");
    });
    $(".dsu-server").each((_index, element) => {
      const item = $(element);
      const label = item.attr("data-label") || "Server";
      add(item.attr("data-url"), label);
      const embedded = item.attr("data-embed");
      if (embedded) {
        try {
          const decoded = atob(String(embedded).replace(/\s+/g, ""));
          const match = decoded.match(/src=["']([^"']+)/i);
          if (match) add(match[1], label);
        } catch (_error) {
          log.debug(`Could not decode ${label} embed.`);
        }
      }
    });
    log.debug(`${episodeUrl} exposes ${candidates.length} player(s).`);
    return candidates;
  }
  return { getCandidates, getEpisodes, search };
}

// src/nuvio/oploverz/provider.js
async function getStreams2(contentId, mediaType, season, episode) {
  const log = createLogger(OPLOVERZ.label);
  const http = createHttpClient({
    budgetMs: OPLOVERZ.budgetMs,
    log,
    startedAt: Date.now(),
    userAgent: OPLOVERZ.userAgent
  });
  const client = createOploverzClient({ http, log });
  const type = mediaType === "movie" ? "movie" : "tv";
  const seasonNumber = toPositiveInt(season);
  const episodeNumber = toPositiveInt(episode) || 1;
  log.info(
    `Request id=${contentId} type=${type} season=${seasonNumber} episode=${episodeNumber}`
  );
  const meta = await resolveTitles({
    contentId,
    http,
    locale: OPLOVERZ.locale,
    log,
    mediaType: type,
    season: seasonNumber
  });
  if (!meta.titles.length) {
    log.warn("No title candidates available; cannot search the site.");
    return [];
  }
  const match = await findBestMatch({
    log,
    search: client.search,
    season: seasonNumber,
    titles: meta.titles
  });
  if (!match) {
    log.warn("No matching series found on Oploverz.");
    return [];
  }
  const episodes = await client.getEpisodes(match.item.url);
  let picked = pickEpisode2(
    episodes,
    episodeNumber,
    seasonNumber,
    meta.seasonCounts
  );
  if (!picked && type === "movie") picked = { number: 1, url: match.item.url };
  let episodeUrl = picked ? picked.url : "";
  const resolvedNumber = picked ? picked.number : episodeNumber;
  if (!episodeUrl) {
    const slug = seriesSlug(match.item.url);
    if (slug) {
      episodeUrl = `${OPLOVERZ.baseUrl}/${slug}-episode-${episodeNumber}-subtitle-indonesia/`;
      log.debug(`Trying constructed episode url ${episodeUrl}`);
    }
  }
  if (!episodeUrl) {
    log.warn(
      `Episode ${episodeNumber} is not available for "${match.item.title}".`
    );
    return [];
  }
  const candidates = await client.getCandidates(episodeUrl);
  if (!candidates.length) {
    log.warn(`No players returned for episode ${resolvedNumber}.`);
    return [];
  }
  const displayTitle = match.item.title;
  const label = type === "movie" ? "Movie" : `Episode ${resolvedNumber}`;
  return collectStreams(candidates, {
    http,
    language: "id",
    log,
    maxStreams: 2,
    mp4Quality: "360p",
    name: OPLOVERZ.label,
    providerId: OPLOVERZ.providerId,
    siteReferer: `${OPLOVERZ.baseUrl}/`,
    title: (candidate) => `${displayTitle} \u2022 ${label} \u2022 ${candidate.label}`,
    userAgent: OPLOVERZ.userAgent
  });
}

// src/nuvio/anoboy/config.js
var ANOBOY = {
  baseUrl: "https://anoboy.quest",
  budgetMs: 5e4,
  label: "Anoboy",
  locale: "id",
  providerId: "anoboy",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
};

// src/nuvio/anoboy/client.js
var EPISODE_TITLE = /\bepisode\s*\d+/i;
var NON_EPISODE = /\b(?:sampai|batch|download|movie|spesial|special|filler|single\s+link)\b/i;
function createAnoboyClient({ http, log }) {
  const baseUrl = ANOBOY.baseUrl;
  const siteReferer = `${baseUrl}/`;
  const apiBase = `${baseUrl}/wp-json/wp/v2`;
  async function search(query) {
    const data = await http.json(
      `${apiBase}/posts?search=${encodeURIComponent(query)}&per_page=100&orderby=date&order=asc&_fields=link,title`
    );
    if (!Array.isArray(data) || !data.length) {
      log.debug(`WordPress search for "${query}" returned nothing.`);
      return [];
    }
    const results = [];
    const seen = {};
    for (const post of data) {
      const title = cleanText(post?.title?.rendered);
      const url = post?.link ? String(post.link) : "";
      if (!title || !url || seen[url]) continue;
      if (EPISODE_TITLE.test(title)) continue;
      seen[url] = true;
      results.push({ title, url });
    }
    log.debug(
      `Search "${query}" returned ${results.length} series candidate(s).`
    );
    return results;
  }
  async function getEpisodes(animeUrl) {
    const html = await http.text(animeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const entries = [];
    const seen = {};
    $("ul.lcp_catlist li a").each((_index, element) => {
      const link = $(element);
      const title = cleanText(link.text());
      const url = absoluteUrl(link.attr("href"), baseUrl);
      if (!title || !url || seen[url]) return;
      if (NON_EPISODE.test(title)) return;
      const number = episodeNumberFromText2(title) || episodeNumberFromUrl2(url);
      if (!number) return;
      seen[url] = true;
      entries.push({ number, title, url });
    });
    log.debug(`${animeUrl} exposes ${entries.length} episode(s).`);
    return entries;
  }
  async function findEpisode(animeTitle, episode) {
    const query = `${animeTitle} episode ${episode}`;
    const data = await http.json(
      `${apiBase}/posts?search=${encodeURIComponent(query)}&per_page=100&_fields=link,title`
    );
    if (!Array.isArray(data) || !data.length) return null;
    const wanted = normalize(`${animeTitle} episode ${episode}`);
    for (const post of data) {
      const title = cleanText(post?.title?.rendered);
      const url = post?.link ? String(post.link) : "";
      if (!title || !url) continue;
      const candidate = normalize(title);
      if (candidate === wanted || candidate.indexOf(wanted) === 0) {
        return { number: episode, title, url };
      }
    }
    return null;
  }
  async function getCandidates(episodeUrl) {
    const html = await http.text(episodeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const candidates = [];
    const seen = {};
    function add(url, label) {
      if (!url) return;
      const decoded = String(url).replace(/&amp;/g, "&").trim();
      if (!decoded || decoded.indexOf("url=none") !== -1) return;
      const absolute = absoluteUrl(decoded, baseUrl);
      if (!absolute || seen[absolute]) return;
      seen[absolute] = true;
      candidates.push({ label: cleanText(label) || "Mirror", url: absolute });
    }
    $("a#allmiror").each((_index, element) => {
      const item = $(element);
      add(item.attr("data-video"), item.text() || "Mirror");
    });
    add($("#mediaplayer").attr("src"), "Player");
    log.debug(`${episodeUrl} exposes ${candidates.length} player(s).`);
    return candidates;
  }
  return { findEpisode, getCandidates, getEpisodes, search };
}

// src/nuvio/anoboy/provider.js
async function getStreams3(contentId, mediaType, season, episode) {
  const log = createLogger(ANOBOY.label);
  const http = createHttpClient({
    budgetMs: ANOBOY.budgetMs,
    log,
    startedAt: Date.now(),
    userAgent: ANOBOY.userAgent
  });
  const client = createAnoboyClient({ http, log });
  const type = mediaType === "movie" ? "movie" : "tv";
  const seasonNumber = toPositiveInt(season);
  const episodeNumber = toPositiveInt(episode) || 1;
  log.info(
    `Request id=${contentId} type=${type} season=${seasonNumber} episode=${episodeNumber}`
  );
  const meta = await resolveTitles({
    contentId,
    http,
    locale: ANOBOY.locale,
    log,
    mediaType: type,
    season: seasonNumber
  });
  if (!meta.titles.length) {
    log.warn("No title candidates available; cannot search the site.");
    return [];
  }
  const match = await findBestMatch({
    log,
    search: client.search,
    season: seasonNumber,
    titles: meta.titles
  });
  if (!match) {
    log.warn("No matching series found on Anoboy.");
    return [];
  }
  const episodes = await client.getEpisodes(match.item.url);
  let picked = pickEpisode2(
    episodes,
    episodeNumber,
    seasonNumber,
    meta.seasonCounts
  );
  if (!picked && type === "movie") picked = { number: 1, url: match.item.url };
  if (!picked) {
    picked = await client.findEpisode(match.item.title, episodeNumber);
  }
  if (!picked) {
    log.warn(
      `Episode ${episodeNumber} is not available for "${match.item.title}".`
    );
    return [];
  }
  const candidates = await client.getCandidates(picked.url);
  if (!candidates.length) {
    log.warn(`No players returned for episode ${picked.number}.`);
    return [];
  }
  const label = type === "movie" ? "Movie" : `Episode ${picked.number}`;
  return collectStreams(candidates, {
    http,
    language: "id",
    log,
    maxStreams: 2,
    mp4Quality: "360p",
    name: ANOBOY.label,
    providerId: ANOBOY.providerId,
    siteReferer: `${ANOBOY.baseUrl}/`,
    title: (candidate) => `${match.item.title} \u2022 ${label} \u2022 ${candidate.label}`,
    userAgent: ANOBOY.userAgent
  });
}

// src/nuvio/gomunime/config.js
var GOMUNIME = {
  baseUrl: "https://gomunime.top",
  budgetMs: 5e4,
  label: "Gomunime",
  locale: "id",
  providerId: "gomunime",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
};

// src/nuvio/gomunime/client.js
var AD_HOST2 = /googleads|doubleclick|googletagmanager|googlesyndication|facebook|twitter|disqus|histats|analytics/i;
function rank(url) {
  if (/blogger\.com|video\.g\?token/i.test(url)) return 0;
  if (/mp4upload/i.test(url)) return 1;
  if (/yourupload|yup\.php/i.test(url)) return 2;
  if (/gdriveplayer|xtwap|gdplayer/i.test(url)) return 3;
  return 4;
}
function createGomunimeClient({ http, log }) {
  const baseUrl = GOMUNIME.baseUrl;
  const siteReferer = `${baseUrl}/`;
  async function search(query) {
    const html = await http.text(
      `${baseUrl}/search?q=${encodeURIComponent(query)}`,
      {
        headers: { Referer: siteReferer }
      }
    );
    if (!html) return [];
    const $ = loadHtml(html);
    const results = [];
    const seen = {};
    $("a.card-netflix").each((_index, element) => {
      const link = $(element);
      const url = absoluteUrl(link.attr("href"), baseUrl);
      if (!url || seen[url]) return;
      const title = cleanText(link.find("img").attr("alt") || link.text());
      if (!title) return;
      seen[url] = true;
      results.push({ title, url });
    });
    log.debug(`Search "${query}" returned ${results.length} result(s).`);
    return results;
  }
  async function getEpisodes(animeUrl) {
    const html = await http.text(animeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const baseHref = String(animeUrl).replace(/[?#].*$/, "").replace(/\/+$/, "");
    const prefix = `${baseHref}-episode-`;
    const entries = [];
    const seen = {};
    $("a[href]").each((_index, element) => {
      const link = $(element);
      const url = absoluteUrl(link.attr("href"), baseUrl);
      if (url?.indexOf(prefix) !== 0 || seen[url]) return;
      const number = episodeNumberFromUrl2(url);
      if (!number) return;
      seen[url] = true;
      entries.push({ number, title: cleanText(link.text()), url });
    });
    entries.sort((left, right) => left.number - right.number);
    log.debug(`${animeUrl} exposes ${entries.length} episode(s).`);
    return entries;
  }
  async function getCandidates(pageUrl) {
    const html = await http.text(pageUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const candidates = [];
    const seen = {};
    $("iframe").each((_index, element) => {
      const src = $(element).attr("src");
      if (!src) return;
      const url = absoluteUrl(src, baseUrl);
      if (!url || AD_HOST2.test(url) || seen[url]) return;
      seen[url] = true;
      candidates.push({
        label: originOf(url).replace(/^https?:\/\//i, ""),
        url
      });
    });
    candidates.sort((left, right) => rank(left.url) - rank(right.url));
    log.debug(`${pageUrl} exposes ${candidates.length} player(s).`);
    return candidates;
  }
  return { getCandidates, getEpisodes, search };
}

// src/nuvio/gomunime/provider.js
async function getStreams4(contentId, mediaType, season, episode) {
  const log = createLogger(GOMUNIME.label);
  const http = createHttpClient({
    budgetMs: GOMUNIME.budgetMs,
    log,
    startedAt: Date.now(),
    userAgent: GOMUNIME.userAgent
  });
  const client = createGomunimeClient({ http, log });
  const type = mediaType === "movie" ? "movie" : "tv";
  const seasonNumber = toPositiveInt(season);
  const episodeNumber = toPositiveInt(episode) || 1;
  log.info(
    `Request id=${contentId} type=${type} season=${seasonNumber} episode=${episodeNumber}`
  );
  const meta = await resolveTitles({
    contentId,
    http,
    locale: GOMUNIME.locale,
    log,
    mediaType: type,
    season: seasonNumber
  });
  if (!meta.titles.length) {
    log.warn("No title candidates available; cannot search the site.");
    return [];
  }
  const match = await findBestMatch({
    log,
    maxQueries: 5,
    search: client.search,
    season: seasonNumber,
    titles: meta.titles
  });
  if (!match) {
    log.warn("No matching series found on Gomunime.");
    return [];
  }
  const episodes = await client.getEpisodes(match.item.url);
  const picked = pickEpisode2(
    episodes,
    episodeNumber,
    seasonNumber,
    meta.seasonCounts
  );
  const baseHref = match.item.url.replace(/[?#].*$/, "").replace(/\/+$/, "");
  let pageUrl = picked ? picked.url : `${baseHref}-episode-${episodeNumber}`;
  const resolvedNumber = picked ? picked.number : episodeNumber;
  let candidates = await client.getCandidates(pageUrl);
  if (!candidates.length && pageUrl !== match.item.url) {
    pageUrl = match.item.url;
    candidates = await client.getCandidates(pageUrl);
  }
  if (!candidates.length) {
    log.warn(`No players returned for episode ${resolvedNumber}.`);
    return [];
  }
  const label = type === "movie" ? "Movie" : `Episode ${resolvedNumber}`;
  return collectStreams(candidates, {
    http,
    language: "id",
    log,
    maxStreams: 2,
    mp4Quality: "360p",
    name: GOMUNIME.label,
    providerId: GOMUNIME.providerId,
    siteReferer: `${GOMUNIME.baseUrl}/`,
    title: (candidate) => `${match.item.title} \u2022 ${label} \u2022 ${candidate.label}`,
    userAgent: GOMUNIME.userAgent
  });
}

// src/nuvio/anichin/config.js
var ANICHIN = {
  baseUrl: "https://anichin.moe",
  budgetMs: 5e4,
  label: "Anichin",
  locale: "id",
  providerId: "anichin",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
};

// src/nuvio/anichin/client.js
var AD_SERVER = /\[(?:ads|setting dns)\]/i;
function createAnichinClient({ http, log }) {
  const baseUrl = ANICHIN.baseUrl;
  const siteReferer = `${baseUrl}/`;
  async function search(query) {
    const html = await http.text(`${baseUrl}/?s=${encodeURIComponent(query)}`, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    let cards = $("div.listupd article.bs");
    if (!cards.length) cards = $("article.bs");
    const results = [];
    const seen = {};
    cards.each((_index, element) => {
      const item = $(element);
      const card = item.find(".bsx a[title]").first();
      const heading = item.find("h4 a").first();
      const series = item.find("a.series").first();
      const link = card.length ? card : heading.length ? heading : series;
      if (!link?.length) return;
      const url = absoluteUrl(link.attr("href"), baseUrl);
      if (!url || seen[url]) return;
      const title = cleanText(link.attr("title") || link.text());
      if (!title) return;
      seen[url] = true;
      results.push({ title, url });
    });
    log.debug(`Search "${query}" returned ${results.length} result(s).`);
    return results;
  }
  async function getEpisodes(animeUrl) {
    const html = await http.text(animeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const entries = [];
    const seen = {};
    $(".eplister li").each((_index, element) => {
      const item = $(element);
      const link = item.find("a").first();
      if (!link?.length) return;
      const url = absoluteUrl(link.attr("href"), baseUrl);
      if (!url || seen[url]) return;
      const number = toPositiveInt(cleanText(item.find(".epl-num").text())) || episodeNumberFromText2(link.text()) || episodeNumberFromUrl2(url);
      if (!number) return;
      seen[url] = true;
      entries.push({ number, title: cleanText(link.text()), url });
    });
    log.debug(`${animeUrl} exposes ${entries.length} episode(s).`);
    return entries;
  }
  async function getCandidates(episodeUrl) {
    const html = await http.text(episodeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const candidates = [];
    const seen = {};
    function add(url, label) {
      if (!url) return;
      const absolute = absoluteUrl(String(url).trim(), baseUrl);
      if (!absolute || seen[absolute]) return;
      seen[absolute] = true;
      candidates.push({ label: cleanText(label) || "Server", url: absolute });
    }
    $("select.mirror option").each((_index, element) => {
      const option = $(element);
      const encoded = cleanText(option.attr("value"));
      if (!encoded) return;
      const label = cleanText(option.text());
      if (AD_SERVER.test(label)) return;
      try {
        const decoded = atob(String(encoded).replace(/\s+/g, ""));
        const match = decoded.match(/src=["']([^"']+)/i);
        if (match) add(match[1], label);
      } catch (_error) {
        log.debug(`Could not decode the ${label} server.`);
      }
    });
    $("iframe").each((_index, element) => {
      add($(element).attr("src"), "Player");
    });
    candidates.sort((a, b) => {
      const left = /ok\.ru/i.test(a.url) ? 0 : 1;
      const right = /ok\.ru/i.test(b.url) ? 0 : 1;
      return left - right;
    });
    log.debug(`${episodeUrl} exposes ${candidates.length} player(s).`);
    return candidates;
  }
  return { getCandidates, getEpisodes, search };
}

// src/nuvio/anichin/player.js
var QUALITY_BY_NAME = {
  full: "1080p",
  hd: "720p",
  low: "360p",
  lowest: "240p",
  mobile: "144p",
  sd: "480p"
};
function extractOkRuId(url) {
  const match = String(url || "").match(/ok\.ru\/(?:videoembed|video)\/(\d+)/i);
  return match ? match[1] : null;
}
async function resolveOkRu(embedUrl, { http, log }) {
  const id = extractOkRuId(embedUrl);
  if (!id) return null;
  const data = await http.json("https://ok.ru/dk", {
    body: `cmd=videoPlayerMetadata&mid=${encodeURIComponent(id)}`,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://ok.ru",
      Referer: "https://ok.ru/",
      "X-Requested-With": "XMLHttpRequest"
    },
    method: "POST"
  });
  if (!data) {
    log.warn(`ok.ru metadata is unavailable for ${id}.`);
    return null;
  }
  if (typeof data.hlsManifestUrl === "string" && data.hlsManifestUrl) {
    return {
      origin: "https://ok.ru",
      referer: "https://ok.ru/",
      url: data.hlsManifestUrl
    };
  }
  const videos = Array.isArray(data.videos) ? data.videos : [];
  const order = ["full", "hd", "sd", "low", "lowest", "mobile"];
  let best = null;
  for (const name of order) {
    const found = videos.find(
      (video) => video && video.name === name && video.url
    );
    if (found) {
      best = found;
      break;
    }
  }
  if (!best) {
    log.warn(`ok.ru video ${id} has no playable source.`);
    return null;
  }
  return {
    origin: "https://ok.ru",
    quality: QUALITY_BY_NAME[best.name] || "HD",
    referer: "https://ok.ru/",
    url: best.url
  };
}
async function resolveAnichinPlayer(candidate, { http, log }) {
  if (/ok\.ru/i.test(candidate.url)) {
    const resolved = await resolveOkRu(candidate.url, { http, log });
    if (resolved) return resolved;
  }
  return resolveEmbeddedVideo(candidate.url, {
    http,
    log,
    referer: `${ANICHIN.baseUrl}/`
  });
}

// src/nuvio/anichin/provider.js
async function getStreams5(contentId, mediaType, season, episode) {
  const log = createLogger(ANICHIN.label);
  const http = createHttpClient({
    budgetMs: ANICHIN.budgetMs,
    log,
    startedAt: Date.now(),
    userAgent: ANICHIN.userAgent
  });
  const client = createAnichinClient({ http, log });
  const type = mediaType === "movie" ? "movie" : "tv";
  const seasonNumber = toPositiveInt(season);
  const episodeNumber = toPositiveInt(episode) || 1;
  log.info(
    `Request id=${contentId} type=${type} season=${seasonNumber} episode=${episodeNumber}`
  );
  const meta = await resolveTitles({
    contentId,
    http,
    locale: ANICHIN.locale,
    log,
    mediaType: type,
    season: seasonNumber
  });
  if (!meta.titles.length) {
    log.warn("No title candidates available; cannot search the site.");
    return [];
  }
  const match = await findBestMatch({
    log,
    maxQueries: 5,
    search: client.search,
    season: seasonNumber,
    titles: meta.titles
  });
  if (!match) {
    log.warn("No matching series found on Anichin.");
    return [];
  }
  const episodes = await client.getEpisodes(match.item.url);
  let picked = pickEpisode2(
    episodes,
    episodeNumber,
    seasonNumber,
    meta.seasonCounts
  );
  if (!picked && type === "movie") picked = { number: 1, url: match.item.url };
  if (!picked) {
    log.warn(
      `Episode ${episodeNumber} is not available for "${match.item.title}".`
    );
    return [];
  }
  const candidates = await client.getCandidates(picked.url);
  if (!candidates.length) {
    log.warn(`No players returned for episode ${picked.number}.`);
    return [];
  }
  const label = type === "movie" ? "Movie" : `Episode ${picked.number}`;
  return collectStreams(candidates, {
    http,
    language: "id",
    log,
    maxStreams: 2,
    mp4Quality: "HD",
    name: ANICHIN.label,
    providerId: ANICHIN.providerId,
    resolve: (candidate) => resolveAnichinPlayer(candidate, { http, log }),
    siteReferer: `${ANICHIN.baseUrl}/`,
    title: (candidate) => `${match.item.title} \u2022 ${label} \u2022 ${candidate.label}`,
    userAgent: ANICHIN.userAgent
  });
}

// src/nuvio/hianime/config.js
var HIANIME = {
  baseUrl: "https://hianime.at",
  budgetMs: 5e4,
  embedBaseUrl: "https://zokoanime.video",
  label: "HiAnime",
  preferredServers: ["ZokoAnime", "HD-1", "HD-2", "HD-3"],
  providerId: "hianime",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
};

// src/nuvio/hianime/client.js
function parseAnimeHref(href) {
  const path = String(href || "").replace(/^https?:\/\/[^/]+/i, "").split("?")[0].split("#")[0];
  const match = path.match(/\/(?:watch\/)?([^/]+?)-(\d+)\/?$/);
  if (!match) return null;
  return { id: match[2], slug: match[1] };
}
function sortServers(servers) {
  const preference = {};
  HIANIME.preferredServers.forEach((name, index) => {
    preference[name] = index;
  });
  return servers.slice().sort((a, b) => {
    if (a.type !== b.type) return a.type === "sub" ? -1 : 1;
    const left = preference[a.name] === void 0 ? 99 : preference[a.name];
    const right = preference[b.name] === void 0 ? 99 : preference[b.name];
    return left - right;
  });
}
function createHianimeClient({ http, log }) {
  const baseUrl = HIANIME.baseUrl;
  const siteReferer = `${baseUrl}/`;
  async function search(query) {
    const html = await http.text(
      `${baseUrl}/search?keyword=${encodeURIComponent(query)}`,
      {
        headers: { Referer: siteReferer }
      }
    );
    if (!html) return [];
    const $ = loadHtml(html);
    const results = [];
    $(".flw-item").each((_index, element) => {
      const item = $(element);
      const link = item.find(".film-name a").first();
      if (!link?.length) return;
      const info = parseAnimeHref(link.attr("href"));
      if (!info) return;
      const title = cleanText(link.attr("title") || link.text());
      if (!title) return;
      results.push({
        id: info.id,
        jname: cleanText(link.attr("data-jname")),
        pageUrl: `${baseUrl}/watch/${info.slug}-${info.id}`,
        slug: info.slug,
        title
      });
    });
    log.debug(`Search "${query}" returned ${results.length} result(s).`);
    return results;
  }
  async function getEpisodes(anime) {
    const data = await http.json(
      `${baseUrl}/api/theme/episode/list/${anime.id}`,
      {
        headers: {
          Referer: anime.pageUrl,
          "X-Requested-With": "XMLHttpRequest"
        }
      }
    );
    if (!data?.html) {
      log.warn(`Episode list is unavailable for anime ${anime.id}.`);
      return null;
    }
    const $ = loadHtml(data.html);
    const byNumber = {};
    let total = 0;
    $(".ep-item").each((_index, element) => {
      const item = $(element);
      const episodeId = cleanText(item.attr("data-id"));
      const number = Number.parseInt(item.attr("data-number"), 10);
      if (!episodeId || !(number > 0) || byNumber[number]) return;
      byNumber[number] = episodeId;
      total += 1;
    });
    log.debug(`Anime ${anime.id} exposes ${total} episode(s).`);
    return { byNumber, total };
  }
  async function getServers(episodeId) {
    const data = await http.json(
      `${baseUrl}/api/theme/episode/servers?episodeId=${encodeURIComponent(episodeId)}`,
      {
        headers: {
          Referer: siteReferer,
          "X-Requested-With": "XMLHttpRequest"
        }
      }
    );
    if (!data?.html) {
      log.warn(`Server list is unavailable for episode ${episodeId}.`);
      return [];
    }
    const $ = loadHtml(data.html);
    const servers = [];
    const seen = {};
    $(".server-item").each((_index, element) => {
      const item = $(element);
      const hash = item.attr("data-hash");
      if (!hash) return;
      let url = null;
      try {
        url = atob(hash);
      } catch (_error) {
        url = null;
      }
      if (!url || !/^https?:\/\//i.test(url)) return;
      const type = (item.attr("data-type") || "sub").toLowerCase();
      const name = cleanText(item.attr("data-server-name") || "Server");
      const key = `${url}|${type}`;
      if (seen[key]) return;
      seen[key] = true;
      servers.push({ name, type, url });
    });
    return sortServers(servers);
  }
  return { getEpisodes, getServers, search };
}

// src/nuvio/hianime/embed.js
var DECODE_KEY = "otaku-embed-v1";
var PAYLOAD_PATTERN = /window\.__P\s*=\s*["']([^"']+)["']/;
function decodeUtf8(input) {
  let output = "";
  let index = 0;
  while (index < input.length) {
    const first = input.charCodeAt(index) & 255;
    index += 1;
    if (first < 128) {
      output += String.fromCharCode(first);
    } else if (first >= 192 && first < 224) {
      output += String.fromCharCode(
        (first & 31) << 6 | input.charCodeAt(index) & 63
      );
      index += 1;
    } else if (first >= 224 && first < 240) {
      output += String.fromCharCode(
        (first & 15) << 12 | (input.charCodeAt(index) & 63) << 6 | input.charCodeAt(index + 1) & 63
      );
      index += 2;
    } else if (first >= 240 && first < 248) {
      let codePoint = (first & 7) << 18 | (input.charCodeAt(index) & 63) << 12 | (input.charCodeAt(index + 1) & 63) << 6 | input.charCodeAt(index + 2) & 63;
      index += 3;
      codePoint -= 65536;
      output += String.fromCharCode(
        55296 + (codePoint >> 10),
        56320 + (codePoint & 1023)
      );
    } else {
      output += String.fromCharCode(first);
    }
  }
  return output;
}
function deobfuscate(encoded) {
  try {
    const raw = atob(encoded);
    let xored = "";
    for (let index = 0; index < raw.length; index += 1) {
      xored += String.fromCharCode(
        raw.charCodeAt(index) ^ DECODE_KEY.charCodeAt(index % DECODE_KEY.length)
      );
    }
    const json = decodeUtf8(xored);
    try {
      return JSON.parse(json);
    } catch (_error) {
      return JSON.parse(xored);
    }
  } catch (_error) {
    return null;
  }
}
function pickSource(config) {
  if (!config) return null;
  let source = config.src;
  if (!source && Array.isArray(config.sources) && config.sources.length) {
    const first = config.sources[0];
    source = first && (first.file || first.url);
  }
  if (!source && config.file) source = config.file;
  if (!source || typeof source !== "string") return null;
  const normalized = absoluteUrl(source, HIANIME.embedBaseUrl);
  return isHttpUrl(normalized) ? normalized : null;
}
function mapSubtitles(entries, origin) {
  const subtitles = [];
  if (!Array.isArray(entries)) return subtitles;
  for (const entry of entries) {
    if (!entry?.src) continue;
    const url = absoluteUrl(entry.src, origin);
    if (!isHttpUrl(url)) continue;
    subtitles.push({
      headers: {
        Origin: origin,
        Referer: `${origin}/`,
        "User-Agent": HIANIME.userAgent
      },
      language: String(entry.lang || "und").toLowerCase(),
      name: entry.label || entry.lang || "Subtitle",
      url
    });
  }
  return subtitles;
}
async function resolveEmbed(embedUrl, { http, log }) {
  const siteOrigin = HIANIME.baseUrl;
  const html = await http.text(embedUrl, {
    headers: { Origin: siteOrigin, Referer: `${siteOrigin}/` }
  });
  if (!html) return null;
  const payload = html.match(PAYLOAD_PATTERN);
  if (!payload) {
    log.debug(`No player payload at ${embedUrl}`);
    return null;
  }
  const config = deobfuscate(payload[1]);
  const source = pickSource(config);
  if (!source) {
    log.debug(`Player payload has no stream url at ${embedUrl}`);
    return null;
  }
  const origin = originOf(embedUrl);
  return {
    origin,
    subtitles: mapSubtitles(config ? config.subtitles : null, origin),
    url: source
  };
}

// src/nuvio/hianime/provider.js
async function getStreams6(contentId, mediaType, season, episode) {
  const log = createLogger(HIANIME.label);
  const http = createHttpClient({
    budgetMs: HIANIME.budgetMs,
    log,
    startedAt: Date.now(),
    userAgent: HIANIME.userAgent
  });
  const client = createHianimeClient({ http, log });
  const type = mediaType === "movie" ? "movie" : "tv";
  const seasonNumber = toPositiveInt(season);
  const episodeNumber = toPositiveInt(episode) || 1;
  const parsed = parseContentId(contentId);
  const effectiveEpisode = parsed.kind === "mal" && !toPositiveInt(episode) ? parsed.seasonSuffix || episodeNumber : episodeNumber;
  log.info(
    `Request id=${contentId} type=${type} season=${seasonNumber} episode=${effectiveEpisode}`
  );
  if (parsed.kind === "mal") {
    return resolveByMal(parsed.value, effectiveEpisode, type === "movie", {
      http,
      log
    });
  }
  const meta = await resolveTitles({
    contentId,
    http,
    locale: "en",
    log,
    mediaType: type,
    season: seasonNumber
  });
  if (!meta.titles.length) {
    log.warn("No title candidates available; cannot search the site.");
    return [];
  }
  const match = await findBestMatch({
    log,
    search: client.search,
    season: seasonNumber,
    titles: meta.titles
  });
  if (!match) {
    log.warn("No matching anime found on HiAnime.");
    return [];
  }
  const episodeMap = await client.getEpisodes(match.item);
  if (!episodeMap) return [];
  const resolvedEpisode = resolveEpisodeNumber(
    episodeMap,
    seasonNumber,
    episodeNumber,
    meta
  );
  if (!resolvedEpisode) {
    log.warn(
      `Episode ${episodeNumber} is not available for "${match.item.title}".`
    );
    return [];
  }
  const servers = await client.getServers(episodeMap.byNumber[resolvedEpisode]);
  if (!servers.length) {
    log.warn(`No servers returned for episode ${resolvedEpisode}.`);
    return [];
  }
  const label = type === "movie" ? "Movie" : `Episode ${resolvedEpisode}`;
  return resolveServers(servers, label, { http, log });
}
function resolveEpisodeNumber(episodeMap, season, episode, meta) {
  const counts = meta.seasonCounts || {};
  const expected = season ? counts[season] : null;
  const isCollection = season && season > 1 && expected && episodeMap.total > expected;
  if (isCollection) {
    let absolute = 0;
    let complete = true;
    for (let index = 1; index < season; index += 1) {
      const count = counts[index];
      if (!count) {
        complete = false;
        break;
      }
      absolute += count;
    }
    if (complete) {
      const candidate = absolute + episode;
      if (episodeMap.byNumber[candidate]) return candidate;
    }
  }
  return episodeMap.byNumber[episode] ? episode : null;
}
async function resolveServers(servers, label, { http, log }) {
  const streams = [];
  let attempts = 0;
  for (const server of servers) {
    if (attempts >= 3 || streams.length >= 2 || http.remaining() < 22e3) break;
    attempts += 1;
    const resolved = await resolveEmbed(server.url, { http, log });
    if (!resolved) continue;
    const quality = await probeHlsQuality(http, resolved.url, resolved.origin);
    streams.push(
      buildStream({
        language: server.type === "dub" ? "en" : "ja",
        name: HIANIME.label,
        origin: resolved.origin,
        provider: HIANIME.providerId,
        quality,
        referer: resolved.origin,
        subtitles: resolved.subtitles,
        title: `${label} \u2022 ${server.name} (${server.type.toUpperCase()})`,
        type: "hls",
        url: resolved.url,
        userAgent: HIANIME.userAgent
      })
    );
  }
  log.debug(`Resolved ${streams.length} stream(s).`);
  return streams;
}
async function resolveByMal(malId, episode, isMovie, { http, log }) {
  const streams = [];
  for (const kind of ["sub", "dub"]) {
    if (streams.length >= 2 || http.remaining() < 22e3) break;
    const embedUrl = `${HIANIME.embedBaseUrl}/stream/mal/${malId}/${episode}/${kind}`;
    const resolved = await resolveEmbed(embedUrl, { http, log });
    if (!resolved) continue;
    const quality = await probeHlsQuality(http, resolved.url, resolved.origin);
    streams.push(
      buildStream({
        language: kind === "dub" ? "en" : "ja",
        name: HIANIME.label,
        origin: resolved.origin,
        provider: HIANIME.providerId,
        quality,
        referer: resolved.origin,
        subtitles: resolved.subtitles,
        title: `${isMovie ? "Movie" : `Episode ${episode}`} \u2022 ZokoAnime (${kind.toUpperCase()})`,
        type: "hls",
        url: resolved.url,
        userAgent: HIANIME.userAgent
      })
    );
  }
  log.debug(`Direct MAL playback resolved ${streams.length} stream(s).`);
  return streams;
}

// src/nuvio/gogoanimes/config.js
var GOGOANIMES = {
  baseUrl: "https://gogoanimes.cv",
  budgetMs: 5e4,
  label: "GogoAnimes",
  locale: "en",
  providerId: "gogoanimes",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
};

// src/nuvio/gogoanimes/client.js
function createGogoanimesClient({ http, log }) {
  const baseUrl = GOGOANIMES.baseUrl;
  const siteReferer = `${baseUrl}/`;
  async function search(query) {
    const html = await http.text(`${baseUrl}/?s=${encodeURIComponent(query)}`, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const results = [];
    const seen = {};
    $("div.last_episodes ul.items li").each((_index, element) => {
      const item = $(element);
      const link = item.find("p.name a").first();
      if (!link?.length) return;
      const href = link.attr("href") || "";
      if (href.indexOf("/anime/") === -1) return;
      const url = absoluteUrl(href, baseUrl);
      if (!url || seen[url]) return;
      const title = cleanText(link.attr("title") || link.text());
      if (!title) return;
      seen[url] = true;
      results.push({ title, url });
    });
    log.debug(`Search "${query}" returned ${results.length} result(s).`);
    return results;
  }
  async function getEpisode(animeUrl, episode) {
    const html = await http.text(animeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return null;
    const $ = loadHtml(html);
    const ranges = [];
    $("#episode_page a").each((_index, element) => {
      const item = $(element);
      const start = Number.parseInt(item.attr("data-range-start"), 10);
      const end = Number.parseInt(item.attr("data-range-end"), 10);
      const seriId = cleanText(item.attr("data-seri"));
      if (Number.isFinite(start) && Number.isFinite(end) && seriId) {
        ranges.push({ end, seriId, start });
      }
    });
    const nonceMatch = html.match(/nonce\s*:\s*['"]([a-zA-Z0-9]+)['"]/);
    const nonce = nonceMatch ? nonceMatch[1] : "";
    const range = ranges.find((item) => episode >= item.start && episode <= item.end) || ranges[0];
    if (range && nonce) {
      const body = `action=load_episode_range&range_start=${encodeURIComponent(range.start)}&range_end=${encodeURIComponent(range.end)}&seri_id=${encodeURIComponent(range.seriId)}&nonce=${encodeURIComponent(nonce)}`;
      const data = await http.json(`${baseUrl}/wp-admin/admin-ajax.php`, {
        body,
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Referer: animeUrl,
          "X-Requested-With": "XMLHttpRequest"
        },
        method: "POST"
      });
      const payload = data?.success && typeof data.data === "string" ? data.data : "";
      if (payload) {
        const $$ = loadHtml(payload);
        let found = null;
        $$("a[href]").each((_index, element) => {
          if (found) return;
          const url = absoluteUrl($$(element).attr("href"), baseUrl);
          if (!url) return;
          const number = episodeNumberFromUrl2(url);
          if (number === episode) found = { number, url };
        });
        if (found) {
          log.debug(`AJAX episode list resolved episode ${episode}.`);
          return found;
        }
      }
    }
    const slugMatch = String(animeUrl).match(/\/anime\/([^/?#]+)/i);
    const slug = slugMatch ? slugMatch[1] : "";
    if (!slug) return null;
    log.debug(
      `Falling back to the constructed episode url for episode ${episode}.`
    );
    return { number: episode, url: `${baseUrl}/${slug}-episode-${episode}/` };
  }
  async function getCandidates(episodeUrl) {
    const html = await http.text(episodeUrl, {
      headers: { Referer: siteReferer }
    });
    if (!html) return [];
    const $ = loadHtml(html);
    const candidates = [];
    const seen = {};
    function add(url, label) {
      if (!url) return;
      const decoded = String(url).replace(/&amp;/g, "&").trim();
      if (!decoded) return;
      const absolute = absoluteUrl(decoded, baseUrl);
      if (!absolute || seen[absolute]) return;
      seen[absolute] = true;
      candidates.push({ label: cleanText(label) || "Server", url: absolute });
    }
    $(".anime_muti_link a").each((_index, element) => {
      const item = $(element);
      const video = item.attr("data-video");
      if (!video) return;
      const match = String(video).match(/src=["']([^"']+)/i);
      const label = cleanText(item.text()).replace(/choose this server/i, "");
      add(match ? match[1] : video, label);
    });
    $("#pembed iframe").each((_index, element) => {
      add($(element).attr("src"), "Player");
    });
    log.debug(`${episodeUrl} exposes ${candidates.length} player(s).`);
    return candidates;
  }
  return { getCandidates, getEpisode, search };
}

// src/nuvio/shared/aes.js
var SBOX = new Uint8Array(256);
var INV_SBOX = new Uint8Array(256);
function xtime(value) {
  return (value << 1 ^ (value & 128 ? 27 : 0)) & 255;
}
function multiply(a, b) {
  let product = 0;
  let left = a;
  let right = b;
  for (let index = 0; index < 8; index += 1) {
    if (right & 1) product ^= left;
    const high = left & 128;
    left = left << 1 & 255;
    if (high) left ^= 27;
    right >>= 1;
  }
  return product;
}
function inverse(value) {
  if (!value) return 0;
  for (let candidate = 1; candidate < 256; candidate += 1) {
    if (multiply(value, candidate) === 1) return candidate;
  }
  return 0;
}
function rotateLeft(value, shift) {
  return (value << shift | value >> 8 - shift) & 255;
}
(function buildTables() {
  for (let value = 0; value < 256; value += 1) {
    const inv = inverse(value);
    const substituted = (inv ^ rotateLeft(inv, 1) ^ rotateLeft(inv, 2) ^ rotateLeft(inv, 3) ^ rotateLeft(inv, 4) ^ 99) & 255;
    SBOX[value] = substituted;
    INV_SBOX[substituted] = value;
  }
})();
function expandKey(key) {
  const keyBytes = key.length;
  const rounds = keyBytes / 4 + 6;
  const expanded = new Uint8Array(16 * (rounds + 1));
  expanded.set(key);
  let generated = keyBytes;
  let rcon = 1;
  const temp = new Uint8Array(4);
  while (generated < expanded.length) {
    for (let index = 0; index < 4; index += 1)
      temp[index] = expanded[generated - 4 + index];
    if (generated % keyBytes === 0) {
      const first = temp[0];
      temp[0] = temp[1];
      temp[1] = temp[2];
      temp[2] = temp[3];
      temp[3] = first;
      for (let index = 0; index < 4; index += 1)
        temp[index] = SBOX[temp[index]];
      temp[0] ^= rcon;
      rcon = xtime(rcon);
    } else if (keyBytes > 24 && generated % keyBytes === 16) {
      for (let index = 0; index < 4; index += 1)
        temp[index] = SBOX[temp[index]];
    }
    for (let index = 0; index < 4; index += 1) {
      expanded[generated] = expanded[generated - keyBytes] ^ temp[index];
      generated += 1;
    }
  }
  return { expanded, rounds };
}
function addRoundKey(state, expanded, round) {
  const offset = round * 16;
  for (let index = 0; index < 16; index += 1)
    state[index] ^= expanded[offset + index];
}
function invSubBytes(state) {
  for (let index = 0; index < 16; index += 1)
    state[index] = INV_SBOX[state[index]];
}
function invShiftRows(state) {
  for (let row = 1; row < 4; row += 1) {
    const values = [
      state[row],
      state[row + 4],
      state[row + 8],
      state[row + 12]
    ];
    for (let column = 0; column < 4; column += 1) {
      state[row + 4 * ((column + row) % 4)] = values[column];
    }
  }
}
function invMixColumns(state) {
  for (let column = 0; column < 4; column += 1) {
    const offset = column * 4;
    const a0 = state[offset];
    const a1 = state[offset + 1];
    const a2 = state[offset + 2];
    const a3 = state[offset + 3];
    state[offset] = multiply(a0, 14) ^ multiply(a1, 11) ^ multiply(a2, 13) ^ multiply(a3, 9);
    state[offset + 1] = multiply(a0, 9) ^ multiply(a1, 14) ^ multiply(a2, 11) ^ multiply(a3, 13);
    state[offset + 2] = multiply(a0, 13) ^ multiply(a1, 9) ^ multiply(a2, 14) ^ multiply(a3, 11);
    state[offset + 3] = multiply(a0, 11) ^ multiply(a1, 13) ^ multiply(a2, 9) ^ multiply(a3, 14);
  }
}
function decryptBlock(block, expanded, rounds) {
  const state = new Uint8Array(block);
  addRoundKey(state, expanded, rounds);
  for (let round = rounds - 1; round >= 1; round -= 1) {
    invShiftRows(state);
    invSubBytes(state);
    addRoundKey(state, expanded, round);
    invMixColumns(state);
  }
  invShiftRows(state);
  invSubBytes(state);
  addRoundKey(state, expanded, 0);
  return state;
}
function stripPadding(bytes) {
  if (!bytes.length) return bytes;
  const padding = bytes[bytes.length - 1];
  if (padding < 1 || padding > 16 || padding > bytes.length) return bytes;
  for (let index = bytes.length - padding; index < bytes.length; index += 1) {
    if (bytes[index] !== padding) return bytes;
  }
  return bytes.subarray(0, bytes.length - padding);
}
function aesCbcDecrypt(cipher, key, iv) {
  if (!cipher?.length || cipher.length % 16 !== 0) {
    throw new Error("AES-CBC ciphertext length must be a multiple of 16");
  }
  if (!key || key.length !== 16 && key.length !== 24 && key.length !== 32) {
    throw new Error("AES key must be 16, 24 or 32 bytes");
  }
  if (iv?.length !== 16) throw new Error("AES-CBC needs a 16 byte IV");
  const { expanded, rounds } = expandKey(key);
  const output = new Uint8Array(cipher.length);
  let previous = iv;
  for (let offset = 0; offset < cipher.length; offset += 16) {
    const block = cipher.subarray(offset, offset + 16);
    const decrypted = decryptBlock(block, expanded, rounds);
    for (let index = 0; index < 16; index += 1) {
      output[offset + index] = decrypted[index] ^ previous[index];
    }
    previous = block;
  }
  return stripPadding(output);
}
function decodeBase64(value) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const input = String(value || "").replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/=]/g, "");
  const output = [];
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < input.length; index += 1) {
    const character = input.charAt(index);
    if (character === "=") break;
    const valueAtIndex = alphabet.indexOf(character);
    if (valueAtIndex === -1) continue;
    buffer = buffer << 6 | valueAtIndex;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output.push(buffer >> bits & 255);
    }
  }
  return new Uint8Array(output);
}
function padBytes(text, size) {
  const output = new Uint8Array(size);
  const source = utf8Encode(String(text));
  output.set(source.subarray(0, Math.min(size, source.length)));
  return output;
}
function utf8Encode(text) {
  const bytes = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 55296 && code <= 56319 && index + 1 < text.length) {
      const low = text.charCodeAt(index + 1);
      if (low >= 56320 && low <= 57343) {
        code = 65536 + (code - 55296 << 10) + (low - 56320);
        index += 1;
      }
    }
    if (code < 128) {
      bytes.push(code);
    } else if (code < 2048) {
      bytes.push(192 | code >> 6, 128 | code & 63);
    } else if (code < 65536) {
      bytes.push(
        224 | code >> 12,
        128 | code >> 6 & 63,
        128 | code & 63
      );
    } else {
      bytes.push(
        240 | code >> 18,
        128 | code >> 12 & 63,
        128 | code >> 6 & 63,
        128 | code & 63
      );
    }
  }
  return new Uint8Array(bytes);
}
function utf8Decode(bytes) {
  let output = "";
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index];
    index += 1;
    if (first < 128) {
      output += String.fromCharCode(first);
    } else if (first >= 192 && first < 224) {
      output += String.fromCharCode(
        (first & 31) << 6 | bytes[index] & 63
      );
      index += 1;
    } else if (first >= 224 && first < 240) {
      output += String.fromCharCode(
        (first & 15) << 12 | (bytes[index] & 63) << 6 | bytes[index + 1] & 63
      );
      index += 2;
    } else if (first >= 240) {
      let codePoint = (first & 7) << 18 | (bytes[index] & 63) << 12 | (bytes[index + 1] & 63) << 6 | bytes[index + 2] & 63;
      index += 3;
      codePoint -= 65536;
      output += String.fromCharCode(
        55296 + (codePoint >> 10),
        56320 + (codePoint & 1023)
      );
    } else {
      output += String.fromCharCode(first);
    }
  }
  return output;
}

// src/nuvio/gogoanimes/player.js
var MEGA_ORIGIN = "https://megaplay.buzz";
var MEGA_KEY = "i?LMTAx0Q6,:}50U";
var MEGA_IV = "W0;27ToaUpl_P%'c";
async function resolveMegaplay(embedUrl, { http, log }) {
  const siteReferer = `${GOGOANIMES.baseUrl}/`;
  let page = await http.text(embedUrl, { headers: { Referer: siteReferer } });
  if (!page) return null;
  let megaUrl = embedUrl;
  if (!/megaplay\.buzz/i.test(megaUrl)) {
    const iframe = page.match(
      /<iframe[^>]+src=["']([^"']*megaplay[^"']*)["']/i
    );
    const direct = page.match(
      /https?:\/\/[^"'\s]+megaplay\.buzz\/stream\/[^"'\s]+/i
    );
    const target = iframe ? iframe[1] : direct ? direct[0] : "";
    if (!target) {
      log.warn(`No MegaPlay player found at ${embedUrl}`);
      return null;
    }
    megaUrl = absoluteUrl(target.replace(/&amp;/g, "&"), embedUrl);
    page = await http.text(megaUrl, { headers: { Referer: embedUrl } });
    if (!page) return null;
  }
  const idMatch = page.match(/data-mediaid=["'](\d+)["']/i);
  const mediaId = idMatch ? idMatch[1] : "";
  if (!mediaId) {
    log.warn("MegaPlay page has no media id.");
    return null;
  }
  const data = await http.json(
    `${MEGA_ORIGIN}/stream/getSources?id=${encodeURIComponent(mediaId)}`,
    {
      headers: {
        Accept: "application/json",
        Referer: megaUrl,
        "X-Requested-With": "XMLHttpRequest"
      }
    }
  );
  if (!data?.enc) {
    log.warn(`MegaPlay sources are unavailable for ${mediaId}.`);
    return null;
  }
  let payload = null;
  try {
    const decrypted = aesCbcDecrypt(
      decodeBase64(data.enc),
      padBytes(MEGA_KEY, 32),
      padBytes(MEGA_IV, 16)
    );
    payload = JSON.parse(utf8Decode(decrypted));
  } catch (error) {
    log.warn(
      `MegaPlay payload could not be decrypted: ${error?.message ? error.message : error}`
    );
    return null;
  }
  const firstSource = payload && Array.isArray(payload.sources) && payload.sources.length ? payload.sources[0] : null;
  const file = payload?.file || firstSource && (firstSource.file || firstSource.url) || "";
  if (!file) {
    log.warn("MegaPlay payload has no stream url.");
    return null;
  }
  const subtitles = (Array.isArray(data.tracks) ? data.tracks : []).filter((track) => track && track.kind === "captions" && track.file).map((track) => ({
    headers: {
      Referer: `${MEGA_ORIGIN}/`,
      "User-Agent": GOGOANIMES.userAgent
    },
    language: "en",
    name: track.label || "English",
    url: track.file
  }));
  return {
    origin: MEGA_ORIGIN,
    referer: MEGA_ORIGIN,
    subtitles,
    url: file
  };
}

// src/nuvio/gogoanimes/provider.js
async function getStreams7(contentId, mediaType, season, episode) {
  const log = createLogger(GOGOANIMES.label);
  const http = createHttpClient({
    budgetMs: GOGOANIMES.budgetMs,
    log,
    startedAt: Date.now(),
    userAgent: GOGOANIMES.userAgent
  });
  const client = createGogoanimesClient({ http, log });
  const type = mediaType === "movie" ? "movie" : "tv";
  const seasonNumber = toPositiveInt(season);
  const episodeNumber = toPositiveInt(episode) || 1;
  log.info(
    `Request id=${contentId} type=${type} season=${seasonNumber} episode=${episodeNumber}`
  );
  const meta = await resolveTitles({
    contentId,
    http,
    locale: GOGOANIMES.locale,
    log,
    mediaType: type,
    season: seasonNumber
  });
  if (!meta.titles.length) {
    log.warn("No title candidates available; cannot search the site.");
    return [];
  }
  const match = await findBestMatch({
    log,
    maxQueries: 5,
    search: client.search,
    season: seasonNumber,
    titles: meta.titles
  });
  if (!match) {
    log.warn("No matching series found on GogoAnimes.");
    return [];
  }
  const targetEpisode = resolveTargetEpisode(
    episodeNumber,
    seasonNumber,
    match.item.title,
    meta
  );
  const picked = await client.getEpisode(match.item.url, targetEpisode);
  if (!picked) {
    log.warn(
      `Episode ${targetEpisode} is not available for "${match.item.title}".`
    );
    return [];
  }
  const candidates = await client.getCandidates(picked.url);
  if (!candidates.length) {
    log.warn(`No players returned for episode ${picked.number}.`);
    return [];
  }
  const label = type === "movie" ? "Movie" : `Episode ${picked.number}`;
  return collectStreams(candidates, {
    http,
    language: "en",
    log,
    maxStreams: 2,
    mp4Quality: "HD",
    name: GOGOANIMES.label,
    providerId: GOGOANIMES.providerId,
    resolve: (candidate) => resolveMegaplay(candidate.url, { http, log }),
    siteReferer: `${GOGOANIMES.baseUrl}/`,
    title: (candidate) => `${match.item.title} \u2022 ${label} \u2022 ${candidate.label}`,
    userAgent: GOGOANIMES.userAgent
  });
}
function resolveTargetEpisode(episode, season, _title, meta) {
  const counts = meta.seasonCounts || {};
  const expected = season ? counts[season] : null;
  if (!season || season <= 1 || !expected) return episode;
  let absolute = 0;
  for (let index = 1; index < season; index += 1) {
    const count = counts[index];
    if (!count) return episode;
    absolute += count;
  }
  return absolute + episode;
}

// src/nuvio/registry.js
var PROVIDERS = { otakudesu: getStreams, oploverz: getStreams2, anoboy: getStreams3, gomunime: getStreams4, anichin: getStreams5, hianime: getStreams6, gogoanimes: getStreams7 };
var PROVIDER_ORDER = ["otakudesu", "oploverz", "anoboy", "gomunime", "anichin", "hianime", "gogoanimes"];
function getNuvioStreams(provider, contentId, season, episode) {
  const run = PROVIDERS[provider];
  return run ? run(contentId, "tv", season, episode) : Promise.resolve([]);
}
export {
  PROVIDER_ORDER,
  getNuvioStreams
};
