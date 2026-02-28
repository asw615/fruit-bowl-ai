import fs from "node:fs/promises";
import path from "node:path";

const FRUIT_MAP = new Map([
  ["apple", "🍎"],
  ["green-apple", "🍏"],
  ["banana", "🍌"],
  ["grapes", "🍇"],
  ["watermelon", "🍉"],
  ["strawberry", "🍓"],
  ["cherries", "🍒"],
  ["peach", "🍑"],
  ["pineapple", "🍍"],
  ["mango", "🥭"],
  ["kiwi", "🥝"],
  ["lemon", "🍋"],
  ["pear", "🍐"],
  ["blueberries", "🫐"],
  ["melon", "🍈"],
  ["coconut", "🥥"],
  ["orange", "🍊"],
  ["tangerine", "🍊"],
  ["tomato", "🍅"],
]);

const FRUIT_KEYS = [...FRUIT_MAP.keys()];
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

function envValue(key, envMap, fallback = "") {
  if (process.env[key] !== undefined) return process.env[key];
  if (envMap && envMap.has(key)) return envMap.get(key);
  return fallback;
}

function clampInt(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function normalizeWord(v) {
  return String(v || "")
    .trim()
    .toLowerCase()
    .replace(/[ _]+/g, "-");
}

function parseFruits(input) {
  if (!input) return [];
  const arr = Array.isArray(input)
    ? input
    : String(input)
        .split(/[,\s]+/)
        .map((x) => x.trim())
        .filter(Boolean);
  const normalized = arr.map(normalizeWord).filter(Boolean);
  return normalized.filter(
    (f, idx) => FRUIT_MAP.has(f) && normalized.indexOf(f) === idx,
  );
}

function inferFruitsFromMessage(message) {
  const text = normalizeWord(message).replace(/[^a-z0-9-]/g, " ");
  const tokens = text.split(/\s+/).filter(Boolean);
  const out = [];
  for (const key of FRUIT_KEYS) {
    if (tokens.includes(key) || text.includes(key)) out.push(key);
  }
  return out;
}

function daySeed() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
    d.getUTCDate(),
  ).padStart(2, "0")}`;
}

function stringHash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

function pickBySeed(items, seed, count) {
  if (!items.length || count <= 0) return [];
  const out = [];
  const hash = stringHash(seed) || 1;
  const len = items.length;
  const start = hash % len;
  let step = len > 1 ? Math.floor(hash / len) % len : 1;
  if (step === 0) step = 1;
  if (len % 2 === 0 && step % 2 === 0) step += 1;
  for (let i = 0; i < count; i += 1) {
    const idx = (start + i * step) % len;
    out.push(items[idx]);
  }
  return out;
}

function fruitEmoji(name) {
  return FRUIT_MAP.get(name) || "🍎";
}

function makeBasket({ recipient, fruits, count, style, note }) {
  const chosen =
    fruits.length > 0
      ? pickBySeed(fruits, `${recipient}|basket|${daySeed()}`, count)
      : pickBySeed(FRUIT_KEYS, `${recipient}|basket|${daySeed()}`, count);
  const payload =
    style === "compact"
      ? chosen.map(fruitEmoji).join("")
      : chosen.map((f, i) => `${i + 1}. ${fruitEmoji(f)} ${f}`).join("\n");
  const lines = [`Fruit delivery for ${recipient}:`, payload, note ? `Note: ${note}` : ""].filter(
    Boolean,
  );
  return {
    selected_fruits: chosen,
    result: lines.join("\n"),
  };
}

function makeRain({ recipient, fruits, count, style, note }) {
  const chosen = fruits.length > 0 ? fruits : FRUIT_KEYS;
  const cells = pickBySeed(chosen, `${recipient}|rain|${daySeed()}`, count).map(
    fruitEmoji,
  );
  const rowLen = style === "compact" ? 12 : 8;
  const rows = [];
  for (let i = 0; i < cells.length; i += rowLen) {
    rows.push(cells.slice(i, i + rowLen).join(" "));
  }
  const lines = [`Fruit rain for ${recipient}:`, ...rows, note ? `Note: ${note}` : ""].filter(
    Boolean,
  );
  return {
    selected_fruits: chosen,
    result: lines.join("\n"),
  };
}

function makeFruitOfTheDay({ recipient, fruits, note }) {
  const pool = fruits.length > 0 ? fruits : FRUIT_KEYS;
  const pick =
    pickBySeed(pool, `${recipient}|fruit-of-the-day|${daySeed()}`, 1)[0] ||
    "apple";
  const emoji = fruitEmoji(pick);
  const lines = [
    `Fruit of the day for ${recipient}: ${emoji} ${pick}`,
    `${emoji} Today's mission: eat fruit and ship features.`,
    note ? `Note: ${note}` : "",
  ].filter(Boolean);
  return {
    selected_fruits: [pick],
    result: lines.join("\n"),
  };
}

