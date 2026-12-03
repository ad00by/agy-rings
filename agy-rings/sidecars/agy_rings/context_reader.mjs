import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const CONTEXT_WARN_USED_THRESHOLD = 50;
export const CONTEXT_ALERT_USED_THRESHOLD = 80;

export const CONTEXT_COLORS = Object.freeze({
  medium: '#D4940A',
  high: '#D94B4B',
});

export function getContextTone(usedPct) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(usedPct) || 0)));
  if (pct >= CONTEXT_ALERT_USED_THRESHOLD) return { level: 'high', color: CONTEXT_COLORS.high };
  if (pct >= CONTEXT_WARN_USED_THRESHOLD) return { level: 'medium', color: CONTEXT_COLORS.medium };
  return { level: 'normal', color: null };
}

function readVarint(buf, offset) {
  let value = 0n;
  let shift = 0n;
  let i = offset;
  while (i < buf.length && i - offset < 10) {
    const byte = buf[i++];
    if (i - offset === 10 && byte > 1) {
      throw new RangeError('Invalid 64-bit protobuf varint');
    }
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return [Number(value), i];
    }
    shift += 7n;
  }
  throw new RangeError('Truncated protobuf varint');
}

export function parseProtoFields(buf) {
  const fields = new Map();
  if (!buf || buf.length === 0) return fields;
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let i = 0;
  while (i < bytes.length) {
    try {
      const [tag, next] = readVarint(bytes, i);
      i = next;
      const fieldNum = tag >>> 3;
      const wireType = tag & 7;
      if (fieldNum === 0) break;
      if (!fields.has(fieldNum)) fields.set(fieldNum, []);
      if (wireType === 0) {
        const [val, n] = readVarint(bytes, i);
        i = n;
        fields.get(fieldNum).push(val);
      } else if (wireType === 2) {
        const [len, n] = readVarint(bytes, i);
        i = n;
        if (len < 0 || i + len > bytes.length) break;
        fields.get(fieldNum).push(bytes.subarray(i, i + len));
        i += len;
      } else if (wireType === 5) {
        if (i + 4 > bytes.length) break;
        fields.get(fieldNum).push(bytes.subarray(i, i + 4));
        i += 4;
      } else if (wireType === 1) {
        if (i + 8 > bytes.length) break;
        fields.get(fieldNum).push(bytes.subarray(i, i + 8));
        i += 8;
      } else {
        break;
      }
    } catch {
      break;
    }
  }
  return fields;
}

export function parseGenMetadataRow(idx, data) {
  const top = parseProtoFields(data);
  if (!top.has(1)) return null;
  const meta = parseProtoFields(top.get(1)[0]);

  let uncachedIn = 0;
  let cachedIn = 0;
  if (meta.has(4)) {
    const usage = parseProtoFields(meta.get(4)[0]);
    uncachedIn = usage.get(2)?.[0] || 0;
    cachedIn = usage.get(5)?.[0] || 0;
  }
  const usedTokens = uncachedIn + cachedIn;

  let maxContextTokens = 0;
  if (meta.has(9)) {
    const m9 = parseProtoFields(meta.get(9)[0]);
    if (m9.has(10)) {
      const m10 = parseProtoFields(m9.get(10)[0]);
      if (m10.has(4)) {
        maxContextTokens = m10.get(4)[0] || 0;
      }
    }
  }

  return { idx, usedTokens, maxContextTokens };
}

export function getConversationDirs(dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
  if (dataDir) {
    const root = resolve(dataDir);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') {
        return [join(dirname(dir), 'conversations')];
      }
    }
    return [join(root, 'conversations')];
  }
  return ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(product =>
    join(homedir(), '.gemini', product, 'conversations')
  );
}

export function resolveConversationDb(conversationId, dirs) {
  if (typeof conversationId !== 'string' || !/^[0-9a-zA-Z_-]+$/.test(conversationId)) {
    return null;
  }
  for (const dir of dirs) {
    const candidate = join(dir, `${conversationId}.db`);
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
      return candidate;
    }
  }
  return null;
}

