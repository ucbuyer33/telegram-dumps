const IDB_NAME = "tg_dumps_cache_v3";
const IDB_STORE = "dumps";
const SEP = "----------------------------------------";
const PREVIEW_CAP = 200000;

const HEADER_RE = /^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\](?: \[([^\]]+)\])? #(\d+) \(([^)]+)\)(?: \[replying to #(\d+)\])?: ([\s\S]*)$/;
const HAS_URL_RE = /(https?:\/\/[^\s<>)"']+|(?:^|\s)t\.me\/[^\s<>)"']+)/i;
const URL_RE = /(https?:\/\/[^\s<>)"']+|(?:^|\s)(t\.me\/[^\s<>)"']+))/gi;
const BUILD_EXT_RE = /\.(zip|apk|apks|xapk|img|bin|tar|gz|xz|7z|rar)(\?|$)/i;
const CLOUD_HOST_RE = /(drive\.google\.com|pixeldrain\.com|sourceforge\.net|gofile\.io|mega\.nz|mediafire\.com|pling\.com|androidfilehost\.com|1drv\.ms|dropbox\.com)/i;

const state = {
  ch: "",
  format: "jsonl",
  items: [],
  byId: new Map(),
  children: new Map(),
  topics: [],
  filtered: [],
  vault: [],
  latestId: null,
  latestMs: null,
};

// --- IndexedDB ---
let dbPromise = null;
function openIDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE, { keyPath: "key" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function idbGet(key) {
  try {
    const db = await openIDB();
    return await new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => res(req.result || null);
      req.onerror = () => rej(req.error);
    });
  } catch { return null; }
}

async function idbSet(record) {
  try {
    const db = await openIDB();
    await new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch {}
}

async function idbClear() {
  try {
    const db = await openIDB();
    await new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch {}
}

// --- Formatting Helpers ---
function formatSize(bytes) {
  if (!bytes) return "";
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatStamp(ms, useIST) {
  if (!ms) return "";
  const shifted = new Date(ms + (useIST ? 330 * 60000 : 0));
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

function formatRaw(m, ch, useIST) {
  const st = m.ms ? formatStamp(m.ms, useIST) : "";
  const topic = m.topic ? ` [${m.topic}]` : "";
  const reply = m.replyTo ? ` [replying to #${m.replyTo}]` : "";
  const fileStr = m.file ? `\n[Attachment: ${m.file.name} (${formatSize(m.file.size)})]` : "";
  return `[${st}]${topic} #${m.id ?? "?"} (${m.sender || ch})${reply}: ${m.body}${fileStr}`;
}

function dateToBoundsMs(dateStr, isEnd, useIST) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const offset = useIST ? 330 * 60000 : 0;
  return isEnd
    ? Date.UTC(y, m - 1, d, 23, 59, 59, 999) - offset
    : Date.UTC(y, m - 1, d, 0, 0, 0, 0) - offset;
}

// --- Parsing (Lazy: no pre-formatted raw strings) ---
function parseJsonl(raw, ch) {
  const items = [];
  const topics = new Set();
  const byId = new Map();
  const children = new Map();

  let start = 0;
  const len = raw.length;
  while (start < len) {
    let nl = raw.indexOf("\n", start);
    if (nl === -1) nl = len;
    const line = raw.slice(start, nl).trim();
    start = nl + 1;
    if (!line) continue;

    try {
      const rec = JSON.parse(line);
      const ms = rec.ts ? Date.parse(rec.ts) : null;
      const topic = rec.topic || "";
      if (topic) topics.add(topic);
      const obj = {
        ms: Number.isNaN(ms) ? null : ms,
        topic,
        id: rec.id ?? null,
        sender: rec.sender || ch,
        replyTo: rec.reply_to ?? null,
        body: rec.text || "",
        file: rec.file || null,
        reactions: rec.reactions || 0,
      };
      items.push(obj);
      if (obj.id !== null) byId.set(obj.id, obj);
      if (obj.replyTo !== null && obj.id !== null) {
        let arr = children.get(obj.replyTo);
        if (!arr) { arr = []; children.set(obj.replyTo, arr); }
        arr.push(obj);
      }
    } catch {}
  }
  return { items, topics: Array.from(topics).sort(), byId, children };
}

function parseTxt(raw, ch) {
  const blocks = raw.split(/\r?\n-{40}\r?\n/);
  const items = [];
  const topics = new Set();
  const byId = new Map();
  const children = new Map();

  for (let i = 0; i < blocks.length; i++) {
    const text = blocks[i].trim();
    if (!text) continue;
    const m = text.match(HEADER_RE);
    if (m) {
      const [y, mo, d] = m[1].split("-").map(Number);
      const [hh, mm] = m[2].split(":").map(Number);
      const ms = Date.UTC(y, mo - 1, d, hh, mm);
      const topic = m[3] || "";
      const id = parseInt(m[4], 10);
      const sender = m[5] || ch;
      const replyTo = m[6] ? parseInt(m[6], 10) : null;
      const body = m[7] || "";
      if (topic) topics.add(topic);
      const obj = { ms, topic, id, sender, replyTo, body, file: null, reactions: 0 };
      items.push(obj);
      byId.set(id, obj);
      if (replyTo !== null) {
        let arr = children.get(replyTo);
        if (!arr) { arr = []; children.set(replyTo, arr); }
        arr.push(obj);
      }
    } else {
      items.push({ ms: null, topic: "", id: null, sender: ch, replyTo: null, body: text, file: null, reactions: 0 });
    }
  }
  return { items, topics: Array.from(topics).sort(), byId, children };
}

// --- Network + ETag Conditional Fetch ---
async function fetchFromNetwork(ch) {
  let format = "jsonl";
  let url = `./dumps/${ch}.jsonl`;
  let res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) {
    format = "txt";
    url = `./dumps/${ch}.txt`;
    res = await fetch(url, { cache: "no-cache" });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.text();
  const etag = res.headers.get("etag") || res.headers.get("last-modified") || "";
  const record = { key: ch, format, raw, etag, byteLen: raw.length, savedAt: Date.now() };
  await idbSet(record);
  return record;
}

async function headCheck(ch, format) {
  const url = `./dumps/${ch}.${format}`;
  const res = await fetch(url, { method: "HEAD", cache: "no-cache" });
  if (!res.ok) return null;
  return {
    etag: res.headers.get("etag") || res.headers.get("last-modified") || "",
    contentLen: res.headers.get("content-length") || "",
  };
}

function hydrateState(ch, format, raw) {
  const t0 = performance.now();
  const parsed = format === "jsonl" ? parseJsonl(raw, ch) : parseTxt(raw, ch);
  state.ch = ch;
  state.format = format;
  state.items = parsed.items;
  state.byId = parsed.byId;
  state.children = parsed.children;
  state.topics = parsed.topics;

  let latestId = null;
  let latestMs = null;
  for (let i = parsed.items.length - 1; i >= 0; i--) {
    const it = parsed.items[i];
    if (it.id !== null && latestId === null) latestId = it.id;
    if (it.ms !== null && latestMs === null) latestMs = it.ms;
    if (latestId !== null && latestMs !== null) break;
  }
  state.latestId = latestId;
  state.latestMs = latestMs;
  return Math.round(performance.now() - t0);
}

// --- Vault & DTO Builders ---
function classifyUrl(url) {
  if (BUILD_EXT_RE.test(url)) return "builds";
  if (CLOUD_HOST_RE.test(url)) return "cloud";
  if (/github\.com/i.test(url)) return "github";
  if (/t\.me\//i.test(url)) return "telegram";
  return "other";
}

function extractVault(messages) {
  const entries = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.file) {
      entries.push({
        cat: "builds",
        kind: "Telegram File",
        title: `${m.file.name} (${formatSize(m.file.size)})`,
        url: null,
        id: m.id,
        ms: m.ms,
        sender: m.sender,
        topic: m.topic,
        snippet: m.body.length > 180 ? m.body.slice(0, 180) + "…" : m.body,
      });
    }
    if (!HAS_URL_RE.test(m.body)) continue;
    URL_RE.lastIndex = 0;
    let match;
    const seen = new Set();
    while ((match = URL_RE.exec(m.body)) !== null) {
      const rawUrl = (match[2] || match[1]).trim().replace(/[.,;:!?)]+$/, "");
      const href = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;
      if (seen.has(href)) continue;
      seen.add(href);
      const cat = classifyUrl(href);
      entries.push({
        cat,
        kind: cat.toUpperCase(),
        title: rawUrl,
        url: href,
        id: m.id,
        ms: m.ms,
        sender: m.sender,
        topic: m.topic,
        snippet: m.body.length > 180 ? m.body.slice(0, 180) + "…" : m.body,
      });
    }
  }
  return entries;
}

function toCardDto(m) {
  let parentSnippet = "";
  if (m.replyTo) {
    const p = state.byId.get(m.replyTo);
    if (p) parentSnippet = p.body.length > 75 ? p.body.slice(0, 75) + "…" : p.body;
  }
  const hasThread = Boolean(
    (m.replyTo && state.byId.has(m.replyTo)) || (m.id !== null && state.children.has(m.id))
  );
  return {
    id: m.id,
    ms: m.ms,
    topic: m.topic,
    sender: m.sender,
    replyTo: m.replyTo,
    parentSnippet,
    hasThread,
    body: m.body,
    file: m.file,
    reactions: m.reactions,
  };
}

function buildMatcher(input, isRegex) {
  const trimmed = (input || "").trim();
  if (!trimmed) return null;
  if (isRegex) {
    try { const re = new RegExp(trimmed, "i"); return (m) => re.test(m.body) || (m.file && re.test(m.file.name)); }
    catch { return null; }
  }
  const terms = trimmed.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!terms.length) return null;
  return (m) => {
    const low = m.body.toLowerCase();
    const fname = m.file ? m.file.name.toLowerCase() : "";
    for (let i = 0; i < terms.length; i++) {
      if (low.includes(terms[i]) || (fname && fname.includes(terms[i]))) return true;
    }
    return false;
  };
}

function computeChunks(messages, ch, joiner, maxChars, prefix, useIST) {
  if (!maxChars || !messages.length) return [];
  const chunks = [];
  let buf = [];
  let len = prefix.length;
  for (let i = 0; i < messages.length; i++) {
    const raw = formatRaw(messages[i], ch, useIST);
    const addLen = raw.length + (buf.length ? joiner.length : 0);
    if (buf.length && len + addLen > maxChars) {
      chunks.push(buf.join(joiner));
      buf = [raw];
      len = raw.length;
    } else {
      buf.push(raw);
      len += addLen;
    }
  }
  if (buf.length) chunks.push(buf.join(joiner));
  return chunks.map((text, idx) => {
    const header = chunks.length > 1 ? `[Part ${idx + 1}/${chunks.length} — ${ch}]\n` : "";
    return (idx === 0 ? prefix : "") + header + text;
  });
}

// --- RPC Handlers ---
const handlers = {
  async load({ ch, forceNetwork, lastReadId }) {
    let record = null;
    let fromCache = false;
    if (!forceNetwork) {
      record = await idbGet(ch);
      if (record && record.raw) fromCache = true;
    }
    if (!record) {
      record = await fetchFromNetwork(ch);
      fromCache = false;
    }
    const parseMs = hydrateState(ch, record.format, record.raw);
    const unread = lastReadId ? state.items.filter((m) => m.id !== null && m.id > lastReadId).length : 0;
    return {
      topics: state.topics,
      total: state.items.length,
      latestId: state.latestId,
      latestMs: state.latestMs,
      format: record.format,
      fromCache,
      parseMs,
      etag: record.etag || "",
      byteLen: record.byteLen || record.raw.length,
      unread,
    };
  },

  async checkUpdate({ ch, currentEtag, currentFormat, lastReadId }) {
    try {
      const head = await headCheck(ch, currentFormat || "jsonl");
      if (head && currentEtag && head.etag && head.etag === currentEtag) {
        return { updated: false };
      }
      const prev = await idbGet(ch);
      const fresh = await fetchFromNetwork(ch);
      if (prev && prev.raw.length === fresh.raw.length && prev.etag === fresh.etag) {
        return { updated: false };
      }
      if (state.ch !== ch) return { updated: false };
      const parseMs = hydrateState(ch, fresh.format, fresh.raw);
      const unread = lastReadId ? state.items.filter((m) => m.id !== null && m.id > lastReadId).length : 0;
      return {
        updated: true,
        topics: state.topics,
        total: state.items.length,
        latestId: state.latestId,
        latestMs: state.latestMs,
        format: fresh.format,
        parseMs,
        unread,
      };
    } catch {
      return { updated: false };
    }
  },

  filter(p) {
    const t0 = performance.now();
    let pool = state.items;
    let rangeDesc = "All messages";
    let error = null;

    if (p.mode === "date") {
      if (p.startDate && p.endDate && p.startDate > p.endDate) {
        error = { field: "date", message: "Start Date cannot be after End Date." };
        pool = [];
        rangeDesc = "Invalid date range";
      } else if (p.startDate || p.endDate) {
        const sMs = p.startDate ? dateToBoundsMs(p.startDate, false, p.useIST) : -Infinity;
        const eMs = p.endDate ? dateToBoundsMs(p.endDate, true, p.useIST) : Infinity;
        const next = [];
        for (let i = 0; i < pool.length; i++) {
          const ms = pool[i].ms;
          if (ms !== null && ms >= sMs && ms <= eMs) next.push(pool[i]);
        }
        pool = next;
        const tz = p.useIST ? "IST" : "UTC";
        if (p.startDate && p.endDate) rangeDesc = `${p.startDate} to ${p.endDate} (${tz})`;
        else if (p.startDate) rangeDesc = `${p.startDate} (${tz}) to latest`;
        else rangeDesc = `Oldest to ${p.endDate} (${tz})`;
      }
    } else if (p.mode === "id") {
      const sId = p.startId ? parseInt(p.startId, 10) : null;
      const eId = p.endId ? parseInt(p.endId, 10) : null;
      if (sId !== null && eId !== null && sId > eId) {
        error = { field: "id", message: "Start Message # cannot be greater than End Message #." };
        pool = [];
        rangeDesc = "Invalid # range";
      } else if (sId !== null || eId !== null) {
        const next = [];
        for (let i = 0; i < pool.length; i++) {
          const id = pool[i].id;
          if (id !== null && (sId === null || id >= sId) && (eId === null || id <= eId)) next.push(pool[i]);
        }
        pool = next;
        if (sId !== null && eId !== null) rangeDesc = `#${sId} to #${eId}`;
        else if (sId !== null) rangeDesc = `#${sId} to latest`;
        else rangeDesc = `Oldest to #${eId}`;
      }
    }

    const incMatch = buildMatcher(p.keyword, p.isRegex);
    const excMatch = buildMatcher(p.excludeKw, p.isRegex);
    const senderTerm = (p.sender || "").trim().toLowerCase();
    const hasNarrow = Boolean(incMatch || senderTerm || p.linksOnly);

    let matched = [];
    for (let i = 0; i < pool.length; i++) {
      const m = pool[i];
      if (p.topic && m.topic !== p.topic) continue;
      if (excMatch && excMatch(m)) continue;
      if (senderTerm && !m.sender.toLowerCase().includes(senderTerm)) continue;
      if (p.linksOnly && !m.file && !HAS_URL_RE.test(m.body)) continue;
      if (incMatch && !incMatch(m)) continue;
      matched.push(m);
    }

    if (p.expandThreads && hasNarrow && matched.length > 0 && matched.length < state.items.length) {
      const keepIds = new Set();
      for (let i = 0; i < matched.length; i++) {
        const m = matched[i];
        if (m.id !== null) keepIds.add(m.id);
        if (m.replyTo && state.byId.has(m.replyTo)) keepIds.add(m.replyTo);
      }
      for (let i = 0; i < pool.length; i++) {
        const m = pool[i];
        if (m.replyTo && keepIds.has(m.replyTo) && m.id !== null) keepIds.add(m.id);
      }
      matched = pool.filter((m) => (m.id !== null ? keepIds.has(m.id) : matched.includes(m)));
    }

    if (p.mode === "last") {
      const lastN = parseInt(p.lastN, 10) || 0;
      if (lastN > 0 && matched.length > lastN) matched = matched.slice(-lastN);
      rangeDesc = lastN > 0 ? `Last ${lastN}` : "All messages";
    }

    if (p.sortBy === "newest") matched = matched.slice().reverse();
    else if (p.sortBy === "reactions") matched = matched.slice().sort((a, b) => (b.reactions || 0) - (a.reactions || 0));

    state.filtered = matched;
    state.vault = extractVault(matched);

    // Fast character/token estimation without joining huge strings
    const sepLen = p.includeSep ? SEP.length + 2 : 2;
    let estChars = matched.length ? (p.promptPrefix || "").length : 0;
    for (let i = 0; i < matched.length; i++) {
      const m = matched[i];
      estChars += m.body.length + m.sender.length + 34 + (m.file ? m.file.name.length + 24 : 0) + (i ? sepLen : 0);
    }

    let chunkMeta = [];
    if (p.chunkSize > 0 && matched.length > 0 && estChars > p.chunkSize) {
      const joiner = p.includeSep ? `\n${SEP}\n` : "\n\n";
      const chunks = computeChunks(matched, state.ch, joiner, p.chunkSize, p.promptPrefix || "", p.useIST);
      if (chunks.length > 1) {
        chunkMeta = chunks.map((c, idx) => ({ idx, total: chunks.length, chars: c.length, tokens: Math.round(c.length / 4000) }));
      }
    }

    const cards = p.activeView === "cards" ? matched.slice(0, p.pageSize || 60).map(toCardDto) : [];
    let vaultItems = [];
    let vaultFilteredTotal = state.vault.length;
    if (p.activeView === "vault") {
      const v = p.vaultCat === "all" ? state.vault : state.vault.filter((it) => it.cat === p.vaultCat);
      vaultFilteredTotal = v.length;
      vaultItems = v.slice(0, 250);
    }

    let rawPreview = null;
    if (p.activeView === "raw") {
      const joiner = p.includeSep ? `\n${SEP}\n` : "\n\n";
      const full = matched.length ? (p.promptPrefix || "") + matched.map((m) => formatRaw(m, state.ch, p.useIST)).join(joiner) : "";
      rawPreview = {
        text: full.length > PREVIEW_CAP ? full.slice(-PREVIEW_CAP) : full,
        fullLen: full.length,
        truncated: full.length > PREVIEW_CAP,
      };
    }

    return {
      total: state.items.length,
      matchedCount: matched.length,
      estChars,
      estTokens: Math.round(estChars / 4),
      rangeDesc,
      error,
      vaultCount: state.vault.length,
      vaultFilteredTotal,
      vaultItems,
      cards,
      rawPreview,
      chunkMeta,
      filterMs: Math.round(performance.now() - t0),
    };
  },

  getCardsPage({ offset, limit }) {
    const slice = state.filtered.slice(offset, offset + limit).map(toCardDto);
    return { cards: slice, total: state.filtered.length };
  },

  getVault({ cat }) {
    const v = cat === "all" ? state.vault : state.vault.filter((it) => it.cat === cat);
    return { items: v.slice(0, 250), total: v.length };
  },

  getRawPreview({ includeSep, promptPrefix, useIST }) {
    const joiner = includeSep ? `\n${SEP}\n` : "\n\n";
    const full = state.filtered.length
      ? (promptPrefix || "") + state.filtered.map((m) => formatRaw(m, state.ch, useIST)).join(joiner)
      : "";
    return {
      text: full.length > PREVIEW_CAP ? full.slice(-PREVIEW_CAP) : full,
      fullLen: full.length,
      truncated: full.length > PREVIEW_CAP,
    };
  },

  getCopyText({ includeSep, promptPrefix, useIST, chunkIdx, chunkSize }) {
    if (!state.filtered.length) return { text: "" };
    const joiner = includeSep ? `\n${SEP}\n` : "\n\n";
    if (chunkIdx !== null && chunkIdx !== undefined && chunkSize > 0) {
      const chunks = computeChunks(state.filtered, state.ch, joiner, chunkSize, promptPrefix || "", useIST);
      return { text: chunks[chunkIdx] || "" };
    }
    const text = (promptPrefix || "") + state.filtered.map((m) => formatRaw(m, state.ch, useIST)).join(joiner);
    return { text };
  },

  getExport({ fmt, includeSep, promptPrefix, useIST }) {
    const list = state.filtered;
    if (!list.length) return { content: "", mime: "text/plain;charset=utf-8" };
    if (fmt === "md") {
      const tz = useIST ? "IST" : "UTC";
      const content = `# ${state.ch} Export (${list.length} msgs)\n\n` + list.map((m) => {
        const st = m.ms ? `${formatStamp(m.ms, useIST)} ${tz}` : "";
        const topic = m.topic ? ` \`${m.topic}\`` : "";
        const file = m.file ? `\n> Attachment: \`${m.file.name}\` (${formatSize(m.file.size)})\n` : "";
        return `### ${m.sender}${topic} — #${m.id ?? "?"} (${st})\n${file}\n${m.body}\n`;
      }).join("\n---\n\n");
      return { content, mime: "text/markdown;charset=utf-8" };
    }
    if (fmt === "json") {
      const content = JSON.stringify(list.map((m) => ({
        id: m.id,
        timestamp_utc: m.ms ? new Date(m.ms).toISOString() : null,
        topic: m.topic || null,
        sender: m.sender || null,
        reply_to: m.replyTo,
        reactions: m.reactions,
        file: m.file,
        text: m.body,
      })), null, 2);
      return { content, mime: "application/json;charset=utf-8" };
    }
    const joiner = includeSep ? `\n${SEP}\n` : "\n\n";
    const content = (promptPrefix || "") + list.map((m) => formatRaw(m, state.ch, useIST)).join(joiner);
    return { content, mime: "text/plain;charset=utf-8" };
  },

  findInFiltered({ targetId }) {
    const idx = state.filtered.findIndex((m) => m.id === targetId);
    return { idx, existsInDump: state.byId.has(targetId) };
  },

  getThread({ focusId, useIST }) {
    let root = state.byId.get(focusId);
    if (!root) return { found: false };
    const seenUp = new Set();
    while (root.replyTo && state.byId.has(root.replyTo) && !seenUp.has(root.replyTo)) {
      seenUp.add(root.id);
      root = state.byId.get(root.replyTo);
    }
    const nodes = [];
    const visited = new Set();
    function walk(node, depth) {
      if (!node || visited.has(node.id)) return;
      visited.add(node.id);
      nodes.push({ depth, msg: toCardDto(node), raw: formatRaw(node, state.ch, useIST) });
      const kids = state.children.get(node.id) || [];
      kids.sort((a, b) => (a.id || 0) - (b.id || 0));
      for (let i = 0; i < kids.length; i++) walk(kids[i], Math.min(depth + 1, 5));
    }
    walk(root, 0);
    return {
      found: true,
      rootId: root.id,
      nodes: nodes.map((n) => ({ depth: n.depth, msg: n.msg })),
      threadText: nodes.map((n) => n.raw).join(`\n${SEP}\n`),
    };
  },

  async scanAll({ channels, lastReadMap }) {
    const results = await Promise.all(channels.map(async (ch) => {
      try {
        const cached = await idbGet(ch);
        let record = cached;
        if (cached && cached.etag) {
          const head = await headCheck(ch, cached.format || "jsonl");
          if (!head || head.etag !== cached.etag) record = await fetchFromNetwork(ch);
        } else {
          record = await fetchFromNetwork(ch);
        }
        const parsed = record.format === "jsonl" ? parseJsonl(record.raw, ch) : parseTxt(record.raw, ch);
        const savedId = lastReadMap[ch] || 0;
        const unread = savedId ? parsed.items.filter((m) => m.id !== null && m.id > savedId).length : parsed.items.length;
        return { ch, unread, savedId, err: false };
      } catch {
        return { ch, unread: 0, savedId: 0, err: true };
      }
    }));
    return { results };
  },

  async clearCache() {
    await idbClear();
    return { cleared: true };
  },
};

self.onmessage = async (e) => {
  const { reqId, type, payload } = e.data;
  try {
    const fn = handlers[type];
    if (!fn) throw new Error(`Unknown worker action: ${type}`);
    const data = await fn(payload || {});
    self.postMessage({ reqId, ok: true, data });
  } catch (err) {
    self.postMessage({ reqId, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
