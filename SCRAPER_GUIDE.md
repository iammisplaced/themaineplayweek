# Showtimes Scraper Guide

Scrapers that pull showtimes from theatre chains' websites and save CSVs ready for the admin **Import CSV** feature.

## Quick start

Run `npm install` once, then:

```bash
npm run scrape
```

It asks for an end date (leave it blank for the next 7 days), then scrapes every Flagship, Smitty's, Regal, Apple Cinemas, CinemaPlus, Spotlight, Maine Film Center and Colonial theatre, plus Farmington's Narrow Gauge Cinema from CinemaClock (Mobile Moviegoing's theatres are left out; see below) and saves everything to **one file, `scraped-all-showtimes.csv`**, in the project folder. Import that single file in the admin panel. You can skip the question:

```bash
npm run scrape -- --end=2026-11-30   # through Nov 30, inclusive
npm run scrape -- --days=14          # today plus the next 13 days
```

## Individual chains

| Chain | Command | Theatres | Output file |
| --- | --- | --- | --- |
| Flagship Cinemas | `npm run scrape:flagship` | Auburn, Falmouth, Thomaston, Waterville, Wells | `scraped-{city}-flagship-showtimes.csv` |
| Smitty's Entertainment | `npm run scrape:smittys` | Sanford, Topsham, Windham | `scraped-{city}-smittys-showtimes.csv` |
| Regal Cinemas | `npm run scrape:regal` | Augusta | `scraped-{city}-regal-showtimes.csv` |
| Apple Cinemas | `npm run scrape:apple` | Saco, Westbrook | `scraped-{city}-apple-showtimes.csv` |
| CinemaPlus sites | `npm run scrape:cinemaplus` | Bangor (Bangor Mall Cinemas), South Portland (Entertainment Luxury Cinemas) | `scraped-{city}-cinemaplus-showtimes.csv` |
| Mobile Moviegoing sites | `npm run scrape:mobile-moviegoing` | Orono (Black Bear Cinemas), Freeport (Patriot Cinemas at Freeport Village), Portland (Nickelodeon Cinemas) | `scraped-{city}-mobile-moviegoing-showtimes.csv` |
| Spotlight Cinemas | `npm run scrape:spotlight` | Skowhegan | `scraped-{city}-spotlight-showtimes.csv` |
| Maine Film Center | `npm run scrape:maine-film-center` | Waterville | `scraped-{city}-maine-film-center-showtimes.csv` |
| Colonial Theatre | `npm run scrape:colonial` | Belfast | `scraped-{city}-colonial-showtimes.csv` |
| CinemaClock listings | `npm run scrape:cinemaclock` | Farmington (Narrow Gauge Cinema) | `scraped-{city}-cinemaclock-showtimes.csv` |

These write one CSV per theatre instead of the combined file. They all work the same way. Run with no options and they ask for a city (or `all`) and an end date, or pass options to skip the questions:

```bash
npm run scrape:flagship -- --city=Wells --end=2026-11-30
npm run scrape:regal -- --city=all --days=3
```

(`node scripts/scrape-flagship.mjs --city=Wells ...` works too.)

## Date range

- `--end=YYYY-MM-DD` scrapes through that date, including it. If a theatre hasn't posted showtimes that far ahead, you get everything that is posted, and the scraper prints how far the data actually goes (`Showtimes are only posted through 2026-12-24 (requested through 2027-03-01)`).
- `--days=N` scrapes N days starting today.
- With neither, 7 days. Use one or the other, not both.

## Output

Every scraper writes the same columns as the admin CSV template (see README):
- `theatre_name` - `Flagship Cinemas`, `Smitty's Entertainment`, `Regal Cinemas` or `Apple Cinemas`, or the theatre's own name for CinemaPlus, Mobile Moviegoing, Spotlight, Maine Film Center, Colonial and CinemaClock theatres (`Bangor Mall Cinemas`, `Black Bear Cinemas`, ...); `theatre_city` tells theatres apart
- `film_title` - movie title as listed by the theatre (Apple titles have extra spaces and a trailing `(2026)` removed; Bangor's titles are all caps on the site and are converted to title case; Mobile Moviegoing titles have extra spaces removed)
- `show_date` - `YYYY-MM-DD`
- `show_times` - pipe-separated, one row per film per date, duplicates removed (e.g. `12:30 PM|3:20 PM|6:00 PM`)
- `premium_show_times` - premium-format showings: 3D, FPX and 4K Laser at Flagship; 3D, IMAX, RPX, 4DX and ScreenX at Regal; 3D, IMAX, ACX and ScreenX at Apple; 3D and IMAX at CinemaPlus, Mobile Moviegoing, Spotlight and CinemaClock. Smitty's, the Maine Film Center and the Colonial don't mark formats.
- `notes` - names the format of each premium time (`7:00 PM: IMAX; 9:30 PM: 3D`), and marks open-captioned times at the Maine Film Center (`1:55 PM: Open Captions`), shown when a visitor hovers or taps the time. Importing adds these to any note already saved for that date instead of replacing it.
- `film_year` - Flagship and Regal (re-releases get the re-release year), and Apple and the Maine Film Center when the title ends in a year like `(2026)`, and CinemaClock
- `film_tmdb_id` - Flagship only
- everything else is left blank for you to fill in

## How each scraper works

All requests are spaced 400 ms apart, and blocked or failed requests (403, 429, 5xx) are retried after a pause. Browser launch, requests, prompts, date ranges and CSV formatting are shared in `scripts/lib/scraper-utils.mjs`.

**Flagship** (no browser). `[city].flagshipcinemas.com` redirects to `flagshipcinemas.com/[city]`, an INDY Systems app that loads everything from a public GraphQL API at `flagshipcinemas.com/graphql` (it needs a `circuit-id: 83` header). The scraper:
1. Calls the same startup config the site requests on every page load, to get the site ID for each city (Auburn 338, Falmouth 339, Thomaston 340, Waterville 341, Wells 342) and the ID of the `3D` badge.
2. For each theatre, calls `datesWithShowing` to find which dates have showings, then `showingsForDate(date, siteIds)` for each of those dates in the range.
3. Skips unpublished and private showings, converts the UTC timestamps to Eastern time, and files each showing under its Eastern date.
4. Fills `film_year` and `film_tmdb_id` from the movie data, and puts showings with a 3D, FPX (or `FPX 6`) or 4K Laser badge in `premium_show_times`. The badge mapping is `PREMIUM_BADGES` in `scrape-flagship.mjs`.

**Smitty's** (no browser). A Theater Toolkit site. Windham is closed for renovation but is scraped anyway; until it lists films again it prints "No movies listed for Windham" and writes no CSV. The scraper downloads the location page to get the movie list, then each movie page. Every movie page contains an `ld+json` list of `screeningEvent`s with the full upcoming schedule at that location (`"StartDate": "Tuesday, October 6, 2026 6:30 PM"`), and that list is the data source. If a page's list is missing or won't parse, it falls back to the endpoint the date picker uses (`/theater/movietimes?locationKey=…&featureName=…&day=M/D/YYYY`) and logs a warning.

**Regal** (browser). regmovies.com is behind a Cloudflare bot check, so plain requests get a "Just a moment..." page. The scraper opens the theatre page once in a stealth browser, reads the list of dates with showings from the page's `__NEXT_DATA__`, then calls `/api/getShowtimes?theatres=1704&date=MM-DD-YYYY` (the endpoint the site's date buttons use) from inside the page for each date in range. Times come from `CalendarShowTime` (theatre-local), premium formats (`PREMIUM_FORMATS`) from `PerformanceAttributes`, and `film_year` from each film's `OpeningDate`. To add a Regal theatre, add its URL slug and code (the number at the end of its regmovies.com URL) to `THEATRES` in `scrape-regal.mjs`.

**Apple Cinemas** (browser). applecinemas.com is an Angular app on a JSON API behind Cloudflare, so plain requests get a 403. The scraper opens the site once in a stealth browser and calls the API from inside the page:
1. `/Kiosk/GetAllCompanyLocationMoviesOptimized/f604d90/{locationId}` lists each theatre's films, now playing and pre-sales. Pre-sale films include their first showtime (`advanceShowTime`), and dates before it are skipped.
2. For each film and each date, `/Kiosk/GetLocationonlineMoviesOptimized/f604d90/{movieId}/{date}T00:00:00.000Z/{date}T23:59:59.000Z` returns that film's showings at every Apple location for that one day (a wider range still returns only the first day). Saco and Westbrook come from the same request.
3. Showtimes are labelled `+00:00` but are really theatre-local time (the site shows `12:00:00+00:00` as 12:00 PM), so they're read as-is. Showings whose `screenInfo` is 3D, IMAX, ACX or ScreenX (`PREMIUM_FORMATS`) go to `premium_show_times`; `2D` and `Open caption` stay in `show_times`.

To add an Apple theatre, add its city and location ID (the last part of its URL on https://www.applecinemas.com/locations) to `THEATRES` in `scrape-apple-cinema.mjs`.

**CinemaPlus** (no browser). Bangor Mall Cinemas (yourneighborhoodtheatre.com) and Entertainment Luxury Cinemas in South Portland (entertainmentcinemas.com) run on CinemaPlus, which renders each day's showtimes into the theatre page's HTML. The scraper:
1. Downloads `{theatre URL}?date={today}`. Its date calendar has an entry (`id="js-YYYY-MM-DD"`) for every date with showings, which gives the dates to fetch. For any other date the site quietly shows today's showtimes, so each page's selected date is checked and a mismatch is skipped with a warning.
2. Downloads the page for each of those dates in the range and reads each film card: the title from its `<h3>`, and the times (`3:00p`) from the `cin-showtimes-button` links. There are two page layouts. In Bangor's, each group of times comes after a heading (`Reserved Seating`, `3D • Reserved Seating`); in South Portland's, the label follows the group (`Open Caption, Reserved Seating`).
3. Bangor lists 3D showings as their own film (`AVENGERS DOOMSDAY 3D`). The scraper strips the format from the title and files those times under the regular film (`Avengers: Doomsday`) in `premium_show_times`, with a `3D` note. A 3D or IMAX heading marks a time as premium too (`PREMIUM_FORMATS`).
4. Converts all-caps titles (Bangor's) to title case. The admin import matches films ignoring case and punctuation, so `Spider Man Brand New Day` still matches `Spider-Man: Brand New Day`. A title the theatre words differently (`Social Reckoning` vs `The Social Reckoning`) creates a new film on import.

To add another CinemaPlus theatre, add its city, name (as saved in the admin panel) and showtimes page URL to `THEATRES` in `scrape-cinemaplus.mjs`.

**Mobile Moviegoing** (no browser; not part of `npm run scrape` since 2026-11-11). Mobile Moviegoing's servers started blocking scrapers with a 403 in November 2026, so these theatres are entered by hand. We chose not to work around the block. The script is kept in case access is restored; to turn it back on, uncomment its line in `SCRAPERS` in `scripts/scrape-all.mjs`. Black Bear Cinemas in Orono (blackbearcinemas.com) and Patriot Cinemas' Freeport and Nickelodeon (Portland) theatres (patriotcinemas.com, one site for both) load showtimes from Mobile Moviegoing's JSON API. The scraper:
1. POSTs `{ eid, pos_route: 1, date: YYYYMMDD, mode: 'byDay', location }` to `api-v3.mobilemoviegoing.cloud/include/app/getShowtimesByDayDisplay.php`, the request the site's date bar makes, with the theatre's site as the `origin` header (without it the API answers 403). The first reply's `validDates` says which dates have showings, and each of those dates in the range is fetched. The reply's `current_date` is checked against the date asked for, and a mismatch is skipped with a warning.
2. Reads each film's `dispName` and its `screenings`. `startTime` is the theatre's local clock time written as a UTC timestamp, so it's read back in UTC.
3. Showings with a `3D` or `IMAX` attribute (`PREMIUM_FORMATS`) go to `premium_show_times`; `Open Caption`, `Sensory Show` and the rest stay in `show_times`.
4. Leaves `film_tmdb_id` blank. The API has TMDb IDs, but some point at the wrong version of a film (Black Bear's `Scream` is the 1996 film, the API says the 2022 one), and the import would then add a duplicate film.

Titles are used as listed, so event screenings come through with the event in the title (`Spirited Away 20th Anniversary - Studio Ghibli Fest 2026`) and make a new film on import unless renamed.

To add another Mobile Moviegoing theatre, open its site's home page source: `const eid = '...'` is the chain's ID, and `const sites = [...]` lists each theatre's `location_id`. Add the city, name (as saved in the admin panel), site URL, eid and location ID to `THEATRES` in `scrape-mobile-moviegoing.mjs`.

**Spotlight Cinemas** (no browser). The Skowhegan page (spotlightcinemas.com/skowhegan) renders each day's showtimes into its HTML at `index.php?date=YYYYMMDD`. The scraper:
1. Downloads the page for every date in the range, because nothing lists which dates have showings and posted dates can have gaps. The page's selected date is checked, and a day that says "not yet posted" is passed over.
2. Reads each film card: the title, the times, and the label after them (`2D`). A `3D` or `IMAX` label (`PREMIUM_FORMATS`) puts the times in `premium_show_times`.
3. Adds AM/PM, which the site leaves out (`addMeridiems` in `scraper-utils.mjs`). Noon through 8:59 are PM. 9:00 through 11:59 are AM before one of those and PM after one. A time still unclear, like a lone `10:00`, is skipped with a warning to add it by hand.

Titles are used as listed and `film_year` and `film_tmdb_id` are left blank, since the site has neither. A title that isn't saved yet makes a new film on import, and one saved under two years makes the import stop and ask for `film_year`. To add another Spotlight theatre, add its city, name (as saved in the admin panel) and page URL to `THEATRES` in `scrape-spotlight.mjs`.

**Maine Film Center** (no browser). Waterville Creates sells tickets through Spektrix, which has a public JSON API at `boxoffice.watervillecreates.org/watervillecreates/api/v3`. The scraper:
1. Downloads `/events`, every event the box office has sold (about 25 seconds, it's large), and keeps the ones whose organization is `Maine Film Center` and whose dates overlap the range. Waterville Opera House shows and Ticonic Gallery classes use the same box office and are left out.
2. Downloads each kept event's `/events/{id}/instances` and takes the start times, which are local time. Cancelled showings and ones marked hidden on the site are skipped (the box office keeps hidden noon placeholders for films that aren't on sale yet). A showing marked open captioned gets an `Open Captions` note for its time.

Titles are the box office's event names, which are cleaner than the website's (`The Pervert's Guide to Ideology`, not `Cinema in Conversation: The Pervert's Guide to Ideology`). A trailing year (`Miracle on 34th Street (1947)`) becomes `film_year`, and curly apostrophes become straight ones. Met Opera and National Theatre Live screenings come through like films.

**Colonial Theatre** (browser). The Belfast theatre's site (colonialtheatre.com, built on CineSync) loads its schedule from an API that only answers requests the page itself makes, so the scraper works through the page:
1. Opens the Buy Tickets page and reads the list of dates with showings that the page loads.
2. Clicks each date in the range in the date picker and reads the films and times the page loads for it.

A film playing in both rooms (City and Star) at the same time is listed once. Special events and one-off screenings come through like films. `film_year` and `film_tmdb_id` are left blank, and every showing is Dolby Atmos, which isn't a premium format. To add another CineSync theatre, add its city, name (as saved in the admin panel) and Buy Tickets URL to `THEATRES` in `scrape-colonial.mjs`.

**CinemaClock** (no browser). Narrow Gauge Cinema in Farmington is read from its listing on cinemaclock.com, which the theatre's own site links to for its schedule. The scraper downloads the theatre's page once; it has every posted date's showtimes in its HTML. For each film it reads:
1. The title, and `film_year` from the end of the film's link (`/movies/the-holiday-2006`).
2. Each date (`Dec 18`, with no year, so January dates seen in December are filed under next year) and its times, from the 24-hour `data-time` on each one. After-midnight shows are filed under the next day.
3. The format label on a group of times, if there is one. `3D` or `IMAX` (`PREMIUM_FORMATS`) goes to `premium_show_times`.

Listings in a theatre's `skipTitles` are left out because they aren't public screenings (Farmington's `UMF` is for the university only); the scraper prints a line when it skips one. CinemaClock calls the theatre "Narrow Gauge Cinemas"; the CSV uses the saved name, "Narrow Gauge Cinema". To add another CinemaClock theatre, add its city, name (as saved in the admin panel) and page URL to `THEATRES` in `scrape-cinemaclock.mjs`.

Timing: a full 7-day `npm run scrape` takes a few minutes; Apple is the slowest, at about one request per film per day.

## Import to the app

1. Open the admin panel.
2. **Import CSV** and choose `scraped-all-showtimes.csv` (or a single theatre's file).
3. Check the preview. Times already on the site that the CSV doesn't list stay unless you tick them, so tick only shows that moved or were cancelled. Click **Apply**.
4. **Save**.

## Troubleshooting

- **"HTTP 403, retrying"**: the site is rate-limiting. Wait a few minutes and run again.
- **Flagship: "GraphQL error"**: the API's schema changed. Compare `SHOWINGS_QUERY` in `scrape-flagship.mjs` with the `showingsForDate` request the site makes (browser dev tools, Network tab, filter `graphql`).
- **Flagship: "site for X not found"**: Flagship renamed or closed that theatre.
- **Smitty's: "no ld+json screening list"**: the site changed its markup. The fallback still works, but check `extractFromLdJson`.
- **Regal: timeout waiting for the page**: the Cloudflare check didn't clear. Run it again; if it keeps happening, the stealth plugin may need updating (`npm update puppeteer-extra-plugin-stealth`).
- **Regal: "request kept failing"**: the `/api/getShowtimes` endpoint changed. Click a date on the theatre page with the Network tab open to see the new request.
- **Apple: timeout loading applecinemas.com**: the Cloudflare check didn't clear. Run it again.
- **CinemaPlus: "no showtimes found on the page"**: the site changed its markup. Compare a film card on the theatre page with `parseDayPage` in `scrape-cinemaplus.mjs`.
- **Mobile Moviegoing: "HTTP 403" on every request**: since November 2026 their load balancer blocks scrapers outright (a bare "403 Forbidden" page from `awselb`), which is why it's out of `npm run scrape`; don't work around that. If the reply is a 403 from the API itself instead, the request may have changed: Pick a date on the theatre's site with the Network tab open and compare the `getShowtimesByDayDisplay.php` request with `fetchDay` in `scrape-mobile-moviegoing.mjs`; the `eid` or location ID may have changed.
- **Spotlight: "no showtimes found on the page"**: the site changed its markup. Compare a film card on the Skowhegan page with `parseDayPage` in `scrape-spotlight.mjs`.
- **Maine Film Center: "No showtimes posted" when the website lists some**: the organization name may have changed. Look at `attribute_Organization` on a current film in `/events` and update `THEATRES` in `scrape-maine-film-center.mjs`.
- **Colonial: "Timed out waiting for..."**: the site changed how it loads the schedule. Open the Buy Tickets page with the Network tab open, click a date, and compare the `cms_widget/index` request and the date buttons (`button.day_card`) with `scrape-colonial.mjs`.
- **CinemaClock: "No showtimes found on the page" or "can't read the date"**: the site changed its markup, or has no listings for the theatre right now. Compare a film on the theatre's CinemaClock page with `parseTheatrePage` in `scripts/lib/cinemaclock.mjs`.
- **Apple: "request kept failing"**: the API changed. Open a film on applecinemas.com with the Network tab open and compare the `Kiosk/...` requests with the ones in `scrape-apple-cinema.mjs`.
