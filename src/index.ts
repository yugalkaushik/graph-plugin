import joplin from 'api';
import { ToolbarButtonLocation, SettingItemType } from 'api/types';

// ─── Interfaces ───────────────────────────────────────────────────────────────

interface NoteRaw {
  id: string;
  title: string;
  body: string;
  created_time: number;
  updated_time: number;
  parent_id: string;
}

interface NoteData extends NoteRaw {
  tags: string[];
  explicitLinks: string[];
}

interface GraphNode {
  id: string;
  title: string;
  community: number;
  centrality: number;
  degree: number;
}

interface GraphEdge {
  source: string;
  target: string;
  type: 'explicit' | 'semantic' | 'tag';
  confidence: number;
}

// ─── Plugin registration ──────────────────────────────────────────────────────

joplin.plugins.register({
  onStart: async function () {

    // ── Register settings section ─────────────────────────────────────────────
    await joplin.settings.registerSection('notegraph', {
      label: 'NoteGraph',
      iconName: 'fas fa-project-diagram',
    });

    await joplin.settings.registerSettings({
      geminiApiKey: {
        value: '',
        type: SettingItemType.String,
        section: 'notegraph',
        public: true,
        secure: true,
        label: 'Gemini API Key',
        description: 'Free key at https://aistudio.google.com/apikey  (gemini-embedding-001)',
      },
      similarityThreshold: {
        value: 50,
        type: SettingItemType.Int,
        section: 'notegraph',
        public: true,
        label: 'Similarity threshold (0-100)',
        description: 'Minimum normalised similarity to draw a semantic edge. 50 = balanced.',
      },
      topK: {
        value: 5,
        type: SettingItemType.Int,
        section: 'notegraph',
        public: true,
        label: 'Max semantic edges per note (Top-K)',
        description: 'Limits weak connections to keep the graph readable.',
      },
    });

    // ── Create panel ──────────────────────────────────────────────────────────
    const panel = await joplin.views.panels.create('noteGraphPanel');

    // setHtml: markup only — NO <script> tags (Joplin CSP v3.6+ blocks inline JS)
    await joplin.views.panels.setHtml(panel, `
      <style>
        html,body{margin:0;padding:0;height:100%;background:#0f0f1a;overflow:hidden;}
        #app{height:100vh;}
      </style>
      <div id="app"></div>
    `);

    // webview.js is compiled from src/webview.ts by webpack with target:'web'
    // sigma + graphology are BUNDLED INTO it — CDN URLs are blocked by Joplin CSP
    await joplin.views.panels.addScript(panel, './webview.js');

    // ── Toolbar button ────────────────────────────────────────────────────────
    await joplin.commands.register({
      name: 'toggleNoteGraph',
      label: 'Note Graph',
      iconName: 'fas fa-project-diagram',
      execute: async () => {
        const visible = await joplin.views.panels.visible(panel);
        await joplin.views.panels.show(panel, !visible);
      },
    });

    await joplin.views.toolbarButtons.create(
      'noteGraphBtn',
      'toggleNoteGraph',
      ToolbarButtonLocation.NoteToolbar
    );

    // ── Message handler (webview → plugin) ────────────────────────────────────
    await joplin.views.panels.onMessage(panel, async (msg: any) => {
      if (msg.type === 'ready' || msg.type === 'refresh') {
        await runAnalysis(panel);
      }
      if (msg.type === 'openNote' && msg.noteId) {
        await joplin.commands.execute('openNote', msg.noteId);
      }
      if (msg.type === 'saveApiKey' && msg.apiKey) {
        await joplin.settings.setValue('geminiApiKey', msg.apiKey);
        await runAnalysis(panel);
      }
    });
  },
});

// ─── Main analysis pipeline ───────────────────────────────────────────────────

async function runAnalysis(panel: string) {
  const send = (msg: object) => joplin.views.panels.postMessage(panel, msg);

  const apiKey = ((await joplin.settings.value('geminiApiKey')) as string || '').trim();
  if (!apiKey) {
    await send({
      type: 'error',
      isApiKeyMissing: true,
      message: 'No Gemini API key set.',
      hint: 'Get your free key at https://aistudio.google.com/apikey',
    });
    return;
  }

  try {
    await send({ type: 'status', phase: 'fetch', message: 'Fetching notes and tags...' });
    const notes = await fetchNotes();

    if (notes.length < 2) {
      await send({ type: 'error', message: `Only ${notes.length} note(s) found. Need at least 2.` });
      return;
    }

    await send({ type: 'status', phase: 'embed', message: `Embedding ${notes.length} notes via Gemini...`, total: notes.length });

    const threshold = ((await joplin.settings.value('similarityThreshold') as number) ?? 50) / 100;
    const topK = (await joplin.settings.value('topK') as number) ?? 5;

    const db = await openDb();
    const embeddings: number[][] = [];

    for (let i = 0; i < notes.length; i++) {
      embeddings.push(await getCachedEmbedding(notes[i], db, apiKey));
      await send({ type: 'progress', done: i + 1, total: notes.length });
    }

    await send({ type: 'status', phase: 'graph', message: 'Computing similarity graph...' });
    const { nodes, edges, scoreStats } = buildGraph(notes, embeddings, threshold, topK);

    await send({ type: 'graphData', nodes, edges, scoreStats });

  } catch (err: any) {
    await send({ type: 'error', message: err.message || String(err) });
  }
}

