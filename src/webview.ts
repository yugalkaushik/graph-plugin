// src/webview.ts
// Runs inside the Joplin panel (sandboxed browser iframe).
// Webpack compiles this with target:'web' and bundles it.

import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
cytoscape.use(fcose);

declare const webviewApi: {
  postMessage: (msg: unknown) => void;
  onMessage: (handler: (msg: any) => void) => void;
};

// ─── Constants ────────────────────────────────────────────────────────────────

const PALETTE = ['#4f8ef7','#50d4a0','#f7a94f','#e05c7a','#9b6cf7','#4fc4f7','#f75c5c','#a0f750','#f7e14f','#bf7af7'];
const EDGE_COLOR: Record<string,string> = { explicit:'#5b8cff', tag:'#50d4a0', semantic:'#666677' };

// ─── State ────────────────────────────────────────────────────────────────────

let cy: cytoscape.Core | null = null;
let allNodes: any[] = [];
let allEdges: any[] = [];
let focusedNode: string | null = null;
let readySent = false;

// ─── Bootstrap ────────────────────────────────────────────────────────────────

function boot() {
  const app = document.getElementById('app');
  if (!app) { setTimeout(boot, 40); return; }
  app.innerHTML = buildHTML();
  bindControls();
  if (!readySent) { readySent = true; webviewApi.postMessage({ type: 'ready' }); }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

// ─── Message handler ──────────────────────────────────────────────────────────

webviewApi.onMessage((event: any) => {
  const msg = event.message || event;
  switch (msg.type) {
    case 'status':   handleStatus(msg);   break;
    case 'progress': handleProgress(msg); break;
    case 'error':    handleError(msg);    break;
    case 'graphData':handleGraph(msg);    break;
    case 'refreshStart': resetState(); showLoading('Re-analyzing…'); break;
  }
});

function handleStatus(msg: any) {
  setStatus(msg.message, 'loading');
  showLoading(msg.message);
  if (msg.phase === 'embed') {
    const pw = $('progress-wrap'); if (pw) pw.style.display = 'block';
  }
}

function handleProgress(msg: any) {
  const pct = Math.round((msg.done / msg.total) * 100);
  const pb = $('progress-bar'); if (pb) pb.style.width = pct + '%';
  const ot = $('overlay-sub'); if (ot) ot.textContent = `${msg.done} / ${msg.total} notes`;
  setStatus(`Embedding ${msg.done}/${msg.total}`, 'loading');
}

function handleError(msg: any) {
  showError(msg.message, msg.hint || '', msg.isApiKeyMissing);
  setStatus('Error', 'error');
}

function handleGraph(msg: any) {
  allNodes = msg.nodes || [];
  allEdges = msg.edges || [];
  hideOverlay();
  renderGraph(allNodes, allEdges);

  const nc = $('stat-nodes'); if (nc) nc.textContent = allNodes.length + ' notes';
  const ec = $('stat-edges'); if (ec) ec.textContent = allEdges.length + ' edges';
  const sem = allEdges.filter((e:any)=>e.type==='semantic').length;
  const ex  = allEdges.filter((e:any)=>e.type==='explicit').length;
  const tg  = allEdges.filter((e:any)=>e.type==='tag').length;
  const sc = $('stat-sem'); if (sc) sc.textContent = sem + ' semantic';

  if (msg.scoreStats) {
    const si = $('score-info'); if (si) si.style.display='flex';
    setText('score-min', 'min ' + msg.scoreStats.min);
    setText('score-mean','avg ' + msg.scoreStats.mean);
    setText('score-max', 'max ' + msg.scoreStats.max);
  }

  setStatus(`${allNodes.length} notes · ${ex} explicit · ${tg} tag · ${sem} semantic`, 'ok');
}

// ─── Render ───────────────────────────────────────────────────────────────────

function renderGraph(nodes: any[], edges: any[]) {
  const container = $('cy-canvas');
  if (!container) return;

  if (cy) { try { cy.destroy(); } catch(_){} cy = null; }
  container.innerHTML = '';

  if (!nodes.length) { showError('No notes found', 'Open a notebook with at least 2 notes.'); return; }

  const elements: any[] = [];

  nodes.forEach((n: any) => {
    elements.push({
      group: 'nodes',
      data: {
        id: n.id,
        label: n.title,
        size: 14 + (n.centrality - 1) * 3, // Adjust visual sizes for cy
        valign: 'center',
        halign: 'center',
        color: PALETTE[n.community % PALETTE.length],
        community: n.community,
        centrality: n.centrality,
        degree: n.degree,
      }
    });
  });

  const seen = new Set<string>();
  edges.forEach((e: any) => {
    if (e.source === e.target) return;
    const key = `${e.source}→${e.target}|${e.type}`;
    if (seen.has(key)) return; seen.add(key);
    
    let lineStyle = 'solid';
    if (e.type === 'semantic') lineStyle = 'dashed';
    if (e.type === 'tag') lineStyle = 'dotted';
    
    // Width logic
    const w = e.type === 'explicit' ? 3 : e.type === 'tag' ? 2 : Math.max(1, e.confidence * 4);

    elements.push({
      group: 'edges',
      data: {
        id: e.source + '-' + e.target + '-' + e.type,
        source: e.source,
        target: e.target,
        edgeType: e.type,
        color: EDGE_COLOR[e.type] || '#666',
        width: w,
        lineStyle: lineStyle,
        confidence: e.confidence
      }
    });
  });

  try {
    
  const style = getComputedStyle(document.body);
  const cyColor = style.getPropertyValue('--joplin-color').trim() || '#000000';
  const cyBg = style.getPropertyValue('--joplin-background-color').trim() || '#ffffff';

  cy = cytoscape({
      container,
      elements,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': 'data(color)',
            'label': 'data(label)',
            'color': cyColor,
            'font-size': '11px',
            'font-weight': 'normal',
            'text-valign': 'bottom',
            'text-halign': 'center',
            'text-margin-y': 4,
            'text-outline-color': cyBg,
            'text-outline-width': 2,
            'width': 'data(size)',
            'height': 'data(size)',
            'overlay-opacity': 0
          }
        },
        {
          selector: 'edge',
          style: {
            'width': 'data(width)',
            'line-color': 'data(color)',
            'line-style': 'data(lineStyle)' as any, // Requires casting to allowed strings in strict ts but works natively
            'curve-style': 'bezier',
            'target-arrow-shape': 'triangle',
            'target-arrow-color': 'data(color)',
            'arrow-scale': 0.6,
            'opacity': 0.4,
            'overlay-opacity': 0
          }
        },
        {
          selector: 'node:selected',
          style: {
            'border-width': 3,
            'border-color': '#fff'
          }
        },
        {
          selector: '.hidden',
          style: {
            'display': 'none'
          }
        },
        {
          selector: '.dimmed',
          style: {
            'opacity': 0.1
          }
        }
      ],
      layout: {
        name: 'fcose',
        quality: 'default',
        randomize: true,
        animate: false,
        fit: true,
        padding: 60,
        nodeRepulsion: 200000,
        idealEdgeLength: 180,
        edgeElasticity: 0.45,
        nestingFactor: 0.1,
        gravity: 0.15,
        numIter: 2500
      } as any,
      wheelSensitivity: 0.2
    });

    cy.on('tap', 'node', (evt) => {
      const node = evt.target;
      const originalEvent = evt.originalEvent;
      if (originalEvent.ctrlKey || originalEvent.metaKey) {
        webviewApi.postMessage({ type: 'openNote', noteId: node.id() });
      } else {
        enterFocus(node.id());
      }
    });

    cy.on('dblclick', 'node', (evt) => {
      webviewApi.postMessage({ type: 'openNote', noteId: evt.target.id() });
    });

    cy.on('mouseover', 'node', (evt) => {
      showTooltip(evt.target.id(), evt.originalEvent);
    });

    cy.on('mouseout', 'node', () => hideTooltip());
    cy.on('tap', (evt) => {
      if (evt.target === cy) {
        if (focusedNode) resetFocus(); else closeSide();
        hideTooltip();
      }
    });
    cy.on('zoom', () => hideTooltip());
    cy.on('pan', () => hideTooltip());

  } catch(err: any) {
    showError('Render error', err.message);
  }
}

