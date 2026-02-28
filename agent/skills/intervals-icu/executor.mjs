import fs from "node:fs/promises";
import path from "node:path";

const dotEnvCache = new Map();

function parseDotEnv(content) {
  const map = new Map();
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    map.set(key, value);
  }
  return map;
}

async function loadDotEnvMap(projectRoot) {
  const root = String(projectRoot || "").trim() || process.cwd();
  if (dotEnvCache.has(root)) return dotEnvCache.get(root);
  const envPath = path.join(root, ".env");
  let map = new Map();
  try {
    const raw = await fs.readFile(envPath, "utf8");
    map = parseDotEnv(raw);
  } catch {
    map = new Map();
  }
  dotEnvCache.set(root, map);
  return map;
}

function envValue(key, dotEnvMap, fallback = "") {
  if (process.env[key] !== undefined) return process.env[key];
  if (dotEnvMap && dotEnvMap.has(key)) return dotEnvMap.get(key);
  return fallback;
}

function toDateInput(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  return text;
}

function isoDateDaysAgo(days) {
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function pickWindow(args) {
  const windowDaysRaw = Number(args?.window_days);
  const windowDays = Number.isFinite(windowDaysRaw)
    ? Math.min(365, Math.max(1, Math.floor(windowDaysRaw)))
    : 30;
  const newest = toDateInput(args?.newest) || isoDateDaysAgo(0);
  const oldest = toDateInput(args?.oldest) || isoDateDaysAgo(windowDays);
  return { oldest, newest };
}

function normalizeActivities(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.activities)) return payload.activities;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.results)) return payload.results;
  return [];
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function pickType(row) {
  return String(
    row?.type ||
      row?.sport ||
      row?.sportType ||
      row?.activity_type ||
      "unknown",
  ).trim();
}

function pickDate(row) {
  return String(
    row?.start_date_local ||
      row?.start_date ||
      row?.date ||
      row?.activity_date ||
      "",
  ).slice(0, 10);
}

function pickTitle(row) {
  return String(row?.name || row?.title || row?.description || "").trim();
}

function pickDurationSeconds(row) {
  return num(
    row?.moving_time ||
      row?.elapsed_time ||
      row?.duration ||
      row?.movingTime ||
      row?.elapsedTime,
  );
}

function pickDistanceMeters(row) {
  return num(row?.distance || row?.distance_m || row?.distanceMeters);
}

