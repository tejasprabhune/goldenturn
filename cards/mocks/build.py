"""Static design mocks built from real caselist cards (data.json, doc.json)."""

import html
import re
import json
from pathlib import Path

HERE = Path(__file__).parent
CARDS = json.loads((HERE / "data.json").read_text())
DOC = json.loads((HERE / "doc.json").read_text())
FONT = "https://goldenturn.org/fonts"

CSS = """
@font-face{font-family:'UI Sans';src:url('../fonts/UISans-Regular.woff2') format('woff2');font-weight:400}
@font-face{font-family:'UI Sans';src:url('../fonts/UISans-Bold.woff2') format('woff2');font-weight:600 700}
:root{--ui:'Helvetica Neue','UI Sans',Helvetica,Arial,sans-serif;--card:Calibri,Carlito,'Helvetica Neue',sans-serif;
--text:#222;--muted:#666;--faint:#888;--border:#c8c8c8;--divider:#e0e0e0;--faint-line:#ececec;--soft:#f7f7f8;
--box:#333;--c1:#0891b2;--c2:#d97706;--grid:#dcdcd8}
*{box-sizing:border-box}
html,body{margin:0;background:#fff}
body{font:400 14px/1.45 var(--ui);color:var(--text);letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.top{display:grid;grid-template-columns:200px 1fr auto;gap:24px;align-items:center;padding:14px 28px;border-bottom:1px solid var(--divider)}
.mark{font-size:17px}
.q{display:flex;align-items:center;gap:10px;height:40px;padding:0 12px;border:1px solid var(--border);border-radius:6px}
.q input{all:unset;flex:1;font-size:16px}
.q .caret{width:1px;height:18px;background:var(--text);margin-left:-8px}
.q .hint{color:var(--faint);font-size:13px}
kbd{font:11px/1 ui-monospace,Menlo,monospace;padding:2px 4px;border:1px solid var(--divider);border-radius:3px;color:var(--muted)}
.btn{display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 12px;border:1px solid var(--border);border-radius:6px;background:#fff;font:14px var(--ui);color:var(--text);white-space:nowrap}
.btn.primary{background:#222;color:#fff;border-color:#222}
.btn.primary kbd{color:#bbb;border-color:#555}
.btn.on{background:var(--soft);border-color:#999}
.count{font-variant-numeric:tabular-nums;color:var(--muted)}
.bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:10px 28px;border-bottom:1px solid var(--divider)}
.chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;background:#fff}
.chip.set{background:#222;color:#fff;border-color:#222}
.chip.concept{background:var(--soft)}
.chip .x,.chip .k{color:var(--faint)}
.chip.set .x,.chip.set .k{color:#bbb}
.sep{width:1px;height:18px;background:var(--divider);margin:0 4px}
.label{font-size:13px;color:var(--muted)}
.main{display:grid;grid-template-columns:560px 1fr;min-height:calc(100vh - 120px)}
.results{border-right:1px solid var(--divider)}
.rhead{display:flex;justify-content:space-between;align-items:center;padding:10px 20px 8px 28px;color:var(--muted);font-size:13px}
.row{display:block;padding:12px 20px 12px 26px;border-left:2px solid transparent;border-bottom:1px solid var(--faint-line)}
.row.focus{background:var(--soft);border-left-color:#222}
.where{display:flex;gap:12px;align-items:baseline;margin-bottom:2px;font-size:13px;color:var(--muted)}
.where .arg{color:var(--text)}
.where .sp{margin-left:auto}
.row .tag{font:700 13pt/1.2 var(--card)}
.row .cite{font:11pt/1.3 var(--card);color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:3px}
.row .cite b{font-size:13pt}
.row .snip{font:11pt/1.35 var(--card);margin-top:4px;max-height:2.7em;overflow:hidden;text-decoration:underline;text-decoration-thickness:1px}
.row .snip mark{background:#00ffff;color:#000}
.pane{padding:18px 36px 60px;max-width:900px}
.pane .acts{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:18px}
.pane .acts .grow{flex:1}
.seg{display:inline-flex;border:1px solid var(--border);border-radius:6px;overflow:hidden}
.seg span{padding:5px 10px;font-size:13px;color:var(--muted)}
.seg span.on{background:#222;color:#fff}
/* card content: CardMirror's default display (src/editor/style.css), with Calibri as in the docs */
.card{font:11pt/1.3 var(--card);color:#000}
.card .ptag{font-weight:700;font-size:13pt;line-height:1.2;margin:4px 0 4px}
.card .pcite{font-size:11pt;line-height:1.2;margin-bottom:0}
.card .pcite .c,.cr{font-weight:700;font-size:13pt}
.card .body p{margin:0}
.u{text-decoration:underline}
.e{font-weight:700;text-decoration:underline;border:1pt solid var(--box)}
.hl{background:#00ffff;color:#000}
.hl-y{background:#ffff00;color:#000}
.hl-g{background:#00ff00;color:#000}
.card .body p.read{display:inline}
.read .gap{display:inline-block;width:.6em}
.ptitle{font-size:22px;margin:0 0 4px;letter-spacing:-.02em}
/* data panel: one chart, a legend with totals, ink text, two dashed gridlines */
.data{margin-top:24px;border-top:1px solid var(--divider);padding-top:18px}
.data h3{font:400 15px var(--ui);margin:0 0 10px}
.stats{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--divider);background:#fafaf8;border-radius:6px;margin-bottom:22px}
.stats div{padding:9px 14px;border-left:1px solid var(--divider)}
.stats div:first-child{border-left:0}
.stats dt{font-size:13px;color:#5f6368}
.stats dd{margin:0;font-size:20px;line-height:26px}
.legend{display:flex;gap:20px;list-style:none;margin:0 0 6px;padding:0;font-size:13px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
.chart{position:relative}
.chart svg{display:block;width:100%;height:auto;font-family:var(--ui)}
.tip{position:absolute;pointer-events:none;background:#fff;border:1px solid var(--divider);border-radius:6px;padding:6px 9px;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.08)}
.tip i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px}
table{border-collapse:collapse;width:100%;font-size:14px;margin-top:20px}
th{font-weight:400;color:#5f6368;text-align:left;font-size:13px;padding:6px 8px;border-bottom:1px solid var(--divider)}
td{padding:7px 8px;border-bottom:1px solid var(--faint-line)}
td.n,th.n{text-align:right}
.pill{display:inline-block;margin-left:8px;padding:0 7px;border:1px solid var(--border);border-radius:9px;font-size:12px;color:var(--muted)}
/* document view: CardMirror pocket, hat, block and tag */
.docmain{display:grid;grid-template-columns:280px 1fr;min-height:calc(100vh - 70px)}
.outline{position:sticky;top:0;align-self:start;max-height:100vh;overflow:auto;border-right:1px solid var(--divider);padding:14px 14px 40px 24px;font-size:13px}
.outline .h1{font-weight:600;margin:14px 0 3px}
.outline .h2{color:var(--muted);margin:2px 0 2px 10px}
.outline .h3{margin:1px 0 1px 10px;padding:2px 8px;border-radius:4px}
.outline .h3.here{background:var(--soft);box-shadow:inset 2px 0 0 #222}
.outline .h3 small{color:var(--faint);margin-left:6px}
.docpane{padding:16px 44px 80px;max-width:960px}
.crumbs{font-size:13px;color:var(--muted);margin-bottom:4px}
.crumbs code{font:12px ui-monospace,Menlo,monospace;color:var(--faint)}
.doc{font:11pt/1.3 var(--card);color:#000;margin-top:8px}
.doc h1{font-size:26pt;line-height:1.2;font-weight:700;text-align:center;border:2.25pt solid var(--box);padding:.5rem 1rem;margin:1.5rem 0 .75rem}
.doc h2{font-size:22pt;line-height:1.2;font-weight:700;text-align:center;text-decoration:underline double;margin:1.25rem 0 .5rem}
.doc h3{font-size:16pt;line-height:1.2;font-weight:700;text-align:center;text-decoration:underline;margin:1rem 0 .5rem}
.doc h4{font-size:13pt;line-height:1.2;font-weight:700;margin:.75rem 0 .25rem}
.doc p{margin:0}
.doc .dcard{padding-left:12px;border-left:3px solid transparent;margin-left:-15px}
.doc .dcard.target{border-left-color:#222}
.doc .dcard.closed .ccite{color:var(--muted)}
.doc .dcard.closed .ccite b{color:#000;font-size:13pt}
/* cart */
.scrim{position:fixed;inset:0;background:rgba(0,0,0,.25)}
.drawer{position:fixed;top:0;right:0;bottom:0;width:500px;background:#fff;border-left:1px solid var(--divider);box-shadow:-8px 0 24px rgba(0,0,0,.08);display:flex;flex-direction:column}
.drawer header{display:flex;align-items:center;justify-content:space-between;padding:16px 22px 8px}
.drawer .list{flex:1;overflow:auto;padding:0 22px}
.group{margin:14px 0 4px;display:flex;justify-content:space-between;align-items:baseline}
.item{display:grid;grid-template-columns:16px 1fr 18px;gap:10px;padding:9px 0;border-bottom:1px solid var(--faint-line);align-items:start}
.grip{color:var(--faint);font-size:13px;line-height:18px;letter-spacing:-2px}
.item .tag{font:700 13pt/1.2 var(--card)}
.item .cite{font:11pt/1.3 var(--card);margin-top:2px}
.item .cite b{font-size:13pt}
.item .rm{color:var(--faint)}
.drawer footer{padding:14px 22px 20px;border-top:1px solid var(--divider);display:grid;gap:10px}
.drawer footer .line{display:flex;justify-content:space-between;align-items:center}
.full{justify-content:center;height:40px;font-size:15px}
"""