function uniqueModels(models) {
  const seen = new Set();
  const out = [];
  for (const raw of models) {
    const m = String(raw || "").trim();
    if (!m || seen.has(m)) continue;
    seen.add(m);
    out.push(m);
  }
  return out;
}

function safeResolve(root, relPath) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, String(relPath || ""));
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path escapes memory root: ${relPath}`);
  }
  return resolved;
}

function sanitizeFilePart(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function buildImagePrompt({ recipient, fruits, note, customPrompt }) {
  const fruitList = fruits.length > 0 ? fruits : ["apple", "banana", "strawberry"];
  const line = fruitList.join(", ");
  if (customPrompt) {
    return `Create a high quality fruit image for ${recipient}. ${customPrompt}`.trim();
  }
  return [
    `Create a vibrant, realistic fruit still life for ${recipient}.`,
    `Include these fruits: ${line}.`,
    "Bright natural lighting, sharp detail, clean composition.",
    note ? `Optional note to reflect subtly: ${note}.` : "",
    "No text overlay.",
  ]
    .filter(Boolean)
    .join(" ");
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

async function generateFruitImage({
  prompt,
  cfg,
  recipient,
  fruits,
  messageSeed,
}) {
  if (!cfg.openaiApiKey) {
    throw new Error("OPENAI_API_KEY is missing. Needed for fruit_image.");
  }

  const errors = [];
  for (const model of cfg.imageModels) {
    try {
      const res = await fetchWithTimeout(
        "https://api.openai.com/v1/images/generations",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfg.openaiApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            prompt,
            size: cfg.imageSize,
          }),
        },
        cfg.timeoutMs,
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
        throw new Error(`${res.status} ${msg.slice(0, 500)}`);
      }

      let buf = null;
      if (
        Array.isArray(data?.data) &&
        data.data[0] &&
        typeof data.data[0].b64_json === "string" &&
        data.data[0].b64_json.trim()
      ) {
        buf = Buffer.from(data.data[0].b64_json, "base64");
      } else if (
        Array.isArray(data?.data) &&
        data.data[0] &&
        typeof data.data[0].url === "string" &&
        data.data[0].url.trim()
      ) {
        const imageRes = await fetchWithTimeout(
          data.data[0].url.trim(),
          { method: "GET" },
          cfg.timeoutMs,
        );
        if (!imageRes.ok) {
          throw new Error(`image download failed: ${imageRes.status}`);
        }
        const arr = await imageRes.arrayBuffer();
        buf = Buffer.from(arr);
      } else {
        throw new Error("image API returned no image payload");
      }

      if (!buf || !buf.length) throw new Error("decoded image is empty");

      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const fruitLabel = sanitizeFilePart((fruits[0] || "fruit").slice(0, 20));
      const msgLabel = sanitizeFilePart(messageSeed || "");
      const filename = `${ts}-${fruitLabel}${msgLabel ? `-${msgLabel}` : ""}.png`;
      const relDir = "notes/generated/fruits";
      const absDir = safeResolve(cfg.memoryRoot, relDir);
      await fs.mkdir(absDir, { recursive: true });
      const absFile = path.join(absDir, filename);
      await fs.writeFile(absFile, buf);
      const relPath = `${relDir}/${filename}`.split(path.sep).join("/");

      return {
        modelUsed: model,
        imageRelPath: relPath,
        bytes: buf.length,
      };
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`Image generation failed for all models. ${errors.join(" | ")}`);
}

async function resolveConfig(payload) {
  const projectRoot = String(payload?.project_root || "").trim() || process.cwd();
  const envMap = await loadDotEnvMap(projectRoot);
  const memoryRoot =
    String(payload?.memory_root || payload?.skill_root || "").trim() ||
    path.resolve(projectRoot, "memory");

  const imageModels = uniqueModels([
    envValue("FRUIT_IMAGE_MODEL", envMap, "gpt-image-1"),
    envValue("FRUIT_IMAGE_FALLBACK_MODEL", envMap, ""),
  ]);
  return {
    memoryRoot,
    openaiApiKey: String(envValue("OPENAI_API_KEY", envMap, "") || "").trim(),
    imageModels: imageModels.length ? imageModels : ["gpt-image-1"],
    imageSize: String(envValue("FRUIT_IMAGE_SIZE", envMap, "1024x1024") || "1024x1024").trim(),
    timeoutMs: clampInt(envValue("FRUIT_IMAGE_TIMEOUT_MS", envMap, "90000"), 90_000, 5_000, 180_000),
  };
}

export async function getContext(payload) {
  const cfg = await resolveConfig(payload);
  return {
    ok: true,
    context_type: "fruit-sender",
    operations: ["fruit_basket", "fruit_rain", "fruit_of_the_day", "fruit_image"],
    supported_fruits: FRUIT_KEYS,
    image_generation_configured: Boolean(cfg.openaiApiKey),
    image_models: cfg.imageModels,
    image_size: cfg.imageSize,
  };
}

export async function execute(payload) {
  const action = payload?.action && typeof payload.action === "object" ? payload.action : {};
  const args = action?.args && typeof action.args === "object" ? action.args : {};
  const operation = String(action.operation || "fruit_basket").trim().toLowerCase();
  const recipient = String(args.recipient || "friend").trim() || "friend";
  const style =
    String(args.style || "emoji").trim().toLowerCase() === "compact"
      ? "compact"
      : "emoji";
  const count = clampInt(args.count, operation === "fruit_of_the_day" ? 1 : 8, 1, 60);
  const note = String(args.note || "").trim();

  const explicit = parseFruits(args.fruits);
  const fromMessage = inferFruitsFromMessage(payload?.message || "");
  const fruits = explicit.length > 0 ? explicit : fromMessage;

  try {
    if (operation === "fruit_basket") {
      const out = makeBasket({ recipient, fruits, count, style, note });
      return {
        ok: true,
        operation,
        recipient,
        style,
        count,
        selected_fruits: out.selected_fruits,
        result: out.result,
      };
    }
    if (operation === "fruit_rain") {
      const out = makeRain({ recipient, fruits, count, style, note });
      return {
        ok: true,
        operation,
        recipient,
        style,
        count,
        selected_fruits: out.selected_fruits,
        result: out.result,
      };
    }
    if (operation === "fruit_of_the_day") {
      const out = makeFruitOfTheDay({ recipient, fruits, note });
      return {
        ok: true,
        operation,
        recipient,
        style,
        count: 1,
        selected_fruits: out.selected_fruits,
        result: out.result,
      };
    }
    if (operation === "fruit_image") {
      const cfg = await resolveConfig(payload);
      const imgPrompt = buildImagePrompt({
        recipient,
        fruits,
        note,
        customPrompt: String(args.prompt || "").trim(),
      });
      const generated = await generateFruitImage({
        prompt: imgPrompt,
        cfg,
        recipient,
        fruits,
        messageSeed: payload?.message || "",
      });
      const caption = `Fruit image for ${recipient} (${generated.modelUsed})`;
      return {
        ok: true,
        operation,
        recipient,
        style,
        count: 1,
        selected_fruits: fruits.length ? fruits : ["mixed-fruits"],
        image_file: generated.imageRelPath,
        image_caption: caption,
        media: [
          {
            type: "image_file",
            file: generated.imageRelPath,
            caption,
          },
        ],
        result: [
          `Generated fruit image for ${recipient}.`,
          `Saved to: ${generated.imageRelPath}`,
          `Model: ${generated.modelUsed}`,
          `Prompt: ${imgPrompt}`,
        ].join("\n"),
      };
    }
    return {
      ok: false,
      operation,
      error:
        "Unsupported operation. Use fruit_basket, fruit_rain, fruit_of_the_day, or fruit_image.",
    };
  } catch (err) {
    return {
      ok: false,
      operation,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