// ─── Focus mode ───────────────────────────────────────────────────────────────

function enterFocus(nodeId: string) {
  if (!cy) return;
  focusedNode = nodeId;
  
  const node = cy.getElementById(nodeId);
  if (node.empty()) return;
  
  const neighborhood = node.neighborhood().add(node);
  
  cy.elements().addClass('hidden');
  neighborhood.removeClass('hidden');

  const btn = $('btn-focus-exit'); if (btn) btn.style.display='flex';
  openSide(nodeId);
}

function resetFocus() {
  if (!cy) return;
  focusedNode = null;
  cy.elements().removeClass('hidden');
  const btn = $('btn-focus-exit'); if (btn) btn.style.display='none';
  closeSide();
}

// ─── Side panel ───────────────────────────────────────────────────────────────

function openSide(nodeId: string) {
  const panel = $('side-panel');
  if (!panel || !cy) return;
  const node = cy.getElementById(nodeId);
  const data = node.data();
  const nbrs = node.neighborhood('node');
  const color = PALETTE[data.community % PALETTE.length];

  const edgeCounts = { explicit: 0, tag: 0, semantic: 0 };
  node.connectedEdges().forEach(e => {
    const t = e.data('edgeType');
    if (t in edgeCounts) (edgeCounts as any)[t]++;
  });

  const connList = nbrs.slice(0, 12).map((nbr: any) => {
    const nd = nbr.data();
    return `<div class="conn-row" data-id="${nd.id}">
      <span class="conn-dot" style="background:${PALETTE[nd.community%PALETTE.length]}"></span>
      <span class="conn-name">${esc(nd.label)}</span>
    </div>`;
  }).join('');

  panel.innerHTML = `
    <div class="side-close" id="side-close">✕</div>
    <div class="side-title">Selected note</div>
    <div class="side-name">${esc(data.label)}</div>
    <div class="side-badge" style="background:${color}22;color:${color}">Community ${data.community}</div>

    <div class="score-grid">
      <div class="score-cell"><div class="score-lbl">Centrality</div><div class="score-val" style="color:${color}">${data.centrality}<span style="font-size:10px;color:#7070a0">/10</span></div></div>
      <div class="score-cell"><div class="score-lbl">Connections</div><div class="score-val">${nbrs.length}</div></div>
      <div class="score-cell"><div class="score-lbl">Explicit</div><div class="score-val" style="color:#5b8cff">${edgeCounts.explicit}</div></div>
      <div class="score-cell"><div class="score-lbl">Semantic</div><div class="score-val" style="color:#666677">${edgeCounts.semantic}</div></div>
    </div>

    ${nbrs.length ? `<div class="side-title" style="margin-top:6px">Connected notes</div><div class="conn-list">${connList}</div>` : ''}

    <button class="open-btn" id="side-open">Open in editor →</button>
  `;
  panel.classList.add('open');

  $('side-close')?.addEventListener('click', () => { resetFocus(); });
  $('side-open')?.addEventListener('click', () => webviewApi.postMessage({ type: 'openNote', noteId: nodeId }));
  panel.querySelectorAll('.conn-row').forEach(el => {
    el.addEventListener('click', () => { const id = (el as HTMLElement).dataset.id; if (id) enterFocus(id); });
  });
}

