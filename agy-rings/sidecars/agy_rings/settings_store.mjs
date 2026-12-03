import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const SETTINGS_SCHEMA_VERSION = 3;
export const PRESET_IDS = Object.freeze(['light', 'fine', 'standard']);

// v1 defaults kept for clean migration of unmodified legacy presets
const V1_DEFAULTS = Object.freeze({
  light: { ringStrokeWidth: 1.35, grayShade: 28, titleFontWeight: 350 },
  fine: { ringStrokeWidth: 1.65, grayShade: 34, titleFontWeight: 400 },
  standard: { ringStrokeWidth: 1.95, grayShade: 44, titleFontWeight: 450 },
});

// v3 defaults aligned to Antigravity native View Usage ring weight (~2.0 in 18x18 viewBox)
export const DEFAULT_PRESETS = Object.freeze({
  light: Object.freeze({
    ringStrokeWidth: 1.55,
    grayShade: 28,
    titleFontWeight: 350,
  }),
  fine: Object.freeze({
    ringStrokeWidth: 2.0,
    grayShade: 34,
    titleFontWeight: 400,
  }),
  standard: Object.freeze({
    ringStrokeWidth: 2.35,
    grayShade: 44,
    titleFontWeight: 460,
  }),
});

export const STYLE_RANGES = Object.freeze({
  ringStrokeWidth: Object.freeze({ min: 1.0, max: 2.8, step: 0.05 }),
  grayShade: Object.freeze({ min: 15, max: 75, step: 1 }),
  titleFontWeight: Object.freeze({ min: 300, max: 600, step: 10 }),
});

function clampNumber(value, min, max, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.max(min, Math.min(max, n));
  return Number(clamped.toFixed(decimals));
}

function matchesLegacyV1(a, b) {
  if (!a || !b) return false;
  return a.ringStrokeWidth === b.ringStrokeWidth &&
    a.grayShade === b.grayShade &&
    a.titleFontWeight === b.titleFontWeight;
}

export function sanitizeStyleValues(raw = {}, fallback = DEFAULT_PRESETS.fine) {
  const ringStrokeWidth =
    clampNumber(raw?.ringStrokeWidth, STYLE_RANGES.ringStrokeWidth.min, STYLE_RANGES.ringStrokeWidth.max, 2)
    ?? fallback.ringStrokeWidth;
  const grayShade =
    clampNumber(raw?.grayShade, STYLE_RANGES.grayShade.min, STYLE_RANGES.grayShade.max, 0)
    ?? fallback.grayShade;
  const titleFontWeight =
    clampNumber(raw?.titleFontWeight, STYLE_RANGES.titleFontWeight.min, STYLE_RANGES.titleFontWeight.max, 0)
    ?? fallback.titleFontWeight;
  return { ringStrokeWidth, grayShade, titleFontWeight };
}

export function normalizeSettings(raw = {}) {
  const activePreset = PRESET_IDS.includes(raw?.activePreset) ? raw.activePreset : 'fine';
  const isLegacyV1 = !raw?.schemaVersion || raw.schemaVersion < 2;
  const presets = {};
  for (const id of PRESET_IDS) {
    const incoming = raw?.presets?.[id];
    if (isLegacyV1 && incoming && matchesLegacyV1(incoming, V1_DEFAULTS[id])) {
      presets[id] = { ...DEFAULT_PRESETS[id] };
    } else {
      presets[id] = sanitizeStyleValues(incoming, DEFAULT_PRESETS[id]);
    }
  }
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    activePreset,
    presets,
    style: { ...presets[activePreset] },
  };
}

export function defaultSettingsPath() {
  return join(homedir(), '.gemini', 'config', 'agy-rings', 'settings.json');
}

export function createSettingsStore(filePath = defaultSettingsPath()) {
  let cached = normalizeSettings();
  let lastFp = '';

  function read() {
    try {
      const stat = statSync(filePath, { throwIfNoEntry: false });
      if (!stat?.isFile()) {
        cached = normalizeSettings();
        lastFp = '';
        return cached;
      }
      const fp = `${stat.size}:${stat.mtimeMs}`;
      if (fp !== lastFp) {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        cached = normalizeSettings(parsed);
        lastFp = fp;
      }
    } catch {
      cached = normalizeSettings();
      lastFp = '';
    }
    return cached;
  }

  function write(next) {
    const normalized = normalizeSettings({ ...next, schemaVersion: SETTINGS_SCHEMA_VERSION });
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({
        schemaVersion: SETTINGS_SCHEMA_VERSION,
        activePreset: normalized.activePreset,
        presets: normalized.presets,
      }, null, 2) + '\n',
      'utf8'
    );
    renameSync(tmp, filePath);
    lastFp = '';
    return read();
  }

  function update(patch = {}) {
    const current = read();
    const nextPresets = {
      light: { ...current.presets.light },
      fine: { ...current.presets.fine },
      standard: { ...current.presets.standard },
    };

    const nextActive = PRESET_IDS.includes(patch.activePreset) ? patch.activePreset : current.activePreset;

    if (patch.resetPreset && PRESET_IDS.includes(patch.resetPreset)) {
      nextPresets[patch.resetPreset] = { ...DEFAULT_PRESETS[patch.resetPreset] };
    }

    const targetPreset = PRESET_IDS.includes(patch.targetPreset) ? patch.targetPreset : nextActive;
    if (patch.values && typeof patch.values === 'object') {
      nextPresets[targetPreset] = sanitizeStyleValues(
        { ...nextPresets[targetPreset], ...patch.values },
        nextPresets[targetPreset]
      );
    }

    return write({ activePreset: nextActive, presets: nextPresets });
  }

  return { read, update, filePath };
}