def esc(s):
    return html.escape(s, quote=True)


def run_html(r):
    text, u, e, c, hl = r
    cls = []
    if c:
        cls.append("cr")
    elif e:
        cls.append("e")
    elif u:
        cls.append("u")
    if hl:
        cls.append({"yellow": "hl-y", "green": "hl-g"}.get(hl, "hl"))
    t = esc(text)
    return f'<span class="{" ".join(cls)}">{t}</span>' if cls else t


def merged(runs):
    """Adjacent runs with the same marks joined, so a box or highlight is not split mid-word."""
    out = []
    for r in runs:
        if out and out[-1][1:] == r[1:]:
            out[-1] = [out[-1][0] + r[0], *r[1:]]
        else:
            out.append(list(r))
    return out


def para_html(runs):
    return "<p>" + "".join(run_html(r) for r in merged(runs)) + "</p>"


def read_para(runs):
    """What is read aloud: the highlighted words, a skipped stretch shown as a thin gap."""
    out, skipped = [], ""
    for r in merged(runs):
        if r[4]:
            # A skip inside a word ('g'reen'h'ouse) is read straight through; across words it shows.
            if out and re.search(r"\s", skipped):
                out.append('<span class="gap"> </span>')
            out.append(run_html(r))
            skipped = ""
        else:
            skipped += r[0]
    return f'<p class="read">{"".join(out)} </p>'


