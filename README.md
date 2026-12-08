# blackbox-ai

Flight recorder for AI agents. Record every prompt, tool call, cost and error into one portable file, then replay the whole session anywhere.

> Status: early MVP (v0.1). The file format and the recorder API may change.

## Why

When an AI agent goes wrong, you usually have scattered logs and a guess. blackbox-ai writes one `.bbx` file per session (plain JSONL). Send the file to anyone, and they can replay what the agent saw, said and did, step by step.

Unlike hosted tracing platforms, the recording is a single file you own. No account, no server.

## Install

```bash
npm install -g blackbox-ai
```

(Not published yet. For now: clone the repo, `npm install`, `npm run build`.)

## Use

Record events from your agent:

```ts
import { Recorder } from "blackbox-ai";

const rec = new Recorder("session.bbx", { agent: "my-agent" });
rec.prompt("Summarize today's emails");
// Record a tool call, its result (or error) and how long it took in one step:
const emails = await rec.wrap("gmail.search", { query: "newer_than:1d" }, () => searchMail());
rec.response("You have 12 new emails...", { costUsd: 0.004, tokensIn: 812, tokensOut: 140 });
rec.close();
```

Replay it in the terminal:

```bash
blackbox replay session.bbx
blackbox replay session.bbx --only tool_call,error   # filter event types
blackbox replay session.bbx --follow                  # watch a live session
blackbox summary session.bbx   # event counts, total cost, errors
blackbox validate session.bbx  # check the file against the format
```

## File format

See [docs/FORMAT.md](docs/FORMAT.md). One JSON object per line. Every event has `v`, `t` (ISO time), `seq` and `type`.

## Roadmap

- [x] JSONL file format v0.1
- [x] TypeScript recorder, `replay`, `summary` and `validate` commands
- [x] JSON Schema and `wrap()` helper for tool calls
- [x] Replay colors, filters and `--follow`
- [x] Tests and CI
- [ ] Proxy mode: record OpenAI/Anthropic-compatible API calls with no code changes
- [ ] Web viewer (timeline, diff, search)
- [ ] Python SDK
- [ ] Redaction rules for secrets before sharing a file

## Contributing

Issues and PRs are welcome. Good first tasks are in the roadmap above.

## License

MIT