function closeSide() {
  const p = $('side-panel'); if (p) p.classList.remove('open');
}

// ─── Tooltip ──────────────────────────────────────────────────────────────────

function showTooltip(nodeId: string, event: any) {
  if (!cy) return;
  const node = cy.getElementById(nodeId);
  if (node.empty()) return;
  const data = node.data();
  const tt = $('tooltip'); if (!tt) return;
  const color = PALETTE[data.community % PALETTE.length];
  tt.innerHTML = `
    <div class="tt-name">${esc(data.label)}</div>
    <div class="tt-row"><span>Community</span><span style="color:${color}">#${data.community}</span></div>
    <div class="tt-row"><span>Centrality</span><span>${data.centrality}/10</span></div>
    <div class="tt-row"><span>Connections</span><span>${node.degree()}</span></div>
    <div class="tt-hr"></div>
    <div class="tt-hint">Click → focus · Ctrl+click → open note</div>
  `;
  tt.classList.add('visible');
  const root = document.getElementById('root')!.getBoundingClientRect();
  const x = ((event?.clientX ?? 0) - root.left + 14);
  const y = ((event?.clientY ?? 0) - root.top  + 14);
  tt.style.left = Math.min(x, root.width  - 230) + 'px';
  tt.style.top  = Math.min(y, root.height - 160) + 'px';
}

function hideTooltip() {
  const tt = $('tooltip'); if (tt) tt.classList.remove('visible');
}

// ─── Overlay ──────────────────────────────────────────────────────────────────

function showLoading(msg: string) {
  const ov = $('overlay'); if (!ov) return;
  ov.className = 'overlay';
  ov.innerHTML = `
    <div class="spinner"></div>
    <div class="overlay-title">${msg}</div>
    <div class="overlay-sub" id="overlay-sub"></div>
    <div id="progress-wrap" style="display:none"><div id="progress-bar"></div></div>
  `;
}