function pickLoad(row) {
  return num(row?.icu_training_load || row?.training_load || row?.load || row?.tss);
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(num(seconds)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatKm(meters) {
  return (num(meters) / 1000).toFixed(1);
}

function applySportFilter(rows, sport) {
  const wanted = String(sport || "").trim().toLowerCase();
  if (!wanted) return rows;
  return rows.filter((r) => pickType(r).toLowerCase().includes(wanted));
}

function applyDateWindowFilter(rows, oldest, newest) {
  const o = toDateInput(oldest);
  const n = toDateInput(newest);
  if (!o || !n) return rows;
  return rows.filter((row) => {
    const d = pickDate(row);
    if (!d) return true;
    return d >= o && d <= n;
  });
}

function duplicateKey(row) {
  const sourceKeys = [
    "source_activity_id",
    "sourceActivityId",
    "strava_activity_id",
    "garmin_activity_id",
    "fit_file_id",
    "external_id",
  ];
  for (const key of sourceKeys) {
    const value = String(row?.[key] ?? "").trim();
    if (value) return `src:${key}:${value}`;
  }
  const day = pickDate(row) || "unknown-date";
  const type = pickType(row).toLowerCase();
  const title = pickTitle(row).toLowerCase();
  const durationMin = Math.round(pickDurationSeconds(row) / 60);
  const distance100m = Math.round(pickDistanceMeters(row) / 100);
  const load = Math.round(pickLoad(row));
  return `sig:${day}|${type}|${title}|${durationMin}|${distance100m}|${load}`;
}

function dedupeRows(rows) {
  const kept = new Map();
  for (const row of rows) {
    const key = duplicateKey(row);
    if (!kept.has(key)) {
      kept.set(key, row);
      continue;
    }
    const prev = kept.get(key);
    const prevHasName = Boolean(pickTitle(prev));
    const currHasName = Boolean(pickTitle(row));
    const prevDur = pickDurationSeconds(prev);
    const currDur = pickDurationSeconds(row);
    // Prefer richer row if duplicate signature collides.
    if ((!prevHasName && currHasName) || currDur > prevDur) {
      kept.set(key, row);
    }
  }
  const deduped = [...kept.values()];
  return { rows: deduped, removed: Math.max(0, rows.length - deduped.length) };
}

function buildSummary(rows, windowInfo) {
  const totals = {
    count: rows.length,
    seconds: 0,
    meters: 0,
    load: 0,
  };
  const bySport = new Map();

  for (const row of rows) {
    const type = pickType(row);
    const seconds = pickDurationSeconds(row);
    const meters = pickDistanceMeters(row);
    const load = pickLoad(row);

    totals.seconds += seconds;
    totals.meters += meters;
    totals.load += load;

    const curr = bySport.get(type) || { count: 0, seconds: 0, meters: 0, load: 0 };
    curr.count += 1;
    curr.seconds += seconds;
    curr.meters += meters;
    curr.load += load;
    bySport.set(type, curr);
  }

  const sportRows = [...bySport.entries()]
    .map(([sport, stats]) => ({ sport, ...stats }))
    .sort((a, b) => b.count - a.count);

  const lines = [
    `Window: ${windowInfo.oldest} -> ${windowInfo.newest}`,
    `Activities: ${totals.count}`,
    `Total duration: ${formatDuration(totals.seconds)}`,
    `Total distance: ${formatKm(totals.meters)} km`,
    `Total load: ${Math.round(totals.load)}`,
    "",
    "By sport:",
  ];
  for (const row of sportRows.slice(0, 8)) {
    lines.push(
      `- ${row.sport}: ${row.count} activities, ${formatDuration(row.seconds)}, ${formatKm(row.meters)} km, load ${Math.round(row.load)}`,
    );
  }

  return {
    totals: {
      activities: totals.count,
      duration_seconds: Math.floor(totals.seconds),
      distance_meters: Number(totals.meters.toFixed(2)),
      load: Number(totals.load.toFixed(2)),
    },
    by_sport: sportRows,
    result: lines.join("\n"),
  };
}

function buildActivityList(rows, limit, windowInfo) {
  const list = rows.slice(0, limit).map((row) => ({
    id: row?.id ?? row?.activity_id ?? "",
    date: pickDate(row),
    type: pickType(row),
    name: pickTitle(row),
    duration_seconds: Math.floor(pickDurationSeconds(row)),
    distance_meters: Number(pickDistanceMeters(row).toFixed(2)),
    load: Number(pickLoad(row).toFixed(2)),
  }));

  const lines = [
    `Activities in window ${windowInfo.oldest} -> ${windowInfo.newest}: ${rows.length} (showing ${list.length})`,
  ];
  for (const row of list) {
    lines.push(
      `- ${row.date || "unknown-date"} | id ${row.id || "n/a"} | ${row.type} | ${formatDuration(row.duration_seconds)} | ${formatKm(row.distance_meters)} km | load ${Math.round(row.load)}${row.name ? ` | ${row.name}` : ""}`,
    );
  }

  return {
    count: rows.length,
    shown: list.length,
    activities: list,
    result: lines.join("\n"),
  };
}

function normalizePath(pathInput) {
  const path = String(pathInput || "").trim();
  if (!path) return "";
  if (!path.startsWith("/")) return "";
  if (path.includes("..")) return "";
  return path;
}

async function callIntervalsApi({
  apiKey,
  baseUrl,
  path,
  query = {},
  timeoutMs = 15000,
}) {
  const endpoint = new URL(path.replace(/^\/+/, ""), `${baseUrl.replace(/\/+$/, "")}/`);
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null || String(v).trim() === "") continue;
    endpoint.searchParams.set(k, String(v));
  }

  const authHeaders = [
    {
      Authorization: `Basic ${Buffer.from(`API_KEY:${apiKey}`, "utf8").toString("base64")}`,
      Accept: "application/json",
      "User-Agent": "fruit-bowl-ai/0.1 intervals-icu-skill",
    },
    {
      // Compatibility fallback for integrations that use ApiKey auth header form.
      Authorization: `ApiKey API_KEY:${apiKey}`,
      Accept: "application/json",
      "User-Agent": "fruit-bowl-ai/0.1 intervals-icu-skill",
    },
  ];

  let lastStatus = 0;
  let lastBody = "";
  for (const headers of authHeaders) {
    let res;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        res = await fetch(endpoint, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastStatus = 0;
      lastBody = `request failed: ${msg}`;
      continue;
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const raw = await res.text();
    let body = raw;
    if (contentType.includes("application/json")) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }

    if (res.ok) {
      return body;
    }

    lastStatus = res.status;
    lastBody =
      typeof body === "string" ? body.slice(0, 500) : JSON.stringify(body).slice(0, 500);
    if (res.status !== 401 && res.status !== 403) {
      break;
    }
  }

  throw new Error(`Intervals API ${lastStatus || "?"}: ${lastBody || "request failed"}`);
}

