import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as readline from 'readline';
import { parseIsoDate } from '../../js/shared.js';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Matches the admin "Import CSV" format documented in README.md.
const CSV_HEADERS = [
  'theatre_name',
  'theatre_city',
  'film_title',
  'show_date',
  'show_times',
  'premium_show_times',
  'room',
  'notes',
  'festival_name',
  'ticket_link',
  'film_year',
  'film_tmdb_id',
];

export function getArg(name) {
  return process.argv.find(arg => arg.startsWith(`--${name}=`))?.split('=')[1];
}

export function addDaysIso(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d + days);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, i) => String(part).padStart(i ? 2 : 4, '0'))
    .join('-');
}

/**
 * Works out which dates to scrape, starting at `todayIso`:
 * --end=YYYY-MM-DD scrapes through that date (inclusive), --days=N scrapes N days,
 * and with neither it asks (when `ask` is true) or defaults to 7 days.
 */
export async function resolveDateRange(todayIso, { ask = false, defaultDays = 7 } = {}) {
  let endArg = getArg('end');
  const daysArg = getArg('days');
  if (endArg && daysArg) throw new Error('Use either --end or --days, not both');

  if (!endArg && !daysArg && ask) {
    endArg = await prompt(`\nEnd date (YYYY-MM-DD, inclusive), or blank for the next ${defaultDays} days:\n> `);
  }

  if (endArg) {
    if (!parseIsoDate(endArg)) throw new Error(`End date "${endArg}" must be a real date in YYYY-MM-DD format`);
    if (endArg < todayIso) throw new Error(`End date ${endArg} is before today (${todayIso})`);
    return { fromIso: todayIso, toIso: endArg };
  }

  const days = Number(daysArg || defaultDays);
  if (!Number.isInteger(days) || days < 1) throw new Error('--days must be a positive whole number');
  return { fromIso: todayIso, toIso: addDaysIso(todayIso, days - 1) };
}