def cite_parts(cite):
    """The short cite (author and year) and the cite paragraph in its own order."""
    if not cite:
        return "", ""
    head = "".join(r[0] for r in cite if r[3]).strip()
    full = "".join(
        f'<span class="c">{esc(r[0])}</span>' if r[3] else esc(r[0]) for r in merged(cite))
    return head, full


def cite_rest(cite):
    return "".join(r[0] for r in cite if not r[3]).strip(" .,") if cite else ""


def snippet(card, n=200):
    """The underlined text in order; skipped stretches become one space, highlights are marked."""
    out, size, gap = [], 0, False
    for p in card["body"]:
        for r in merged(p):
            if r[1] or r[2] or r[4]:
                if gap and out:
                    out.append(" ")
                t = esc(r[0])
                out.append(f"<mark>{t}</mark>" if r[4] else t)
                size += len(r[0])
                gap = False
            else:
                gap = True
            if size > n:
                return "".join(out) + "&hellip;"
        gap = True
    return "".join(out)


def page(title, body, script=""):
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{esc(title)}</title>
<style>{CSS.replace("%(f)s", FONT).replace("%%", "%")}</style></head><body>{body}{script}</body></html>"""


def topbar(query, cart=3):
    return f"""<div class="top"><div class="mark">card search</div>
