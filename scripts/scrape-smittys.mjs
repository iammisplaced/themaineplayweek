// Scrapes Smitty's Entertainment showtimes (Theater Toolkit site) into an admin import CSV.
//
// Each movie page embeds an ld+json ItemList of screeningEvents covering every upcoming
// showing at that location, so no browser is needed. If a page's ld+json is missing or
// unparseable we fall back to the per-day endpoint the site's date picker calls.
//
// Usage: node scripts/scrape-smittys.mjs [--city=Sanford|Topsham|Windham|all] [--end=YYYY-MM-DD | --days=7]

import { compareTimes } from '../js/shared.js';
import {
  fetchText,
  fetchTextWithHeaders,
  formatShowtimesCsv,
  getArg,
  logCoverage,
  prompt,
  resolveDateRange,
  sleep,
  writeScrapedCsv,
} from './lib/scraper-utils.mjs';

const BASE_URL = 'https://www.smittyscinema.com';
const THEATRE_NAME = "Smitty's Entertainment";
// Windham is closed for renovation; it's scraped anyway so its showtimes appear once it reopens.
const CITIES = ['Sanford', 'Topsham', 'Windham'];

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function decodeHtml(value) {
  return String(value || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

function toIsoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function todayIso() {
  const now = new Date();
  return toIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

function normalizeTime(value) {
  const match = /(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(value);
  return match ? `${Number(match[1])}:${match[2]} ${match[3].toUpperCase()}` : null;
}

// "Tuesday, October 6, 2026 6:30 PM" -> { date: "2026-10-06", time: "6:30 PM" }
function parseStartDate(value) {
  const match = /([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}:\d{2}\s*[AP]M)/i.exec(String(value || ''));
  const month = match && MONTHS[match[1].toLowerCase()];
  if (!month) return null;
  return { date: toIsoDate(Number(match[3]), month, Number(match[2])), time: normalizeTime(match[4]) };
}

// "10/6/2026" -> "2026-10-06"
function parseSlashDate(value) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(value || '').trim());
  return match ? toIsoDate(Number(match[3]), Number(match[1]), Number(match[2])) : null;
}

function parseJsonLenient(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    // Theater Toolkit occasionally emits raw control characters (e.g. newlines in a
    // description) inside strings, which JSON.parse rejects.
    return JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' '));
  }
}

// The site runs on several load-balanced servers, told apart by the ARRAffinity cookie, and
// they don't always agree: in December 2026 one of three returned only the first day of each
// film's showtimes. So we find the servers once, ask each of them for every page (sending its
// ARRAffinity cookie pins a request to it), and merge everything they return.
const SERVER_DISCOVERY_FETCHES = 8;
// On top of fetchText's own delay: asking every server multiplies requests, and the site
// answers bursts with 403s.
const EXTRA_DELAY_MS = 800;
let serversPromise = null;

function serverId(headers) {
  const cookies = headers.getSetCookie?.() ?? [headers.get('set-cookie') ?? ''];
  for (const cookie of cookies) {
    const match = /(?:^|[\s,;])ARRAffinity=([^;,\s]+)/.exec(cookie);
    if (match) return match[1];
  }
  return null;
}

// Fresh, cookieless requests land on a random server. Returns [] if the site sets no
// affinity cookie, in which case pages are fetched once without one.
function getServers(url) {
  serversPromise ??= (async () => {
    const servers = new Set();
    for (let i = 0; i < SERVER_DISCOVERY_FETCHES; i++) {
      await sleep(EXTRA_DELAY_MS);
      const id = serverId((await fetchTextWithHeaders(url)).headers);
      if (id) servers.add(id);
    }
    console.log(`Site servers found: ${servers.size}`);
    return [...servers];
  })();
  return serversPromise;
}

// extract(html) returns an array of items; key(item) identifies an item for merging.
async function fetchAcrossServers(url, extract, key) {
  const servers = await getServers(url);
  const merged = new Map();
  const counts = [];
  let firstHtml = null;

  for (const server of servers.length ? servers : [null]) {
    await sleep(EXTRA_DELAY_MS);
    const init = server ? { headers: { cookie: `ARRAffinity=${server}` } } : {};
    const { text: html } = await fetchTextWithHeaders(url, init);
    firstHtml ??= html;
    const items = extract(html);
    counts.push(items.length);
    for (const item of items) if (!merged.has(key(item))) merged.set(key(item), item);
  }
  if (new Set(counts).size > 1) console.log(`    servers disagreed (${counts.join(' / ')} items); merged to ${merged.size}`);
  return { items: [...merged.values()], html: firstHtml };
}

