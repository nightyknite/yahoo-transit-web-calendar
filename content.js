(function () {
  "use strict";

  const routeStates = new WeakMap();
  let cancelShareLookup = () => {};

  function readFeatureList() {
    const el = document.getElementById("__NEXT_DATA__");
    if (!el?.textContent) return [];
    try {
      const data = JSON.parse(el.textContent);
      const features = data?.props?.pageProps?.naviSearchParam?.featureInfoList;
      return Array.isArray(features) ? features : [];
    } catch {
      return [];
    }
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function normalizeLine(s) {
    return String(s || "").replace(/\r/g, "").trim();
  }

  function firstMatch(text, re) {
    const m = re.exec(text);
    return m?.[0] || "";
  }

  function formatTimeHHMM(raw) {
    const m = String(raw || "").match(/(\d{1,2}):(\d{2})/);
    if (!m) return "";
    return `${pad2(Number(m[1]))}:${m[2]}`;
  }

  function findShortUrlDeep(value, depth = 0) {
    if (depth > 6 || value == null) return "";
    if (typeof value === "string") {
      return findShortUrlInText(value);
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findShortUrlDeep(item, depth + 1);
        if (found) return found;
      }
      return "";
    }
    if (typeof value === "object") {
      for (const k of Object.keys(value)) {
        const found = findShortUrlDeep(value[k], depth + 1);
        if (found) return found;
      }
    }
    return "";
  }

  function findShortUrlInText(text) {
    return firstMatch(String(text || ""), /https:\/\/yahoo\.jp\/[A-Za-z0-9_-]+/);
  }

  function findShortUrlFromRouteEl(routeEl) {
    if (!routeEl) return "";
    const attrTargets = routeEl.querySelectorAll(
      "a[href], button[data-clipboard-text], [data-short-url], [data-url], input[value], input[type='text']"
    );
    for (const el of attrTargets) {
      if (el.closest(".ytcal-ext-wrap")) continue;
      const attrs = [
        el.getAttribute?.("href"),
        el.getAttribute?.("data-clipboard-text"),
        el.getAttribute?.("data-short-url"),
        el.getAttribute?.("data-url"),
        el.getAttribute?.("value"),
      ];
      for (const v of attrs) {
        const hit = findShortUrlInText(v);
        if (hit) return hit;
      }
    }

    const valueNodes = routeEl.querySelectorAll("input, textarea");
    for (const node of valueNodes) {
      const hit = findShortUrlInText(node.value);
      if (hit) return hit;
    }
    const walker = document.createTreeWalker(routeEl, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest(".ytcal-ext-wrap, script, style")) continue;
      const hit = findShortUrlInText(node.textContent);
      if (hit) return hit;
    }
    return "";
  }

  function appendShortUrlIfMissing(text, shortUrl) {
    const body = String(text || "").trimEnd();
    if (!body || !shortUrl) return text;
    const escaped = shortUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`${escaped}\\s*$`).test(body)) return text;
    return `${body}\n${shortUrl}`;
  }

  function isVisibleElement(el) {
    if (!(el instanceof Element)) return false;
    if (el.hasAttribute("hidden")) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isRouteShareControl(el) {
    if (!(el instanceof Element)) return false;
    if (
      el.matches(
        "#shareButton, [id*='shareButton' i], [class*='shareButton' i]"
      )
    ) {
      return true;
    }
    const label = `${el.textContent || ""} ${el.getAttribute("aria-label") || ""}`.replace(
      /\s+/g,
      ""
    );
    return label.includes("ルート共有");
  }

  function visibleShareDialogs() {
    return Array.from(document.querySelectorAll(
      "[role='dialog'], [aria-modal='true'], dialog[open]"
    )).filter(isVisibleElement);
  }

  function patchShareTextFields(root, shortUrl) {
    if (!root || !shortUrl) return;

    const fieldSelector = [
      "textarea[id*='share' i]",
      "textarea[name*='share' i]",
      "input[type='text'][id*='share' i]",
      "input[type='text'][name*='share' i]",
      "input[id*='shareText' i]",
      "input[name*='shareText' i]",
      "[data-clipboard-text]",
      "[id*='shareText' i]",
      "[class*='shareText' i]",
      "[id*='message' i][class*='share' i]",
    ].join(", ");
    const fields = root.querySelectorAll(fieldSelector);
    for (const el of fields) {
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        const patched = appendShortUrlIfMissing(el.value, shortUrl);
        if (patched !== el.value) el.value = patched;
      }

      const clip = el.getAttribute?.("data-clipboard-text");
      if (clip != null) {
        const patchedClip = appendShortUrlIfMissing(clip, shortUrl);
        if (patchedClip !== clip) {
          el.setAttribute("data-clipboard-text", patchedClip);
        }
      }

      if (
        !(el instanceof HTMLTextAreaElement) &&
        !(el instanceof HTMLInputElement) &&
        el.childElementCount === 0
      ) {
        const text = el.textContent || "";
        const patchedText = appendShortUrlIfMissing(text, shortUrl);
        if (patchedText !== text) el.textContent = patchedText;
      }
    }
  }

  function refreshRouteOutputs(state) {
    const { event, summary, shortLink, fallbackUrl, aGoogle, shortOut, shortHint } = state;
    state.calendarEvent = {
      ...event,
      description: formatSmartphoneDescription(
        event.title, event.description, shortLink || fallbackUrl, summary
      ),
    };
    aGoogle.href = ytcalCalendar.googleCalendarUrl(state.calendarEvent);
    shortOut.hidden = !shortLink;
    shortHint.hidden = Boolean(shortLink);
    if (shortLink) {
      shortOut.href = shortLink;
    } else {
      shortOut.removeAttribute("href");
    }
    if (shortOut.textContent !== shortLink) shortOut.textContent = shortLink;
  }

  function watchRouteShare(routeEl, shareButton, state) {
    const dialogsBeforeClick = new Set(visibleShareDialogs());
    const controlledId = shareButton.getAttribute("aria-controls");
    const controlledBeforeClick = controlledId && document.getElementById(controlledId);
    const previousLink = findShortUrlFromRouteEl(controlledBeforeClick);
    const timers = [0, 150, 300, 600, 1000, 1500, 2500, 4000, 5000].map(
      (delay) => window.setTimeout(check, delay)
    );
    const cancel = () => timers.forEach(clearTimeout);

    function check() {
      if (!routeEl.isConnected || routeStates.get(routeEl)?.routeKey !== state.routeKey) {
        cancel();
        return;
      }

      const controlled = controlledId && document.getElementById(controlledId);
      const dialogs = visibleShareDialogs().filter(dialog => !dialogsBeforeClick.has(dialog));
      const newDialog = dialogs.length === 1 ? dialogs[0] : null;
      const scope = isVisibleElement(controlled) ? controlled : newDialog;
      const dialogLink = findShortUrlFromRouteEl(scope);
      const freshDialogLink = scope === controlledBeforeClick && dialogLink === previousLink
        ? ""
        : dialogLink;
      const routeLink = findShortUrlFromRouteEl(routeEl);
      const shortLink = freshDialogLink || routeLink;
      if (!shortLink) return;

      cancel();
      const current = routeStates.get(routeEl);
      current.sharedLink = shortLink;
      current.shortLink = shortLink;
      refreshRouteOutputs(current);
      if (freshDialogLink) patchShareTextFields(scope, shortLink);
    }

    return cancel;
  }

  function setupShareButtonHook() {
    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const shareButton = target.closest("button, a, [role='button']");
      if (!isRouteShareControl(shareButton)) return;

      cancelShareLookup();
      const routeEl = shareButton.closest('#srline > div[id^="route"]');
      const state = routeStates.get(routeEl);
      if (state) cancelShareLookup = watchRouteShare(routeEl, shareButton, state);
    }, true);
  }

  function smartShareFooter(shareUrl) {
    const resolved = shareUrl || "https://transit.yahoo.co.jp/";
    return [
      "★PC・スマホでこの検索結果を見る",
      resolved,
      "",
      "[Yahoo!乗換案内]",
      "↓アプリのダウンロードはこちらから",
      "https://transit.yahoo.co.jp/smartphone/app/?referrer=app_share",
      "",
      "※定期代やチケット設定が含まれた検索結果は個人の設定に依存するため、上記の文面やリンク先の経路・料金が、送信元と受取先で一致しない場合がございますのでご注意ください。",
    ].join("\n");
  }

  function parseSummaryFromRouteEl(routeEl) {
    const text = normalizeLine(routeEl?.innerText || "");
    if (!text) return {};
    const duration = firstMatch(text, /\d+時間\d+分|\d+分/);
    const fare =
      firstMatch(text, /IC優先[:：]\s*[0-9,]+円/) ||
      firstMatch(text, /[0-9,]+円/);
    const transfers =
      firstMatch(text, /乗換[:：]\s*\d+回/) || firstMatch(text, /乗換\s*\d+回/);
    const distance = firstMatch(text, /\d+(?:\.\d+)?km/);
    return { duration, fare, transfers, distance };
  }

  function parseFareLines(desc) {
    const lines = String(desc || "")
      .replace(/\r/g, "")
      .split("\n")
      .map(normalizeLine)
      .filter(Boolean);
    const out = [];
    let inFare = false;
    for (const line of lines) {
      if (line.includes("運賃内訳")) {
        inFare = true;
        out.push("(運賃内訳)");
        continue;
      }
      if (!inFare) continue;
      if (line.startsWith("★PC・スマホでこの検索結果を見る")) break;
      if (/^https?:\/\//i.test(line)) continue;
      if (/^\[Yahoo!乗換案内\]/.test(line)) break;
      out.push(line);
    }
    return out;
  }

  function parseSimpleRouteLines(desc, title) {
    const lines = String(desc || "")
      .replace(/\r/g, "")
      .split("\n")
      .map(normalizeLine)
      .filter(Boolean);
    const out = [];
    for (const line of lines) {
      if (line === title || /^移動\(/.test(line)) continue;
      if (
        /^(所要時間|運賃|乗換|距離)/.test(line) ||
        line.includes("運賃内訳") ||
        line.startsWith("★PC・スマホでこの検索結果を見る") ||
        /^https?:\/\//i.test(line) ||
        /^\[Yahoo!乗換案内\]/.test(line)
      ) {
        continue;
      }
      out.push(line);
    }
    return out;
  }

  function toSymbolRouteLines(simpleLines) {
    const stations = [];
    const lines = [];
    for (let i = 0; i < simpleLines.length; i++) {
      const row = simpleLines[i];
      const m = row.match(/^(\d{1,2}:\d{2})\s+(.+)$/);
      if (!m) continue;
      stations.push({ time: formatTimeHHMM(m[1]), name: m[2] });
      const next = simpleLines[i + 1];
      if (next && !/^\d{1,2}:\d{2}\s+/.test(next)) {
        lines.push(next);
      } else {
        lines.push("");
      }
    }
    if (stations.length < 2) return [];
    const out = [];
    out.push(`■${stations[0].name}`);
    for (let i = 0; i < stations.length - 1; i++) {
      out.push(`↓ ${stations[i].time}～${stations[i + 1].time}`);
      if (lines[i]) out.push(`↓ ${lines[i]}`);
      if (i < stations.length - 2) out.push(`■${stations[i + 1].name}`);
    }
    out.push(`■${stations[stations.length - 1].name}`);
    return out;
  }

  function formatSmartphoneDescription(title, desc, shareUrl, summary) {
    const raw = String(desc || "").replace(/\r/g, "");
    const normalizedMetrics = [
      summary.duration
        ? `所要時間　${summary.duration}`
        : normalizeLine(firstMatch(raw, /所要時間[^\n]*/)).replace(
            /^所要時間[:：]?\s*/,
            "所要時間　"
          ),
      summary.fare
        ? `運賃[IC優先] ${String(summary.fare).replace(
            /^IC優先[:：]\s*/,
            ""
          )}`
        : normalizeLine(firstMatch(raw, /運賃[^\n]*/)).replace(
            /^運賃(?:\[IC優先\])?[:：]?\s*/,
            "運賃[IC優先] "
          ),
      summary.transfers
        ? summary.transfers.replace(/^乗換[:：]?\s*/, "乗換　")
        : normalizeLine(firstMatch(raw, /乗換[^\n]*/)).replace(
            /^乗換[:：]?\s*/,
            "乗換　"
          ),
      summary.distance
        ? `距離　${summary.distance}`
        : normalizeLine(firstMatch(raw, /距離[^\n]*/)).replace(
            /^距離[:：]?\s*/,
            "距離　"
          ),
    ];

    const routeLines = toSymbolRouteLines(parseSimpleRouteLines(desc, title));
    const fareLines = parseFareLines(desc);
    const header = /^移動\(/.test(title) ? title : `移動(${title})`;

    const out = [header, ""];
    for (const m of normalizedMetrics) {
      if (m) out.push(m);
    }
    out.push("------------------------------", "");
    if (routeLines.length) out.push(...routeLines);
    if (fareLines.length) out.push("---", ...fareLines, "");
    out.push(smartShareFooter(shareUrl));
    return out.join("\n").trim();
  }

  function downloadIcs(filename, body) {
    const blob = new Blob([body], {
      type: "text/calendar;charset=utf-8",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    URL.revokeObjectURL(a.href);
    a.remove();
  }

  function safeFilename(s) {
    return (
      s.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "transit-route"
    );
  }

  function updateRoute(routeEl, feature) {
    const option = routeEl.querySelector(".routeSummary .option");
    const previous = routeStates.get(routeEl);
    const event =
      ytcalCalendar.parseCalendarData(feature?.summaryInfo?.calendarData) ??
      ytcalCalendar.parseCalendarUrl(feature?.summaryInfo?.calendarUrl);

    if (!option || !event) {
      previous?.wrap.remove();
      routeStates.delete(routeEl);
      return;
    }

    const summary = parseSummaryFromRouteEl(routeEl);
    const fallbackUrl = firstMatch(
      event.description, /https:\/\/transit\.yahoo\.co\.jp\/[^\s]+/i
    ) || location.href;
    const routeKey = JSON.stringify([event, fallbackUrl, location.href]);
    const sameRoute = previous?.routeKey === routeKey;
    const sharedLink = sameRoute ? previous.sharedLink : "";
    const shortLink = sharedLink ||
      findShortUrlInText(event.description) ||
      findShortUrlFromRouteEl(routeEl) ||
      findShortUrlDeep(feature);
    const outputKey = JSON.stringify([routeKey, summary, shortLink]);
    const mounted = previous && option.contains(previous.wrap);
    if (mounted && previous.outputKey === outputKey) return;

    if (!mounted) previous?.wrap.remove();
    const controls = mounted ? previous : mountRouteBlock(routeEl, option);
    const state = { ...controls, event, summary, fallbackUrl, routeKey, outputKey, sharedLink, shortLink };
    routeStates.set(routeEl, state);
    refreshRouteOutputs(state);
  }

  function mountRouteBlock(routeEl, option) {
    const wrap = document.createElement("div");
    wrap.className = "ytcal-ext-wrap";

    const label = document.createElement("span");
    label.className = "ytcal-ext-label";
    label.textContent = "拡張:";

    const aGoogle = document.createElement("a");
    aGoogle.className = "ytcal-ext-btn";
    aGoogle.target = "_blank";
    aGoogle.rel = "noopener noreferrer";
    aGoogle.textContent = "Googleカレンダー";

    const btnIcs = document.createElement("button");
    btnIcs.type = "button";
    btnIcs.className = "ytcal-ext-btn ytcal-ext-btn--secondary";
    btnIcs.textContent = "ICSを保存";
    btnIcs.addEventListener("click", () => {
      const calendarEvent = routeStates.get(routeEl)?.calendarEvent;
      if (!calendarEvent) return;
      downloadIcs(`${safeFilename(calendarEvent.title)}.ics`, ytcalCalendar.buildIcs(calendarEvent));
    });

    const shortHint = document.createElement("span");
    shortHint.className = "ytcal-ext-shorturl-hint";
    shortHint.textContent = "短縮URL: （ルート共有で表示）";

    const shortOut = document.createElement("a");
    shortOut.className = "ytcal-ext-shorturl";
    shortOut.target = "_blank";
    shortOut.rel = "noopener noreferrer";
    wrap.append(label, aGoogle, btnIcs, shortHint, shortOut);
    option.appendChild(wrap);
    return { wrap, aGoogle, shortOut, shortHint };
  }

  function run() {
    const features = readFeatureList();

    const container = document.getElementById("srline");
    if (!container) return;

    const routes = container.querySelectorAll(':scope > div[id^="route"]');
    routes.forEach((routeEl, i) => updateRoute(routeEl, features[i]));
  }

  let t = 0;
  function scheduleRun() {
    clearTimeout(t);
    t = window.setTimeout(run, 200);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scheduleRun);
  } else {
    scheduleRun();
  }

  setupShareButtonHook();

  const observer = new MutationObserver(scheduleRun);
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });
})();
