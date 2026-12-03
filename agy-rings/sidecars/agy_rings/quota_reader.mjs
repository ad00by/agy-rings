export const QUOTA_ALERT_THRESHOLD = 20;
export const QUOTA_WARN_THRESHOLD = 50;
const QUOTA_TTL_MS = 5000;

// Antigravity native View Usage quota colors:
// - > 50% remaining: sage green (#63984F, sampled from native View Usage)
// - 21% - 50% remaining: warm amber (#D4940A)
// - <= 20% remaining: low-quota highlight red (#D94B4B, matching official 20% highlight threshold)
export const QUOTA_COLORS = Object.freeze({
  good: '#63984F',
  medium: '#D4940A',
  low: '#D94B4B',
});

export function getQuotaTone(remainingPct) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(remainingPct) || 0)));
  if (pct <= QUOTA_ALERT_THRESHOLD) return { level: 'low', color: QUOTA_COLORS.low };
  if (pct <= QUOTA_WARN_THRESHOLD) return { level: 'medium', color: QUOTA_COLORS.medium };
  return { level: 'good', color: QUOTA_COLORS.good };
}

export function isLoopbackUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

export async function loopbackFetch(url, options = {}) {
  if (!isLoopbackUrl(url)) {
    throw new Error(`Blocked non-loopback URL: ${url}`);
  }
  return fetch(url, { ...options, redirect: 'error' });
}

export function formatEnglishReset(isoTime, nowMs = Date.now()) {
  if (!isoTime) return 'Reset time unavailable';
  const targetMs = Date.parse(isoTime);
  if (!Number.isFinite(targetMs)) return 'Reset time unavailable';
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return 'Resetting soon';
  if (diffSec < 60) return 'Resets in <1m';
  const totalMin = Math.floor(diffSec / 60);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0 && days === 0) parts.push(`${mins}m`);
  return `Resets in ${parts.join(' ') || '<1m'}`;
}

export function normalizeQuotaGroups(groups = [], nowMs = Date.now()) {
  if (!Array.isArray(groups)) return [];
  return groups.map(group => {
    const displayName = String(group?.displayName || '').trim() || 'Gemini Models';
    const rawName = displayName.toLowerCase();
    const descMatch = String(group?.description || '').match(/models within this group:\s*([^\n.]+)/i);
    const modelsInGroup = descMatch ? descMatch[1].toLowerCase() : '';
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];

    const readBucket = windowName => {
      const bucket = buckets.find(b => b?.window === windowName);
      if (!bucket || !Number.isFinite(Number(bucket.remainingFraction))) {
        return {
          available: false,
          remainingFraction: null,
          remainingPct: null,
          tone: 'good',
          color: QUOTA_COLORS.good,
          alert: false,
          resetTime: null,
          resetText: 'No limit',
        };
      }
      const frac = Math.max(0, Math.min(1, Number(bucket.remainingFraction)));
      const pct = Math.round(frac * 100);
      const { level, color } = getQuotaTone(pct);
      return {
        available: true,
        remainingFraction: frac,
        remainingPct: pct,
        tone: level,
        color,
        alert: pct <= QUOTA_ALERT_THRESHOLD,
        resetTime: bucket.resetTime || null,
        resetText: formatEnglishReset(bucket.resetTime, nowMs),
      };
    };

    const title = rawName.startsWith('claude')
      ? 'Claude'
      : rawName === 'gemini models'
        ? 'Gemini'
        : displayName;

    return {
      title,
      displayName,
      rawName,
      modelsInGroup,
      fiveHour: readBucket('5h'),
      weekly: readBucket('weekly'),
    };
  });
}

export function matchQuotaGroup(groups = [], modelLabel = '') {
  if (!Array.isArray(groups) || groups.length === 0) return null;
  const mt = String(modelLabel || '').trim().toLowerCase();

  if (mt) {
    for (const g of groups) {
      if (g.title === 'Gemini') continue;
      if (
        (g.rawName.includes('claude') || g.rawName.includes('gpt')) &&
        (mt.includes('claude') || mt.includes('sonnet') || mt.includes('opus') || mt.includes('gpt'))
      ) {
        return g;
      }
      const tokens = g.rawName
        .split(/[^a-z0-9]+/)
        .filter(tok => tok.length >= 3 && !['gemini', 'model', 'models', 'and', 'the', 'for'].includes(tok));
      if (tokens.some(tok => mt.includes(tok))) {
        return g;
      }
    }

    const keys = ['neon', 'carbon', 'argon', 'hydrogen', 'flash', 'claude', 'sonnet', 'opus', 'gpt'];
    const active = keys.filter(k => mt.includes(k));
    if (active.length > 0) {
      const byDesc = groups.find(g => active.some(k => g.modelsInGroup && g.modelsInGroup.includes(k)));
      if (byDesc) return byDesc;
    }
  }

  return groups.find(g => g.title === 'Gemini') || groups[0] || null;
}

export function createQuotaClient(env = process.env) {
  let cachedGroups = [];
  let fetchedAt = 0;
  let inflight = null;

  async function load() {
    const addr = env.ANTIGRAVITY_LS_ADDRESS?.trim();
    const csrf = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
    if (!addr || !csrf) return cachedGroups;
    try {
      const res = await loopbackFetch(`http://${addr}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrf,
        },
        body: '{}',
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return cachedGroups;
      const payload = await res.json();
      const rawGroups = payload?.response?.groups ?? payload?.groups;
      if (Array.isArray(rawGroups)) {
        cachedGroups = rawGroups;
        fetchedAt = Date.now();
      }
    } catch {
      // Keep last known quota on transient failure.
    }
    return cachedGroups;
  }

  return {
    async read(nowMs = Date.now()) {
      if (cachedGroups.length > 0 && nowMs - fetchedAt < QUOTA_TTL_MS) {
        return normalizeQuotaGroups(cachedGroups, nowMs);
      }
      if (!inflight) {
        inflight = load().finally(() => { inflight = null; });
      }
      const raw = await inflight;
      return normalizeQuotaGroups(raw, nowMs);
    },
  };
}
