# blackreel

For developers building AI agents who want to know why an agent failed, without a server.

[![npm](https://img.shields.io/npm/v/blackreel)](https://www.npmjs.com/package/blackreel) [![CI](https://github.com/eldouha1/blackreel/actions/workflows/ci.yml/badge.svg)](https://github.com/eldouha1/blackreel/actions/workflows/ci.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Flight recorder for AI agents. Record every prompt, tool call, cost and error into one portable file, then replay the whole session anywhere.

![blackreel example session: replay, diagnose, assert and shrink](docs/demo.svg)

<details><summary>Same output as text</summary>

```text
$ blackreel replay session.bbx
session_start
USER      Customer says order #4821 arrived broken. Please refund them.
AGENT     I'll look up the order first.  [$0.0009]
TOOL ->  orders.lookup {"orderId":"4821"}
TOOL <-  orders.lookup {"orderId":"4821","total":59.9,"status":"delivered","paid":true}  (182 ms)
TOOL ->  payments.refund {"orderId":"4821","amount":59.9}
ERROR     payments.refund: 429 rate limited, retry after 2s
TOOL ->  payments.refund {"orderId":"4821","amount":59.9}
TOOL <-  payments.refund {"refundId":"rf_9910","status":"pending"}  (931 ms)
AGENT     Done. I refunded $59.90 for order #4821 (refund rf_9910). It takes 3 to 5 days to show up on the card.  [$0.0019]
session_end
$ blackreel diagnose session.bbx
@6  The provider rate-limited a request and the agent kept going with a retry.
$ blackreel assert session.bbx rules.json
  FAIL  no_error  (1 error(s))
  PASS  max_cost_usd 0.05  ($0.0028)
  FAIL  max_calls payments.refund 1  (2 call(s))
  PASS  never_call orders.delete  (0 call(s))
  PASS  response_matches /refund/  (2 response(s))

2 rule(s) failed
$ blackreel shrink session.bbx --finding rate_limit
Shrunk 11 events to 3. Wrote session.small.bbx.
```

</details>

_This is an example session made up for this README (a support bot refunding an order), not a recording of a real agent. The output is what blackreel really prints for that file (examples/session.bbx)._

### A real run

`examples/real-session.bbx` is a real recording, not made up. It was made with `blackreel proxy` in front of the free, keyless text.pollinations.ai endpoint (model name as reported by the endpoint: `gpt-6-luna-classic`, which I could not verify further), with a small support-bot prompt. The proxy captured two replies, then the third request hit the endpoint's free limit (1 reply per 45 seconds per IP) and failed with a real 402 error. One edit was made to the file: the local stack trace on the error line was removed. Nothing else was changed.

```bash
blackreel replay examples/real-session.bbx
blackreel diagnose examples/real-session.bbx
```

```text
16:06:25 session_start
16:06:28 SYSTEM    You are a support bot for an online shop. Answer in one short sentence.
16:06:28 USER      My order #4821 arrived broken. What should I do?
16:06:29 AGENT     I’m sorry your order #4821 arrived broken—please send us a photo of the damage and packaging so we can arrange a replacement or refund.
16:07:17 USER      How long does a refund take?
16:07:23 AGENT     Once approved, refunds usually take 5–10 business days to appear, depending on your payment provider.
16:07:23 USER      Thanks. Can you also check order #4822?
16:07:23 ERROR     upstream 402: Free limit reached: 1 reply every 45 seconds per IP. ...
```

This is one short run against one free endpoint. It shows the proxy recording a real model, not that it works with every provider. Cost shows as $0 because that endpoint is not in the price table.

> Status: early MVP (v0.7). The file format and the recorder API may change.

## Why

When an AI agent goes wrong, you usually have scattered logs and a guess. blackreel writes one `.bbx` file per session (plain JSONL). Send the file to anyone, and they can replay what the agent saw, said and did, step by step.

Unlike hosted tracing platforms, the recording is a single file you own. No account, no server.

## Try it in 5 minutes

No account and no API key needed. You need Node 20 or newer.

```bash
npm install -g blackreel     # gives you the `blackreel` command

git clone https://github.com/eldouha1/blackreel.git   # for the example file
cd blackreel

blackreel replay examples/session.bbx      # watch an example agent session step by step
blackreel summary examples/session.bbx     # events, total cost, errors
blackreel replay examples/session.bbx --only tool_call,error
blackreel diff examples/session.bbx examples/session-b.bbx   # compare two runs
```

To build from source instead: `npm install && npm run build && npm link`.

`examples/session.bbx` is a made-up support agent that looks up an order, hits a rate limit on the refund call, retries and succeeds. Open it in any editor: it is just one JSON object per line.

Then record your own agent, either with the [recorder API](#use) or with [proxy mode](#proxy-mode-no-code-changes), which needs no code changes.

## Use

Record events from your agent:

```ts
import { Recorder } from "blackreel";

const rec = new Recorder("session.bbx", { agent: "my-agent" });
rec.prompt("Summarize today's emails");
// Record a tool call, its result (or error) and how long it took in one step:
const emails = await rec.wrap("gmail.search", { query: "newer_than:1d" }, () => searchMail());
rec.response("You have 12 new emails...", { costUsd: 0.004, tokensIn: 812, tokensOut: 140 });
rec.close();
```

Replay it in the terminal:

```bash
blackreel replay session.bbx
blackreel replay session.bbx --only tool_call,error   # filter event types
blackreel replay session.bbx --follow                  # watch a live session
blackreel summary session.bbx   # event counts, total cost, errors
blackreel validate session.bbx  # check the file against the format
blackreel proxy --target https://api.openai.com --out session.bbx   # record with no code changes
blackreel redact session.bbx safe.bbx   # strip API keys and tokens before sharing
```

## Proxy mode (no code changes)

```bash
blackreel proxy --target https://api.openai.com --port 8787 --out session.bbx
```

Point your app's base URL at `http://127.0.0.1:8787` (for Anthropic use `--target https://api.anthropic.com`). Requests are forwarded as they are and streaming works. The file gets the system prompt (once), the user messages, the tool results you send back, the model's tool calls and reply, token counts and errors. Your API key is forwarded but never recorded. Streams are parsed as they pass through, so memory stays flat however long the response is.

Works with anything that speaks the OpenAI chat completions or Anthropic messages format, including Gemini's OpenAI-compatible endpoint (`--target https://generativelanguage.googleapis.com/v1beta/openai`), OpenRouter (`--target https://openrouter.ai/api`) and local servers such as Ollama (`--target http://localhost:11434`). The proxy is tested against fake servers that mimic the OpenAI and Anthropic formats, and once by hand against one live endpoint (the free, keyless text.pollinations.ai, a small open model): one plain call and one streamed call were recorded correctly. That was a single endpoint and a small model, and tool calls were not tested live, so treat OpenAI and Anthropic as untested against the real services. Gemini, OpenRouter and Ollama use the same format but have not been tried against the live services yet.

**Cost.** The proxy fills in `costUsd` per response from a small built-in price table (USD per 1M tokens, copied from OpenAI, Anthropic and Google pricing pages in December 2026). Prices change and the table only covers a few models, so it can go stale. Unknown models get no cost. OpenRouter reports its own cost in each response and that is used as is. A target on your own machine (Ollama and similar) is recorded as free. Override or extend it with your own file:

```bash
echo '{"my-model": {"input": 3, "output": 15}}' > prices.json
blackreel proxy --target https://api.openai.com --prices prices.json
```

Costs are list prices for input and output tokens only. Cached-token discounts, batch pricing and Gemini's higher rate for prompts over 200k tokens are not applied.

**Budget.** `--budget 5` stops the proxy from forwarding requests once $5 has been spent in this session. It prints a warning at 80% and when the limit is reached, and after that answers every request with HTTP 429 (`budget_exceeded`) and records an error event. It adds up the `costUsd` of each response, so models with no known price are not counted (it warns once when that happens: add a price with `--prices`). The cost of a request is only known after it finishes, so a request that starts just under the limit can push you over it, and requests running at the same time can overshoot too. Treat it as a safety net, not a hard cap on your provider bill.

## Compare two runs

```bash
blackreel diff before.bbx after.bbx
```

Shows a side-by-side table (events, tool calls, errors, tokens, cost, duration) and then the steps that differ, with unchanged steps collapsed. `-` is only in the first file and `+` only in the second. Steps match on type and content; timestamps and durations are ignored. Exit code is 0 when the steps are the same and 1 when they differ, so you can use it in scripts. Try it on the two example files in `examples/`.

## Test a change against a recording

```bash
export OPENAI_API_KEY=sk-...
blackreel test session.bbx --target https://api.openai.com --model gpt-4o-mini
blackreel test session.bbx --target https://api.openai.com --system-file new-prompt.txt --out new.bbx
blackreel diff session.bbx new.bbx
```

Re-sends each model reply in a recording (with the recorded history before it) to an OpenAI-compatible API and compares the new answer with the recorded one. Use it after you change a system prompt (`--system-file`, or `--replace "old=>new"` for a quick edit), or a model, to see what changed. It exits with code 1 if any reply changed or a request failed, so it can run in CI. `--similar 0.8` accepts answers that share at least 80% of their words instead of requiring an exact match. `--out` writes the new run to a file for `blackreel diff`. The key is read from `$OPENAI_API_KEY` (change the name with `--api-key-env`) and is never written anywhere.

Limits: it works on sessions recorded by the proxy. Steps where the model called a tool are skipped, because the tool definitions are not stored in the file. Each step is tested against the recorded history, so one change does not cascade into the next. It has only been tested against a fake server, not a live API.

## Share a run as a web page

```bash
blackreel redact session.bbx safe.bbx
blackreel export safe.bbx --html --out run.html
```

Writes one self-contained HTML file: a timeline of every step with search, type filters (prompt, response, tool call, tool result, error), token and cost totals, and long messages collapsed. It loads nothing from the network, so you can email it or attach it to a bug report. The page contains the whole recording, so run `redact` first if it came from a real session.

## Fork a run

```bash
blackreel fork session.bbx --at 1 --edit "Customer says order #9999 never arrived. Refund them." --run --target https://api.openai.com
blackreel diff session.bbx session.fork-1.bbx
```

Copies a recording up to just before step `--at` (the step numbers are the `seq` values, and `replay` shows the same order), adds the message you give with `--edit`, and with `--run` asks a model to continue from there. The result is a new `.bbx` file and the original is never changed. To change a user message, use the step number of that message: it is dropped and your edit takes its place. Without `--edit`, `--run` just asks the model again from that point, which is a quick way to see how stable an answer is. Like `test`, it sends the history as OpenAI-style chat messages, uses `$OPENAI_API_KEY` (or `--api-key-env`), and has only been tested against a fake server.

## Safety and limits added in 0.3.1

- Output files are never overwritten. `proxy`, `test`, `fork`, `export` and `redact` stop with an error if the file exists; pass `--force` to replace it. This is a breaking change before 1.0: `new Recorder(path)` now throws on an existing file (`overwrite: true` restores the old behavior).
- `diff` trims the common start and end of two sessions, then uses a normal table diff for small middles and a Myers diff (up to 2000 differences) for big ones. If two long sessions differ in more than 2000 places it shows the whole middle as removed and added instead of aligning it. Changed prompts, responses and errors also get a word-level line (`[-old-] {+new+}`), skipped over 600 words.
- The proxy now records the tool definitions it sees (a `tools` event). `test` sends them to the model and compares the tool calls it makes (name and arguments, key order ignored) with the recorded ones. Recordings made before this have no definitions, so their tool steps are still skipped. Tool results come from the recording, they are not re-run.

## Find out what went wrong

```bash
blackreel diagnose session.bbx
blackreel diagnose session.bbx --lang ar
```

Prints one line per problem it can see in the file, with the step it starts at. `--lang ar` prints Arabic, `--json` prints the raw findings, and the exit code is 1 when something was found. The checks are fixed rules, no model is asked, so the same file always gives the same answer: the same tool call with the same arguments 3+ times (loop), a 429 or rate-limit error and whether the agent retried, an error that mentions the context limit, a tool that is not in the recorded tool list or arguments that do not match its definition (only for recordings that include tool definitions), one reply costing 4x the median, and any other error. It finds patterns, not reasons it cannot see: it does not read prompts to decide the model "misunderstood", and the Arabic text is a translation of the same fixed sentences, so tell me if a phrase reads wrong.

## Shrink a recording to the part that matters

```bash
blackreel shrink session.bbx --error "rate limit" --out small.bbx
blackreel shrink session.bbx --finding loop
```

Cuts a recording down to a small set of events for which a rule is still true: an error whose message matches a regex (`--error`) or a `diagnose` problem (`--finding`). It uses delta debugging, so the result is minimal in the sense that removing any one more event breaks the rule. Same file and rule, same result. Limit: the rule is checked on the recorded events only. The agent and the model are not re-run, because model replies are not deterministic, so this makes a short bug report, not a proof that a shorter run would fail the same way. The first and last events (start and end) are always kept.

## Many sessions at once

```bash
blackreel report logs/            # every .bbx in a folder
blackreel report a.bbx b.bbx --json
```

Totals for sessions, events, tool calls, errors, tokens and cost, which `diagnose` problems show up in how many sessions, the most used tools, and the costliest sessions.

## Tamper check

```bash
blackreel sign session.bbx                      # writes session.bbx.chain.json
blackreel verify session.bbx
BLACKREEL_KEY=... blackreel sign session.bbx --key-env BLACKREEL_KEY --force
BLACKREEL_KEY=... blackreel verify session.bbx --key-env BLACKREEL_KEY
```

Chains the SHA-256 of every line so each value depends on all lines before it, and stores the final value next to the file. Without a key this is NOT a signature: it catches accidental or careless edits, but anyone who edits the file can also recompute the chain file. With a key (HMAC-SHA256) only someone who holds the key can produce a matching chain, but that is a shared secret, not a public-key signature, so whoever can verify can also forge. Keep the chain file somewhere the editor cannot reach if you rely on it.

## Check a run against rules (CI)

```bash
blackreel assert session.bbx examples/rules.json     # exit 1 if any rule fails
```

`rules.json` is a list such as `{"rule":"no_error"}`, `{"rule":"max_cost_usd","value":0.5}`, `{"rule":"max_calls","tool":"payments.refund","value":1}`, `{"rule":"never_call","tool":"orders.delete"}`, `{"rule":"must_call","tool":"x"}`, `{"rule":"no_finding","code":"loop"}`, `{"rule":"response_matches","regex":"refund"}` (also `max_tokens_in`, `max_tokens_out`, `max_duration_s`, `max_calls` without a tool, `response_not_matches`). It prints PASS or FAIL for each rule per file and works on several files at once, so you can record an agent's test run and fail the build if it spends too much, calls a tool it should not, or errors. Rules look at the recording only.

## Run your agent offline against a recording

```bash
blackreel mock session.bbx --port 8788        # then point your agent's base URL at http://127.0.0.1:8788
curl -s localhost:8788/__blackreel/tool -d '{"name":"orders.lookup","args":{"orderId":"4821"}}'
```

Starts a local stand-in for the model API (OpenAI chat completions and Anthropic messages, with or without streaming). Each request gets the next recorded model reply, including its tool calls, so your agent code runs the same path with no network, no key and no cost. Recorded tool results are served at `POST /__blackreel/tool` by tool name and arguments (an exact argument match is preferred, and the response says whether it matched), for tools you want to stub in tests. Limits: it does not read the request, so it replays a run and is not a model; if your agent asks different things or more often than the recording, the replies will not fit (the 409 `mock_exhausted` error after the last reply, or `--loop` to start over). It works best with recordings made by the proxy, where tool calls and replies are stored in order. It has been tested with the project's own tests and a local curl, not against real SDKs.

## Watch a live session

```bash
blackreel watch session.bbx --rules examples/rules.json     # Ctrl+C to stop, exit 1 if a rule broke
```

Prints events as they are appended to the file (for example by `proxy` running in another terminal) and raises a `!!` alert once for each new diagnose finding and each rule that breaks (over budget, banned tool called, an error). Only rules that cannot recover are checked live: `no_error`, `max_*`, `never_call`, `no_finding`, `response_not_matches`. `must_call` and `response_matches` need the finished session, so run `assert` for those. It reads the file, it does not stop your agent. The checks are the same fixed patterns as `diagnose`, so it will miss anything those do not cover. Alerts appear after each batch of new lines, not mid-line.

## Compare system prompts across many runs

```bash
blackreel prompts runs/*.bbx                 # group by system prompt, best first
blackreel prompts runs/*.bbx --sort cost     # or errors, findings, tokens, duration
blackreel prompts runs/*.bbx --lang ar --json
```

Groups sessions by the exact text of their system prompt (whitespace is ignored, anything else that differs makes a new version) and shows, for each version, how many runs it has, how many runs had a problem, errors and diagnose findings per run, and average cost, tokens and duration. The default order is the share of runs with a problem, lowest first. No model is called, so the same files always give the same answer.

Limits, please read: this describes the files you give it and does not prove one prompt is better. With few runs the numbers are noise (groups under 5 runs are marked). Different prompts often handle different tasks, so a gap may come from the tasks, not the prompt. A recorded `error` also counts as a diagnose finding, so one error can show in both columns. It only sees system prompts the recorder or proxy stored, and runs without one go into a group called `none`. It does not judge answer quality, only errors, findings, cost, tokens and time.

## How it compares

Those tools are bigger platforms for teams. This one is a small local file format and CLI. Pick the one that fits.

| | blackreel | LangSmith | Langfuse | Helicone | Phoenix |
|---|---|---|---|---|---|
| Needs a server or account | No, a local `.bbx` file | Hosted account; self-hosting is an Enterprise add-on | Cloud, or self-host | Cloud, or self-host | Self-host, or Arize cloud |
| License | MIT | Closed | MIT (except `ee` folders) | Apache 2.0 | Elastic License 2.0 |
| Dashboards, evals, team features | No | Yes | Yes | Yes | Yes |
| Maturity | Early, v0.7 | Established | Established | Established | Established |

If you need a team dashboard, evals or long-term storage, use one of them. If you want to record one agent run, read it in a terminal and send the file to a teammate, this is for that. Details were checked against each project's own site and may change.

## Sharing safely

`blackreel redact in.bbx out.bbx` replaces common secrets (OpenAI, Anthropic, GitHub, AWS, Google, Slack keys, JWTs, Bearer tokens, private keys) with `[REDACTED:<type>]`. Add `--emails` to hide email addresses and `--rules rules.json` for your own patterns (`[{ "name": "customer", "pattern": "cust_[0-9]+" }]`). Add `--paths` to also replace the user folder in file paths (`/home/ana`, `/Users/ana`, `C:\Users\ana`).

**What is stored.** A recording keeps your prompts, model replies, tool arguments and results as they were, so it can contain private data or secrets. Nothing is redacted unless you ask. Error events keep a stack trace, with the working folder and your home folder shortened to `.` and `~`. To redact while recording, start the proxy with `--redact`: it applies the same secret patterns plus the user-folder path rule to every event before it is written, so the unredacted text never reaches the file. The same limits apply: it is pattern-based, so it can miss secrets that do not look like the known formats, and it does not hide names, order numbers or other personal data. Files recorded without `--redact` still need `blackreel redact` before you share them.

## File format

See [docs/FORMAT.md](docs/FORMAT.md). One JSON object per line. Every event has `v`, `t` (ISO time), `seq` and `type`.

## Roadmap

- [x] JSONL file format v0.1
- [x] TypeScript recorder, `replay`, `summary` and `validate` commands
- [x] JSON Schema and `wrap()` helper for tool calls
- [x] Replay colors, filters and `--follow`
- [x] Tests and CI
- [x] Proxy mode: record OpenAI/Anthropic-compatible API calls with no code changes
- [x] `blackreel diff` to compare two sessions
- [x] `blackreel export --html`: a single-file viewer with timeline, search and filters
- [x] `blackreel test` to re-run recorded replies and flag changes
- [x] `fork`, `--budget`, `diagnose`, `shrink`, `report`, `sign`, `assert`, `mock`, `watch`, `prompts`
- [ ] Python SDK
- [x] Redaction of secrets before sharing a file (`blackreel redact`)

## Contributing

Issues and PRs are welcome. Good first tasks are in the roadmap above.

## License

MIT
