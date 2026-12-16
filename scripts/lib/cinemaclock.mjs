// Reads a CinemaClock theatre page. Kept apart from scrape-cinemaclock.mjs so tests can load it.

import { addDaysIso } from './scraper-utils.mjs';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PREMIUM_FORMATS = [
  [/\bIMAX\b/i, 'IMAX'],
  [/\b3-?D\b/i, '3D'],
];

function decodeHtml(text) {
  return String(text)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&([aeiou])(?:acute|grave|circ|uml);/gi, (entity, letter) => {
      const accent = { acute: '́', grave: '̀', circ: '̂', uml: '̈' }[entity.slice(2, -1)];
      return (letter + accent).normalize('NFC');
    })
    .replace(/&(?:apos|rsquo|lsquo);|[‘’]/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// "Dec 18" -> "2026-12-18". The page gives no year, so a date well before today is next year's.
function toIsoDate(text, todayIso) {
  const [, monthName, day] = text.match(/^([A-Z][a-z]{2})[a-z]*\.? (\d{1,2})$/) || [];
  const month = MONTHS.indexOf(monthName) + 1;
  if (!month) throw new Error(`can't read the date "${text}"; the site may have changed`);
  const year = Number(todayIso.slice(0, 4));
  const monthDay = `${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
  const isPast = `${year}-${monthDay}` < addDaysIso(todayIso, -60);
  return `${isPast ? year + 1 : year}-${monthDay}`;
}

// data-time is a 24-hour clock ("1845", "945") that runs past 2400 for shows after midnight,
// which belong to the next day.
function toShowing(dataTime, date) {
  const hour = Math.floor(Number(dataTime) / 100);
  const minutes = dataTime.slice(-2).padStart(2, '0');
  return {
    date: hour >= 24 ? addDaysIso(date, 1) : date,
    time: `${hour % 12 || 12}:${minutes} ${hour % 24 < 12 ? 'AM' : 'PM'}`,
  };
}

/** Returns every showing on the page as `{ title, year, date, time, premium }`. */
export function parseTheatrePage(html, todayIso) {
  return html.split(/class="showtimeblock movie[ "]/).slice(1).flatMap(block => {
    const [, slug, rawTitle] = block.match(/<h3 class='movietitle[^>]*><a [^>]*href='\/movies\/([^']+)'[^>]*>(.*?)<\/a>/) || [];
    const title = decodeHtml(rawTitle || '');
    if (!title) return [];
    // The film's link ends in its year ("the-holiday-2006"); events have none ("umf-event").
    const year = slug.match(/-((?:19|20)\d{2})$/)?.[1] || '';
    // A film has one group of dates and times per format.
    return block.split(/class="filall /).slice(1).flatMap(group => {
      const label = decodeHtml(group.match(/<p class="timesalso">(.*?)<\/p>/s)?.[1] || '');
      const premium = PREMIUM_FORMATS.find(([pattern]) => pattern.test(label))?.[1] || '';
      let date = '';
      return [...group.matchAll(/class="timesdate">([^<]+)<|data-time="(\d+)"/g)].flatMap(([, dateText, dataTime]) => {
        if (dateText) {
          date = toIsoDate(decodeHtml(dateText), todayIso);
          return [];
        }
        return date ? [{ title, year, premium, ...toShowing(dataTime, date) }] : [];
      });
    });
  });
}
