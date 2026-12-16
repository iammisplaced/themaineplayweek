// Scrapes showtimes from CinemaClock (cinemaclock.com) into an admin import CSV, for theatres
// whose own sites don't list them in a usable form.
//
// The theatre's page has every posted date's showtimes in its HTML, so one plain request per
// theatre is enough and no browser is needed.
//
// Usage: node scripts/scrape-cinemaclock.mjs [--city=Farmington|all] [--end=YYYY-MM-DD | --days=7]

import { parseTheatrePage } from './lib/cinemaclock.mjs';
import {
  fetchText,
  formatShowtimesCsv,
  getArg,
  logCoverage,
  prompt,
  resolveDateRange,
  writeScrapedCsv,
} from './lib/scraper-utils.mjs';

// To add a theatre, add its city, name (as saved in the admin panel) and CinemaClock page URL.
// `skipTitles` are listings to leave out because they aren't public film screenings.
const THEATRES = {
  Farmington: {
    name: 'Narrow Gauge Cinema',
    url: 'https://www.cinemaclock.com/movie-theaters/narrow-gauge-cinemas',
    skipTitles: ['UMF'], // University of Maine at Farmington only, not open to the public
  },
};
const CITIES = Object.keys(THEATRES);
const TIME_ZONE = 'America/New_York';

function easternTodayIso() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());
}

async function scrapeCity(city, { fromIso, toIso }) {
  const { name, url, skipTitles = [] } = THEATRES[city];
  console.log(`\n=== ${city} (${fromIso} to ${toIso}) ===`);
  const posted = parseTheatrePage(await fetchText(url), fromIso);
  if (posted.length === 0) {
    console.warn(`  No showtimes found on the page for ${city}; no CSV written.`);
    return;
  }

  const inRange = posted.filter(showing => showing.date >= fromIso && showing.date <= toIso);
  const showings = inRange.filter(showing => !skipTitles.includes(showing.title));
  const skipped = new Set(inRange.filter(showing => skipTitles.includes(showing.title)).map(showing => showing.title));
  skipped.forEach(title => console.log(`  Left out "${title}" (not a public screening)`));
  if (showings.length === 0) {
    console.warn(`No showtimes posted for ${city} in this range; no CSV written.`);
    return;
  }

  const countByDate = new Map();
  showings.forEach(({ date }) => countByDate.set(date, (countByDate.get(date) || 0) + 1));
  [...countByDate].sort().forEach(([date, count]) => console.log(`  ${date}: ${count} showings`));
  logCoverage(showings, toIso);
  const filename = `scraped-${city.toLowerCase().replace(/\s+/g, '-')}-cinemaclock-showtimes.csv`;
  writeScrapedCsv(filename, formatShowtimesCsv(showings, name, city));
  console.log(`  Saved to ${filename}`);
}

async function main() {
  let cityArg = getArg('city');
  const interactive = !cityArg;
  if (interactive) {
    console.log('=== CinemaClock Showtimes Scraper ===\n');
    cityArg = await prompt(`Enter theatre city (${CITIES.join(', ')} or all):\n> `);
  }

  const cities = cityArg.toLowerCase() === 'all'
    ? CITIES
    : CITIES.filter(city => city.toLowerCase() === cityArg.toLowerCase());
  if (cities.length === 0) {
    throw new Error(`Invalid theatre city "${cityArg}". Use: ${CITIES.join(', ')} or all`);
  }

  const range = await resolveDateRange(easternTodayIso(), { ask: interactive });
  const failed = [];
  for (const city of cities) {
    try {
      await scrapeCity(city, range);
    } catch (error) {
      console.error(`${city} FAILED: ${error.message}`);
      failed.push(city);
    }
  }
  if (failed.length) {
    console.error(`\nFailed theatres (no CSV): ${failed.join(', ')}`);
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error('Scraping failed:', error.message);
  process.exitCode = 1;
});