function showError(msg: string, hint: string, isApiKeyMissing?: boolean) {
  const ov = $('overlay'); if (!ov) return;
  ov.className = 'overlay';
  ov.innerHTML = `
    <div class="overlay-icon">⚠</div>
    <div class="overlay-title">${msg}</div>
    ${hint ? `<div class="overlay-hint" style="margin-bottom:10px">${hint}</div>` : ''}
    ${isApiKeyMissing ? `
      <div style="display:flex;flex-direction:column;gap:8px;align-items:center;width:100%;max-width:300px;">
        <input type="password" id="apikey-input" placeholder="Paste Gemini API key here..." style="width:100%;padding:8px;border:1px solid var(--joplin-divider-color);border-radius:4px;background:var(--joplin-background-color);color:var(--joplin-color);">
        <button id="btn-save-apikey" style="padding:8px 16px;background:var(--joplin-color-correct);color:#fff;border:none;border-radius:4px;cursor:pointer;font-weight:bold;">Save & Analyze</button>
      </div>` : ''}
  `;
  
  if (isApiKeyMissing) {
    const btn = $('btn-save-apikey');
    const inp = $('apikey-input') as HTMLInputElement;
    if (btn && inp) {
      btn.addEventListener('click', () => {
        const val = inp.value.trim();
        if (val) {
          webviewApi.postMessage({ type: 'saveApiKey', apiKey: val });
          showLoading('Saving key and re-analyzing...');
        }
      });
    }
  }
}

function hideOverlay() {
  const ov = $('overlay'); if (ov) ov.className = 'overlay hidden';
}

// ─── Search ───────────────────────────────────────────────────────────────────

function onSearch(q: string) {
  if (!cy) return;
  const query = q.toLowerCase().trim();
  cy.batch(() => {
    cy!.nodes().forEach(node => {
      const match = !query || node.data('label')?.toLowerCase().includes(query);
      if (match) {
        node.removeClass('dimmed');
      } else {
        node.addClass('dimmed');
      }
    });
  });
}

// ─── Misc ─────────────────────────────────────────────────────────────────────

function fitGraph() { cy?.fit(undefined, 40); }

function resetState() {
  if (cy) { try { cy.destroy(); } catch(_){} cy = null; }
  focusedNode = null;
  allNodes = []; allEdges = [];
}

function setStatus(text: string, state: 'ok'|'loading'|'error') {
  const st = $('status-text'); if (st) st.textContent = text;
  const dot = $('status-dot'); if (dot) dot.className = 'sdot ' + state;
}