// ─── Note fetching ────────────────────────────────────────────────────────────

async function fetchNotes(): Promise<NoteData[]> {
  const raw: NoteRaw[] = [];

  let folderId: string | null = null;
  try {
    const f = await joplin.workspace.selectedFolder();
    if (f?.id) folderId = f.id;
  } catch (_) {}

  if (folderId) {
    let page = 1;
    while (true) {
      const res = await joplin.data.get(
        ['folders', folderId, 'notes'],
        { fields: ['id', 'title', 'body', 'created_time', 'updated_time', 'parent_id'], limit: 100, page }
      );
      raw.push(...(res.items || []));
      if (!res.has_more || raw.length >= 300) break;
      page++;
    }
  }

  if (raw.length === 0) {
    let page = 1;
    while (true) {
      const res = await joplin.data.get(
        ['notes'],
        { fields: ['id', 'title', 'body', 'created_time', 'updated_time', 'parent_id'], limit: 100, page }
      );
      raw.push(...(res.items || []));
      if (!res.has_more || raw.length >= 300) break;
      page++;
    }
  }

  const noteIds = new Set(raw.map(n => n.id));

  return Promise.all(raw.map(async (note) => {
    let tags: string[] = [];
    try {
      const tr = await joplin.data.get(['notes', note.id, 'tags'], { fields: ['title'] });
      tags = (tr.items || []).map((t: any) => t.title);
    } catch (_) {}

    const explicitLinks: string[] = [];
    const re = /:\/([a-f0-9]{32})/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(note.body || '')) !== null) {
      if (noteIds.has(m[1]) && m[1] !== note.id) explicitLinks.push(m[1]);
    }

    return { ...note, tags, explicitLinks };
  }));
}

// ─── SQLite cache ─────────────────────────────────────────────────────────────

async function openDb(): Promise<any> {
  const sqlite3 = joplin.require('sqlite3');
  const dir = await joplin.plugins.dataDir();
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(`${dir}/notegraph.db`, (err: any) => {
      if (err) { reject(err); return; }
      db.run(`CREATE TABLE IF NOT EXISTS embeddings(
        note_id TEXT, model_key TEXT, updated_time INTEGER, vector BLOB,
        PRIMARY KEY(note_id, model_key))`,
        (e: any) => e ? reject(e) : resolve(db));
    });
  });
}

// ─── Embedding ────────────────────────────────────────────────────────────────

function preprocessNote(note: NoteData): string {
  const body = (note.body || '')
    .replace(/!\[.*?\]\(:\/[a-f0-9]{32}\)/g, '')
    .replace(/\[.*?\]\(:\/[a-f0-9]{32}\)/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/#{1,6}\s/g, '')
    .replace(/\*\*|__|\*|_/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 5000);
  return `Title: ${note.title}\n\n${body}`;
}

async function fetchGeminiEmbedding(text: string, apiKey: string): Promise<number[]> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'models/gemini-embedding-001', content: { parts: [{ text }] } }),
    }
  );
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `Gemini ${res.status}`);
  }
  return (await res.json()).embedding.values as number[];
}

async function getCachedEmbedding(note: NoteData, db: any, apiKey: string): Promise<number[]> {
  const MODEL = 'gemini-embedding-001';
  const row = await new Promise<any>(r => {
    db.get('SELECT vector,updated_time FROM embeddings WHERE note_id=? AND model_key=?',
      [note.id, MODEL], (e: any, row: any) => r(e ? null : row));
  });

  if (row && row.updated_time >= note.updated_time) {
    const b: Buffer = row.vector;
    return Array.from(new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4));
  }

  const vector = await fetchGeminiEmbedding(preprocessNote(note), apiKey);
  const blob = Buffer.from(new Float32Array(vector).buffer);
  await new Promise<void>((res, rej) => {
    db.run(
      `INSERT INTO embeddings(note_id,model_key,updated_time,vector)VALUES(?,?,?,?)
       ON CONFLICT(note_id,model_key)DO UPDATE SET updated_time=excluded.updated_time,vector=excluded.vector`,
      [note.id, MODEL, note.updated_time, blob], (e: any) => e ? rej(e) : res()
    );
  });
  return vector;
}

// ─── Graph construction ───────────────────────────────────────────────────────