function athleteIdFromRaw(rawValue) {
  const raw = String(rawValue || "0").trim();
  if (/^i\d+$/i.test(raw)) return `i${raw.slice(1)}`;
  if (/^\d+$/.test(raw)) return raw;
  return "0";
}

function athleteIdCandidates(configuredId) {
  const cleaned = athleteIdFromRaw(configuredId);
  const set = new Set([cleaned, "0"]);
  if (/^i\d+$/i.test(cleaned)) {
    set.add(cleaned.slice(1));
  } else if (/^\d+$/.test(cleaned) && cleaned !== "0") {
    set.add(`i${cleaned}`);
  }
  return [...set].filter(Boolean);
}

async function resolveIntervalsConfig(payload) {
  const projectRoot = payload?.project_root || process.cwd();
  const dotEnvMap = await loadDotEnvMap(projectRoot);
  const apiKey = String(envValue("INTERVALS_API_KEY", dotEnvMap, "") || "").trim();
  const athleteId = athleteIdFromRaw(envValue("INTERVALS_ATHLETE_ID", dotEnvMap, "0"));
  const baseUrl =
    String(envValue("INTERVALS_BASE_URL", dotEnvMap, "https://intervals.icu/api/v1") || "").trim() ||
    "https://intervals.icu/api/v1";
  const timeoutMsRaw = Number(envValue("INTERVALS_TIMEOUT_MS", dotEnvMap, "15000"));
  const timeoutMs = Number.isFinite(timeoutMsRaw)
    ? Math.max(1000, Math.min(120000, Math.floor(timeoutMsRaw)))
    : 15000;
  return { apiKey, athleteId, baseUrl, timeoutMs };
}

export async function getContext(payload) {
  const cfg = await resolveIntervalsConfig(payload);
  const hasApiKey = Boolean(cfg.apiKey);
  return {
    ok: true,
    context_type: "intervals-icu",
    configured: hasApiKey,
    athlete_id: cfg.athleteId,
    base_url: cfg.baseUrl,
    operations: ["list_activities", "summarize_window", "raw_request"],
    note: hasApiKey
      ? "Intervals API credentials detected."
      : "Missing INTERVALS_API_KEY in environment.",
  };
}