<div class="q"><kbd>/</kbd><input value="{esc(query)}"><span class="caret"></span>
<span class="hint">NDT-CEDA</span></div>
<div style="display:flex;gap:10px"><span class="btn">Cart <span class="count">{cart}</span></span></div></div>"""


FILTERS = """<div class="bar">
<span class="chip concept">Capitalism K <span class="k">from &ldquo;cap k&rdquo;</span> <span class="x">&times;</span></span>
<span class="sep"></span>
<span class="chip set">Top teams <span class="x">&times;</span></span>
<span class="chip">Elims</span>
<span class="chip">Season <span class="k">2025-26, 2026-27</span></span>
<span class="chip">Since</span>
<span class="chip">Side</span>
<span class="chip">School</span>
<span class="chip">Author</span>
<span class="chip">Tournament</span>
<span class="chip">Role <span class="k">any</span></span>
</div>"""


def result_rows(focus=0):
    rows = []
    for i, c in enumerate(CARDS):
        head, rest = cite_parts(c["cite"])[0], cite_rest(c["cite"])
        rows.append(f"""<div class="row{' focus' if i == focus else ''}">
<div class="where"><span class="arg">{esc(c['concept'])}</span><span class="role">{esc(c['role'])}</span><span class="sp">{esc(c['speech'])}</span></div>
<div class="tag">{esc(c['tag'])}</div>
<div class="cite"><b>{esc(head)}</b> {esc(rest)}</div>
<div class="snip">{snippet(c)}</div></div>""")
    return "".join(rows)


def card_pane(c, data=False, read=False):
    head, full = cite_parts(c["cite"])
    body = c["body"]
    if read:
        paras = "".join(read_para(p) for p in body if any(r[4] for r in p))
    else:
        paras = "".join(para_html(p) for p in body[: 4 if data else 9])
    acts = f"""<div class="acts">
<span class="btn primary">Add to cart <kbd>a</kbd></span>
<span class="btn">Download card <kbd>d</kbd></span>
<span class="btn">Open in document <kbd>&#8679;&#8629;</kbd></span>
<span class="btn{' on' if data else ''}">Data</span>
<span class="grow"></span>
<span class="seg"><span class="{'' if read else 'on'}">Full</span><span class="{'on' if read else ''}">Read</span></span></div>"""
    where = f'<div class="where"><span class="arg">{esc(c["concept"])}</span><span class="role">{esc(c["role"])}</span><span class="sp">{esc(c["speech"])}</span></div>'
    out = f"""<div class="pane">{acts}<div class="card">{where}
