# Skill: Meeting to Actions

## Goal
Turn meeting notes or transcripts into a practical output: summary, action items, owners, and due hints.

Runtime executor: `agent/skills/meeting-to-actions/executor.mjs`.

## Operations
- `transcribe_audio`
  - Transcribe a meeting recording to plain text using OpenAI transcription models.
- `summarize_meeting`
  - Produce compact summary + decisions + blockers + action list.
- `extract_action_items`
  - Extract actionable tasks with owner and due hint where possible.
- `create_followup`
  - Draft a ready-to-send follow-up message with decisions and next steps.

## Action contract
- `action.operation`: `transcribe_audio` | `summarize_meeting` | `extract_action_items` | `create_followup`
- Shared args:
  - `action.args.text` (optional transcript text)
  - `action.args.file` (optional relative path under memory root)
  - `action.args.audio_file` (optional relative path under memory root to `.mp3/.m4a/.wav/...`)
  - `action.args.max_items` (optional integer, default `12`, max `50`)
  - `action.args.include_completed` (optional boolean, default `false`)
- `create_followup` args:
  - `action.args.audience` (optional, default `"team"`)

## Rules
- Prefer explicit action lines (`TODO`, bullets, owner markers, “will/skal” statements).
- If no explicit owner is found, infer from speaker prefix (`Name: ...`) when possible.
- Keep file access inside `MEMORY_ROOT`.
- `transcribe_audio` requires `OPENAI_API_KEY` and uses OpenAI transcription models.
- Never run shell commands.

## Output style
- Start with `Resultat:`.
- Use short sections and numbered action items.
