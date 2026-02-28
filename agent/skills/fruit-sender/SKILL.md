# Skill: Fruit Sender

## Goal
Generate playful fruit messages for chat, including baskets, fruit rain, and fruit-of-the-day replies.

Runtime executor: `agent/skills/fruit-sender/executor.mjs`.

## Operations
- `fruit_basket`
  - Build a fruit basket message with selected or inferred fruits.
- `fruit_rain`
  - Generate a multi-line fruit rain pattern for Telegram chat.
- `fruit_of_the_day`
  - Pick one fruit and send a short themed message.
- `fruit_image`
  - Generate a fruit image using OpenAI image generation and send it in Telegram.

## Action contract
- `action.operation`: `fruit_basket` | `fruit_rain` | `fruit_of_the_day` | `fruit_image`
- Shared args:
  - `action.args.recipient` (optional name, default `"friend"`)
  - `action.args.count` (optional integer, default `8`, max `60`)
  - `action.args.fruits` (optional string or array, e.g. `["apple","banana"]`)
  - `action.args.style` (optional: `emoji` | `compact`, default `emoji`)
  - `action.args.note` (optional short custom note)
- `fruit_image` args:
  - `action.args.prompt` (optional custom prompt)
  - `action.args.size` (optional, default from env)

## Rules
- Keep output short enough for Telegram.
- `fruit_image` requires `OPENAI_API_KEY`.
- Keep it friendly and concise.

## Output style
- Start with a short line addressed to recipient.
- Follow with fruit payload lines.
