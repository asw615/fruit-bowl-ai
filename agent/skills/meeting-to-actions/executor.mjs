import fs from "node:fs/promises";
import path from "node:path";

const MAX_TEXT_CHARS = 120_000;
const SUPPORTED_AUDIO_EXT = new Set([
  ".mp3",
  ".mp4",
  ".m4a",
  ".wav",
  ".webm",
  ".ogg",
  ".mpeg",
]);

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

function clampInt(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function uniqueModels(models) {
  const seen = new Set();
  const out = [];
  for (const model of models) {
    const m = String(model || "").trim();
    if (!m || seen.has(m)) continue;
    seen.add(m);
    out.push(m);
  }
  return out;
}

async function resolveRuntimeConfig(payload) {
  const projectRoot = String(payload?.project_root || "").trim() || process.cwd();
  const dotEnvMap = await loadDotEnvMap(projectRoot);
  const memoryRoot =
    String(payload?.memory_root || payload?.skill_root || "").trim() ||
    path.resolve(projectRoot, "memory");

  const models = uniqueModels([
    envValue("MEETING_TRANSCRIBE_MODEL", dotEnvMap, "gpt-4o-mini-transcribe"),
    envValue("MEETING_TRANSCRIBE_FALLBACK_MODEL", dotEnvMap, "whisper-1"),
  ]);
  const timeoutMs = clampInt(
    envValue("MEETING_TRANSCRIBE_TIMEOUT_MS", dotEnvMap, "90000"),
    90_000,
    5_000,
    300_000,
  );
  const maxAudioBytes =
    clampInt(envValue("MEETING_AUDIO_MAX_MB", dotEnvMap, "24"), 24, 1, 200) *
    1024 *
    1024;

  return {
    projectRoot,
    memoryRoot,
    openaiApiKey: String(envValue("OPENAI_API_KEY", dotEnvMap, "") || "").trim(),
    transcribeModels: models,
    transcribeTimeoutMs: timeoutMs,
    maxAudioBytes,
  };
}

function safeResolve(root, relPath) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, String(relPath || ""));
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path escapes memory root: ${relPath}`);
  }
  return resolved;
}

function normalizeWhitespace(text) {
  return String(text || "").replace(/\r\n/g, "\n").replace(/\t/g, "  ").trim();
}

function splitLines(text) {
  const rawLines = normalizeWhitespace(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const segmented = [];
  for (const line of rawLines) {
    const shouldSplit =
      line.length > 120 ||
      /\b(TODO|Owner|Decision|Blocker|Risk|Action)\b/i.test(line) ||
      line.includes("; ");
    if (!shouldSplit) {
      segmented.push(line);
      continue;
    }
    const parts = line
      .split(/(?<=[.;!?])\s+/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      segmented.push(line);
      continue;
    }
    segmented.push(...parts);
  }
  return segmented;
}

function looksLikeCompletedTask(line) {
  return /\[(x|X)\]/.test(line) || /\b(done|completed|færdig|afsluttet)\b/i.test(line);
}

function stripListPrefix(line) {
  return String(line || "")
    .replace(/^\s*[-*•]\s*/, "")
    .replace(/^\s*\d+\.\s*/, "")
    .replace(/^\s*\[\s*[xX ]\s*\]\s*/, "")
    .replace(/^(todo|action|next step|task)\s*:\s*/i, "")
    .trim();
}

function extractSpeaker(line) {
  const match = String(line || "").match(
    /^([A-Za-zÆØÅæøå][A-Za-zÆØÅæøå0-9_. '\-]{0,40}):\s+(.+)$/,
  );
  if (!match) return { speaker: "", content: String(line || "") };
  const speaker = match[1].trim();
  if (/^(todo|action|owner|decision|blocker|risk|note)$/i.test(speaker)) {
    return { speaker: "", content: String(line || "") };
  }
  return { speaker, content: match[2].trim() };
}

function extractOwner(text, speaker) {
  const line = String(text || "");
  let match = line.match(/\bowner\s*[:=]\s*([@A-Za-z0-9_.\-]+)/i);
  if (match) return match[1].replace(/^@/, "");

  match = line.match(/@([A-Za-z0-9_.\-]+)/);
  if (match) return match[1];

  match = line.match(
    /^([A-Za-zÆØÅæøå][A-Za-zÆØÅæøå0-9_. '\-]{0,30})\s+(will|shall|must|skal)\b/i,
  );
  if (match) return match[1].trim();

  if (speaker) return speaker;
  return "";
}

function extractDueHint(text) {
  const line = String(text || "");
  let match =
    line.match(/\b(\d{4}-\d{2}-\d{2})\b/) ||
    line.match(/\b(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)\b/);
  if (match) return match[1];

  match = line.match(/\b(by|before|senest|inden)\s+([A-Za-z0-9æøåÆØÅ .\-]+)/i);
  if (match) return `${match[1]} ${match[2].trim()}`.trim();

  match = line.match(
    /\b(today|tomorrow|next week|next month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|i morgen|næste uge|næste måned|mandag|tirsdag|onsdag|torsdag|fredag|lørdag|søndag)\b/i,
  );
  if (match) return match[1];
  return "";
}

function isActionCandidate(line) {
  const text = String(line || "");
  if (!text) return false;
  if (/^\s*[-*•]\s*/.test(text)) return true;
  if (/^\s*\d+\.\s+/.test(text)) return true;
  if (/\[( |x|X)\]/.test(text)) return true;
  return /\b(todo|to do|action|next step|follow up|follow-up|owner|will|shall|must|needs to|skal|opfølgning|task)\b/i.test(
    text,
  );
}

function isDecisionLine(line) {
  return /\b(decision|decided|agreed|approved|vi besluttede|vi er enige|afgjort)\b/i.test(
    String(line || ""),
  );
}

function isBlockerLine(line) {
  return /\b(blocker|blocked|risk|issue|problem|dependency|hindring|afventer)\b/i.test(
    String(line || ""),
  );
}

function dedupeByText(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const key = String(row?.description || "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function extractActionItems(lines, { maxItems = 12, includeCompleted = false } = {}) {
  const out = [];
  for (const raw of lines) {
    const { speaker, content } = extractSpeaker(raw);
    const line = content || raw;
    if (!isActionCandidate(line)) continue;
    if (!includeCompleted && looksLikeCompletedTask(line)) continue;
    const description = stripListPrefix(line);
    if (!description) continue;
    out.push({
      description,
      owner: extractOwner(line, speaker),
      due_hint: extractDueHint(line),
      completed: looksLikeCompletedTask(line),
      source_line: raw,
    });
  }
  return dedupeByText(out).slice(0, maxItems);
}

function extractDecisions(lines, maxItems = 8) {
  return lines
    .filter((line) => isDecisionLine(line))
    .map((line) => stripListPrefix(line))
    .filter(Boolean)
    .slice(0, maxItems);
}

function extractBlockers(lines, maxItems = 8) {
  return lines
    .filter((line) => isBlockerLine(line))
    .map((line) => stripListPrefix(line))
    .filter(Boolean)
    .slice(0, maxItems);
}

function topKeywords(lines, maxItems = 6) {
  const stop = new Set([
    "the",
    "and",
    "that",
    "with",
    "from",
    "this",
    "have",
    "will",
    "for",
    "skal",
    "med",
    "det",
    "der",
    "som",
    "til",
    "fra",
    "you",
    "your",
  ]);
  const counts = new Map();
  const text = lines.join(" ").toLowerCase();
  const words = text.match(/[a-zæøå]{4,}/gi) || [];
  for (const w of words) {
    if (stop.has(w)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxItems)
    .map(([word]) => word);
}

function buildSummary({ lines, actions, decisions, blockers }) {
  const keywords = topKeywords(lines, 5);
  const parts = [
    `${actions.length} action item(s)`,
    `${decisions.length} decision(s)`,
    `${blockers.length} blocker/risk note(s)`,
  ];
  const topic = keywords.length ? `Top topics: ${keywords.join(", ")}.` : "";
  return `${parts.join(", ")}. ${topic}`.trim();
}

function formatActions(actions) {
  if (!actions.length) return "1. No explicit action items found.";
  return actions
    .map((a, i) => {
      const owner = a.owner ? `owner=${a.owner}` : "owner=unassigned";
      const due = a.due_hint ? `due=${a.due_hint}` : "due=unspecified";
      return `${i + 1}. ${a.description} (${owner}, ${due})`;
    })
    .join("\n");
}

function formatList(title, rows) {
  if (!rows.length) return `${title}\n- None`;
  return `${title}\n${rows.map((x) => `- ${x}`).join("\n")}`;
}

function createFollowupMessage({
  audience = "team",
  summary,
  actions,
  decisions,
  blockers,
}) {
  const lines = [];
  lines.push(`Hi ${audience}, quick follow-up from today:`);
  lines.push(summary);
  lines.push("");
  lines.push("Action items:");
  lines.push(formatActions(actions));
  lines.push("");
  lines.push(formatList("Decisions:", decisions));
  lines.push("");
  lines.push(formatList("Blockers/Risks:", blockers));
  return lines.join("\n").trim();
}

function inferMimeType(filePath) {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  switch (ext) {
    case ".mp3":
      return "audio/mpeg";
    case ".mp4":
      return "audio/mp4";
    case ".m4a":
      return "audio/mp4";
    case ".wav":
      return "audio/wav";
    case ".webm":
      return "audio/webm";
    case ".ogg":
      return "audio/ogg";
    case ".mpeg":
      return "audio/mpeg";
    default:
      return "application/octet-stream";
  }
}

async function fetchWithTimeout(url, init, timeoutMs = 90_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callTranscriptionApi({
  apiKey,
  model,
  filePath,
  fileBytes,
  timeoutMs,
}) {
  const fileName = path.basename(filePath);
  const form = new FormData();
  form.append("model", model);
  form.append("file", new Blob([fileBytes], { type: inferMimeType(filePath) }), fileName);

  const res = await fetchWithTimeout(
    "https://api.openai.com/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    },
    timeoutMs,
  );

  const raw = await res.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    data = raw;
  }

  if (!res.ok) {
    const msg = typeof data === "string" ? data : JSON.stringify(data);
    throw new Error(`${res.status} ${String(msg).slice(0, 500)}`);
  }

  if (typeof data === "string") {
    const cleaned = data.trim();
    if (!cleaned) throw new Error("transcription returned empty text");
    return cleaned;
  }

  const text =
    (typeof data?.text === "string" && data.text.trim()) ||
    (typeof data?.output_text === "string" && data.output_text.trim()) ||
    "";
  if (!text) throw new Error("transcription returned no text field");
  return text;
}

async function transcribeAudioFile({
  audioRelPath,
  cfg,
}) {
  if (!cfg.openaiApiKey) {
    throw new Error("OPENAI_API_KEY is missing. Needed for audio transcription.");
  }

  const rel = String(audioRelPath || "").trim();
  if (!rel) throw new Error("audio_file is required.");
  const abs = safeResolve(cfg.memoryRoot, rel);
  const ext = path.extname(abs).toLowerCase();
  if (!SUPPORTED_AUDIO_EXT.has(ext)) {
    throw new Error(
      `Unsupported audio format: ${ext || "(none)"}. Allowed: ${[...SUPPORTED_AUDIO_EXT].join(", ")}`,
    );
  }

  let stat;
  try {
    stat = await fs.stat(abs);
  } catch {
    throw new Error(`audio file not found: ${rel}`);
  }
  if (!stat.isFile()) throw new Error(`audio file not found: ${rel}`);
  if (stat.size <= 0) throw new Error(`audio file is empty: ${rel}`);
  if (stat.size > cfg.maxAudioBytes) {
    throw new Error(
      `audio file too large: ${Math.ceil(stat.size / (1024 * 1024))}MB (max ${Math.ceil(
        cfg.maxAudioBytes / (1024 * 1024),
      )}MB)`,
    );
  }

  const fileBytes = await fs.readFile(abs);
  const errors = [];
  for (const model of cfg.transcribeModels) {
    try {
      const text = await callTranscriptionApi({
        apiKey: cfg.openaiApiKey,
        model,
        filePath: abs,
        fileBytes,
        timeoutMs: cfg.transcribeTimeoutMs,
      });
      return {
        text,
        model_used: model,
        file: rel,
      };
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`transcription failed for all models. ${errors.join(" | ")}`);
}

async function resolveInputText(payload, args, cfg, operation) {
  const argText = String(args?.text || "").trim();
  if (argText) return { text: argText, source: "args.text" };

  const file = String(args?.file || "").trim();
  if (file) {
    const filePath = safeResolve(cfg.memoryRoot, file);
    const raw = await fs.readFile(filePath, "utf8");
    return { text: raw, source: `file:${file}` };
  }

  const audioFile = String(args?.audio_file || args?.audio || "").trim();
  if (audioFile) {
    const out = await transcribeAudioFile({
      audioRelPath: audioFile,
      cfg,
    });
    return {
      text: out.text,
      source: `audio:${audioFile}`,
      transcript: {
        model_used: out.model_used,
        file: out.file,
      },
    };
  }

  if (operation === "transcribe_audio") {
    return { text: "", source: "" };
  }

  const message = String(payload?.message || "").trim();
  if (message) return { text: message, source: "payload.message" };
  return { text: "", source: "" };
}

function normalizeLimit(raw, fallback = 12, min = 1, max = 50) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

async function listMemoryFiles(memoryRoot) {
  const folders = ["notes", "knowledge", "data"];
  const out = [];
  for (const folder of folders) {
    const dir = path.join(memoryRoot, folder);
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name === ".gitkeep") continue;
      out.push(`${folder}/${entry.name}`);
    }
  }
  return out.sort().slice(0, 120);
}

function analyzeMeetingText(text, { maxItems, includeCompleted }) {
  const lines = splitLines(text);
  const actions = extractActionItems(lines, { maxItems, includeCompleted });
  const decisions = extractDecisions(lines, 10);
  const blockers = extractBlockers(lines, 10);
  const summary = buildSummary({ lines, actions, decisions, blockers });
  return { lines, actions, decisions, blockers, summary };
}

export async function getContext(payload) {
  const cfg = await resolveRuntimeConfig(payload);
  const files = await listMemoryFiles(cfg.memoryRoot);
  return {
    ok: true,
    context_type: "meeting-to-actions",
    memory_root: cfg.memoryRoot,
    whisper_configured: Boolean(cfg.openaiApiKey),
    transcription_models: cfg.transcribeModels,
    available_input_files: files,
    operations: [
      "transcribe_audio",
      "summarize_meeting",
      "extract_action_items",
      "create_followup",
    ],
  };
}

export async function execute(payload) {
  const action = payload?.action && typeof payload.action === "object" ? payload.action : {};
  const args = action?.args && typeof action.args === "object" ? action.args : {};
  const operation = String(action.operation || "extract_action_items")
    .trim()
    .toLowerCase();

  const cfg = await resolveRuntimeConfig(payload);
  const maxItems = normalizeLimit(args.max_items, 12, 1, 50);
  const includeCompleted = args.include_completed === true;

  try {
    const input = await resolveInputText(payload, args, cfg, operation);
    const text = normalizeWhitespace(input.text).slice(0, MAX_TEXT_CHARS);
    if (!text) {
      if (operation === "transcribe_audio") {
        return {
          ok: false,
          operation,
          error: "No audio found. Provide action.args.audio_file under MEMORY_ROOT.",
        };
      }
      return {
        ok: false,
        operation,
        error:
          "No meeting text found. Provide action.args.text, action.args.file, action.args.audio_file, or ask with transcript text in the message.",
      };
    }

    if (operation === "transcribe_audio") {
      const result = [
        "Resultat:",
        `Source: ${input.source || "unknown"}`,
        "Transcript:",
        text,
      ].join("\n");
      return {
        ok: true,
        operation,
        source: input.source,
        transcript_text: text,
        transcript_meta: input.transcript || null,
        result,
      };
    }

    const analysis = analyzeMeetingText(text, { maxItems, includeCompleted });

    if (operation === "extract_action_items") {
      const result = [
        "Resultat:",
        `Source: ${input.source || "unknown"}`,
        `Action items found: ${analysis.actions.length}`,
        "",
        formatActions(analysis.actions),
      ].join("\n");
      return {
        ok: true,
        operation,
        source: input.source,
        transcript_meta: input.transcript || null,
        action_items: analysis.actions,
        count: analysis.actions.length,
        result,
      };
    }

    if (operation === "create_followup") {
      const followup = createFollowupMessage({
        audience: String(args.audience || "team").trim() || "team",
        summary: analysis.summary,
        actions: analysis.actions,
        decisions: analysis.decisions,
        blockers: analysis.blockers,
      });
      const result = ["Resultat:", followup].join("\n");
      return {
        ok: true,
        operation,
        source: input.source,
        transcript_meta: input.transcript || null,
        summary: analysis.summary,
        action_items: analysis.actions,
        decisions: analysis.decisions,
        blockers: analysis.blockers,
        followup_text: followup,
        result,
      };
    }

    if (operation === "summarize_meeting") {
      const result = [
        "Resultat:",
        `Source: ${input.source || "unknown"}`,
        `Summary: ${analysis.summary}`,
        "",
        formatList("Decisions:", analysis.decisions),
        "",
        formatList("Blockers/Risks:", analysis.blockers),
        "",
        "Action items:",
        formatActions(analysis.actions),
      ].join("\n");
      return {
        ok: true,
        operation,
        source: input.source,
        transcript_meta: input.transcript || null,
        summary: analysis.summary,
        action_items: analysis.actions,
        decisions: analysis.decisions,
        blockers: analysis.blockers,
        result,
      };
    }

    return {
      ok: false,
      operation,
      error:
        "Unsupported operation. Use transcribe_audio, summarize_meeting, extract_action_items, or create_followup.",
    };
  } catch (err) {
    return {
      ok: false,
      operation,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