<div class="ptag">{esc(c['tag'])}</div>
<div class="pcite">{full}</div>
<div class="body">{paras}</div></div>"""
    if data:
        out += data_panel(c)
    return out + "</div>"


def data_panel(c):
    per = [(t, v) for t, v in c["per"] if sum(v)]
    oe = c["elims"] - sum(v[1] for _, v in per)
    op = c["readings"] - c["elims"] - sum(v[0] for _, v in per)
    if op + oe > 0:
        per.append(("Other", [op, oe]))
    prelims = sum(v[0] for _, v in per)
    elims = sum(v[1] for _, v in per)
    deepest = next((d for d in ["Finals", "Semis", "Quarters", "Octas", "Doubles"]
                    if any(r[1] == d for _, r in c["teamtable"])), "Prelims")
    W, H, top, bottom, gap = 820, 210, 16, 40, 10
    n = len(per)
    peak = max(sum(v) for _, v in per)
    mx = peak * 1.08
    y = lambda v: top + (H - bottom - top) * (1 - v / mx)
    left = 34
    bw = (W - left - gap * (n - 1)) / n
    parts = []
    for f in (0.5, 1):
        val = round(peak * f)
        parts.append(f'<line x1="{left}" x2="{W}" y1="{y(val):.1f}" y2="{y(val):.1f}" stroke="var(--grid)" stroke-dasharray="2 3"/>'
                     f'<text x="0" y="{y(val)+4:.1f}" font-size="11" fill="#5f6368">{val}</text>')
    for i, (t, (p, e)) in enumerate(per):
        x = left + i * (bw + gap)
        if p:
            parts.append(f'<rect data-t="{esc(t)}" data-s="Prelims" data-v="{p}" x="{x:.1f}" y="{y(p):.1f}" width="{bw:.1f}" height="{y(0)-y(p):.1f}" rx="{0 if e else 2}" fill="var(--c1)"/>')
            if not e:
                parts.append(f'<rect x="{x:.1f}" y="{y(p)+2:.1f}" width="{bw:.1f}" height="{max(0, y(0)-y(p)-2):.1f}" fill="var(--c1)" pointer-events="none"/>')
        if e:
            yt = y(p + e)
            h = y(p) - yt - (2 if p else 0)
            parts.append(f'<rect data-t="{esc(t)}" data-s="Elims" data-v="{e}" x="{x:.1f}" y="{yt:.1f}" width="{bw:.1f}" height="{h:.1f}" rx="2" fill="var(--c2)"/>')
            parts.append(f'<rect x="{x:.1f}" y="{yt+2:.1f}" width="{bw:.1f}" height="{max(0, h-2):.1f}" fill="var(--c2)" pointer-events="none"/>')
        parts.append(f'<text x="{x+bw/2:.1f}" y="{H-bottom+16}" font-size="11" fill="#5f6368" text-anchor="middle">{esc(t)}</text>')
    parts.append(f'<line x1="{left}" x2="{W}" y1="{y(0):.1f}" y2="{y(0):.1f}" stroke="var(--grid)"/>')
    svg = f'<svg viewBox="0 0 {W} {H-12}" role="img" aria-label="Readings per tournament">{"".join(parts)}</svg>'
    rows = "".join(
        f'<tr><td>{esc(t)}{" <span class=pill>Top team</span>" if t in ("Emory GaSo", "Emory LoYa") else ""}</td>'
        f'<td class="n">{v[0]}</td><td>{esc(v[1])}</td></tr>' for t, v in c["teamtable"][:6])
    return f"""<div class="data">
<dl class="stats"><div><dt>Readings</dt><dd>{c['readings']}</dd></div><div><dt>Teams</dt><dd>{c['teams']}</dd></div>
<div><dt>Elim readings</dt><dd>{c['elims']}</dd></div><div><dt>Deepest round</dt><dd>{deepest}</dd></div></dl>
<h3>Readings per tournament</h3>
<ul class="legend"><li><i style="background:var(--c1)"></i>Prelims {prelims}</li><li><i style="background:var(--c2)"></i>Elims {elims}</li></ul>
<div class="chart">{svg}<div class="tip" hidden></div></div>
<table><thead><tr><th>Team</th><th class="n">Readings</th><th>Deepest round</th></tr></thead><tbody>{rows}</tbody></table>
</div>"""


TIP_JS = """<script>
const chart=document.querySelector('.chart'),tip=chart&&chart.querySelector('.tip');
chart&&chart.addEventListener('pointermove',ev=>{const r=ev.target.closest('rect[data-v]');
if(!r){tip.hidden=true;return}const b=chart.getBoundingClientRect();
tip.innerHTML=`${r.dataset.t}<br><i style="background:${r.getAttribute('fill')}"></i>${r.dataset.s} ${r.dataset.v}`;
tip.hidden=false;tip.style.left=(ev.clientX-b.left+12)+'px';tip.style.top=(ev.clientY-b.top-40)+'px'});
chart&&chart.addEventListener('pointerleave',()=>tip.hidden=true);
</script>"""


def search_page(data=False, read=False):
    body = topbar("cap k") + FILTERS + f"""<div class="main"><div class="results">
