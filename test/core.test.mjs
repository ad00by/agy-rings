import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildContextView,
  CONTEXT_COLORS,
  formatTokens,
  getContextTone,
  parseGenMetadataRow,
  parseProtoFields,
} from '../agy-rings/sidecars/agy_rings/context_reader.mjs';
import {
  createQuotaClient,
  formatEnglishReset,
  getQuotaTone,
  isLoopbackUrl,
  matchQuotaGroup,
  normalizeQuotaGroups,
  QUOTA_COLORS,
  QUOTA_REFRESH_POLICY,
} from '../agy-rings/sidecars/agy_rings/quota_reader.mjs';
import {
  buildRuntimeCode,
  buildSplitArcPaths,
  calcDashOffset,
  deriveShadeTokens,
} from '../agy-rings/sidecars/agy_rings/ring_injector.mjs';
import {
  createSettingsStore,
  DEFAULT_PRESETS,
  normalizeSettings,
} from '../agy-rings/sidecars/agy_rings/settings_store.mjs';

function encodeVarint(num) {
  const bytes = [];
  let v = BigInt(num);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeFieldVarint(fieldNum, value) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function encodeFieldBytes(fieldNum, buf) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

test('parseGenMetadataRow extracts uncached+cached context tokens and max limit', () => {
  const usageBuf = Buffer.concat([
    encodeFieldVarint(2, 12000),
    encodeFieldVarint(5, 121100),
  ]);
  const m10 = encodeFieldVarint(4, 512000);
  const m9 = encodeFieldBytes(10, m10);
  const m1 = Buffer.concat([
    encodeFieldBytes(4, usageBuf),
    encodeFieldBytes(9, m9),
  ]);
  const top = encodeFieldBytes(1, m1);

  assert.ok(parseProtoFields(top).has(1));
  const row = parseGenMetadataRow(7, top);
  assert.deepEqual(row, {
    idx: 7,
    usedTokens: 133100,
    maxContextTokens: 512000,
  });
});

test('getContextTone and buildContextView report used stats & 50%/80% thresholds', () => {
  assert.deepEqual(getContextTone(0), { level: 'normal', color: null });
  assert.deepEqual(getContextTone(49), { level: 'normal', color: null });
  assert.deepEqual(getContextTone(50), { level: 'medium', color: CONTEXT_COLORS.medium });
  assert.deepEqual(getContextTone(79), { level: 'medium', color: CONTEXT_COLORS.medium });
  assert.deepEqual(getContextTone(80), { level: 'high', color: CONTEXT_COLORS.high });
  assert.deepEqual(getContextTone(100), { level: 'high', color: CONTEXT_COLORS.high });

  const fresh = buildContextView(null);
  assert.equal(fresh.usedPct, 0);
  assert.equal(fresh.tone, 'normal');
  assert.equal(fresh.color, null);
  assert.equal(fresh.hasData, false);
  assert.equal(fresh.alert, false);

  const mid = buildContextView({ usedTokens: 278000, maxContextTokens: 512000, lastRequestIndex: 3 });
  assert.equal(mid.usedPct, 54);
  assert.equal(mid.tone, 'medium');
  assert.equal(mid.color, '#D4940A');
  assert.equal(mid.alert, false);
  assert.equal(mid.usedLabel, '278K');
  assert.equal(mid.limitLabel, '512K');

  const high = buildContextView({ usedTokens: 409600, maxContextTokens: 512000, lastRequestIndex: 5 });
  assert.equal(high.usedPct, 80);
  assert.equal(high.tone, 'high');
  assert.equal(high.color, '#D94B4B');
  assert.equal(high.alert, true);

  const compacted = buildContextView(
    { usedTokens: 409600, maxContextTokens: 512000, lastRequestIndex: 5 },
    { tokens: 32000, limit: 512000, generatorMetadataIndex: 5 }
  );
  assert.equal(compacted.usedTokens, 32000);
  assert.equal(compacted.usedPct, 6);
  assert.equal(compacted.tone, 'normal');
  assert.equal(compacted.color, null);
  assert.equal(compacted.alert, false);
});

test('formatTokens handles small, K, and M ranges cleanly', () => {
  assert.equal(formatTokens(420), '420');
  assert.equal(formatTokens(24800), '24.8K');
  assert.equal(formatTokens(512000), '512K');
  assert.equal(formatTokens(1250000), '1.3M');
});

test('getQuotaTone and normalizeQuotaGroups follow Antigravity native color rules (>50% green, 21-50% amber, <=20% red)', () => {
  assert.deepEqual(getQuotaTone(85), { level: 'good', color: QUOTA_COLORS.good });
  assert.deepEqual(getQuotaTone(51), { level: 'good', color: QUOTA_COLORS.good });
  assert.deepEqual(getQuotaTone(50), { level: 'medium', color: QUOTA_COLORS.medium });
  assert.deepEqual(getQuotaTone(21), { level: 'medium', color: QUOTA_COLORS.medium });
  assert.deepEqual(getQuotaTone(20), { level: 'low', color: QUOTA_COLORS.low });
  assert.deepEqual(getQuotaTone(0), { level: 'low', color: QUOTA_COLORS.low });

  const now = Date.parse('2026-12-02T10:00:00Z');
  const raw = [
    {
      displayName: 'Gemini Models',
      description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen',
      buckets: [
        { window: '5h', remainingFraction: 0.70, resetTime: '2026-12-02T12:05:00Z' },
        { window: 'weekly', remainingFraction: 0.85, resetTime: '2026-12-07T23:00:00Z' },
      ],
    },
    {
      displayName: 'Claude and GPT models',
      description: 'Models within this group: Claude Sonnet 5.5, Claude Opus 5.5',
      buckets: [
        { window: '5h', remainingFraction: 0.20, resetTime: '2026-12-02T10:45:00Z' },
        { window: 'weekly', remainingFraction: 0.42, resetTime: '2026-12-08T00:00:00Z' },
      ],
    },
  ];

  const groups = normalizeQuotaGroups(raw, now);
  const gemini = matchQuotaGroup(groups, 'Gemini 4 Neon High');
  assert.equal(gemini.displayName, 'Gemini Models');
  assert.equal(gemini.weekly.remainingPct, 85);
  assert.equal(gemini.weekly.color, '#63984F');
  assert.equal(gemini.weekly.alert, false);
  assert.equal(gemini.weekly.resetText, 'Resets in 5d 13h');
  assert.equal(gemini.fiveHour.remainingPct, 70);
  assert.equal(gemini.fiveHour.resetText, 'Resets in 2h 5m');

  const claude = matchQuotaGroup(groups, 'Claude Opus 5.5 (thinking)');
  assert.equal(claude.displayName, 'Claude and GPT models');
  assert.equal(claude.fiveHour.remainingPct, 20);
  assert.equal(claude.fiveHour.alert, true);
  assert.equal(claude.fiveHour.color, '#D94B4B');
  assert.equal(claude.fiveHour.resetText, 'Resets in 45m');
  assert.equal(claude.weekly.tone, 'medium');
  assert.equal(claude.weekly.color, '#D4940A');
});

test('formatEnglishReset matches native Antigravity compact countdown strings', () => {
  const now = Date.parse('2026-12-02T10:00:00Z');
  assert.equal(formatEnglishReset('2026-12-02T09:59:00Z', now), 'Resetting soon');
  assert.equal(formatEnglishReset('2026-12-02T10:00:30Z', now), 'Resets in <1m');
  assert.equal(formatEnglishReset('2026-12-02T12:05:00Z', now), 'Resets in 2h 5m');
  assert.equal(formatEnglishReset('2026-12-07T23:00:00Z', now), 'Resets in 5d 13h');
});

test('settings store supports switching presets, legacy migration, independent tweaks, and reset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rings-test-'));
  try {
    const filePath = join(dir, 'settings.json');
    // Seed a legacy v1 file with barHeight and verify clean migration to v3 3-param schema
    writeFileSync(filePath, JSON.stringify({
      activePreset: 'fine',
      presets: {
        light: { ringStrokeWidth: 1.35, grayShade: 28, titleFontWeight: 350, barHeight: 2.5 },
        fine: { ringStrokeWidth: 1.65, grayShade: 34, titleFontWeight: 400, barHeight: 3.5 },
        standard: { ringStrokeWidth: 1.95, grayShade: 44, titleFontWeight: 450, barHeight: 4.5 },
      },
    }));
    const store = createSettingsStore(filePath);
    const migrated = store.read();
    assert.equal(migrated.activePreset, 'fine');
    assert.deepEqual(migrated.style, DEFAULT_PRESETS.fine);
    assert.equal(migrated.style.ringStrokeWidth, 2.0);
    assert.equal('barHeight' in migrated.style, false);

    // Customize 'light' preset only; 'fine' stays untouched
    store.update({
      activePreset: 'light',
      targetPreset: 'light',
      values: { ringStrokeWidth: 1.25, grayShade: 22, titleFontWeight: 330 },
    });
    const afterLight = store.read();
    assert.equal(afterLight.activePreset, 'light');
    assert.equal(afterLight.style.ringStrokeWidth, 1.25);
    assert.deepEqual(afterLight.presets.fine, DEFAULT_PRESETS.fine);

    // Reset only 'light'
    store.update({ activePreset: 'light', resetPreset: 'light' });
    assert.deepEqual(store.read().presets.light, DEFAULT_PRESETS.light);
    assert.equal(normalizeSettings({ activePreset: 'unknown' }).activePreset, 'fine');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('split arc geometry, shade derivation, runtime bundle syntax, and loopback guard', () => {
  const paths = buildSplitArcPaths();
  assert.match(paths.upperPath, /^M 3\.59 5\.21 A 6\.6 6\.6 0 0 1 14\.41 5\.21$/);
  assert.match(paths.lowerPath, /^M 2\.4 9 A 6\.6 6\.6 0 0 0 15\.6 9$/);

  assert.equal(calcDashOffset(100), 0);
  assert.equal(calcDashOffset(46), 54);
  assert.equal(calcDashOffset(0), 100);

  const shades = deriveShadeTokens(34);
  assert.equal(shades.ringFillPct, 52);

  const bundle = buildRuntimeCode(999);
  assert.doesNotThrow(() => new Function(bundle.code));

  assert.equal(isLoopbackUrl('http://127.0.0.1:5387/healthz'), true);
  assert.equal(isLoopbackUrl('http://localhost:9222/json/list'), true);
  assert.equal(isLoopbackUrl('https://example.com/api'), false);
});

function makeMockQuotaPayload(pct5h, resetIso = '2026-12-05T15:00:00Z') {
  return {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { window: '5h', remainingFraction: pct5h / 100, resetTime: resetIso },
            { window: 'weekly', remainingFraction: 0.80, resetTime: '2026-12-10T00:00:00Z' },
          ],
        },
      ],
    },
  };
}