function cosineSim(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]*b[i]; na += a[i]*a[i]; nb += b[i]*b[i]; }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

function minMaxNorm(vals: number[]): number[] {
  const mn = Math.min(...vals), mx = Math.max(...vals);
  return mx - mn < 0.01 ? vals.map(() => 0.5) : vals.map(v => (v - mn) / (mx - mn));
}

function buildGraph(
  notes: NoteData[], embeddings: number[][], threshold: number, topK: number
) {
  const n = notes.length;

  // Pairwise cosine
  const rawSims: number[] = [];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      rawSims.push(cosineSim(embeddings[i], embeddings[j]));

  const normed = minMaxNorm(rawSims);
  const scoreStats = {
    min: +Math.min(...rawSims).toFixed(4),
    max: +Math.max(...rawSims).toFixed(4),
    mean: +(rawSims.reduce((a, b) => a + b, 0) / rawSims.length).toFixed(4),
  };

  // Top-K semantic edges
  const perNode = new Map<string, { j: number; score: number }[]>();
  notes.forEach(note => perNode.set(note.id, []));
  let idx = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const score = normed[idx++];
    if (score >= threshold) {
      perNode.get(notes[i].id)!.push({ j, score });
      perNode.get(notes[j].id)!.push({ j: i, score });
    }
  }

  const semanticEdges: GraphEdge[] = [];
  const seenS = new Set<string>();
  perNode.forEach((cands, nodeId) => {
    const i = notes.findIndex(note => note.id === nodeId);
    cands.sort((a, b) => b.score - a.score);
    for (const { j, score } of cands.slice(0, topK)) {
      const key = [notes[i].id, notes[j].id].sort().join('|');
      if (!seenS.has(key)) {
        seenS.add(key);
        semanticEdges.push({ source: notes[i].id, target: notes[j].id, type: 'semantic', confidence: score });
      }
    }
  });

  // Explicit links
  const explicitEdges: GraphEdge[] = [];
  const seenE = new Set<string>();
  for (const note of notes) for (const t of note.explicitLinks) {
    const key = [note.id, t].sort().join('|');
    if (!seenE.has(key)) { seenE.add(key); explicitEdges.push({ source: note.id, target: t, type: 'explicit', confidence: 1 }); }
  }

  // Tag edges (Jaccard)
  const tagEdges: GraphEdge[] = [];
  const seenT = new Set<string>();
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const tagsA = new Set(notes[i].tags), tagsB = new Set(notes[j].tags);
    if (!tagsA.size || !tagsB.size) continue;
    const inter = [...tagsA].filter(t => tagsB.has(t)).length;
    if (!inter) continue;
    const key = [notes[i].id, notes[j].id].sort().join('|');
    if (!seenT.has(key)) {
      seenT.add(key);
      tagEdges.push({ source: notes[i].id, target: notes[j].id, type: 'tag', confidence: inter / new Set([...tagsA, ...tagsB]).size });
    }
  }

  // Merge (explicit > tag > semantic)
  const edgeMap = new Map<string, GraphEdge>();
  const rank = (t: string) => t === 'explicit' ? 3 : t === 'tag' ? 2 : 1;
  for (const e of [...semanticEdges, ...tagEdges, ...explicitEdges]) {
    const key = [e.source, e.target].sort().join('|');
    const ex = edgeMap.get(key);
    if (!ex || rank(e.type) > rank(ex.type)) edgeMap.set(key, e);
  }
  const allEdges = Array.from(edgeMap.values());

  // Union-find community detection
  const parent = new Map<string, string>(notes.map(n => [n.id, n.id]));
  const find = (x: string): string => { if (parent.get(x) !== x) parent.set(x, find(parent.get(x)!)); return parent.get(x)!; };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const e of allEdges) if (e.type !== 'semantic' || e.confidence > 0.7) union(e.source, e.target);

  const rootToId = new Map<string, number>(); let cid = 0;
  const comm = new Map<string, number>();
  for (const note of notes) { const r = find(note.id); if (!rootToId.has(r)) rootToId.set(r, cid++); comm.set(note.id, rootToId.get(r)!); }

  // Degree centrality 1-10
  const deg = new Map<string, number>(notes.map(n => [n.id, 0]));
  for (const e of allEdges) { deg.set(e.source, (deg.get(e.source)||0)+1); deg.set(e.target, (deg.get(e.target)||0)+1); }
  const maxDeg = Math.max(...deg.values(), 1);

  const nodes: GraphNode[] = notes.map(note => ({
    id: note.id, title: note.title,
    community: comm.get(note.id) ?? 0,
    centrality: Math.max(1, Math.round(((deg.get(note.id)||0)/maxDeg)*10)),
    degree: deg.get(note.id) || 0,
  }));

  return { nodes, edges: allEdges, scoreStats };
}