<div class="rhead"><span>Top 8, ranked</span><span><kbd>j</kbd> <kbd>k</kbd> move <kbd>&#8629;</kbd> open</span></div>
{result_rows()}</div>{card_pane(CARDS[0], data=data, read=read)}</div>"""
    return page("cap k, card search", body, TIP_JS if data else "")


SPEECH = re.compile(r"^(1AC|2AC|1NC|2NC|1NR|1AR|2NR|2AR)$", re.I)


def outline_name(h3, next_h4):
    """A block's name and speech. 'Solvency---1NC' is Solvency in the 1NC; a bare '1NC' takes
    its shell title from the first tag under it ('Cap K.')."""
    parts = [p.strip() for p in re.split(r"-{2,}|\u2014", h3) if p.strip()]
    speech = next((p.upper() for p in parts if SPEECH.match(p)), "")
    rest = [p for p in parts if not SPEECH.match(p)]
    if not rest and next_h4 and len(next_h4) < 30:
        return next_h4.rstrip(". :"), speech
    return " ".join(rest) or h3, speech


def speech_of(h1):
    return next((p.upper() for p in re.split(r"-{2,}", h1) if SPEECH.match(p.strip())), "1NC")


def document_page():
    blocks = DOC["blocks"]
    # outline: H1 speeches, H2 groups, H3 blocks named by their shell title
    items, target_i = [], None
    for i, (k, v) in enumerate(blocks):
        if k == "h4" and v.startswith("Capitalism"):
            target_i = i
    for i, (k, v) in enumerate(blocks):
        if k in ("h1", "h2"):
            items.append((k, speech_of(v) if k == "h1" else v, None, None))
        elif k == "h3":
            nxt = next((b[1] for b in blocks[i + 1:i + 2] if b[0] == "h4"), None)
            items.append(("h3", *outline_name(v, nxt), i))
    out_html, cur_h3 = [], None
    for i, (k, v) in enumerate(blocks):
        if k == "h3" and i < target_i:
            cur_h3 = i
    shown = 0
    for k, name, raw, idx in items:
        if k == "h3":
            here = " here" if idx == cur_h3 else ""
            hint = f"<small>{esc(raw)}</small>" if raw else ""
            out_html.append(f'<div class="h3{here}">{esc(name)}{hint}</div>')
        else:
            out_html.append(f'<div class="{k}">{esc(name)}</div>')
        shown += 1
        if shown > 46:
            break
    # The block holding the target: the target open, its neighbours closed to tag and cite.
    start = cur_h3
    cards, cur = [], None
    for i in range(start, len(blocks)):
        k, v = blocks[i]
        if k in ("h1", "h2", "h3") and i > start:
            break
        if k == "h4":
            cur = {"i": i, "tag": v, "paras": []}
            cards.append(cur)
        elif k == "p" and cur:
            cur["paras"].append(v)
    doc = [f"<h1>{esc(blocks[0][1])}</h1>", "<h2>OFF</h2>", f"<h3>{esc(blocks[start][1])}</h3>"]
    for c in cards:
        if c["i"] == target_i:
            doc.append(f'<div class="dcard target"><h4>{esc(c["tag"])}</h4>'
                       + "".join(para_html(p) for p in c["paras"][:4]) + "</div>")
            continue
        cite = next((p for p in c["paras"] if any(r[3] for r in p)), None)
        line = (f'<div class="ccite"><b>{esc(cite_parts(cite)[0])}</b> {esc(cite_rest(cite)[:110])}</div>'
                if cite else "")
        doc.append(f'<div class="dcard closed"><h4>{esc(c["tag"])}</h4>{line}</div>')
    name = DOC["name"].split("/")[-1]
    body = topbar("cap k") + f"""<div class="docmain"><nav class="outline">
