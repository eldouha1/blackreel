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
- `prompt`: `text`, optional `role` (`"system"` for a system prompt; absent means a user message)
- `response`: `text`, optional `costUsd`, `tokensIn`, `tokensOut`, `model`
- `tool_call`: `name`, `args`, optional `id` (links a call to its later `tool_result` in proxy recordings)
- `tool_result`: `name`, `result`, optional `durationMs`
- `tools`: `defs` (array of the tool definitions sent to the model, as the API received them; the proxy writes one when they first appear or change)
- `error`: `message`, optional `stack`
- `session_end`

Unknown event types and fields must be ignored by readers, so the format can grow.

## Validation

A JSON Schema for one event is in [schema/bbx-event.schema.json](../schema/bbx-event.schema.json). Check a whole file (valid JSON on every line, `seq` counting up from 0, required fields present) with:

```bash
blackreel validate session.bbx
```

The command exits with code 2 and prints the line numbers of any problems.
