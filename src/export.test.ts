import { test } from "node:test";
import assert from "node:assert/strict";
import { exportHtml } from "./export.js";
import type { Ev } from "./diff.js";

test("export embeds the data safely and needs no network", () => {
  const evil = '</script><img src=x onerror=alert(1)> $& $1';
  const events = [{ v: 1, seq: 0, t: "2026-01-01T00:00:00.000Z", type: "prompt", text: evil }] as unknown as Ev[];
  const html = exportHtml(events, 'a"b<c');
  assert.ok(!html.includes("</script><img"));
  assert.ok(html.includes("a&quot;b&lt;c"));
  const m = html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.equal(JSON.parse(m![1])[0].text, evil);
  assert.ok(!/https?:\/\//.test(html.replace(/<script id="data"[\s\S]*?<\/script>/, "")));
});