export async function execute(payload) {
  const action = payload?.action && typeof payload.action === "object" ? payload.action : {};
  const args = action?.args && typeof action.args === "object" ? action.args : {};
  const operation = String(action.operation || "summarize_window").trim().toLowerCase();

  const cfg = await resolveIntervalsConfig(payload);
  const apiKey = cfg.apiKey;
  if (!apiKey) {
    return {
      ok: false,
      error: "INTERVALS_API_KEY is missing. Add it to .env before using this skill.",
    };
  }

  const baseUrl = cfg.baseUrl;
  const timeoutMs = cfg.timeoutMs;

  try {
    if (operation === "raw_request") {
      const rawPath = normalizePath(args.path);
      const allowedIds = athleteIdCandidates(cfg.athleteId);
      const allowedPrefixes = allowedIds.map((id) => `/athlete/${id}/`);
      const allowed = rawPath && allowedPrefixes.some((prefix) => rawPath.startsWith(prefix));
      if (!allowed) {
        return {
          ok: false,
          error:
            `raw_request requires args.path under ${allowedPrefixes.join(" or ")}, for example /athlete/0/wellness.`,
        };
      }
      const body = await callIntervalsApi({
        apiKey,
        baseUrl,
        timeoutMs,
        path: rawPath,
        query: args.query && typeof args.query === "object" ? args.query : {},
      });
      const preview =
        typeof body === "string" ? body : JSON.stringify(body, null, 2).slice(0, 5000);
      return {
        ok: true,
        operation,
        path: rawPath,
        result: `Raw Intervals API response from ${rawPath}:\n${preview}`,
        data: body,
      };
    }

    if (!["list_activities", "summarize_window"].includes(operation)) {
      return {
        ok: false,
        error: `Unsupported operation: ${operation}. Use list_activities, summarize_window, or raw_request.`,
      };
    }

    const windowInfo = pickWindow(args);
    const ids = athleteIdCandidates(cfg.athleteId);
    let payloadData = null;
    let resolvedAthleteId = ids[0] || "0";
    let lastErr = "";
    for (const athleteId of ids) {
      try {
        payloadData = await callIntervalsApi({
          apiKey,
          baseUrl,
          timeoutMs,
          path: `/athlete/${athleteId}/activities`,
          query: {
            oldest: windowInfo.oldest,
            newest: windowInfo.newest,
          },
        });
        resolvedAthleteId = athleteId;
        lastErr = "";
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    if (!payloadData) {
      throw new Error(lastErr || "could not fetch activities");
    }

    let rows = normalizeActivities(payloadData);
    rows = applyDateWindowFilter(rows, windowInfo.oldest, windowInfo.newest);
    rows = applySportFilter(rows, args.sport);
    const dedupeEnabled = args.dedupe !== false;
    let duplicatesRemoved = 0;
    if (dedupeEnabled) {
      const deduped = dedupeRows(rows);
      rows = deduped.rows;
      duplicatesRemoved = deduped.removed;
    }
    rows.sort((a, b) => {
      const da = pickDate(a);
      const db = pickDate(b);
      return db.localeCompare(da);
    });

    if (operation === "list_activities") {
      const limitRaw = Number(args.limit);
      const limit = Number.isFinite(limitRaw)
        ? Math.max(1, Math.min(100, Math.floor(limitRaw)))
        : 15;
      const out = buildActivityList(rows, limit, windowInfo);
      return {
        ok: true,
        operation,
        athlete_id_used: resolvedAthleteId,
        oldest: windowInfo.oldest,
        newest: windowInfo.newest,
        sport_filter: String(args.sport || "").trim() || null,
        dedupe_enabled: dedupeEnabled,
        duplicates_removed: duplicatesRemoved,
        ...out,
      };
    }

    const summary = buildSummary(rows, windowInfo);
    return {
      ok: true,
      operation,
      athlete_id_used: resolvedAthleteId,
      oldest: windowInfo.oldest,
      newest: windowInfo.newest,
      sport_filter: String(args.sport || "").trim() || null,
      dedupe_enabled: dedupeEnabled,
      duplicates_removed: duplicatesRemoved,
      ...summary,
    };
  } catch (err) {
    return {
      ok: false,
      operation,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
