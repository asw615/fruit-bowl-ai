# Skill: Intervals.icu Connector

## Goal
Fetch and summarize your training data from the Intervals.icu API.

Runtime executor: `agent/skills/intervals-icu/executor.mjs`.

## Operations
- `list_activities`
  - Return a compact list of activities in a date window.
- `summarize_window`
  - Return totals and per-sport breakdown for a date window.
- `raw_request`
  - Call a specific Intervals.icu API path for advanced use cases.

## Action contract
- `action.operation`: `list_activities` | `summarize_window` | `raw_request`
- Shared args:
  - `action.args.oldest` (optional, `YYYY-MM-DD`)
  - `action.args.newest` (optional, `YYYY-MM-DD`)
  - `action.args.window_days` (optional integer, default `30`)
  - `action.args.sport` (optional text filter)
  - `action.args.dedupe` (optional boolean, default `true`)
- `list_activities` args:
  - `action.args.limit` (optional integer, default `15`, max `100`)
- `raw_request` args:
  - `action.args.path` (required, example: `/athlete/0/wellness`)
  - `action.args.query` (optional object of query params)

## Rules
- Use read-only API calls.
- Require `INTERVALS_API_KEY` in environment.
- Optional `INTERVALS_TIMEOUT_MS` controls API timeout.
- Keep request path under `/athlete/...` for `raw_request`.
- Never expose API credentials in replies.

## Output style
- First line: short human summary.
- Then concise key/value lines or a compact activity table.