test('quota client stays idle with zero forceRefresh and ignores tab-switch baselines', async () => {
  const calls = [];
  const fetchImpl = async (_url, opts) => {
    calls.push(JSON.parse(opts.body));
    return { ok: true, json: async () => makeMockQuotaPayload(82) };
  };
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5000', ANTIGRAVITY_CSRF_TOKEN: 'tok' };
  const client = createQuotaClient(env, { fetchImpl });

  const t0 = Date.parse('2026-12-05T12:00:00Z');
  // Cold read + idle polling over 10 minutes
  await client.read({ nowMs: t0 });
  client.observeConversation('conv-a', 12, t0);
  client.observeConversation('conv-b', 45, t0 + 1000);
  client.observeConversation('conv-a', 12, t0 + 2000);

  for (let s = 1; s <= 600; s += 5) {
    await client.read({ nowMs: t0 + s * 1000 });
  }
  assert.ok(calls.length > 10);
  assert.equal(calls.filter(c => c.forceRefresh === true).length, 0);

  // Brand-new conversation starts at -1, then completes first turn at idx 0
  assert.equal(client.observeConversation('conv-new', -1, t0 + 610_000), false);
  assert.equal(client.observeConversation('conv-new', 0, t0 + 612_000), true);
  // Before 4s debounce -> still not forced
  await client.read({ nowMs: t0 + 615_000 });
  assert.equal(calls.filter(c => c.forceRefresh === true).length, 0);
  // At 4s debounce -> fires exactly 1 forceRefresh
  await client.read({ nowMs: t0 + 616_000 });
  assert.equal(calls.filter(c => c.forceRefresh === true).length, 1);
  // Subsequent idle ticks do not force again
  await client.read({ nowMs: t0 + 660_000 });
  assert.equal(calls.filter(c => c.forceRefresh === true).length, 1);
});