function extractMovieUrls(html, city) {
  const urls = [];
  for (const [, href] of html.matchAll(/href="([^"#?]*\/movie\/[^"#?]+)/gi)) {
    const url = new URL(href, BASE_URL);
    const [, , locationKey] = url.pathname.split('/');
    if (locationKey?.toLowerCase() === city.toLowerCase()) urls.push(url.href);
  }
  return urls;
}

const movieUrlKey = url => new URL(url).pathname.toLowerCase().replace(/\/+$/, '');

async function getMovieUrls(city) {
  const { items } = await fetchAcrossServers(
    `${BASE_URL}/movie-theater/${city.toLowerCase()}`,
    html => extractMovieUrls(html, city),
    movieUrlKey,
  );
  return items;
}

// Returns [{ title, date, time }] or null if the page has no usable ld+json.
function extractFromLdJson(html, city) {
  // The site has served the type both plainly and with the "+" entity-encoded (&#x2B;).
  const blocks = [...html.matchAll(/<script type="application\/ld(?:\+|&#x2B;|&#43;)json">([\s\S]*?)<\/script>/gi)];
  let sawItemList = false;
  const showings = [];

  for (const [, raw] of blocks) {
    let data;
    try {
      data = parseJsonLenient(raw);
    } catch (error) {
      console.warn(`    ld+json parse failed: ${error.message}`);
      continue;
    }
    if (data?.['@type'] !== 'ItemList' || !Array.isArray(data.ItemListElement)) continue;
    sawItemList = true;

    for (const { Item: event } of data.ItemListElement) {
      const locality = event?.Location?.Address?.AddressLocality;
      if (locality && locality.toLowerCase() !== city.toLowerCase()) continue;
      const start = parseStartDate(event?.StartDate);
      if (!start?.time) {
        console.warn(`    Unrecognised StartDate: ${event?.StartDate}`);
        continue;
      }
      showings.push({ title: decodeHtml(event.Name), ...start });
    }
  }

  return sawItemList ? showings : null;
}

async function extractFromDayEndpoint(html, city, fromIso, toIso) {
  const featureName = /movieTimes\.featureName = `([^`]+)`/.exec(html)?.[1];
  if (!featureName) return [];

  const dates = [...new Set([...html.matchAll(/data-date="([^"]+)"/g)].map(m => m[1]))]
    .filter(day => {
      const iso = parseSlashDate(day);
      return iso && iso >= fromIso && iso <= toIso;
    });

  const showings = [];
  for (const day of dates) {
    const url = encodeURI(
      `${BASE_URL}/theater/movietimes?locationKey=${city.toLowerCase()}` +
      `&featureName=${featureName.replace('&', '--').replace('?', '--')}&day=${day}`
    );
    const fragment = await fetchText(url);
    for (const [, label] of fragment.matchAll(/button--showtime[\s\S]*?<span>([^<]+)<\/span>/g)) {
      const time = normalizeTime(label);
      if (time) showings.push({ title: decodeHtml(featureName), date: parseSlashDate(day), time });
    }
  }
  return showings;
}

async function scrapeCity(city, { fromIso, toIso }) {
  console.log(`\n=== ${city} (${fromIso} to ${toIso}) ===`);

  const movieUrls = await getMovieUrls(city);
  console.log(`Found ${movieUrls.length} movies`);
  if (movieUrls.length === 0) {
    console.warn(`No movies listed for ${city}; no CSV written.`);
    return;
  }

  const showings = [];
  const failures = [];
  for (const url of movieUrls) {
    const label = decodeURIComponent(url.split('/').pop());
    try {
      let sawLdJson = false;
      const { items, html } = await fetchAcrossServers(
        url,
        page => {
          const found = extractFromLdJson(page, city);
          if (found) sawLdJson = true;
          return found ?? [];
        },
        s => `${s.date}|${s.time}|${s.title}`,
      );
      let movieShowings = items;
      if (!sawLdJson) {
        console.warn(`  ${label}: no ld+json screening list, using per-day endpoint`);
        movieShowings = await extractFromDayEndpoint(html, city, fromIso, toIso);
      }
      const inRange = movieShowings.filter(s => s.date >= fromIso && s.date <= toIso);
      console.log(`  ${label}: ${inRange.length} showings in range (${movieShowings.length} total)`);
      showings.push(...inRange);
    } catch (error) {
      console.error(`  ${label}: FAILED - ${error.message}`);
      failures.push(label);
    }
  }

  if (failures.length) console.warn(`\n${failures.length} movie(s) failed: ${failures.join(', ')}`);
  if (showings.length === 0) {
    console.warn(`No showtimes found for ${city}; no CSV written.`);
    return;
  }

  showings.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title) || compareTimes(a.time, b.time));
  const csv = formatShowtimesCsv(showings, THEATRE_NAME, city);
  const filename = writeScrapedCsv(`scraped-${city.toLowerCase()}-smittys-showtimes.csv`, csv);
  console.log(`\nSaved ${showings.length} showings to ${filename}`);
  logCoverage(showings, toIso);

  const byDate = {};
  showings.forEach(s => { byDate[s.date] = (byDate[s.date] || 0) + 1; });
  Object.entries(byDate).forEach(([date, count]) => console.log(`  ${date}: ${count} showings`));
}

async function main() {
  let cityArg = getArg('city');
  const interactive = !cityArg;
  if (interactive) {
    console.log("=== Smitty's Entertainment Showtimes Scraper ===\n");
    cityArg = await prompt(`Enter theatre city (${CITIES.join(', ')} or all):\n> `);
  }

  const cities = cityArg.toLowerCase() === 'all'
    ? CITIES
    : CITIES.filter(city => city.toLowerCase() === cityArg.toLowerCase());
  if (cities.length === 0) {
    throw new Error(`Invalid theatre city "${cityArg}". Use: ${CITIES.join(', ')} or all`);
  }

  const range = await resolveDateRange(todayIso(), { ask: interactive });
  const failures = [];
  for (const city of cities) {
    try {
      await scrapeCity(city, range);
    } catch (error) {
      console.error(`${city} FAILED: ${error.message}`);
      failures.push(city);
    }
  }
  if (failures.length) {
    console.error(`\nFailed: ${failures.join(', ')}`);
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error('Scraping failed:', error.message);
  process.exitCode = 1;
});
