const ytcalCalendar = (() => {
  "use strict";

  /** @param {string} st e.g. 20260321T0948 */
  function parseSt(st) {
    if (typeof st !== "string") return null;
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/.exec(st);
    if (!m) return null;
    const [, y, mo, d, h, mi, sec = "00"] = m;
    const parts = { y: +y, mo: +mo, d: +d, h: +h, mi: +mi, sec: +sec };
    const wallTime = new Date(Date.UTC(
      parts.y, parts.mo - 1, parts.d, parts.h, parts.mi, parts.sec
    ));
    const expected = st.length === 13 ? `${st}00Z` : `${st}Z`;
    return formatUtc(wallTime) === expected ? fromJapanTime(parts) : null;
  }

  /** @param {string} dur e.g. 0227 = 2h27m */
  function parseDur(dur) {
    const s = String(dur ?? "");
    if (!/^\d{3,}$/.test(s)) return null;
    const padded = s.padStart(4, "0");
    const hours = parseInt(padded.slice(0, padded.length - 2), 10);
    const minutes = parseInt(padded.slice(-2), 10);
    if (!Number.isSafeInteger(hours) || minutes >= 60) return null;
    return hours * 60 + minutes;
  }

  // Yahoo reports Japan Standard Time (UTC+09:00).
  function fromJapanTime(parts) {
    return new Date(Date.UTC(
      parts.y, parts.mo - 1, parts.d, parts.h - 9, parts.mi, parts.sec
    ));
  }

  function formatUtc(date) {
    return date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  }

  function parseCalendarData(data) {
    if (!data || typeof data !== "object") return null;
    const start = parseSt(data.startTime);
    const end = parseSt(data.endTime);
    return createEvent(data.summary, data.description, start, end);
  }

  function parseCalendarUrl(href) {
    if (typeof href !== "string") return null;
    let url;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (!["https:", "http:"].includes(url.protocol)) return null;

    const params = url.searchParams;
    const start = parseSt(params.get("ST"));
    const minutes = parseDur(params.get("DUR"));
    if (!start || minutes === null) return null;
    const end = new Date(start.getTime() + minutes * 60_000);
    return createEvent(params.get("TITLE"), params.get("DESC"), start, end);
  }

  function createEvent(title, description, start, end) {
    if (!start || !end || !Number.isFinite(end.getTime()) || end < start) return null;
    return {
      title: typeof title === "string" ? title : "",
      description: typeof description === "string" ? description : "",
      start,
      end,
    };
  }

  function googleCalendarUrl(ev) {
    const q = new URLSearchParams({
      action: "TEMPLATE",
      text: ev.title,
      dates: `${formatUtc(ev.start)}/${formatUtc(ev.end)}`,
      details: ev.description,
    });
    return `https://calendar.google.com/calendar/render?${q.toString()}`;
  }

  function escapeIcsText(s) {
    return String(s)
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r\n|[\r\n]/g, "\\n");
  }

  function foldIcsLine(line) {
    const encoder = new TextEncoder();
    const segments = [];
    let segment = "";
    let bytes = 0;
    for (const character of line) {
      const size = encoder.encode(character).length;
      if (bytes + size > 75) {
        segments.push(segment);
        segment = " ";
        bytes = 1;
      }
      segment += character;
      bytes += size;
    }
    segments.push(segment);
    return segments.join("\r\n");
  }

  function buildIcs(ev) {
    const uid = `${crypto.randomUUID()}@yahoo-transit-calendar`;
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Yahoo Transit Calendar Ext//JA//",
      "CALSCALE:GREGORIAN",
      "BEGIN:VEVENT",
      `UID:${uid}`,
      `DTSTAMP:${formatUtc(new Date())}`,
      `DTSTART:${formatUtc(ev.start)}`,
      `DTEND:${formatUtc(ev.end)}`,
      foldIcsLine("SUMMARY:" + escapeIcsText(ev.title)),
      foldIcsLine("DESCRIPTION:" + escapeIcsText(ev.description)),
      "END:VEVENT",
      "END:VCALENDAR",
    ];
    return lines.join("\r\n") + "\r\n";
  }

  return { parseCalendarData, parseCalendarUrl, googleCalendarUrl, buildIcs };
})();
