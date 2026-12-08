import type { Ev } from "./diff.js";

/** Make JSON safe to put inside a <script> tag. */
function safeJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>__TITLE__</title>
<style>
:root{--bg:#0d0f12;--panel:#151920;--line:#262c36;--text:#e6e8eb;--dim:#8b94a3;--prompt:#4cc9f0;--response:#5fd18a;--tool:#f2c14e;--error:#ff6b6b;--meta:#8b94a3}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-sans-serif,system-ui,sans-serif}
header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:14px 20px;z-index:2}
h1{font-size:16px;margin:0 0 8px}h1 span{color:var(--dim);font-weight:400}
.stats{color:var(--dim);font-size:13px;margin-bottom:10px}.stats b{color:var(--text)}
.controls{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
input[type=search]{background:var(--panel);border:1px solid var(--line);color:var(--text);padding:6px 10px;border-radius:6px;min-width:240px}
#chips{display:inline-flex;gap:6px;flex-wrap:wrap}
.chip{border:1px solid var(--line);background:var(--panel);color:var(--dim);padding:4px 10px;border-radius:999px;cursor:pointer;font-size:12px;user-select:none}
.chip.on{color:var(--text);border-color:var(--dim)}
main{padding:16px 20px;max-width:980px;margin:0 auto}
.ev{display:grid;grid-template-columns:70px 92px 1fr;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)}
.time{color:var(--dim);font:12px ui-monospace,monospace;padding-top:2px}
.badge{font:11px ui-monospace,monospace;text-transform:uppercase;letter-spacing:.04em;padding-top:3px}
.t-prompt .badge{color:var(--prompt)}.t-response .badge{color:var(--response)}.t-tool_call .badge,.t-tool_result .badge{color:var(--tool)}.t-error .badge{color:var(--error)}.t-session_start .badge,.t-session_end .badge{color:var(--meta)}
.body{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,monospace;font-size:13px}
.body.clip{max-height:9.5em;overflow:hidden;position:relative}
.more{color:var(--dim);cursor:pointer;font-size:12px;margin-top:4px}
.sub{color:var(--dim);font-size:12px;margin-top:2px}
mark{background:#5b4b00;color:#fff;border-radius:2px}
.empty{color:var(--dim);padding:30px 0;text-align:center}
</style></head><body>
<header><h1>__TITLE__ <span>blackreel session</span></h1><div class="stats" id="stats"></div>
<div class="controls"><input type="search" id="q" placeholder="Search text, tool names, arguments..."><span id="chips"></span><span class="chip" id="exp">expand all</span></div></header>
<main id="list"></main>
<script id="data" type="application/json">__DATA__</script>
<script>
(function(){
var events=JSON.parse(document.getElementById('data').textContent);
var TYPES=['prompt','response','tool_call','tool_result','error','session_start','session_end'];
var LABEL={prompt:'prompt',response:'response',tool_call:'tool call',tool_result:'tool result',error:'error',session_start:'start',session_end:'end'};
var on={};TYPES.forEach(function(t){on[t]=true});
var expanded=false,query='';
function bodyText(e){
  switch(e.type){
    case 'prompt':return e.text;
    case 'response':return e.text;
    case 'tool_call':return e.name+' '+JSON.stringify(e.args);
    case 'tool_result':return e.name+' '+(typeof e.result==='string'?e.result:JSON.stringify(e.result));
    case 'error':return e.message;
    case 'session_start':return 'agent: '+e.agent+(e.meta?' '+JSON.stringify(e.meta):'');
    default:return '';
  }
}
function sub(e){
  var p=[];
  if(e.role==='system')p.push('system prompt');
  if(e.model)p.push(e.model);
  if(e.tokensIn!==undefined||e.tokensOut!==undefined)p.push((e.tokensIn||0)+' in / '+(e.tokensOut||0)+' out tokens');
  if(e.costUsd!==undefined)p.push('$'+e.costUsd);
  if(e.durationMs!==undefined)p.push(e.durationMs+' ms');
  return p.join(' · ');
}
var t0=Date.parse(events[0]&&events[0].t);
function rel(e){var d=(Date.parse(e.t)-t0)/1000;return isFinite(d)?'+'+d.toFixed(1)+'s':''}
function highlight(el,text,q){
  el.textContent='';
  if(!q){el.textContent=text;return}
  var lo=text.toLowerCase(),i=0,j;
  while((j=lo.indexOf(q,i))>=0){
    el.appendChild(document.createTextNode(text.slice(i,j)));
    var m=document.createElement('mark');m.textContent=text.slice(j,j+q.length);el.appendChild(m);i=j+q.length;
  }
  el.appendChild(document.createTextNode(text.slice(i)));
}
function render(){
  var list=document.getElementById('list');list.textContent='';
  var q=query.toLowerCase(),shown=0;
  events.forEach(function(e){
    if(!on[e.type]&&TYPES.indexOf(e.type)>=0)return;
    var txt=bodyText(e);
    if(q&&(txt+' '+sub(e)).toLowerCase().indexOf(q)<0)return;
    shown++;
    var row=document.createElement('div');row.className='ev t-'+e.type;
    var a=document.createElement('div');a.className='time';a.textContent=rel(e);
    var b=document.createElement('div');b.className='badge';b.textContent=LABEL[e.type]||e.type;
    var c=document.createElement('div');
    var body=document.createElement('div');body.className='body';highlight(body,txt,q);
    c.appendChild(body);
    var long=txt.length>600||txt.split('\n').length>8;
    if(long&&!expanded&&!q){
      body.className='body clip';
      var more=document.createElement('div');more.className='more';more.textContent='show all ('+txt.length+' chars)';
      more.onclick=function(){body.className='body';more.remove()};c.appendChild(more);
    }
    var s=sub(e);if(s){var d=document.createElement('div');d.className='sub';d.textContent=s;c.appendChild(d)}
    row.appendChild(a);row.appendChild(b);row.appendChild(c);list.appendChild(row);
  });
  if(!shown){var n=document.createElement('div');n.className='empty';n.textContent='No events match.';list.appendChild(n)}
}
var cost=0,tin=0,tout=0,errs=0,calls=0;
events.forEach(function(e){cost+=e.costUsd||0;tin+=e.tokensIn||0;tout+=e.tokensOut||0;if(e.type==='error')errs++;if(e.type==='tool_call')calls++});
var dur=events.length>1?((Date.parse(events[events.length-1].t)-t0)/1000):0;
var st=document.getElementById('stats');
[['events',events.length],['tool calls',calls],['errors',errs],['tokens',tin+' in / '+tout+' out'],['cost','$'+cost.toFixed(4)],['duration',dur.toFixed(1)+'s']].forEach(function(p,i){
  if(i)st.appendChild(document.createTextNode(' · '));
  var b=document.createElement('b');b.textContent=p[1];st.appendChild(b);st.appendChild(document.createTextNode(' '+p[0]));
});
var chips=document.getElementById('chips');
['prompt','response','tool_call','tool_result','error'].forEach(function(t){
  var c=document.createElement('span');c.className='chip on';c.textContent=LABEL[t];
  c.onclick=function(){on[t]=!on[t];c.className='chip'+(on[t]?' on':'');render()};chips.appendChild(c);
});
document.getElementById('q').addEventListener('input',function(ev){query=ev.target.value;render()});
var ex=document.getElementById('exp');ex.onclick=function(){expanded=!expanded;ex.textContent=expanded?'collapse':'expand all';render()};
render();
})();
</script></body></html>`;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** One self-contained HTML file: timeline, search and type filters. No network, no external files. */
export function exportHtml(events: Ev[], title = "session"): string {
  // Replacer functions keep "$" in the data from being treated as a replacement pattern.
  return PAGE.replace(/__TITLE__/g, () => escapeHtml(title)).replace("__DATA__", () => safeJson(events));
}
