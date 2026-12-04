export function pageHtml() {
  return `<!doctype html>
<html lang="zh">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>统计</title>
<style>
  :root {
    color-scheme: light;
    --bg: #f6f7f9;
    --card: #ffffff;
    --raise: #ffffff;
    --ink: #111827;
    --ink-2: #4b5563;
    --muted: #9099a8;
    --line: #eceef2;
    --line-2: #e2e5ea;
    --hover: #f2f4f7;
    --accent: #3370ff;
    --accent-ink: #ffffff;
    --accent-soft: #eef3ff;
    --bad: #f0645a;
    --good: #22a06b;
    --shadow-sm: 0 1px 2px rgba(17, 24, 39, .04);
    --shadow-lg: 0 12px 40px rgba(17, 24, 39, .12), 0 2px 6px rgba(17, 24, 39, .06);
    --scrim: rgba(17, 24, 39, .18);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
    font-size: 13px;
    -webkit-font-smoothing: antialiased;
  }
  html[data-theme="dark"] {
    color-scheme: dark;
    --bg: #0f1115;
    --card: #171a20;
    --raise: #1d2128;
    --ink: #eef0f3;
    --ink-2: #b3b9c4;
    --muted: #7d8594;
    --line: #23272f;
    --line-2: #2d323c;
    --hover: #22262e;
    --accent: #5b8cff;
    --accent-soft: #1c2742;
    --shadow-sm: none;
    --shadow-lg: 0 16px 48px rgba(0, 0, 0, .5);
    --scrim: rgba(0, 0, 0, .45);
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; background: var(--bg); color: var(--ink); line-height: 1.45; }
  button, input, select { font: inherit; color: inherit; }
  button { border: 0; background: none; padding: 0; margin: 0; cursor: pointer; text-align: inherit; }
  button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; flex: none; }
  .num { font-variant-numeric: tabular-nums; }

  .app { min-height: 100%; display: flex; flex-direction: column; }
  .bar1 { display: flex; align-items: flex-end; gap: 4px; padding: 14px 28px 0; border-bottom: 1px solid var(--line); background: var(--bg); position: sticky; top: 0; z-index: 3; }
  .tabs { display: flex; gap: 22px; overflow-x: auto; scrollbar-width: none; min-width: 0; }
  .tabs::-webkit-scrollbar { display: none; }
  .tab { position: relative; padding: 10px 0 12px; white-space: nowrap; color: var(--muted); font-weight: 500; font-size: 14px; }
  .tab:hover { color: var(--ink); }
  .tab.on { color: var(--ink); font-weight: 600; }
  .tab.on::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 2px; background: var(--ink); }
  .tab-input { margin: 6px 0 8px; width: 140px; padding: 4px 8px; border: 1px solid var(--accent); border-radius: 6px; background: var(--card); font-size: 14px; font-weight: 600; }
  .add-board { margin: 0 0 8px 10px; width: 26px; height: 26px; border-radius: 7px; display: grid; place-items: center; color: var(--muted); }
  .add-board:hover { background: var(--hover); color: var(--ink); }

  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 14px 28px 4px; position: relative; }
  .seg { display: inline-flex; padding: 2px; border-radius: 8px; background: var(--hover); }
  .seg button { padding: 4px 11px; border-radius: 6px; color: var(--ink-2); white-space: nowrap; font-weight: 500; }
  .seg button.on { background: var(--card); color: var(--ink); box-shadow: 0 1px 2px rgba(17,24,39,.08), 0 0 0 .5px rgba(17,24,39,.06); }
  .chip { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--card); }
  .chip:focus-within { border-color: var(--accent); }
  .chip span { color: var(--muted); white-space: nowrap; }
  .chip input { width: 84px; border: 0; outline: 0; background: transparent; padding: 0; }
  .chip input::placeholder { color: var(--ink-2); }
  .grow { flex: 1; }
  .sync { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; white-space: nowrap; margin-right: 4px; }
  .sync i { width: 6px; height: 6px; border-radius: 99px; background: var(--good); }
  .sync.saving i { background: var(--accent); }
  .sync.error i { background: var(--bad); }
  .btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border-radius: 8px; font-weight: 500; white-space: nowrap; }
  .btn.primary { background: var(--accent); color: var(--accent-ink); }
  .btn.primary:hover { filter: brightness(1.06); }
  .btn.plain { border: 1px solid var(--line-2); background: var(--card); }
  .btn.plain:hover { background: var(--hover); }
  .btn.icon { width: 30px; padding: 0; justify-content: center; }
  .btn.danger { color: var(--bad); }

  .menu { position: absolute; right: 28px; top: 50px; min-width: 176px; padding: 5px; border-radius: 10px; background: var(--raise); box-shadow: var(--shadow-lg); border: 1px solid var(--line); z-index: 6; }
  .menu[hidden] { display: none; }
  .menu button { display: flex; width: 100%; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 6px; white-space: nowrap; }
  .menu button:hover { background: var(--hover); }
  .menu .sep { height: 1px; background: var(--line); margin: 4px 2px; }
  .menu .danger { color: var(--bad); }
  .menu .danger.armed { background: var(--bad); color: white; }

  .canvas { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); grid-auto-rows: 56px; gap: 16px; padding: 12px 28px 20px; }
  .widget { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; padding: 16px 18px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-sm); transition: box-shadow .15s, border-color .15s; }
  .widget:hover { border-color: var(--line-2); }
  .widget.dragging { box-shadow: var(--shadow-lg); z-index: 2; opacity: .96; }
  .head { display: flex; align-items: center; gap: 8px; min-height: 22px; margin-bottom: 10px; cursor: grab; user-select: none; }
  .widget.dragging .head { cursor: grabbing; }
  .head h3 { flex: 1; min-width: 0; margin: 0; font-size: 13px; font-weight: 600; color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tools { display: flex; gap: 2px; opacity: 0; transition: opacity .12s; }
  .widget:hover .tools, .widget:focus-within .tools { opacity: 1; }
  .tools button { width: 24px; height: 24px; display: grid; place-items: center; border-radius: 6px; color: var(--muted); }
  .tools button:hover { background: var(--hover); color: var(--ink); }
  .tools button.del:hover { color: var(--bad); }
  .tools svg { width: 14px; height: 14px; }
  .body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .note { display: flex; gap: 5px; align-items: flex-start; margin: 8px 0 0; color: var(--muted); font-size: 11.5px; line-height: 1.4; }
  .note svg { width: 13px; height: 13px; margin-top: 1px; }
  .resize { position: absolute; right: 3px; bottom: 3px; width: 16px; height: 16px; cursor: nwse-resize; opacity: 0; }
  .widget:hover .resize { opacity: 1; }
  .resize::before { content: ""; position: absolute; right: 4px; bottom: 4px; width: 6px; height: 6px; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); border-bottom-right-radius: 2px; }

  .metric-btn { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; margin-top: auto; }
  .metric { font-size: 34px; line-height: 1.05; font-weight: 650; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
  .metric.muted { color: var(--muted); }
  .caption { color: var(--muted); font-size: 12px; }

  .chart { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .plot { position: relative; flex: 1; min-height: 40px; }
  .gridline { position: absolute; left: 0; right: 0; height: 0; border-top: 1px dashed var(--line); }
  .gridline.base { border-top: 1px solid var(--line-2); }
  .cols { position: absolute; inset: 0; display: flex; align-items: stretch; gap: 8px; }
  .col { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; border-radius: 6px; }
  .col:hover { background: var(--hover); }
  .col .v { font-size: 11px; color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .col .b { width: min(32px, 64%); border-radius: 5px 5px 2px 2px; background: var(--accent); }
  .col .b.bad { background: var(--bad); }
  .xaxis { display: flex; gap: 8px; padding-top: 6px; }
  .xaxis span { flex: 1; min-width: 0; text-align: center; color: var(--muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nodata { position: absolute; inset: 0 0 18px; display: grid; place-items: center; color: var(--muted); font-size: 12px; pointer-events: none; }
  .nodata span { padding: 3px 10px; border-radius: 99px; background: var(--card); }
  svg.lines { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  svg.lines polyline { stroke-width: 2; vector-effect: non-scaling-stroke; }
  .hits { position: absolute; inset: 0; display: flex; }
  .hits button { flex: 1; }
  .hits button:hover { background: linear-gradient(transparent, var(--hover)); }
  .pt { position: absolute; width: 9px; height: 9px; margin: -4.5px 0 0 -4.5px; border-radius: 50%; border: 2px solid; background: var(--card); transition: transform .12s; }
  .pt:hover { transform: scale(1.5); }
  .series-legend { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 8px; font-size: 12px; color: var(--ink-2); }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 3px; margin-right: 6px; vertical-align: 0; }

  .donut-wrap { flex: 1; min-height: 0; display: flex; align-items: center; gap: 20px; }
  .donut { position: relative; flex: none; width: min(140px, 42%); aspect-ratio: 1; border-radius: 50%; }
  .hole { position: absolute; inset: 22%; border-radius: 50%; background: var(--card); display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .hole b { font-size: 18px; font-variant-numeric: tabular-nums; }
  .hole span { font-size: 11px; color: var(--muted); }
  .legend { flex: 1; min-width: 0; max-height: 100%; overflow: auto; display: flex; flex-direction: column; }
  .legend button { display: flex; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 6px; }
  .legend button:hover { background: var(--hover); }
  .legend .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .legend .pct { color: var(--muted); font-variant-numeric: tabular-nums; }
  .legend b { font-weight: 600; font-variant-numeric: tabular-nums; min-width: 32px; text-align: right; }

  .table { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .thead, .trow { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 0 8px; }
  .thead { height: 28px; color: var(--muted); font-size: 12px; border-bottom: 1px solid var(--line); }
  .thead span:last-child { text-align: right; }
  .tbody { flex: 1; min-height: 0; overflow: auto; }
  .trow { position: relative; width: 100%; height: 34px; border-radius: 6px; }
  .trow:hover { background: var(--hover); }
  .trow .rank { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .trow .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .trow .val { font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }
  .trow > span { position: relative; z-index: 1; }
  .trow .fill { position: absolute; left: 0; top: 3px; bottom: 3px; border-radius: 6px; background: var(--accent); opacity: .09; }
  .list { flex: 1; min-height: 0; display: flex; flex-direction: column; container-type: inline-size; }
  .lhead, .lrow { display: grid; grid-template-columns: minmax(0, 2.4fr) minmax(0, 1fr) 88px minmax(0, 1.6fr) 92px; align-items: center; gap: 12px; padding: 0 8px; }
  .list.is-one .lhead, .list.is-one .lrow { grid-template-columns: minmax(0, 2.6fr) 88px minmax(0, 1.6fr) 92px; }
  .lhead { height: 28px; color: var(--muted); font-size: 12px; border-bottom: 1px solid var(--line); }
  .lbody { flex: 1; min-height: 0; overflow: auto; }
  .lrow { width: 100%; height: 38px; border-radius: 6px; }
  .lrow:hover { background: var(--hover); }
  .lrow > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lrow .name { font-weight: 500; }
  .lrow .name i { display: inline-block; width: 6px; height: 6px; margin: 0 6px 1px 0; border-radius: 99px; background: var(--bad); }
  .lrow .soft, .lrow time { color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .lrow time { color: var(--muted); font-size: 12px; }
  @container (max-width: 620px) {
    .lhead, .lrow,
    .list.is-one .lhead, .list.is-one .lrow { grid-template-columns: minmax(0, 2fr) 88px minmax(0, 1.4fr); }
    .c-src, .c-at { display: none; }
  }
  .badge { display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 8px; border-radius: 99px; font-size: 11.5px; font-weight: 500; background: var(--hover); color: var(--ink-2); vertical-align: middle; }
  .badge i { width: 6px; height: 6px; border-radius: 99px; background: currentColor; }
  .badge.run { background: var(--accent-soft); color: var(--accent); }
  .badge.ok { background: rgba(34, 160, 107, .12); color: var(--good); }
  .badge.bad { background: rgba(240, 100, 90, .13); color: var(--bad); }
  .badge.wait { background: rgba(230, 150, 20, .14); color: #c27c00; }
  .badge.none { background: transparent; color: var(--muted); padding: 0; }
  .lrow .run-cell { display: flex; align-items: center; gap: 8px; }
  .pager { display: flex; align-items: center; gap: 4px; padding-top: 8px; margin-top: 4px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
  .pager button { width: 26px; height: 26px; display: grid; place-items: center; border-radius: 6px; color: var(--ink-2); }
  .pager button:hover:not(:disabled) { background: var(--hover); color: var(--ink); }
  .pager button:disabled { opacity: .35; cursor: default; }
  .pager b { color: var(--ink-2); font-weight: 500; }
  .blank { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--muted); font-size: 12px; }
  .blank svg { width: 22px; height: 22px; opacity: .6; }

  .empty-board { grid-column: 1 / -1; grid-row: span 6; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; border: 1.5px dashed var(--line-2); border-radius: 14px; color: var(--muted); }
  .empty-board h2 { margin: 0; font-size: 16px; color: var(--ink); font-weight: 600; }
  .empty-board p { margin: 0; }
  .loading { grid-column: 1 / -1; grid-row: span 4; display: grid; place-items: center; color: var(--muted); }

  .scrim { position: fixed; inset: 0; background: var(--scrim); z-index: 8; opacity: 0; pointer-events: none; transition: opacity .18s; }
  .scrim.on { opacity: 1; pointer-events: auto; }
  .panel { position: fixed; top: 0; right: 0; bottom: 0; width: min(420px, 92vw); background: var(--raise); box-shadow: var(--shadow-lg); z-index: 9; display: flex; flex-direction: column; transform: translateX(104%); transition: transform .22s cubic-bezier(.2,.8,.2,1); }
  .panel:not(.on) { visibility: hidden; transition: transform .22s, visibility 0s .22s; }
  .panel.on { transform: none; }
  .panel-head { display: flex; align-items: center; gap: 8px; padding: 18px 22px 14px; border-bottom: 1px solid var(--line); }
  .panel-head h2 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; }
  .panel-body { flex: 1; overflow: auto; padding: 18px 22px; }
  .panel-foot { display: flex; align-items: center; gap: 8px; padding: 14px 22px; border-top: 1px solid var(--line); }
  .close { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 7px; color: var(--muted); }
  .close:hover { background: var(--hover); color: var(--ink); }
  .section { margin-bottom: 20px; }
  .section > label, .section > .label { display: block; margin-bottom: 8px; color: var(--ink-2); font-size: 12px; font-weight: 600; }
  .types { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .types button { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 12px 0 10px; border: 1px solid var(--line-2); border-radius: 10px; color: var(--ink-2); font-size: 12px; }
  .types button:hover { background: var(--hover); }
  .types button.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
  .types svg { width: 20px; height: 20px; }
  .types .n { font-size: 15px; font-weight: 700; line-height: 20px; }
  .select, .text { width: 100%; height: 34px; padding: 0 10px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--card); }
  .seg.full { display: flex; }
  .seg.full button { flex: 1; text-align: center; }
  .toggle { display: flex; align-items: center; gap: 10px; cursor: pointer; color: var(--ink); font-weight: 400 !important; }
  .toggle input { width: 16px; height: 16px; accent-color: var(--accent); }
  .toggle + .toggle { margin-top: 10px; }
  .hint { margin-left: 8px; color: var(--muted); font-weight: 400; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .pills button { height: 28px; padding: 0 11px; border: 1px solid var(--line-2); border-radius: 99px; color: var(--ink-2); white-space: nowrap; }
  .pills button:hover { background: var(--hover); }
  .pills button.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
  .head:has(.conds) h3 { flex: 0 1 auto; }
  .conds { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 12px; }
  .lsearch { width: 190px; height: 28px; padding: 0 10px; border: 1px solid var(--line-2); border-radius: 7px; background: var(--bg); cursor: text; }
  .lsearch:focus { border-color: var(--accent); outline: 0; background: var(--card); }
  .preview { height: 210px; display: flex; flex-direction: column; padding: 14px 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
  .preview .head { cursor: default; }
  [hidden] { display: none !important; }

  .detail-list button { display: flex; width: 100%; align-items: center; gap: 12px; padding: 10px 8px; border-radius: 8px; border-bottom: 1px solid var(--line); }
  .detail-list button:hover { background: var(--hover); }
  .detail-list .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .detail-list time { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

  .toast { position: fixed; left: 50%; bottom: 24px; transform: translate(-50%, 20px); display: flex; align-items: center; gap: 14px; padding: 10px 14px 10px 16px; border-radius: 10px; background: #1f2329; color: #fff; box-shadow: var(--shadow-lg); opacity: 0; pointer-events: none; transition: all .18s; z-index: 12; }
  .toast.on { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
  .toast button { color: #8fb1ff; font-weight: 600; }
</style>
<body>
<div class="app">
  <header class="bar1">
    <nav class="tabs" id="tabs"></nav>
    <button class="add-board" id="new-board" type="button" title="新建看板"></button>
  </header>
  <div class="toolbar">
    <div class="seg" id="preset">
      <button type="button" data-preset="today">今天</button>
      <button type="button" data-preset="last_7_days">近 7 天</button>
      <button type="button" data-preset="last_30_days">近 30 天</button>
    </div>
    <label class="chip"><span>渠道</span><input id="channel" placeholder="全部"></label>
    <label class="chip"><span>链路</span><input id="recipe" placeholder="全部"></label>
    <div class="grow"></div>
    <span class="sync" id="sync"></span>
    <button class="btn primary" id="add" type="button"></button>
    <button class="btn plain icon" id="more" type="button" title="更多"></button>
    <div class="menu" id="menu" hidden></div>
  </div>
  <div class="canvas" id="canvas"><div class="loading">加载中…</div></div>
</div>

<div class="scrim" id="scrim"></div>
<aside class="panel" id="drawer">
  <div class="panel-head"><h2 id="drawer-title">添加组件</h2><button class="close" data-close type="button"></button></div>
  <div class="panel-body">
    <div class="section"><div class="label">图表类型</div><div class="types" id="types"></div></div>
    <div class="section" id="f-measure"><label for="d-measure">指标</label><select class="select" id="d-measure"></select></div>
    <div class="section" id="f-lsource"><label for="d-lsource">渠道</label><select class="select" id="d-lsource"></select></div>
    <div class="section" id="f-lsort"><div class="label">排序</div>
      <div class="seg full" id="d-lsort"><button type="button" data-v="last_activity">最近活动</button><button type="button" data-v="last_run">最近运行</button></div>
    </div>
    <div class="section" id="f-litem"><div class="label">编排状态<span class="hint">不选即全部</span></div><div class="pills" id="d-litem"></div></div>
    <div class="section" id="f-lrun"><div class="label">最近运行<span class="hint">不选即全部</span></div><div class="pills" id="d-lrun"></div></div>
    <div class="section" id="f-lrange">
      <label class="toggle"><input id="d-lunreplied" type="checkbox">只看未回复的会话</label>
      <label class="toggle"><input id="d-lrange" type="checkbox">只列所选时间内有活动的会话</label>
    </div>
    <div class="section" id="f-mode"><div class="label">拆分方式</div>
      <div class="seg full" id="d-mode"><button type="button" data-v="grain">按时间</button><button type="button" data-v="split">按维度</button></div>
    </div>
    <div class="section" id="f-split"><label for="d-split">维度</label><select class="select" id="d-split"></select></div>
    <div class="section" id="f-grain"><div class="label">时间粒度</div>
      <div class="seg full" id="d-grain"><button type="button" data-v="day">日</button><button type="button" data-v="week">周</button><button type="button" data-v="month">月</button></div>
    </div>
    <div class="section" id="f-list"><label class="toggle"><input id="d-list" type="checkbox">逐条列出记录，不汇总</label></div>
    <div class="section" id="f-title"><label for="d-title">标题</label><input class="text" id="d-title"></div>
    <div class="section"><div class="label">预览</div><div class="preview" id="preview"></div></div>
  </div>
  <div class="panel-foot">
    <button class="btn danger" id="d-delete" type="button">移除组件</button>
    <div class="grow"></div>
    <button class="btn plain" data-close type="button">取消</button>
    <button class="btn primary" id="d-apply" type="button">完成</button>
  </div>
</aside>
<aside class="panel" id="sheet">
  <div class="panel-head"><h2 id="sheet-title">明细</h2><button class="close" data-close type="button"></button></div>
  <div class="panel-body"><div class="detail-list" id="sheet-body"></div></div>
</aside>
<div class="toast" id="toast"><span id="toast-text"></span><button id="toast-action" type="button"></button></div>

<script>
const ICON = {
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5.5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18.5" cy="12" r="1"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 7V4.5h4V7M6.5 7l1 13h9l1-13"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  bar: '<svg viewBox="0 0 24 24"><path d="M5 20v-7M10 20V5M15 20v-10M20 20v-4"/></svg>',
  line: '<svg viewBox="0 0 24 24"><path d="M3 17l5.5-6 4 3.5L21 6"/></svg>',
  pie: '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/></svg>',
  table: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 10h17M3.5 14.5h17M9 5v14"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>',
  rename: '<svg viewBox="0 0 24 24"><path d="M4 7V5h16v2M12 5v14M9 19h6"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5"/><path d="M4 4v4.5h4.5"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.75" cy="6.5" r=".9"/><circle cx="4.75" cy="12" r=".9"/><circle cx="4.75" cy="17.5" r=".9"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M14.5 6l-6 6 6 6"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9.5 6l6 6-6 6"/></svg>'
};
const TYPES = [["number", "指标卡"], ["bar", "柱状图"], ["line", "折线图"], ["pie", "饼图"], ["table", "表格"], ["list", "分页列表"]];
const LIST_MEASURE = "orchestration";
const ITEM_STATUS = { open: ["待处理", ""], running: ["进行中", "run"], waiting_human: ["等人工", "wait"], done: ["已完成", "ok"], failed: ["失败", "bad"], skipped: ["已跳过", ""] };
const RUN_STATUS = { running: ["运行中", "run"], waiting_human: ["等人工", "wait"], completed: ["成功", "ok"], failed: ["失败", "bad"], cancelled: ["已取消", ""] };
const SOURCE_LABEL = { "crm-delivery": "CRM 交付订单", "crm-project": "CRM 项目", feishu: "飞书" };
const ITEM_FILTERS = [["none", "未编排"], ["open", "待处理"], ["running", "进行中"], ["waiting_human", "等人工"], ["done", "已完成"], ["failed", "失败"], ["skipped", "已跳过"]];
const RUN_FILTERS = [["none", "没有运行"], ["running", "运行中"], ["waiting_human", "等人工"], ["completed", "成功"], ["failed", "失败"], ["cancelled", "已取消"]];
const listOffsets = {};
const listKeywords = {};
const listTickets = {};
const MEASURES = [
  ["run_count", "运行次数", "work_runs", true],
  ["failure_rate", "失败率", "work_runs", false],
  ["failed_count", "已失败次数", "work_runs", true],
  ["first_response_median", "首次响应中位数", "conversations", false],
  ["first_response_p90", "首次响应 P90", "conversations", false],
  ["unanswered_count", "没有回复的会话", "conversations", true],
  ["unreplied_count", "当前未回复", "conversations", true],
  ["inbound_count", "入站消息", "messages", true]
];
const DATASET_LABEL = { work_runs: "自动化运行", conversations: "会话", messages: "消息" };
const DIMS = {
  work_runs: [["recipe_id", "链路"], ["executor_type", "执行器"], ["trigger_kind", "触发方式"], ["status", "状态"], ["channel", "渠道"]],
  conversations: [["source", "渠道"]],
  messages: [["direction", "方向"]]
};
const RANGE_LABEL = { today: "今天", last_7_days: "近 7 天", last_30_days: "近 30 天" };
const COLORS = ["#3370ff", "#36c2b4", "#ffb340", "#8a6cff", "#f2785c", "#3cb371", "#e8618c", "#9aa3b2"];
const ROW = 56;
const GAP = 16;
const params = new URLSearchParams(location.search);
const urlRecipe = params.get("recipe_id") || "";
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const $ = function (selector) { return document.querySelector(selector); };

let boards = [];
let current = null;
let status = {};
let draftComponent = null;
let creating = false;
let renamingId = null;
let deleteArmed = false;
let saveState = "saved";
let saveTimer = null;
let previewTimer = null;
let toastTimer = null;
let queryToken = 0;

function meta(measure) { return MEASURES.filter(function (row) { return row[0] === measure; })[0]; }
function labelOf(measure) { const row = meta(measure); return row ? row[1] : measure === LIST_MEASURE ? "会话编排列表" : measure; }
function sourceLabel(source) { return SOURCE_LABEL[source] || source || "—"; }
function listScope(component) {
  return (component && component.source) || (current && current.filter && current.filter.channel) || "";
}
function listKey(componentId) {
  return (current ? current.id : "") + ":" + componentId;
}
function resetListPages() {
  if (!current) return;
  current.components.forEach(function (component) {
    if (component.presentation === "list") listOffsets[listKey(component.id)] = 0;
  });
}
function listHeading(component) {
  const channel = listScope(component);
  return channel ? sourceLabel(channel) : "全部渠道";
}
function badge(map, status, empty) {
  if (!status) return '<span class="badge none">' + esc(empty) + "</span>";
  const known = map[status] || [status, ""];
  return '<span class="badge ' + known[1] + '"><i></i>' + esc(known[0]) + "</span>";
}
function datasetOf(measure) { const row = meta(measure); return row ? row[2] : "work_runs"; }
function additive(measure) { const row = meta(measure); return row ? row[3] : false; }
function dimLabel(dataset, split) {
  const row = (DIMS[dataset] || []).filter(function (dim) { return dim[0] === split; })[0];
  return row ? row[1] : "记录";
}
function esc(value) { return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]; }); }
function fmt(measure, value, style) {
  if (style === "empty" || value == null) return "—";
  if (measure === "failure_rate") return (Math.round(value * 1000) / 10) + "%";
  if (String(measure).indexOf("response") >= 0) {
    const seconds = Math.round(value / 1000);
    if (seconds < 90) return seconds + " 秒";
    const minutes = Math.round(seconds / 60);
    if (minutes < 90) return minutes + " 分钟";
    return (Math.round(minutes / 6) / 10) + " 小时";
  }
  return Number(value).toLocaleString("zh-CN");
}
function axisLabel(label) {
  const parts = String(label).split("-");
  if (parts.length === 3 && parts[0].length === 4) return Number(parts[1]) + "/" + Number(parts[2]);
  if (parts.length === 2 && parts[0].length === 4) return Number(parts[1]) + "月";
  return String(label);
}
function clock(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "";
  const sameDay = new Date().toDateString() === date.toDateString();
  return sameDay
    ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
async function api(path, method, body) {
  const response = await fetch(path, {
    method: method || "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  if (response.status === 204) return {};
  const parsed = await response.json().catch(function () { return {}; });
  if (!response.ok && !parsed.error) parsed.error = "请求失败（" + response.status + "）";
  return parsed;
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme && theme.mode === "dark" ? "dark" : "light";
}
if (window.regenic) {
  applyTheme(window.regenic.theme());
  window.regenic.onThemeChange(applyTheme);
}

$("#new-board").innerHTML = ICON.plus;
$("#add").innerHTML = ICON.plus + "<span>添加组件</span>";
$("#more").innerHTML = ICON.more;
document.querySelectorAll("[data-close]").forEach(function (button) { button.innerHTML = button.textContent ? button.textContent : ICON.close; button.onclick = closePanels; });
$("#types").innerHTML = TYPES.map(function (type) {
  const glyph = type[0] === "number" ? '<span class="n">12</span>' : ICON[type[0]];
  return '<button type="button" data-type="' + type[0] + '">' + glyph + "<span>" + type[1] + "</span></button>";
}).join("");

async function boot() {
  status = await api("/api/status");
  if (status.rebuilding) {
    paintSync();
    $("#canvas").innerHTML = '<div class="loading">' + esc(status.progress || "正在整理数据") + "，完成后显示看板</div>";
    setTimeout(boot, 1500);
    return;
  }
  boards = await api("/api/boards");
  boards.forEach(function (board) { board._savedRecipe = board.filter.recipe_id || ""; });
  const wanted = (current && current.id) || params.get("board") || "automation";
  current = boards.filter(function (board) { return board.id === wanted; })[0] || boards[0];
  if (urlRecipe && !current.filter.recipe_id) current.filter.recipe_id = urlRecipe;
  paintChrome();
  await query();
}

function paintSync() {
  const node = $("#sync");
  node.className = "sync" + (saveState === "saving" ? " saving" : saveState === "error" ? " error" : "");
  let text = status.rebuilding ? "正在整理数据" : "已同步 " + clock(status.caught_up_at);
  if (saveState === "saving") text = "保存中…";
  if (saveState === "error") text = "保存失败";
  node.innerHTML = "<i></i>" + esc(text);
}

function paintChrome() {
  $("#tabs").innerHTML = boards.map(function (board) {
    if (board.id === renamingId) return '<input class="tab-input" id="rename" value="' + esc(board.title) + '">';
    return '<button type="button" class="tab' + (board.id === current.id ? " on" : "") + '" data-id="' + esc(board.id) + '" title="双击重命名">' + esc(board.title) + "</button>";
  }).join("");
  document.querySelectorAll(".tab").forEach(function (tab) {
    tab.onclick = function () {
      if (tab.dataset.id === current.id) return;
      current = boards.filter(function (board) { return board.id === tab.dataset.id; })[0];
      paintChrome();
      query();
    };
    tab.ondblclick = function () { startRename(tab.dataset.id); };
  });
  const rename = $("#rename");
  if (rename) {
    rename.focus();
    rename.select();
    const done = function (commit) {
      if (renamingId === null) return;
      const board = boards.filter(function (item) { return item.id === renamingId; })[0];
      renamingId = null;
      if (commit && board && rename.value.trim() && rename.value.trim() !== board.title) {
        board.title = rename.value.trim();
        persist();
      }
      paintChrome();
    };
    rename.onkeydown = function (event) {
      if (event.key === "Enter") done(true);
      if (event.key === "Escape") done(false);
    };
    rename.onblur = function () { done(true); };
  }
  document.querySelectorAll("#preset button").forEach(function (button) {
    const range = current.filter.range || {};
    button.classList.toggle("on", range.kind !== "absolute" && range.preset === button.dataset.preset);
    button.onclick = function () {
      current.filter.range = { kind: "relative", preset: button.dataset.preset };
      resetListPages();
      persist();
      paintChrome();
      query();
    };
  });
  $("#channel").value = current.filter.channel || "";
  $("#recipe").value = current.filter.recipe_id || "";
  paintSync();
}

function startRename(id) {
  renamingId = id;
  closeMenu();
  paintChrome();
}

function draft() {
  return {
    id: current.id,
    title: current.title,
    builtin: current.builtin,
    filter: {
      range: current.filter.range || { kind: "relative", preset: "last_7_days" },
      timezone: localZone,
      channel: current.filter.channel || "",
      recipe_id: current.filter.recipe_id || ""
    },
    components: current.components,
    layout: current.layout
  };
}

function persist() {
  saveState = "saving";
  paintSync();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}
async function saveNow() {
  const body = draft();
  const saved = boards.filter(function (board) { return board.id === body.id; })[0];
  if (urlRecipe && body.filter.recipe_id === urlRecipe && !(saved && saved._savedRecipe === urlRecipe)) body.filter.recipe_id = "";
  const result = await api("/api/boards/" + encodeURIComponent(body.id), "PUT", body);
  if (result.error) {
    saveState = "error";
    toast(result.error);
  } else {
    saveState = "saved";
    if (saved) saved._savedRecipe = result.filter && result.filter.recipe_id;
  }
  paintSync();
}

async function query() {
  const token = ++queryToken;
  const tickets = {};
  current.components.forEach(function (component) {
    if (component.presentation === "list") tickets[component.id] = listTickets[listKey(component.id)] || 0;
  });
  const body = draft();
  body.list_views = listViews();
  const result = await api("/api/query", "POST", body);
  if (token !== queryToken) return;
  if (result.rebuilding) return boot();
  if (result.error) {
    toast(result.error);
    return;
  }
  render(result, tickets);
}

function listViews() {
  const views = {};
  if (!current) return views;
  current.components.forEach(function (component) {
    if (component.presentation !== "list") return;
    const key = listKey(component.id);
    const offset = listOffsets[key] || 0;
    const title = listKeywords[key] || "";
    if (!offset && !title) return;
    views[component.id] = { offset: offset, filters: title ? { title: title } : {} };
  });
  return views;
}

function render(result, tickets) {
  const byId = {};
  (result.components || []).forEach(function (item) { byId[item.id] = item.result; });
  const canvas = $("#canvas");
  canvas.innerHTML = "";
  if (!current.components.length) {
    canvas.innerHTML = '<div class="empty-board"><h2>从一个图表开始</h2><p>选一个图形和指标，放到这块看板上。</p><button class="btn primary" type="button" id="empty-add">' + ICON.plus + "<span>添加组件</span></button></div>";
    $("#empty-add").onclick = function () { openDrawer(null); };
    return;
  }
  const started = tickets || {};
  current.layout.forEach(function (cell) {
    const component = current.components.filter(function (item) { return item.id === cell.component_id; })[0];
    if (!component) return;
    const key = listKey(component.id);
    const moved = component.presentation === "list" && (listTickets[key] || 0) !== (started[component.id] || 0);
    const data = moved ? { loading: true } : (byId[component.id] || {});
    const card = document.createElement("article");
    card.className = "widget";
    place(card, cell);
    card.innerHTML = cardHtml(component, data, true);
    bindChart(card, component);
    if (component.presentation === "list") {
      bindPager(card, component);
      bindSearch(card, component);
      if (moved) loadPage(card, component, listOffsets[key] || 0);
    }
    bindMove(card, cell);
    card.querySelector("[data-act=edit]").onclick = function () { openDrawer(component); };
    card.querySelector("[data-act=remove]").onclick = function () { removeComponent(component); };
    canvas.appendChild(card);
  });
}
function place(card, cell) {
  card.style.gridColumn = (cell.x + 1) + " / span " + cell.w;
  card.style.gridRow = (cell.y + 1) + " / span " + cell.h;
}
function cardHtml(component, data, withTools) {
  const tools = withTools
    ? '<div class="tools"><button type="button" data-act="edit" title="编辑">' + ICON.edit + '</button><button type="button" class="del" data-act="remove" title="移除">' + ICON.trash + "</button></div>"
    : "";
  const conditions = component.presentation === "list" ? listConditions(component) : "";
  const list = component.presentation === "list"
    ? (conditions ? '<span class="conds" title="' + esc(conditions) + '">' + esc(conditions) + "</span>" : "") +
      (withTools ? '<input class="lsearch" type="search" placeholder="搜索会话" value="' + esc(listKeywords[listKey(component.id)] || "") + '">' : "")
    : "";
  const heading = component.presentation === "list" ? listHeading(component) : (component.title || labelOf(component.measure));
  return '<header class="head"><h3>' + esc(heading) + "</h3>" + list + tools + "</header>" +
    '<div class="body">' + chartHtml(component, data) + "</div>" +
    (data.note ? '<p class="note">' + ICON.info + "<span>" + esc(data.note) + "</span></p>" : "") +
    (withTools ? '<span class="resize" title="拖动调整大小"></span>' : "");
}

function blank(text) { return '<div class="blank">' + ICON.bar + "<span>" + esc(text) + "</span></div>"; }

function chartHtml(component, data) {
  if (data.loading) return blank("加载中…");
  if (data.error) return blank(data.error);
  if (component.presentation === "number") {
    const value = data.style === "zero" ? 0 : data.value;
    const muted = data.style === "empty" || data.style === "zero" || value == null;
    const range = current.filter.range || {};
    const caption = component.measure === "unreplied_count" ? "当前" : (RANGE_LABEL[range.preset] || "所选时间");
    return '<button type="button" class="metric-btn" data-key="all"><span class="metric' + (muted ? " muted" : "") + '">' + esc(fmt(component.measure, value, data.style)) + '</span><span class="caption">' + esc(caption) + "</span></button>";
  }
  if (component.presentation === "pie") return donutHtml(component, data.buckets || []);
  if (component.presentation === "table") return tableHtml(component, data.rows || []);
  if (component.presentation === "list") return listHtml(data, Boolean(listScope(component)));
  if (data.series) return lineHtml(component, data.series);
  if (data.buckets) return barsHtml(component, data.buckets);
  return blank("没有可显示的数据");
}

function gridlines() {
  return '<i class="gridline" style="top:0"></i><i class="gridline" style="top:33%"></i><i class="gridline" style="top:66%"></i><i class="gridline base" style="bottom:0"></i>';
}
function xaxis(labels) {
  const step = Math.max(1, Math.ceil(labels.length / 10));
  return '<div class="xaxis">' + labels.map(function (label, index) {
    return "<span>" + (index % step === 0 ? esc(axisLabel(label)) : "") + "</span>";
  }).join("") + "</div>";
}

function barsHtml(component, buckets) {
  const max = Math.max.apply(null, [0].concat(buckets.map(function (bucket) { return bucket.value || 0; })));
  const empty = max === 0;
  const showValues = !empty && buckets.length <= 14;
  const cls = component.measure === "failed_count" ? "b bad" : "b";
  const cols = buckets.map(function (bucket) {
    const height = empty || bucket.value == null ? 0 : Math.max(2, (bucket.value / max) * 86);
    const value = fmt(component.measure, bucket.value, bucket.style);
    return '<button type="button" class="col" data-key="' + esc(bucket.key) + '" title="' + esc(bucket.label + "：" + value) + '">' +
      (showValues ? '<span class="v">' + esc(value) + "</span>" : "") +
      (height ? '<span class="' + cls + '" style="height:' + height + '%"></span>' : "") + "</button>";
  }).join("");
  return '<div class="chart"><div class="plot">' + gridlines() + '<div class="cols">' + cols + "</div></div>" +
    xaxis(buckets.map(function (bucket) { return bucket.label; })) +
    (empty ? '<div class="nodata"><span>这段时间没有数据</span></div>' : "") + "</div>";
}

function lineHtml(component, series) {
  let max = 0;
  series.forEach(function (line) { line.points.forEach(function (point) { if ((point.value || 0) > max) max = point.value; }); });
  const empty = max === 0;
  const scale = max || 1;
  const first = series[0] ? series[0].points : [];
  const count = first.length;
  const xOf = function (index) { return count <= 1 ? 50 : (index / (count - 1)) * 100; };
  const yOf = function (value) { return 100 - (value / scale) * 88; };
  const shapes = series.map(function (line, index) {
    const color = COLORS[index % COLORS.length];
    const segments = [];
    let run = [];
    line.points.forEach(function (point, pointIndex) {
      if (point.value == null) { if (run.length) segments.push(run); run = []; return; }
      run.push([xOf(pointIndex), yOf(point.value)]);
    });
    if (run.length) segments.push(run);
    return segments.map(function (segment) {
      const points = segment.map(function (pair) { return pair[0] + "," + pair[1]; }).join(" ");
      const area = series.length === 1 && segment.length > 1
        ? '<polygon fill="' + color + '" fill-opacity=".10" stroke="none" points="' + segment[0][0] + ",100 " + points + " " + segment[segment.length - 1][0] + ',100"/>'
        : "";
      return area + '<polyline fill="none" stroke="' + color + '" points="' + points + '"/>';
    }).join("");
  }).join("");
  const legend = series.length > 1
    ? '<div class="series-legend">' + series.map(function (line, index) {
        return '<span><i class="dot" style="background:' + COLORS[index % COLORS.length] + '"></i>' + esc(line.label) + "</span>";
      }).join("") + "</div>"
    : "";
  let hits = "";
  if (series.length === 1) {
    hits = '<div class="hits">' + first.map(function (point) {
      return '<button type="button" data-key="' + esc(point.key) + '" data-series="' + esc(series[0].key) + '" title="' + esc(point.label + "：" + fmt(component.measure, point.value, point.style)) + '"></button>';
    }).join("") + "</div>";
  } else if (!empty) {
    hits = series.map(function (line, index) {
      return line.points.map(function (point, pointIndex) {
        if (point.value == null) return "";
        return '<button type="button" class="pt" style="left:' + xOf(pointIndex) + "%;top:" + yOf(point.value) + "%;border-color:" + COLORS[index % COLORS.length] + '" data-key="' + esc(point.key) + '" data-series="' + esc(line.key) + '" title="' + esc(line.label + " · " + point.label + "：" + fmt(component.measure, point.value, point.style)) + '"></button>';
      }).join("");
    }).join("");
  }
  return legend + '<div class="chart"><div class="plot">' + gridlines() +
    (empty ? "" : '<svg class="lines" viewBox="0 0 100 100" preserveAspectRatio="none">' + shapes + "</svg>") +
    hits + "</div>" +
    xaxis(first.map(function (point) { return point.label; })) +
    (empty ? '<div class="nodata"><span>这段时间没有数据</span></div>' : "") + "</div>";
}

function donutHtml(component, buckets) {
  const total = buckets.reduce(function (sum, bucket) { return sum + (bucket.value || 0); }, 0);
  if (!total) return blank("这段时间没有数据");
  let cursor = 0;
  const stops = buckets.map(function (bucket, index) {
    const start = cursor;
    cursor += ((bucket.value || 0) / total) * 100;
    return COLORS[index % COLORS.length] + " " + start + "% " + cursor + "%";
  }).join(", ");
  const legend = buckets.map(function (bucket, index) {
    const pct = Math.round(((bucket.value || 0) / total) * 1000) / 10;
    return '<button type="button" data-key="' + esc(bucket.key) + '"><i class="dot" style="background:' + COLORS[index % COLORS.length] + '"></i><span class="lbl">' + esc(bucket.label) + '</span><span class="pct">' + pct + "%</span><b>" + esc(fmt(component.measure, bucket.value, bucket.style)) + "</b></button>";
  }).join("");
  return '<div class="donut-wrap"><div class="donut" style="background:conic-gradient(' + stops + ')"><div class="hole"><b>' + esc(fmt(component.measure, total)) + '</b><span>合计</span></div></div><div class="legend">' + legend + "</div></div>";
}

function tableHtml(component, rows) {
  if (!rows.length) return blank(component.measure === "unreplied_count" ? "现在没有未回复的会话" : "这段时间没有数据");
  const max = Math.max.apply(null, [0].concat(rows.map(function (row) { return row.value || 0; })));
  const showFill = !component.list_records && max > 0;
  return '<div class="table"><div class="thead"><span>#</span><span>' + esc(component.list_records ? "记录" : dimLabel(component.dataset, component.split)) + "</span><span>" + esc(labelOf(component.measure)) + '</span></div><div class="tbody">' +
    rows.map(function (row, index) {
      const fill = showFill && row.value ? '<i class="fill" style="width:' + ((row.value / max) * 100) + '%"></i>' : "";
      return '<button type="button" class="trow" data-key="' + esc(row.key) + '" data-target="' + esc(row.target || "") + '" data-id="' + esc(row.record_id || "") + '" data-thread="' + esc(row.thread_id || "") + '"><span class="rank">' + (index + 1) + '</span><span class="lbl">' + esc(row.label) + '</span><span class="val">' + esc(fmt(component.measure, row.value, row.value == null ? "empty" : "value")) + "</span>" + fill + "</button>";
    }).join("") + "</div></div>";
}

function listHtml(data, oneChannel) {
  const rows = data.rows || [];
  const total = data.total || 0;
  if (!total) return blank("没有符合条件的会话");
  const offset = data.offset || 0;
  const limit = data.limit || 20;
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.floor(offset / limit) + 1;
  return '<div class="list' + (oneChannel ? " is-one" : "") + '"><div class="lhead"><span>会话</span>' + (oneChannel ? "" : '<span class="c-src">渠道</span>') + '<span>编排状态</span><span>最近运行</span><span class="c-at">最近活动</span></div><div class="lbody">' +
    rows.map(function (row) {
      return '<button type="button" class="lrow" data-key="' + esc(row.key) + '" data-target="thread" data-id="' + esc(row.record_id) + '" title="' + esc(row.label) + '">' +
        '<span class="name">' + (row.unreplied ? '<i title="未回复"></i>' : "") + esc(row.label) + "</span>" +
        (oneChannel ? "" : '<span class="soft c-src">' + esc(sourceLabel(row.source)) + "</span>") +
        "<span>" + badge(ITEM_STATUS, row.item_status, "未编排") + "</span>" +
        '<span class="run-cell">' + badge(RUN_STATUS, row.run_status, "—") + (row.run_at ? "<time>" + esc(clock(row.run_at)) + "</time>" : "") + "</span>" +
        '<time class="c-at">' + esc(clock(row.last_activity_at)) + "</time></button>";
    }).join("") + "</div>" +
    '<div class="pager"><span class="num"><b>' + (offset + 1) + "–" + Math.min(offset + limit, total) + "</b> · 共 " + total.toLocaleString("zh-CN") + " 条</span>" +
    '<div class="grow"></div><span class="num">' + page + " / " + pages + "</span>" +
    '<button type="button" data-page="' + (offset - limit) + '" title="上一页"' + (offset <= 0 ? " disabled" : "") + ">" + ICON.prev + "</button>" +
    '<button type="button" data-page="' + (offset + limit) + '" title="下一页"' + (offset + limit >= total ? " disabled" : "") + ">" + ICON.next + "</button></div></div>";
}

function listConditions(component) {
  const parts = [];
  const pick = function (table, values, prefix) {
    return table.filter(function (row) { return (values || []).indexOf(row[0]) >= 0; }).map(function (row) { return prefix + row[1]; });
  };
  parts.push.apply(parts, pick(ITEM_FILTERS, component.item_statuses, ""));
  parts.push.apply(parts, pick(RUN_FILTERS, component.run_statuses, "运行"));
  if (component.unreplied_only) parts.push("未回复");
  if (component.in_range) parts.push("所选时间内有活动");
  return parts.join(" · ");
}

function bindSearch(card, component) {
  const input = card.querySelector(".lsearch");
  if (!input) return;
  let timer = null;
  input.oninput = function () {
    clearTimeout(timer);
    timer = setTimeout(function () {
      listKeywords[listKey(component.id)] = input.value.trim();
      loadPage(card, component, 0);
    }, 300);
  };
}

function bindPager(card, component) {
  card.querySelectorAll("[data-page]").forEach(function (button) {
    button.onclick = function (event) {
      event.stopPropagation();
      loadPage(card, component, Number(button.dataset.page));
    };
  });
}

async function loadPage(card, component, offset) {
  const key = listKey(component.id);
  listOffsets[key] = Math.max(0, offset);
  const ticket = (listTickets[key] = (listTickets[key] || 0) + 1);
  const keyword = listKeywords[key] || "";
  const result = await api("/api/list", "POST", Object.assign({
    component_id: component.id,
    offset: listOffsets[key],
    filters: keyword ? { title: keyword } : {}
  }, draft()));
  if (listTickets[key] !== ticket || !card.isConnected) return;
  if (result.rebuilding) return;
  if (result.error) {
    toast(result.error);
    return;
  }
  listOffsets[key] = result.offset || 0;
  card.querySelector(".body").innerHTML = chartHtml(component, result);
  bindChart(card, component);
  bindPager(card, component);
}

function bindChart(card, component) {
  card.querySelectorAll("[data-key]").forEach(function (node) {
    node.onclick = function (event) {
      event.stopPropagation();
      if (node.dataset.target && node.dataset.id && window.regenic) {
        window.regenic.openRecord({ target: node.dataset.target, record_id: node.dataset.id, thread_id: node.dataset.thread || undefined });
        return;
      }
      openDetail(component, node.dataset.key, node.dataset.series || "");
    };
  });
}

function fits(id, x, y, w, h) {
  if (x < 0 || y < 0 || w < 3 || h < 2 || x + w > 12) return false;
  return current.layout.every(function (cell) {
    if (cell.component_id === id) return true;
    return x + w <= cell.x || cell.x + cell.w <= x || y + h <= cell.y || cell.y + cell.h <= y;
  });
}
function freeSlot(w, h) {
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x + w <= 12; x += 1) {
      if (fits("", x, y, w, h)) return { x: x, y: y };
    }
  }
  return { x: 0, y: 0 };
}
function drag(handle, card, onMove) {
  handle.onpointerdown = function (event) {
    if (event.button !== 0 || (handle.classList.contains("head") && event.target.closest("button, input"))) return;
    event.preventDefault();
    event.stopPropagation();
    const start = { px: event.clientX, py: event.clientY };
    const colWidth = ($("#canvas").getBoundingClientRect().width - 56 + GAP) / 12;
    let moved = false;
    handle.setPointerCapture(event.pointerId);
    card.classList.add("dragging");
    handle.onpointermove = function (move) {
      const dx = Math.round((move.clientX - start.px) / colWidth);
      const dy = Math.round((move.clientY - start.py) / (ROW + GAP));
      if (onMove(dx, dy)) moved = true;
    };
    handle.onpointerup = function () {
      handle.onpointermove = null;
      handle.onpointerup = null;
      card.classList.remove("dragging");
      onMove.commit();
      if (moved) persist();
    };
  };
}
function bindMove(card, cell) {
  const origin = {};
  const move = function (dx, dy) {
    if (origin.x === undefined) { origin.x = cell.x; origin.y = cell.y; }
    const x = origin.x + dx;
    const y = origin.y + dy;
    if ((x === cell.x && y === cell.y) || !fits(cell.component_id, x, y, cell.w, cell.h)) return false;
    cell.x = x; cell.y = y;
    place(card, cell);
    return true;
  };
  move.commit = function () { delete origin.x; delete origin.y; };
  drag(card.querySelector(".head"), card, move);
  const size = {};
  const resize = function (dx, dy) {
    if (size.w === undefined) { size.w = cell.w; size.h = cell.h; }
    const w = size.w + dx;
    const h = size.h + dy;
    if ((w === cell.w && h === cell.h) || !fits(cell.component_id, cell.x, cell.y, w, h)) return false;
    cell.w = w; cell.h = h;
    place(card, cell);
    return true;
  };
  resize.commit = function () { delete size.w; delete size.h; };
  drag(card.querySelector(".resize"), card, resize);
}

function removeComponent(component) {
  const before = { components: current.components.slice(), layout: current.layout.map(function (cell) { return Object.assign({}, cell); }) };
  const board = current;
  current.components = current.components.filter(function (item) { return item.id !== component.id; });
  current.layout = current.layout.filter(function (cell) { return cell.component_id !== component.id; });
  persist();
  query();
  toast("已移除「" + (component.title || labelOf(component.measure)) + "」", "撤销", function () {
    board.components = before.components;
    board.layout = before.layout;
    if (current === board) { persist(); query(); }
  });
}

function openPanel(id) {
  $("#scrim").classList.add("on");
  $(id).classList.add("on");
}
function closePanels() {
  $("#scrim").classList.remove("on");
  $("#drawer").classList.remove("on");
  $("#sheet").classList.remove("on");
}
$("#scrim").onclick = closePanels;

function openDrawer(component) {
  creating = !component;
  draftComponent = component ? JSON.parse(JSON.stringify(component)) : {
    id: "c" + Date.now().toString(16),
    title: "",
    dataset: "work_runs",
    measure: "run_count",
    presentation: "number"
  };
  sanitize(draftComponent);
  sources = null;
  $("#drawer-title").textContent = creating ? "添加组件" : "编辑组件";
  $("#d-delete").hidden = creating;
  $("#d-apply").textContent = creating ? "添加到看板" : "完成";
  paintDrawer();
  openPanel("#drawer");
}
function paintDrawer() {
  const type = draftComponent.presentation;
  document.querySelectorAll("#types button").forEach(function (button) {
    button.classList.toggle("on", button.dataset.type === type);
    button.onclick = function () {
      draftComponent.presentation = button.dataset.type;
      sanitize(draftComponent);
      paintDrawer();
    };
  });
  const groups = {};
  MEASURES.forEach(function (row) {
    if (type === "pie" && !row[3]) return;
    (groups[row[2]] = groups[row[2]] || []).push(row);
  });
  $("#d-measure").innerHTML = Object.keys(groups).map(function (dataset) {
    return '<optgroup label="' + DATASET_LABEL[dataset] + '">' + groups[dataset].map(function (row) {
      return '<option value="' + row[0] + '">' + row[1] + "</option>";
    }).join("") + "</optgroup>";
  }).join("");
  $("#d-measure").value = draftComponent.measure;
  const dims = DIMS[draftComponent.dataset] || [];
  $("#d-split").innerHTML = (type === "line" ? '<option value="">不拆分（一条线）</option>' : "") + dims.map(function (dim) {
    return '<option value="' + dim[0] + '">' + dim[1] + "</option>";
  }).join("");
  $("#d-split").value = draftComponent.split || "";
  $("#d-list").checked = draftComponent.list_records === true;
  $("#d-title").value = draftComponent.title || "";
  $("#d-title").placeholder = labelOf(draftComponent.measure);
  const isList = type === "list";
  $("#f-measure").hidden = isList;
  $("#f-mode").hidden = type !== "bar";
  $("#f-split").hidden = isList || type === "number" || (type === "bar" && !draftComponent.split) || (type === "table" && draftComponent.list_records);
  $("#f-grain").hidden = !(type === "line" || (type === "bar" && !draftComponent.split));
  $("#f-list").hidden = type !== "table";
  $("#f-title").hidden = isList;
  $("#f-lsource").hidden = !isList;
  $("#f-lsort").hidden = !isList;
  $("#f-lrange").hidden = !isList;
  $("#f-litem").hidden = !isList;
  $("#f-lrun").hidden = !isList;
  if (isList) {
    paintSources();
    paintPills("#d-litem", ITEM_FILTERS, "item_statuses");
    paintPills("#d-lrun", RUN_FILTERS, "run_statuses");
    $("#d-lrange").checked = draftComponent.in_range === true;
    $("#d-lunreplied").checked = draftComponent.unreplied_only === true;
    document.querySelectorAll("#d-lsort button").forEach(function (button) {
      button.classList.toggle("on", button.dataset.v === (draftComponent.sort || "last_activity"));
    });
  }
  document.querySelectorAll("#d-mode button").forEach(function (button) {
    button.classList.toggle("on", button.dataset.v === (draftComponent.split ? "split" : "grain"));
  });
  document.querySelectorAll("#d-grain button").forEach(function (button) {
    button.classList.toggle("on", button.dataset.v === (draftComponent.grain || "day"));
  });
  schedulePreview();
}
function sanitize(component) {
  if (component.presentation === "list") {
    component.dataset = "conversations";
    component.measure = LIST_MEASURE;
    delete component.split; delete component.grain; delete component.list_records;
    if (!component.sort) component.sort = "last_activity";
    if (!component.source) delete component.source;
    if (!component.in_range) delete component.in_range;
    if (!component.unreplied_only) delete component.unreplied_only;
    if (!(component.item_statuses || []).length) delete component.item_statuses;
    if (!(component.run_statuses || []).length) delete component.run_statuses;
    return;
  }
  if (component.measure === LIST_MEASURE) component.measure = "run_count";
  delete component.sort; delete component.source; delete component.in_range;
  delete component.unreplied_only; delete component.item_statuses; delete component.run_statuses;
  component.dataset = datasetOf(component.measure);
  const dims = DIMS[component.dataset];
  const validSplit = dims.some(function (dim) { return dim[0] === component.split; });
  if (!validSplit) delete component.split;
  if (component.presentation === "pie" && !additive(component.measure)) {
    component.measure = component.dataset === "conversations" ? "unanswered_count" : "run_count";
    component.dataset = datasetOf(component.measure);
  }
  if (component.presentation === "number") { delete component.split; delete component.grain; delete component.list_records; }
  if (component.presentation === "pie") {
    delete component.grain; delete component.list_records;
    if (!component.split) component.split = DIMS[component.dataset][0][0];
  }
  if (component.presentation === "bar") {
    delete component.list_records;
    if (component.split) delete component.grain;
    else if (!component.grain) component.grain = "day";
  }
  if (component.presentation === "line") {
    delete component.list_records;
    if (!component.grain) component.grain = "day";
  }
  if (component.presentation === "table") {
    delete component.grain;
    if (component.list_records) delete component.split;
    else if (!component.split) component.split = DIMS[component.dataset][0][0];
  }
}
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async function () {
    const component = JSON.parse(JSON.stringify(draftComponent));
    component.title = component.title || labelOf(component.measure);
    const board = draft();
    board.components = [component];
    board.layout = [{ component_id: component.id, x: 0, y: 0, w: 12, h: 4 }];
    const result = await api("/api/query", "POST", board);
    const data = result.error ? { error: result.error } : ((result.components || [])[0] || {}).result || {};
    $("#preview").style.height = component.presentation === "list" ? "320px" : "";
    $("#preview").innerHTML = cardHtml(component, data, false);
  }, 200);
}
$("#d-measure").onchange = function (event) {
  const previousLabel = labelOf(draftComponent.measure);
  draftComponent.measure = event.target.value;
  if (draftComponent.title === previousLabel) draftComponent.title = "";
  sanitize(draftComponent);
  paintDrawer();
};
document.querySelectorAll("#d-mode button").forEach(function (button) {
  button.onclick = function () {
    if (button.dataset.v === "split") { draftComponent.split = DIMS[draftComponent.dataset][0][0]; delete draftComponent.grain; }
    else { delete draftComponent.split; draftComponent.grain = "day"; }
    paintDrawer();
  };
});
document.querySelectorAll("#d-grain button").forEach(function (button) {
  button.onclick = function () { draftComponent.grain = button.dataset.v; paintDrawer(); };
});
$("#d-split").onchange = function (event) {
  if (event.target.value) draftComponent.split = event.target.value;
  else delete draftComponent.split;
  paintDrawer();
};
$("#d-list").onchange = function (event) {
  draftComponent.list_records = event.target.checked;
  sanitize(draftComponent);
  paintDrawer();
};
let sources = null;
async function paintSources() {
  const select = $("#d-lsource");
  const fill = function () {
    const values = (sources || []).slice();
    if (draftComponent.source && values.indexOf(draftComponent.source) < 0) values.push(draftComponent.source);
    select.innerHTML = '<option value="">全部渠道</option>' + values.map(function (value) {
      return '<option value="' + esc(value) + '">' + esc(sourceLabel(value)) + "</option>";
    }).join("");
    select.value = draftComponent.source || "";
  };
  fill();
  if (sources) return;
  const result = await api("/api/sources");
  sources = Array.isArray(result) ? result : [];
  if (draftComponent && draftComponent.presentation === "list") fill();
}
$("#d-lsource").onchange = function (event) {
  if (event.target.value) draftComponent.source = event.target.value;
  else delete draftComponent.source;
  schedulePreview();
};
document.querySelectorAll("#d-lsort button").forEach(function (button) {
  button.onclick = function () { draftComponent.sort = button.dataset.v; paintDrawer(); };
});
function paintPills(selector, table, field) {
  const chosen = draftComponent[field] || [];
  $(selector).innerHTML = table.map(function (row) {
    return '<button type="button" data-v="' + row[0] + '" class="' + (chosen.indexOf(row[0]) >= 0 ? "on" : "") + '">' + esc(row[1]) + "</button>";
  }).join("");
  $(selector).querySelectorAll("button").forEach(function (button) {
    button.onclick = function () {
      const next = (draftComponent[field] || []).slice();
      const at = next.indexOf(button.dataset.v);
      if (at >= 0) next.splice(at, 1);
      else next.push(button.dataset.v);
      if (next.length) draftComponent[field] = next;
      else delete draftComponent[field];
      paintPills(selector, table, field);
      schedulePreview();
    };
  });
}
$("#d-lunreplied").onchange = function (event) {
  if (event.target.checked) draftComponent.unreplied_only = true;
  else delete draftComponent.unreplied_only;
  schedulePreview();
};
$("#d-lrange").onchange = function (event) {
  if (event.target.checked) draftComponent.in_range = true;
  else delete draftComponent.in_range;
  schedulePreview();
};
$("#d-title").oninput = function (event) { draftComponent.title = event.target.value; schedulePreview(); };
$("#d-delete").onclick = function () {
  closePanels();
  removeComponent(draftComponent);
};
$("#d-apply").onclick = function () {
  if (draftComponent.presentation === "list") delete draftComponent.title;
  else draftComponent.title = $("#d-title").value.trim() || labelOf(draftComponent.measure);
  sanitize(draftComponent);
  delete listOffsets[listKey(draftComponent.id)];
  if (creating) {
    const list = draftComponent.presentation === "list";
    const w = draftComponent.presentation === "number" ? 3 : list ? 12 : 6;
    const h = draftComponent.presentation === "number" ? 2 : list ? 8 : 5;
    const slot = freeSlot(w, h);
    current.components.push(draftComponent);
    current.layout.push({ component_id: draftComponent.id, x: slot.x, y: slot.y, w: w, h: h });
  } else {
    current.components = current.components.map(function (item) { return item.id === draftComponent.id ? draftComponent : item; });
  }
  closePanels();
  persist();
  query();
};

async function openDetail(component, key, seriesKey) {
  const body = await api("/api/detail", "POST", Object.assign({ component_id: component.id, key: key, series_key: seriesKey }, draft()));
  $("#sheet-title").textContent = (component.title || labelOf(component.measure)) + (key && key !== "all" ? " · " + axisLabel(key === "other" ? "其他" : key) : "");
  const items = body.items || [];
  $("#sheet-body").innerHTML = items.length
    ? items.map(function (item) {
        return '<button type="button" data-target="' + esc(item.target) + '" data-id="' + esc(item.record_id) + '" data-thread="' + esc(item.thread_id || "") + '"><span class="lbl">' + esc(item.label) + "</span><time>" + esc(clock(item.at)) + "</time></button>";
      }).join("") + (body.total > items.length ? '<p class="caption">共 ' + body.total + " 条，显示前 " + items.length + " 条</p>" : "")
    : blank(body.error || "没有明细");
  document.querySelectorAll("#sheet-body button").forEach(function (button) {
    button.onclick = function () {
      if (window.regenic) window.regenic.openRecord({ target: button.dataset.target, record_id: button.dataset.id, thread_id: button.dataset.thread || undefined });
    };
  });
  openPanel("#sheet");
}

function toast(text, actionLabel, action) {
  $("#toast-text").textContent = text;
  const button = $("#toast-action");
  button.hidden = !actionLabel;
  button.textContent = actionLabel || "";
  button.onclick = function () { $("#toast").classList.remove("on"); if (action) action(); };
  $("#toast").classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { $("#toast").classList.remove("on"); }, 5000);
}

function closeMenu() {
  $("#menu").hidden = true;
  deleteArmed = false;
}
function paintMenu() {
  const items = [
    '<button type="button" data-m="rename">' + ICON.rename + "重命名</button>",
    '<button type="button" data-m="copy">' + ICON.copy + "复制看板</button>"
  ];
  if (current.builtin) items.push('<button type="button" data-m="reset">' + ICON.reset + "恢复默认布局</button>");
  else items.push('<div class="sep"></div><button type="button" class="danger' + (deleteArmed ? " armed" : "") + '" data-m="delete">' + ICON.trash + (deleteArmed ? "再点一次确认删除" : "删除看板") + "</button>");
  $("#menu").innerHTML = items.join("");
  $("#menu").querySelectorAll("button").forEach(function (button) {
    button.onclick = function (event) { event.stopPropagation(); menuAction(button.dataset.m); };
  });
}
async function menuAction(action) {
  if (action === "rename") return startRename(current.id);
  if (action === "delete" && !deleteArmed) { deleteArmed = true; paintMenu(); return; }
  closeMenu();
  if (action === "copy") {
    const copied = await api("/api/boards/" + encodeURIComponent(current.id) + "/copy", "POST");
    if (copied.error) return toast(copied.error);
    boards.push(copied);
    current = copied;
    paintChrome();
    query();
    startRename(copied.id);
  }
  if (action === "reset") {
    const reset = await api("/api/boards/" + encodeURIComponent(current.id) + "/reset", "POST");
    if (reset.error) return toast(reset.error);
    boards = boards.map(function (board) { return board.id === reset.id ? reset : board; });
    current = reset;
    paintChrome();
    query();
    toast("已恢复默认布局");
  }
  if (action === "delete") {
    const title = current.title;
    const removed = await api("/api/boards/" + encodeURIComponent(current.id), "DELETE");
    if (removed.error) return toast(removed.error);
    boards = boards.filter(function (board) { return board.id !== current.id; });
    current = boards[0];
    paintChrome();
    query();
    toast("已删除「" + title + "」");
  }
}
$("#more").onclick = function (event) {
  event.stopPropagation();
  if (!$("#menu").hidden) return closeMenu();
  deleteArmed = false;
  paintMenu();
  $("#menu").hidden = false;
};
document.addEventListener("click", function (event) { if (!event.target.closest("#menu")) closeMenu(); });
document.addEventListener("keydown", function (event) {
  if (event.key === "Escape") { closeMenu(); closePanels(); }
});

$("#add").onclick = function () { openDrawer(null); };
let filterTimer = null;
function bindFilter(selector, field) {
  const node = $(selector);
  const apply = function () {
    clearTimeout(filterTimer);
    const value = node.value.trim();
    if ((current.filter[field] || "") === value) return;
    current.filter[field] = value;
    resetListPages();
    persist();
    query();
  };
  node.oninput = function () {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(apply, 400);
  };
  node.onchange = apply;
}
bindFilter("#channel", "channel");
bindFilter("#recipe", "recipe_id");
$("#new-board").onclick = async function () {
  const id = "board_" + Date.now().toString(16);
  const created = await api("/api/boards/" + encodeURIComponent(id), "PUT", {
    id: id, title: "未命名看板", builtin: false,
    filter: { range: { kind: "relative", preset: "last_7_days" }, timezone: localZone },
    components: [], layout: []
  });
  if (created.error) return toast(created.error);
  boards.push(created);
  current = created;
  render({ components: [] });
  startRename(id);
};
setInterval(function () {
  api("/api/status").then(function (next) {
    const caughtUp = next.caught_up_at !== status.caught_up_at;
    status = next;
    paintSync();
    const busy = $("#drawer").classList.contains("on") || $(".dragging") || renamingId !== null;
    if (caughtUp && current && !busy) query();
  });
}, 15000);
boot();
</script>
</html>`;
}
