# blackbox-ai

Flight recorder for AI agents. Record every prompt, tool call, cost and error into one portable file, then replay the whole session anywhere.

> Status: early MVP (v0.1). The file format and the recorder API may change.

## Why

When an AI agent goes wrong, you usually have scattered logs and a guess. blackbox-ai writes one `.bbx` file per session (plain JSONL). Send the file to anyone, and they can replay what the agent saw, said and did, step by step.

Unlike hosted tracing platforms, the recording is a single file you own. No account, no server.

## Try it in 5 minutes

No account and no API key needed. You need Node 20 or newer.

```bash
npm install -g @eldouha1/blackbox-ai     # gives you the `blackbox` command

git clone https://github.com/eldouha1/blackbox-ai.git   # for the example file
cd blackbox-ai

blackbox replay examples/session.bbx      # watch an example agent session step by step
blackbox summary examples/session.bbx     # events, total cost, errors
blackbox replay examples/session.bbx --only tool_call,error
blackbox diff examples/session.bbx examples/session-b.bbx   # compare two runs
```

To build from source instead: `npm install && npm run build && npm link`.

`examples/session.bbx` is a made-up support agent that looks up an order, hits a rate limit on the refund call, retries and succeeds. Open it in any editor: it is just one JSON object per line.

Then record your own agent, either with the [recorder API](#use) or with [proxy mode](#proxy-mode-no-code-changes), which needs no code changes.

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
blackbox proxy --target https://api.openai.com --out session.bbx   # record with no code changes
blackbox redact session.bbx safe.bbx   # strip API keys and tokens before sharing
```

## Proxy mode (no code changes)

```bash
blackbox proxy --target https://api.openai.com --port 8787 --out session.bbx
```

Point your app's base URL at `http://127.0.0.1:8787` (for Anthropic use `--target https://api.anthropic.com`). Requests are forwarded as they are, streaming works, and the prompt, tool calls, token counts and errors are written to the file. Your API key is forwarded but never recorded. Supports OpenAI chat completions and Anthropic messages.

**Cost.** The proxy fills in `costUsd` per response from a small built-in price table (USD per 1M tokens, copied from OpenAI and Anthropic pricing pages in December 2026). Prices change and the table only covers a few models, so it can go stale. Unknown models get no cost. Override or extend it with your own file:

```bash
echo '{"my-model": {"input": 3, "output": 15}}' > prices.json
blackbox proxy --target https://api.openai.com --prices prices.json
```

Costs are list prices for input and output tokens only. Cached-token discounts and batch pricing are not applied.

## Compare two runs

```bash
blackbox diff before.bbx after.bbx
```

Shows a side-by-side table (events, tool calls, errors, tokens, cost, duration) and then the steps that differ, with unchanged steps collapsed. `-` is only in the first file and `+` only in the second. Steps match on type and content; timestamps and durations are ignored. Exit code is 0 when the steps are the same and 1 when they differ, so you can use it in scripts. Try it on the two example files in `examples/`.

## How it compares

Those tools are bigger platforms for teams. This one is a small local file format and CLI. Pick the one that fits.

| | blackbox-ai | LangSmith | Langfuse | Helicone | Phoenix |
|---|---|---|---|---|---|
| Needs a server or account | No, a local `.bbx` file | Hosted account; self-hosting is an Enterprise add-on | Cloud, or self-host | Cloud, or self-host | Self-host, or Arize cloud |
| License | MIT | Closed | MIT (except `ee` folders) | Apache 2.0 | Elastic License 2.0 |
| Dashboards, evals, team features | No | Yes | Yes | Yes | Yes |
| Maturity | Early, v0.1 | Established | Established | Established | Established |

If you need a team dashboard, evals or long-term storage, use one of them. If you want to record one agent run, read it in a terminal and send the file to a teammate, this is for that. Details were checked against each project's own site and may change.

## Name

This project has no affiliation with Blackbox AI (blackbox.ai), the coding assistant company. It is an independent open-source tool.

## Sharing safely

`blackbox redact in.bbx out.bbx` replaces common secrets (OpenAI, Anthropic, GitHub, AWS, Google, Slack keys, JWTs, Bearer tokens, private keys) with `[REDACTED:<type>]`. Add `--emails` to hide email addresses and `--rules rules.json` for your own patterns (`[{ "name": "customer", "pattern": "cust_[0-9]+" }]`). Redaction is pattern-based, so read the output before you share it.

## File format

See [docs/FORMAT.md](docs/FORMAT.md). One JSON object per line. Every event has `v`, `t` (ISO time), `seq` and `type`.

## Roadmap

- [x] JSONL file format v0.1
- [x] TypeScript recorder, `replay`, `summary` and `validate` commands
- [x] JSON Schema and `wrap()` helper for tool calls
- [x] Replay colors, filters and `--follow`
- [x] Tests and CI
- [x] Proxy mode: record OpenAI/Anthropic-compatible API calls with no code changes
- [x] `blackbox diff` to compare two sessions
- [ ] Web viewer (timeline, search)
- [ ] Python SDK
- [x] Redaction of secrets before sharing a file (`blackbox redact`)

## Contributing

Issues and PRs are welcome. Good first tasks are in the roadmap above.

## License

MIT