export function readConversationContext(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rows = [];
  try {
    rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
  } finally {
    db.close();
  }

  let usedTokens = 0;
  let maxContextTokens = 0;
  let lastRequestIndex = -1;

  for (const row of rows) {
    const parsed = parseGenMetadataRow(row.idx, row.data);
    if (!parsed) continue;
    if (parsed.maxContextTokens > 0) {
      maxContextTokens = parsed.maxContextTokens;
    }
    if (parsed.usedTokens > 0) {
      usedTokens = parsed.usedTokens;
      lastRequestIndex = parsed.idx;
    }
  }

  return { usedTokens, maxContextTokens, lastRequestIndex };
}

export function createContextCache(reader = readConversationContext) {
  const cache = new Map();

  function fingerprint(dbPath) {
    const main = statSync(dbPath, { throwIfNoEntry: false });
    if (!main?.isFile()) return null;
    const walPath = `${dbPath}-wal`;
    const wal = existsSync(walPath) ? statSync(walPath, { throwIfNoEntry: false }) : null;
    return `${main.size}:${main.mtimeMs}|${wal ? `${wal.size}:${wal.mtimeMs}` : '0'}`;
  }

  return {
    read(dbPath) {
      if (!dbPath) return null;
      const fp = fingerprint(dbPath);
      if (!fp) return null;
      const hit = cache.get(dbPath);
      if (hit && hit.fp === fp) return hit.value;
      try {
        const value = reader(dbPath);
        if (cache.size > 32) cache.clear();
        cache.set(dbPath, { fp, value });
        return value;
      } catch {
        return hit?.value ?? null;
      }
    },
  };
}

export function formatTokens(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Math.max(0, Number(value));
  if (n < 1000) return String(Math.round(n));
  const k = Math.round(n / 100) / 10;
  if (k < 100) return `${k.toFixed(1)}K`;
  const kInt = Math.round(n / 1000);
  if (kInt < 1000) return `${kInt}K`;
  const m = Math.round(n / 100000) / 10;
  return m >= 100 ? `${Math.round(n / 1000000)}M` : `${m.toFixed(1)}M`;
}

export function buildContextView(snapshot, estimate = null) {
  const useEstimate = Boolean(
    estimate &&
    Number.isFinite(estimate.tokens) &&
    estimate.tokens > 0 &&
    Number.isFinite(estimate.limit) &&
    estimate.limit > 0 &&
    (!snapshot || !(snapshot.lastRequestIndex > estimate.generatorMetadataIndex))
  );

  const usedTokens = useEstimate ? estimate.tokens : (snapshot?.usedTokens || 0);
  const maxContextTokens = useEstimate ? estimate.limit : (snapshot?.maxContextTokens || 0);
  const hasLimit = maxContextTokens > 0;
  const remainingTokens = hasLimit ? Math.max(0, maxContextTokens - usedTokens) : 0;
  const usedPct = hasLimit ? Math.max(0, Math.min(100, Math.round((usedTokens / maxContextTokens) * 100))) : 0;
  const remainingPct = hasLimit ? Math.max(0, Math.min(100, Math.round((remainingTokens / maxContextTokens) * 100))) : 100;
  const { level: tone, color } = hasLimit ? getContextTone(usedPct) : { level: 'normal', color: null };

  return {
    usedTokens,
    remainingTokens,
    maxContextTokens,
    usedPct,
    remainingPct,
    tone,
    color,
    hasData: usedTokens > 0 || hasLimit,
    alert: hasLimit && usedPct >= CONTEXT_ALERT_USED_THRESHOLD,
    usedLabel: formatTokens(usedTokens),
    remainingLabel: hasLimit ? formatTokens(remainingTokens) : '—',
    limitLabel: hasLimit ? formatTokens(maxContextTokens) : '—',
  };
}
