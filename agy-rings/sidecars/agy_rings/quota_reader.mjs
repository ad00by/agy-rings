export const QUOTA_ALERT_THRESHOLD = 20;
export const QUOTA_WARN_THRESHOLD = 50;

export const QUOTA_REFRESH_POLICY = Object.freeze({
  cacheTtlMs: 5_000,
  activityDebounceMs: 4_000,
  activityCooldownMs: 30_000,
  hoverCooldownMs: 15_000,
  manualCooldownMs: 5_000,
  resetCooldownMs: 60_000,
  backoffStepsMs: Object.freeze([120_000, 300_000, 900_000]),
});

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

export function createQuotaClient(env = process.env, options = {}) {
  const fetchImpl = options.fetchImpl || loopbackFetch;
  const policy = { ...QUOTA_REFRESH_POLICY, ...(options.policy || {}) };

  let cachedGroups = [];
  let fetchedAt = 0;
  let lastForceAt = 0;
  let backoffUntil = 0;
  let consecutiveFailures = 0;
  let inflight = null;
  let inflightForced = false;

  let firstPendingActivityAt = 0;
  let lastPendingActivityAt = 0;
  const seenConversationIndex = new Map();
  const resetAttemptedAt = new Map();

  function recordForceFailure(nowMs) {
    consecutiveFailures += 1;
    const steps = policy.backoffStepsMs;
    const delay = steps[Math.min(consecutiveFailures - 1, steps.length - 1)] || 120_000;
    backoffUntil = nowMs + delay;
    lastForceAt = nowMs;
  }

  function findExpiredResetTime(nowMs) {
    for (const group of cachedGroups) {
      const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
      for (const bucket of buckets) {
        const iso = bucket?.resetTime;
        if (!iso) continue;
        const targetMs = Date.parse(iso);
        if (!Number.isFinite(targetMs) || targetMs > nowMs) continue;
        const prevAttempt = resetAttemptedAt.get(iso) || 0;
        if (!prevAttempt || nowMs - prevAttempt >= policy.resetCooldownMs) {
          return iso;
        }
      }
    }
    return null;
  }

  function decideForceReason(reason, nowMs) {
    if (nowMs < backoffUntil) return null;

    if (reason === 'manual') {
      if (!lastForceAt || nowMs - lastForceAt >= policy.manualCooldownMs) {
        return { kind: 'manual' };
      }
      return null;
    }

    if (reason === 'hover' || reason === 'sidebar') {
      if (!lastForceAt || nowMs - lastForceAt >= policy.hoverCooldownMs) {
        return { kind: reason };
      }
      return null;
    }

    if (lastPendingActivityAt > 0) {
      const cooldownReady = !lastForceAt || nowMs - lastForceAt >= policy.activityCooldownMs;
      const settled = nowMs - lastPendingActivityAt >= policy.activityDebounceMs;
      const maxWaitReached = firstPendingActivityAt > 0 && nowMs - firstPendingActivityAt >= policy.activityCooldownMs;
      if (cooldownReady && (settled || maxWaitReached)) {
        return { kind: 'activity' };
      }
    }

    const expiredIso = findExpiredResetTime(nowMs);
    if (expiredIso && (!lastForceAt || nowMs - lastForceAt >= policy.hoverCooldownMs)) {
      return { kind: 'reset', resetIso: expiredIso };
    }

    return null;
  }

  async function load(forceRefresh, startedAt, resetIso = null) {
    const addr = env.ANTIGRAVITY_LS_ADDRESS?.trim();
    const csrf = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
    if (!addr || !csrf) return cachedGroups;

    if (forceRefresh) {
      lastForceAt = startedAt;
      if (resetIso) {
        if (resetAttemptedAt.size >= 16) resetAttemptedAt.clear();
        resetAttemptedAt.set(resetIso, startedAt);
      }
    }

    try {
      const res = await fetchImpl(`http://${addr}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrf,
        },
        body: forceRefresh ? '{"forceRefresh":true}' : '{}',
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        if (forceRefresh) recordForceFailure(startedAt);
        return cachedGroups;
      }
      const payload = await res.json();
      const rawGroups = payload?.response?.groups ?? payload?.groups;
      if (Array.isArray(rawGroups)) {
        cachedGroups = rawGroups;
        fetchedAt = startedAt;
        if (forceRefresh) {
          consecutiveFailures = 0;
          backoffUntil = 0;
          if (lastPendingActivityAt > 0 && lastPendingActivityAt <= startedAt) {
            firstPendingActivityAt = 0;
            lastPendingActivityAt = 0;
          }
        }
      } else if (forceRefresh) {
        recordForceFailure(startedAt);
      }
    } catch {
      if (forceRefresh) recordForceFailure(startedAt);
      // Keep last known quota on transient failure.
    }
    return cachedGroups;
  }

  return {
    observeConversation(conversationId, lastRequestIndex, nowMs = Date.now()) {
      if (!conversationId || !Number.isInteger(lastRequestIndex)) return false;
      const prev = seenConversationIndex.get(conversationId);
      if (prev === undefined) {
        if (seenConversationIndex.size >= 64) seenConversationIndex.clear();
        seenConversationIndex.set(conversationId, lastRequestIndex);
        return false;
      }
      if (lastRequestIndex > prev) {
        seenConversationIndex.set(conversationId, lastRequestIndex);
        if (!firstPendingActivityAt) firstPendingActivityAt = nowMs;
        lastPendingActivityAt = nowMs;
        return true;
      }
      if (lastRequestIndex < prev) {
        seenConversationIndex.set(conversationId, lastRequestIndex);
      }
      return false;
    },

    async read(arg = undefined) {
      const opts = typeof arg === 'number' ? { nowMs: arg } : (arg || {});
      const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
      const reason = opts.reason || null;

      let decision = decideForceReason(reason, nowMs);

      if (inflight) {
        if (inflightForced || !decision) {
          const raw = await inflight;
          return normalizeQuotaGroups(raw, nowMs);
        }
        // Wait for non-forced cache read to finish so we stay strictly single-flight,
        // then re-evaluate whether a forced refresh is still needed.
        await inflight;
        decision = decideForceReason(reason, nowMs);
      }

      if (decision) {
        inflightForced = true;
        inflight = load(true, nowMs, decision.resetIso || null).finally(() => {
          inflight = null;
          inflightForced = false;
        });
        const raw = await inflight;
        return normalizeQuotaGroups(raw, nowMs);
      }

      if (cachedGroups.length > 0 && nowMs - fetchedAt < policy.cacheTtlMs) {
        return normalizeQuotaGroups(cachedGroups, nowMs);
      }

      inflightForced = false;
      inflight = load(false, nowMs).finally(() => {
        inflight = null;
      });
      const raw = await inflight;
      return normalizeQuotaGroups(raw, nowMs);
    },

    getDebugState() {
      return {
        fetchedAt,
        lastForceAt,
        backoffUntil,
        consecutiveFailures,
        firstPendingActivityAt,
        lastPendingActivityAt,
      };
    },
  };
}