/** Logs how far the scraped data actually reaches compared with what was asked for. */
export function logCoverage(showings, toIso) {
  const lastDate = showings.reduce((max, s) => (s.date > max ? s.date : max), '');
  if (lastDate && lastDate < toIso) {
    console.log(`  Showtimes are only posted through ${lastDate} (requested through ${toIso})`);
  }
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function prompt(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise(resolve => {
    rl.question(question, answer => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
// Theatre sites start answering 403 if hit too quickly, so space requests out and back off on errors.
const REQUEST_DELAY_MS = 400;
const RETRY_DELAYS_MS = [5000, 15000];

/** fetch() that paces requests and retries 403/429/5xx and network errors. Returns the body text. */
export async function fetchText(url, init = {}) {
  return (await fetchTextWithHeaders(url, init)).text;
}

// Like fetchText, but also returns the response headers.
export async function fetchTextWithHeaders(url, init = {}) {
  for (let attempt = 0; ; attempt++) {
    await sleep(REQUEST_DELAY_MS);
    let reason;
    try {
      const res = await fetch(url, { ...init, headers: { 'user-agent': USER_AGENT, ...init.headers } });
      if (res.ok) return { text: await res.text(), headers: res.headers };
      reason = `HTTP ${res.status}`;
      const retryable = res.status === 403 || res.status === 429 || res.status >= 500;
      if (!retryable) throw new Error(`${url}: ${reason}`);
    } catch (error) {
      if (!reason) reason = error.message; // network error: retry
      else throw error;
    }
    if (attempt >= RETRY_DELAYS_MS.length) throw new Error(`${url}: ${reason}`);
    console.warn(`    ${reason}, retrying in ${RETRY_DELAYS_MS[attempt] / 1000}s...`);
    await sleep(RETRY_DELAYS_MS[attempt]);
  }
}

export async function launchBrowser() {
  // Loaded lazily so the fetch-only scrapers don't pay for Puppeteer.
  const { default: puppeteer } = await import('puppeteer-extra');
  const { default: StealthPlugin } = await import('puppeteer-extra-plugin-stealth');
  puppeteer.use(StealthPlugin());
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  await page.setDefaultTimeout(30000);
  await page.setDefaultNavigationTimeout(30000);
  return { browser, page };
}

/**
 * Runs fetch() inside a browser page, so the request carries the page's Cloudflare clearance.
 * Paced like fetchText and retried on failure. Returns the parsed JSON.
 */
export async function fetchJsonInPage(page, url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(REQUEST_DELAY_MS + attempt * 5000);
    const result = await page.evaluate(async (u) => {
      try {
        const res = await fetch(u, { headers: { accept: 'application/json' } });
        return { status: res.status, text: await res.text() };
      } catch (error) {
        return { status: 0, text: String(error) };
      }
    }, url);
    if (result.status === 200) return JSON.parse(result.text);
    console.warn(`    ${url}: HTTP ${result.status}${attempt < 2 ? ', retrying...' : ''}`);
  }
  throw new Error(`${url}: request kept failing`);
}

/**
 * Adds AM/PM to a film's times for a day, for sites that list them as "7:15". The times are
 * in order. A time marked "10:30a" / "7:15p" (or "am" / "pm") uses its mark. Otherwise noon
 * through 8:59 are PM, and 9:00 through 11:59 are AM before a PM time and PM after one. A
 * time that leaves unclear, or that can't be read, comes back null.
 */
export function addMeridiems(times) {
  const parsed = times.map(time => {
    const match = String(time).trim().match(/^(\d{1,2}):([0-5]\d)\s*(?:([ap])\.?(?:m\.?)?)?$/i);
    const hour = match ? Number(match[1]) : 0;
    if (hour < 1 || hour > 12) return null;
    const mark = match[3] ? (match[3].toLowerCase() === 'a' ? 'AM' : 'PM') : '';
    return { clock: `${hour}:${match[2]}`, hour, mark };
  });
  const isAfternoon = time => Boolean(time) && (time.mark ? time.mark === 'PM' : time.hour === 12 || time.hour <= 8);
  return parsed.map((time, index) => {
    if (!time) return null;
    if (time.mark) return `${time.clock} ${time.mark}`;
    if (isAfternoon(time)) return `${time.clock} PM`;
    if (parsed.slice(index + 1).some(isAfternoon)) return `${time.clock} AM`;
    if (parsed.slice(0, index).some(isAfternoon)) return `${time.clock} PM`;
    return null;
  });
}

function escapeCsvCell(cell) {
  const str = String(cell || '');
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/**
 * Builds an import CSV. Each showing is `{ title, date, time, premium?, note?, year?, tmdbId? }`,
 * or uses `times: [...]` in place of `time`. `premium` is the format's name ("3D", "IMAX"),
 * or empty for a standard showing. `note` is extra text for those times ("Open Captions").
 * Rows are merged per film + date, premium showings go to premium_show_times, each time's
 * format and note go in notes with the time as a prefix ("7:00 PM: IMAX; 7:00 PM: Open
 * Captions"), and duplicate times are dropped.
 */
export function formatShowtimesCsv(showings, theatreName, theatreCity) {
  const grouped = new Map();
  showings.forEach(showing => {
    const key = `${showing.title}|${showing.date}`;
    if (!grouped.has(key)) {
      grouped.set(key, { title: showing.title, date: showing.date, times: new Set(), premiumTimes: new Map(), timeNotes: [] });
    }
    const entry = grouped.get(key);
    entry.year ||= showing.year;
    entry.tmdbId ||= showing.tmdbId;
    (showing.times || [showing.time]).filter(Boolean).forEach(time => {
      if (showing.note) entry.timeNotes.push(`${time}: ${showing.note}`);
      if (!showing.premium) {
        entry.times.add(time);
        return;
      }
      if (!entry.premiumTimes.has(time)) entry.premiumTimes.set(time, new Set());
      entry.premiumTimes.get(time).add(showing.premium);
    });
  });

  const rows = [CSV_HEADERS];
  grouped.forEach(showing => {
    // A film whose every time was skipped (e.g. unclear AM/PM) gets no row: the import rejects rows without times.
    if (!showing.times.size && !showing.premiumTimes.size) return;
    const notes = [
      ...[...showing.premiumTimes].map(([time, formats]) => `${time}: ${[...formats].join(' · ')}`),
      ...new Set(showing.timeNotes),
    ];
    rows.push([
      theatreName,
      theatreCity,
      showing.title,
      showing.date,
      [...showing.times].join('|'),
      [...showing.premiumTimes.keys()].join('|'),
      '',
      notes.join('; '),
      '',
      '',
      showing.year || '',
      showing.tmdbId || '',
    ]);
  });

  return rows.map(row => row.map(escapeCsvCell).join(',')).join('\n');
}

/**
 * Writes a scraper's CSV and returns the filename. Goes to the repo root unless
 * SCRAPE_OUTPUT_DIR is set (npm run scrape uses that to collect files before combining them).
 */
export function writeScrapedCsv(filename, csv) {
  fs.writeFileSync(path.join(process.env.SCRAPE_OUTPUT_DIR || REPO_ROOT, filename), csv);
  return filename;
}
