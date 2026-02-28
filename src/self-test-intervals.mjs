import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execute, getContext } from "../agent/skills/intervals-icu/executor.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

function parseDotEnv(content) {
  const map = new Map();
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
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

async function loadEnvFile() {
  try {
    const raw = await fs.readFile(path.join(projectRoot, ".env"), "utf8");
    return parseDotEnv(raw);
  } catch {
    return new Map();
  }
}

function envValue(key, envMap, fallback = "") {
  if (process.env[key] !== undefined) return process.env[key];
  if (envMap.has(key)) return envMap.get(key);
  return fallback;
}

function printResult(name, payload) {
  const preview = {
    ok: payload?.ok,
    operation: payload?.operation,
    error: payload?.error || null,
    count: payload?.count ?? payload?.totals?.activities ?? null,
    duplicates_removed: payload?.duplicates_removed ?? null,
    athlete_id_used: payload?.athlete_id_used ?? null,
  };
  console.log(`\n[${name}]`);
  console.log(JSON.stringify(preview, null, 2));
  if (typeof payload?.result === "string") {
    console.log("\nresult preview:");
    console.log(payload.result.split("\n").slice(0, 8).join("\n"));
  }
}

async function main() {
  const env = await loadEnvFile();
  const skipNetwork =
    envValue("INTERVALS_SMOKE_SKIP_NETWORK", env, "false")
      .trim()
      .toLowerCase() === "true";

  const context = await getContext({ project_root: projectRoot });
  console.log("[context]");
  console.log(JSON.stringify(context, null, 2));
  if (!context.configured) {
    throw new Error("INTERVALS_API_KEY not configured.");
  }

  if (skipNetwork) {
    console.log("\nNetwork calls skipped (INTERVALS_SMOKE_SKIP_NETWORK=true).");
    return;
  }

  const listResult = await execute({
    project_root: projectRoot,
    action: { operation: "list_activities", args: { window_days: 7, limit: 5 } },
  });
  printResult("list_activities", listResult);
  if (!listResult?.ok) throw new Error(listResult?.error || "list_activities failed");

  const summaryResult = await execute({
    project_root: projectRoot,
    action: { operation: "summarize_window", args: { window_days: 7 } },
  });
  printResult("summarize_window", summaryResult);
  if (!summaryResult?.ok) throw new Error(summaryResult?.error || "summarize_window failed");

  const rawResult = await execute({
    project_root: projectRoot,
    action: {
      operation: "raw_request",
      args: {
        path: "/athlete/0/activities",
        query: {
          oldest: "2020-01-01",
          newest: "2030-01-01",
          limit: 1,
        },
      },
    },
  });
  printResult("raw_request", rawResult);
  if (!rawResult?.ok) throw new Error(rawResult?.error || "raw_request failed");

  console.log("\nIntervals smoke test passed.");
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  console.error(msg);
  process.exit(1);
});