test('quota client refreshes mid-run every 30s during continuous tool calls and flushes after stop', async () => {
  const calls = [];
  let pct = 80;
  const fetchImpl = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ forced: Boolean(body.forceRefresh), pct });
    if (body.forceRefresh) pct -= 1;
    return { ok: true, json: async () => makeMockQuotaPayload(pct) };
  };
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5000', ANTIGRAVITY_CSRF_TOKEN: 'tok' };
  const client = createQuotaClient(env, { fetchImpl });

  const t0 = Date.parse('2026-12-05T12:00:00Z');
  await client.read({ nowMs: t0 });
  client.observeConversation('conv-long', 1, t0);

  // Simulate continuous tool calls every 2.5s for 70s (would starve naive trailing debounce)
  let idx = 1;
  for (let ms = 2500; ms <= 70_000; ms += 2500) {
    idx += 1;
    client.observeConversation('conv-long', idx, t0 + ms);
    await client.read({ nowMs: t0 + ms });
  }
  const forcedDuringRun = calls.filter(c => c.forced).length;
  assert.equal(forcedDuringRun, 2, 'should force-refresh at ~30s and ~60s during continuous activity');

  // Activity stops at 70s; trailing flush fires once 30s cooldown from ~62.5s expires
  await client.read({ nowMs: t0 + 75_000 });
  assert.equal(calls.filter(c => c.forced).length, 2);
  await client.read({ nowMs: t0 + 95_000 });
  assert.equal(calls.filter(c => c.forced).length, 3);
  // Idle afterward -> no further forced refreshes
  await client.read({ nowMs: t0 + 200_000 });
  assert.equal(calls.filter(c => c.forced).length, 3);
});

