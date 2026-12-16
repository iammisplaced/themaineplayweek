import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTheatrePage } from "../scripts/lib/cinemaclock.mjs";

const film = (slug, title, groups) =>
  `<div id="x" class="showtimeblock movie today cin1"><h3 class='movietitle short' data-sort='x'><a class='okienko' href='/movies/${slug}'>${title}</a></h3>${groups}</div>`;
const group = (dates, label = "") =>
  `<div class="filall fil2d">${label && `<p class="timesalso"> ${label} <!-- X --> </p>`}${dates
    .map(([date, ...times]) => `<u>Thu <span class="timesdate">${date}</span></u><i>${times.map((t) => `<span class="tix" data-time="${t}" id="t">x </span>`).join("")}</i>`)
    .join("")}</div>`;

test("reads titles, years, dates and 24-hour times", () => {
  const html = film("the-holiday-2006", "Tom &amp; Jerry&#39;s", group([["Dec 16", "1530"], ["Dec 17", "945", "1200"]]))
    + film("umf-event", "UMF", group([["Dec 16", "1900"]]));
  assert.deepEqual(parseTheatrePage(html, "2026-12-16"), [
    { title: "Tom & Jerry's", year: "2006", premium: "", date: "2026-12-16", time: "3:30 PM" },
    { title: "Tom & Jerry's", year: "2006", premium: "", date: "2026-12-17", time: "9:45 AM" },
    { title: "Tom & Jerry's", year: "2006", premium: "", date: "2026-12-17", time: "12:00 PM" },
    { title: "UMF", year: "", premium: "", date: "2026-12-16", time: "7:00 PM" },
  ]);
});

test("January dates seen in December are next year's, and after-midnight shows are the next day's", () => {
  const html = film("hexed-2026", "Hexed", group([["Dec 31", "2430"], ["Jan 2", "1600"]]));
  assert.deepEqual(
    parseTheatrePage(html, "2026-12-30").map(({ date, time }) => `${date} ${time}`),
    ["2027-01-01 12:30 AM", "2027-01-02 4:00 PM"]
  );
});

test("only the 3D group is premium", () => {
  const html = film("hexed-2026", "Hexed", group([["Dec 16", "1600"]]) + group([["Dec 16", "1900"]], "Standard auditorium &nbsp;&bull;&nbsp; 3D&nbsp;Version"));
  assert.deepEqual(parseTheatrePage(html, "2026-12-16").map(({ time, premium }) => [time, premium]), [["4:00 PM", ""], ["7:00 PM", "3D"]]);
});

test("an unreadable date stops the scrape instead of misfiling times", () => {
  assert.throws(() => parseTheatrePage(film("hexed-2026", "Hexed", group([["Soon", "1600"]])), "2026-12-16"), /can't read the date/);
});
