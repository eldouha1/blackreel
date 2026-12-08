# .bbx file format (v0.1)

A `.bbx` file is UTF-8 JSONL: one JSON object per line, in order.

## Common fields

| field | type | meaning |
|-------|------|---------|
| `v` | number | format version, currently `1` |
| `seq` | number | 0-based event counter |
| `t` | string | ISO 8601 timestamp |
| `type` | string | event type (below) |

## Event types

- `session_start`: `agent` (string), optional `meta` (object)
- `prompt`: `text`
- `response`: `text`, optional `costUsd`, `tokensIn`, `tokensOut`, `model`
- `tool_call`: `name`, `args`
- `tool_result`: `name`, `result`
- `error`: `message`, optional `stack`
- `session_end`

Unknown event types and fields must be ignored by readers, so the format can grow.