test('quota client enforces hover/sidebar/manual cooldowns, resetTime guard, backoff, and single-flight', async () => {
  const calls = [];
  let failNext = false;
  let releasePending = null;
  let holdFirst = false;

  const fetchImpl = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ forced: Boolean(body.forceRefresh) });
    if (holdFirst) {
      holdFirst = false;
      await new Promise(resolve => { releasePending = resolve; });
    }
    if (failNext) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    return { ok: true, json: async () => makeMockQuotaPayload(75, '2026-12-05T12:10:00Z') };
  };
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5000', ANTIGRAVITY_CSRF_TOKEN: 'tok' };
  const client = createQuotaClient(env, { fetchImpl });

  const t0 = Date.parse('2026-12-05T12:00:00Z');
  // Single-flight: non-forced call in flight, manual click arrives concurrently -> runs sequentially, not concurrently
  holdFirst = true;
  const pCache = client.read({ nowMs: t0 });
  const pManual = client.read({ nowMs: t0 + 100, reason: 'manual' });
  assert.equal(calls.length, 1, 'second call must wait instead of firing concurrently');
  releasePending();
  await Promise.all([pCache, pManual]);
  assert.deepEqual(calls.map(c => c.forced), [false, true]);

  // Manual cooldown (5s) and hover/sidebar cooldown (15s)
  await client.read({ nowMs: t0 + 3_000, reason: 'manual' });
  assert.equal(calls.filter(c => c.forced).length, 1);
  await client.read({ nowMs: t0 + 6_000, reason: 'manual' });
  assert.equal(calls.filter(c => c.forced).length, 2);
  await client.read({ nowMs: t0 + 15_000, reason: 'hover' });
  assert.equal(calls.filter(c => c.forced).length, 2);
  await client.read({ nowMs: t0 + 21_500, reason: 'sidebar' });
  assert.equal(calls.filter(c => c.forced).length, 3);

  // Crossing resetTime (12:10:00Z) triggers 1 refresh, then 60s clock-skew guard blocks repeats
  const tReset = Date.parse('2026-12-05T12:10:01Z');
  await client.read({ nowMs: tReset });
  assert.equal(calls.filter(c => c.forced).length, 4);
  await client.read({ nowMs: tReset + 20_000 });
  assert.equal(calls.filter(c => c.forced).length, 4);
  await client.read({ nowMs: tReset + QUOTA_REFRESH_POLICY.resetCooldownMs + 1000 });
  assert.equal(calls.filter(c => c.forced).length, 5);

  // Backoff on 429: 2m -> 5m -> 15m, keeps cached data, resets on recovery
  failNext = true;
  const tFail1 = tReset + 120_000;
  const resAfter429 = await client.read({ nowMs: tFail1, reason: 'manual' });
  assert.equal(resAfter429[0].fiveHour.remainingPct, 75, 'keeps cached data on failure');
  assert.equal(client.getDebugState().consecutiveFailures, 1);
  assert.equal(client.getDebugState().backoffUntil, tFail1 + 120_000);

  // During 2m backoff window, even manual click cannot force-refresh
  const forcedBefore = calls.filter(c => c.forced).length;
  await client.read({ nowMs: tFail1 + 60_000, reason: 'manual' });
  assert.equal(calls.filter(c => c.forced).length, forcedBefore);

  // Second failure escalates to 5m backoff
  const tFail2 = tFail1 + 120_000;
  await client.read({ nowMs: tFail2, reason: 'manual' });
  assert.equal(client.getDebugState().consecutiveFailures, 2);
  assert.equal(client.getDebugState().backoffUntil, tFail2 + 300_000);

  // Recovery after 5m backoff clears consecutiveFailures & backoffUntil
  failNext = false;
  await client.read({ nowMs: tFail2 + 300_000, reason: 'manual' });
  assert.equal(client.getDebugState().consecutiveFailures, 0);
  assert.equal(client.getDebugState().backoffUntil, 0);
});