function setText(id: string, text: string) { const el=$(id); if(el) el.textContent=text; }
function $(id: string) { return document.getElementById(id); }
function esc(s: string) { return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

// ─── Bind controls ────────────────────────────────────────────────────────────

function bindControls() {
  $('btn-fit')?.addEventListener('click', fitGraph);
  $('btn-refresh')?.addEventListener('click', () => {
    resetState();
    showLoading('Re-analyzing notes...');
    webviewApi.postMessage({ type: 'refresh' });
  });
  $('btn-focus-exit')?.addEventListener('click', resetFocus);
  const srch = document.getElementById('search') as HTMLInputElement | null;
  srch?.addEventListener('input', () => onSearch(srch.value));
}

// ─── HTML skeleton ────────────────────────────────────────────────────────────

function buildHTML(): string {
  return `
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --bg: var(--joplin-background-color, #ffffff);
  --panel: var(--joplin-background-color, #ffffff);
  --border: var(--joplin-divider-color, #dddddd);
  --accent: var(--joplin-color-primary, #3366ff);
  --text: var(--joplin-color, #000000);
  --muted: var(--joplin-color-faded, #666666);
  --danger: var(--joplin-color-error, #ff0000);
  --success: var(--joplin-color-correct, #00ff00);
  --warn: var(--joplin-color-warn, #ffaa00);
}
html,body,#app,#root{height:100%;background:var(--bg);color:var(--text);
  font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;overflow:hidden}

#root{display:flex;flex-direction:column;height:100vh}

/* ── Topbar ── */
#topbar{display:flex;align-items:center;gap:8px;padding:7px 12px;
  background:var(--panel);border-bottom:1px solid var(--border);flex-shrink:0;z-index:20}
.logo{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:700;
  color:var(--accent);letter-spacing:.02em;white-space:nowrap}
#search-wrap{flex:1;max-width:200px;position:relative}
#search{width:100%;background:rgba(128,128,128,0.08);border:1px solid var(--border);border-radius:6px;
  padding:5px 10px 5px 26px;color:var(--text);font-size:12px;outline:none;
  transition:border .15s}
#search:focus{border-color:var(--accent)}
#search::placeholder{color:var(--muted)}
.sico{position:absolute;left:8px;top:50%;transform:translateY(-50%);
  font-size:12px;opacity:.4;pointer-events:none}
.statbar{display:flex;gap:12px;align-items:center;color:var(--muted);font-size:11px}
.stat{display:flex;align-items:center;gap:4px}
.sdot-sm{width:7px;height:7px;border-radius:50%}
.btn{background:transparent;border:1px solid var(--border);border-radius:6px;
  padding:4px 10px;color:var(--text);font-size:11px;cursor:pointer;
  display:flex;align-items:center;gap:4px;white-space:nowrap;transition:all .15s}
.btn:hover{background:var(--border);border-color:var(--accent)}
.btn.danger{display:none}
.btn.danger:hover{background:#e05c7a22;border-color:var(--danger);color:var(--danger)}

/* ── Legend bar ── */
#legend{display:flex;align-items:center;gap:0;padding:5px 12px;
  background:var(--panel);border-bottom:1px solid var(--border);
  flex-shrink:0;flex-wrap:wrap;row-gap:4px}
.leg-sec{display:flex;align-items:center;gap:6px;
  padding-right:12px;margin-right:12px;border-right:1px solid var(--border)}
.leg-sec:last-child{border-right:none;margin-right:0;padding-right:0}
.leg-lbl{font-size:10px;font-weight:700;color:var(--muted);
  letter-spacing:.07em;text-transform:uppercase;margin-right:2px}
.leg-item{display:flex;align-items:center;gap:5px;font-size:11px;
  color:var(--text);opacity:.85;padding:2px 5px;border-radius:4px;cursor:default}
.leg-dot{width:9px;height:9px;border-radius:50%;flex-shrink:0}
.leg-line{width:22px;border-top-width:2px;border-top-style:solid;flex-shrink:0}
.leg-line.dashed{border-top-style:dashed}
.leg-line.dotted{border-top-style:dotted}
.leg-sz{display:flex;align-items:center;gap:4px;font-size:11px;color:var(--muted)}

/* ── Content area ── */
#content{display:flex;flex:1;overflow:hidden;position:relative}

/* ── Graph canvas ── */
#cy-canvas{flex:1;position:relative;overflow:hidden;background:var(--bg)}
#cy-canvas canvas{display:block;outline:none}

/* ── Overlay ── */
.overlay{position:absolute;inset:0;display:flex;flex-direction:column;
  align-items:center;justify-content:center;z-index:30;background:var(--bg);
  gap:14px;padding:32px;text-align:center}
.overlay.hidden{display:none}
.overlay-icon{font-size:32px;opacity:.5}
.overlay-title{font-size:14px;font-weight:600;color:var(--text)}
.overlay-sub{font-size:12px;color:var(--muted)}
.overlay-hint{font-size:11px;color:var(--accent);max-width:300px;line-height:1.6}
.spinner{width:26px;height:26px;border:3px solid var(--border);border-top-color:var(--accent);
  border-radius:50%;animation:spin .7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
#progress-wrap{width:220px;height:4px;background:var(--border);border-radius:2px;overflow:hidden}
#progress-bar{height:100%;background:var(--accent);border-radius:2px;
  transition:width .2s;width:0}

/* ── Tooltip ── */
#tooltip{position:absolute;z-index:60;background:var(--panel);border:1px solid var(--border);
  border-radius:8px;padding:12px 14px;pointer-events:none;max-width:210px;
  box-shadow:0 4px 24px rgba(0,0,0,.6);display:none}
#tooltip.visible{display:block}
.tt-name{font-size:13px;font-weight:600;color:var(--text);margin-bottom:6px;line-height:1.3}
.tt-row{display:flex;justify-content:space-between;gap:12px;
  font-size:11px;color:var(--muted);margin-top:3px}
.tt-row span:last-child{color:var(--text)}
.tt-hr{height:1px;background:var(--border);opacity:0.5;opacity:0.5;margin:7px 0}
.tt-hint{font-size:10px;color:var(--muted)}

/* ── Side panel ── */
#side-panel{width:210px;background:var(--panel);border-left:1px solid var(--border);
  padding:14px 12px;overflow-y:auto;display:none;flex-direction:column;
  gap:10px;flex-shrink:0}
#side-panel.open{display:flex}
.side-close{align-self:flex-end;font-size:12px;color:var(--muted);
  cursor:pointer;padding:2px 4px;border-radius:3px;margin-bottom:2px}
.side-close:hover{color:var(--text);background:var(--border)}
.side-title{font-size:10px;font-weight:700;color:var(--muted);
  text-transform:uppercase;letter-spacing:.07em}
.side-name{font-size:14px;font-weight:600;color:var(--text);line-height:1.4;word-break:break-word}
.side-badge{display:inline-block;font-size:10px;padding:2px 7px;border-radius:3px;font-weight:500}
.score-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.score-cell{background:rgba(128,128,128,0.08);border:1px solid var(--border);border-radius:6px;padding:6px 8px}
.score-lbl{font-size:10px;color:var(--muted);margin-bottom:2px}
.score-val{font-size:16px;font-weight:600;color:var(--accent)}
.conn-list{display:flex;flex-direction:column;gap:0}
.conn-row{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);
  padding:5px 0;border-bottom:1px solid var(--border);cursor:pointer;transition:color .12s}
.conn-row:hover{color:var(--text)}
.conn-row:last-child{border-bottom:none}
.conn-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0}
.conn-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.open-btn{width:100%;background:var(--accent);border:none;border-radius:6px;
  padding:8px;color:#fff;font-size:12px;font-weight:600;cursor:pointer;
  margin-top:4px;transition:opacity .15s}
.open-btn:hover{opacity:.85}

/* ── Status bar ── */
#statusbar{display:flex;align-items:center;gap:8px;padding:5px 12px;
  background:var(--panel);border-top:1px solid var(--border);
  font-size:11px;color:var(--muted);flex-shrink:0}
#status-text{flex:1}
.sdot{width:6px;height:6px;border-radius:50%;flex-shrink:0}
.sdot.ok{background:var(--success);box-shadow:0 0 6px var(--success)}
.sdot.loading{background:var(--warn);box-shadow:0 0 6px var(--warn);animation:pulse 1.5s infinite}
.sdot.error{background:var(--danger);box-shadow:0 0 6px var(--danger)}
@keyframes pulse{50%{opacity:.4}}
</style>

<div id="root">
  <div id="topbar">
    <div class="logo">AI Graph</div>
    
    <button class="btn" id="btn-fit">Fit graph</button>
    <button class="btn" id="btn-refresh">Re-analyze</button>
    <button class="btn danger" id="btn-focus-exit">Exit focus mode</button>
    <div style="flex:1"></div>
    <div class="statbar" id="score-info" style="display:none">
      <span>Confidence:</span>
      <span id="score-min"></span>
      <span id="score-mean"></span>
      <span id="score-max"></span>
    </div>
  </div>

  <div id="legend">
    <div class="leg-sec">
      <span class="leg-lbl">Edges</span>
      <div class="leg-item"><div class="leg-line" style="border-color:#5b8cff"></div>Explicit</div>
      <div class="leg-item"><div class="leg-line dashed" style="border-color:#666677"></div>Semantic</div>
      <div class="leg-item"><div class="leg-line dotted" style="border-color:#50d4a0"></div>Tags</div>
    </div>
    <div class="leg-sec">
      <span class="leg-lbl">Size</span>
      <div class="leg-sz"><div class="leg-dot" style="background:#555;width:5px;height:5px"></div>Less central</div>
      <div class="leg-sz"><div class="leg-dot" style="background:#555;width:9px;height:9px"></div>Highly central</div>
    </div>
  </div>

  <div id="content">
    <div id="cy-canvas"></div>
    <div id="overlay" class="overlay"></div>
    <div id="tooltip"></div>
    <div id="side-panel"></div>
  </div>

  <div id="statusbar">
    <div class="sdot loading" id="status-dot"></div>
    <div id="status-text">Warming up ML engine...</div>
    <div class="statbar">
      <div class="stat">Notes: <span id="stat-nodes">...</span></div>
      <div class="stat">Edges: <span id="stat-edges">...</span></div>
      <div class="stat">Semantic: <span id="stat-sem">...</span></div>
    </div>
  </div>
</div>
  `;
}