<div class="label" style="margin-bottom:4px">Outline</div>{''.join(out_html)}</nav>
<div class="docpane">
<div class="acts" style="display:flex;gap:8px;align-items:center;margin-bottom:16px">
<span class="btn">&larr; Results <kbd>esc</kbd></span><span style="flex:1"></span>
<span class="btn primary">Add card to cart <kbd>a</kbd></span><span class="btn">Download card <kbd>d</kbd></span>
<span class="btn">Download document <kbd>&#8679;D</kbd></span><span class="btn">Open in CardMirror</span></div>
<p class="ptitle">Emory GaSo, Neg, Kentucky quarters</p>
<div class="crumbs">2025-26 &nbsp; NDT-CEDA &nbsp; <code>{esc(name)}</code></div>
<div class="crumbs">1NC &rsaquo; Off &rsaquo; Capitalism K &nbsp; <code>Wiki---Kentucky---Quarters &rsaquo; OFF &rsaquo; 1NC</code></div>
<div class="doc">{''.join(doc)}</div></div></div>"""
    return page("Emory GaSo, Kentucky quarters", body)


def cart_page():
    extra = [
        ("Extinction", "Avoiding extinction is the priority", "Stevens 18", "Senior Lecturer in Global Security, King's College London"),
        ("Extinction", "Disease doesn't cause extinction.", "Ord 20", "Senior Research Fellow in Philosophy, Oxford"),
    ]
    groups = {}
    for c in CARDS[:3]:
        h, r = cite_parts(c["cite"])[0], cite_rest(c["cite"])
        groups.setdefault(c["concept"], []).append((c["tag"], h, r))
    for g, t, h, r in extra:
        groups.setdefault(g, []).append((t, h, r))
    lst = []
    for g, items in groups.items():
        lst.append(f'<div class="group"><span class="label">{esc(g)}</span><span style="font-size:12px;color:var(--faint)">{len(items)}</span></div>')
        for t, h, r in items:
            lst.append(f"""<div class="item"><span class="grip">&#8942;&#8942;</span><div><div class="tag">{esc(t)}</div>
<div class="cite"><b >{esc(h)}</b> {esc(r[:80])}</div></div><span class="rm">&times;</span></div>""")
    body = search_page().split("<body>")[1].split("</body>")[0]
    body += f"""<div class="scrim"></div><aside class="drawer"><header><p class="ptitle">Cart</p>
<span class="btn">Close <kbd>esc</kbd></span></header>
<div class="list">{''.join(lst)}</div>
<footer><div class="line"><span style="font-size:13px;color:var(--muted)">Headings</span>
<span class="seg"><span class="on">By argument</span><span>As added</span><span>None</span></span></div>
<div class="line"><span style="font-size:13px;color:var(--muted)">Cites</span>
<span class="seg"><span class="on">Full</span><span>Author and year</span></span></div>
<span class="btn primary full">Download 5 cards, .docx</span></footer></aside>"""
    return page("Cart, card search", body)


if __name__ == "__main__":
    out = HERE / "out"
    out.mkdir(exist_ok=True)
    (out / "1-search.html").write_text(search_page())
    (out / "2-read-mode.html").write_text(search_page(read=True))
    (out / "3-data.html").write_text(search_page(data=True))
    (out / "4-document.html").write_text(document_page())
    (out / "5-cart.html").write_text(cart_page())
    print("wrote", sorted(p.name for p in out.iterdir()))
