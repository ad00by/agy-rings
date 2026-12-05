import { realpathSync, watch } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildContextView,
  createContextCache,
  getConversationDirs,
  resolveConversationDb,
} from './context_reader.mjs';
import { createQuotaClient, loopbackFetch } from './quota_reader.mjs';
import { buildSplitArcPaths, startRingInjector } from './ring_injector.mjs';
import {
  createSettingsStore,
  DEFAULT_PRESETS,
  STYLE_RANGES,
} from './settings_store.mjs';

const conversationDirs = getConversationDirs();
const productRoots = conversationDirs.map(dir => dirname(dir));
const contextCache = createContextCache();
const quotaClient = createQuotaClient();
const settingsStore = createSettingsStore();

export async function inspectPane(conversationId, estimate = null, options = {}) {
  const dbPath = resolveConversationDb(conversationId, conversationDirs);
  const snapshot = dbPath ? contextCache.read(dbPath) : null;
  if (conversationId) {
    if (dbPath && snapshot) {
      quotaClient.observeConversation(conversationId, snapshot.lastRequestIndex);
    } else if (!dbPath) {
      quotaClient.observeConversation(conversationId, -1);
    }
  }
  const context = buildContextView(snapshot, estimate);
  const quotaGroups = await quotaClient.read({
    reason: options?.quotaRefreshReason || null,
  });
  const settings = settingsStore.read();
  return { context, quotaGroups, style: settings.style };
}

function buildPanelHtml() {
  const paths = buildSplitArcPaths();
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Antigravity Rings</title>
  <script src="/preload.js"></script>
  <style>
    :root {
      --ar-fg: var(--foreground, #18181b);
      --ar-sub: color-mix(in srgb, var(--ar-fg) 90%, transparent);
      --ar-bg: var(--background, #ffffff);
      --ar-card-bg: var(--card, var(--background, #ffffff));
      --ar-hover: var(--secondary, color-mix(in srgb, var(--ar-fg) 7%, transparent));
      --ar-border-c: color-mix(in srgb, var(--ar-fg) 12%, transparent);
      --ar-warn: #D4940A;
      --ar-alert: #D94B4B;
      --ar-q-track: color-mix(in srgb, var(--ar-fg) 18%, transparent);
      --ar-pv-track: color-mix(in srgb, var(--ar-fg) 14%, transparent);
      --ar-pv-fill: color-mix(in srgb, var(--ar-fg) 52%, transparent);
      --ar-pv-diamond: color-mix(in srgb, var(--ar-fg) 31%, transparent);
      --ar-pv-title-weight: 400;
      --ar-font: "Google Sans Flex", "Google Sans", "Noto Sans SC", system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 14px;
      background: var(--ar-bg);
      color: var(--ar-fg);
      font-family: var(--ar-font);
      font-size: 12.5px;
      line-height: 1.45;
      user-select: none;
      -webkit-font-smoothing: antialiased;
    }
    .section {
      border: 1px solid var(--ar-border-c);
      border-radius: 10px;
      padding: 12px 13px;
      margin-bottom: 10px;
      background: var(--ar-card-bg);
    }
    .sec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 10px;
    }
    .sec-title {
      font-size: 12px;
      font-weight: 500;
      color: var(--ar-fg);
    }
    .muted {
      font-size: 11px;
      color: var(--ar-sub);
    }
    .rings-bar {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 8px;
      border: 1px solid var(--ar-border-c);
    }
    .rings-bar svg {
      width: 16px;
      height: 16px;
      display: block;
      overflow: visible;
    }
    .pv-card {
      border: 1px solid var(--ar-border-c);
      border-radius: 9px;
      padding: 11px 12px;
      background: var(--ar-bg);
    }
    .pv-q-head {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--ar-fg);
      margin-bottom: 8px;
    }
    .pv-q-list {
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .pv-q-item {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .pv-q-left {
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .pv-q-text {
      font-size: 12px;
      font-weight: var(--ar-pv-title-weight);
      font-variation-settings: "ROND" 0, "slnt" 0, "wght" var(--ar-pv-title-weight);
      color: color-mix(in srgb, var(--ar-fg) 62%, transparent);
      font-variant-numeric: tabular-nums;
      line-height: 1.38;
    }
    .pv-q-text[data-low="true"] {
      color: var(--ar-alert);
      font-weight: 500;
      font-variation-settings: "ROND" 0, "slnt" 0, "wght" 500;
    }
    .pv-ctx-sub {
      font-size: 10.5px;
      opacity: 0.88;
    }
    .pv-q-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .pv-q-ring {
      width: 15px;
      height: 15px;
      display: block;
      overflow: visible;
    }
    .sep {
      height: 1px;
      margin: 10px 0;
      background: var(--ar-border-c);
    }

    /* Segmented preset picker */
    .presets {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
    }
    .preset-btn {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 7px 6px;
      border-radius: 8px;
      border: 1px solid var(--ar-border-c);
      background: transparent;
      color: var(--ar-fg);
      font-family: inherit;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .preset-btn:hover { background: var(--ar-hover); }
    .preset-btn[data-active="true"] {
      background: var(--ar-hover);
      border-color: color-mix(in srgb, var(--ar-fg) 36%, transparent);
    }
    .preset-name {
      font-size: 12px;
      font-weight: 500;
    }
    .preset-meta {
      font-size: 10.5px;
      color: var(--ar-sub);
    }
    .reset-btn {
      padding: 2px 7px;
      border: 1px solid var(--ar-border-c);
      border-radius: 6px;
      background: transparent;
      color: var(--ar-sub);
      font-family: inherit;
      font-size: 11px;
      cursor: pointer;
      transition: color 0.14s ease, background 0.14s ease;
    }
    .reset-btn:hover {
      color: var(--ar-fg);
      background: var(--ar-hover);
    }
    .reset-btn[hidden] { display: none; }

    /* Stepless sliders */
    .slider-list {
      display: flex;
      flex-direction: column;
      gap: 11px;
    }
    .slider-item {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .slider-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
    }
    .slider-label {
      font-size: 12px;
      color: var(--ar-fg);
    }
    .slider-val {
      font-size: 11.5px;
      color: var(--ar-sub);
      font-variant-numeric: tabular-nums;
    }
    input[type="range"] {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: 4px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--ar-fg) 14%, transparent);
      outline: none;
      cursor: pointer;
    }
    input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: 13px;
      height: 13px;
      border-radius: 50%;
      background: color-mix(in srgb, var(--ar-fg) 76%, transparent);
      border: 2px solid var(--ar-card-bg);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
      transition: transform 0.1s ease;
    }
    input[type="range"]::-webkit-slider-thumb:hover {
      transform: scale(1.12);
    }
    .status-foot {
      padding: 2px 2px 0;
      font-size: 11px;
      color: var(--ar-sub);
    }
  </style>
</head>
<body>
  <div class="section">
    <div class="sec-head">
      <span class="sec-title">实时效果预览</span>
      <span class="rings-bar" title="输入框底栏双圆环预览">
        <svg viewBox="0 0 18 18">
          <circle class="pv-sw" cx="9" cy="9" r="6.6" fill="none" stroke="var(--ar-pv-track)" stroke-width="2" stroke-linecap="round"/>
          <circle id="pv-ctx-arc" class="pv-sw" cx="9" cy="9" r="6.6" fill="none" stroke="var(--ar-pv-fill)" stroke-width="2" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="65" transform="rotate(-90 9 9)"/>
        </svg>
        <svg viewBox="0 0 18 18">
          <path class="pv-sw" d="${paths.upperPath}" fill="none" stroke="var(--ar-pv-track)" stroke-width="2" stroke-linecap="round"/>
          <path id="pv-5h-arc" class="pv-sw" d="${paths.upperPath}" fill="none" stroke="var(--ar-pv-fill)" stroke-width="2" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="17"/>
          <path class="pv-sw" d="${paths.lowerPath}" fill="none" stroke="var(--ar-pv-track)" stroke-width="2" stroke-linecap="round"/>
          <path id="pv-wk-arc" class="pv-sw" d="${paths.lowerPath}" fill="none" stroke="var(--ar-pv-fill)" stroke-width="2" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="12"/>
          <rect x="7.5" y="7.5" width="3" height="3" rx="0.45" transform="rotate(45 9 9)" fill="var(--ar-pv-diamond)"/>
        </svg>
      </span>
    </div>
    <div class="pv-card">
      <div class="pv-q-item">
        <div class="pv-q-left">
          <span class="pv-q-text">Context window</span>
          <span id="pv-ctx-sub" class="pv-q-text pv-ctx-sub">179K / 512K</span>
        </div>
        <div class="pv-q-right">
          <span id="pv-ctx-pct" class="pv-q-text">35% used</span>
          <svg class="pv-q-ring" viewBox="0 0 18 18">
            <circle class="pv-sw" cx="9" cy="9" r="6.75" fill="none" stroke="var(--ar-q-track)" stroke-width="2"/>
            <circle id="pv-ctx-card-ring" class="pv-sw" cx="9" cy="9" r="6.75" fill="none" stroke="var(--ar-pv-fill)" stroke-width="2" stroke-linecap="butt" pathLength="100" stroke-dasharray="100" stroke-dashoffset="65" transform="rotate(-90 9 9)"/>
          </svg>
        </div>
      </div>
      <div class="sep"></div>
      <div id="pv-q-head" class="pv-q-head">Gemini Models</div>
      <div class="pv-q-list">
        <div class="pv-q-item">
          <div class="pv-q-left">
            <span class="pv-q-text">5h limit</span>
            <span id="pv-q5-reset" class="pv-q-text">Resets in 2h 5m</span>
          </div>
          <div class="pv-q-right">
            <span id="pv-q5-pct" class="pv-q-text">70% left</span>
            <svg class="pv-q-ring" viewBox="0 0 18 18">
              <circle class="pv-sw" cx="9" cy="9" r="6.75" fill="none" stroke="var(--ar-q-track)" stroke-width="2"/>
              <circle id="pv-q5-ring" class="pv-sw" cx="9" cy="9" r="6.75" fill="none" stroke="#63984F" stroke-width="2" stroke-linecap="butt" pathLength="100" stroke-dasharray="100" stroke-dashoffset="30" transform="rotate(-90 9 9)"/>
            </svg>
          </div>
        </div>
        <div class="pv-q-item">
          <div class="pv-q-left">
            <span class="pv-q-text">Weekly limit</span>
            <span id="pv-qw-reset" class="pv-q-text">Resets in 5d 13h</span>
          </div>
          <div class="pv-q-right">
            <span id="pv-qw-pct" class="pv-q-text">85% left</span>
            <svg class="pv-q-ring" viewBox="0 0 18 18">
              <circle class="pv-sw" cx="9" cy="9" r="6.75" fill="none" stroke="var(--ar-q-track)" stroke-width="2"/>
              <circle id="pv-qw-ring" class="pv-sw" cx="9" cy="9" r="6.75" fill="none" stroke="#63984F" stroke-width="2" stroke-linecap="butt" pathLength="100" stroke-dasharray="100" stroke-dashoffset="15" transform="rotate(-90 9 9)"/>
            </svg>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="sec-head">
      <span class="sec-title">推荐挡位</span>
      <button id="reset-preset" type="button" class="reset-btn" hidden>恢复该挡位默认</button>
    </div>
    <div class="presets">
      <button type="button" class="preset-btn" data-preset="light">
        <span class="preset-name">极轻</span>
        <span class="preset-meta">更细更淡</span>
      </button>
      <button type="button" class="preset-btn" data-preset="fine">
        <span class="preset-name">原生</span>
        <span class="preset-meta">对齐原生</span>
      </button>
      <button type="button" class="preset-btn" data-preset="standard">
        <span class="preset-name">加粗</span>
        <span class="preset-meta">清晰醒目</span>
      </button>
    </div>
  </div>

  <div class="section">
    <div class="sec-head">
      <span class="sec-title">无级微调（仅保存至当前挡位）</span>
      <span id="active-tag" class="muted">当前：原生</span>
    </div>
    <div class="slider-list">
      <label class="slider-item">
        <span class="slider-head">
          <span class="slider-label">圆环粗细</span>
          <span id="val-ringStrokeWidth" class="slider-val">2.00 px</span>
        </span>
        <input id="sl-ringStrokeWidth" type="range" min="${STYLE_RANGES.ringStrokeWidth.min}" max="${STYLE_RANGES.ringStrokeWidth.max}" step="${STYLE_RANGES.ringStrokeWidth.step}" value="${DEFAULT_PRESETS.fine.ringStrokeWidth}" />
      </label>

      <label class="slider-item">
        <span class="slider-head">
          <span class="slider-label">灰色深浅</span>
          <span id="val-grayShade" class="slider-val">34%</span>
        </span>
        <input id="sl-grayShade" type="range" min="${STYLE_RANGES.grayShade.min}" max="${STYLE_RANGES.grayShade.max}" step="${STYLE_RANGES.grayShade.step}" value="${DEFAULT_PRESETS.fine.grayShade}" />
      </label>

      <label class="slider-item">
        <span class="slider-head">
          <span class="slider-label">卡片字体粗细</span>
          <span id="val-titleFontWeight" class="slider-val">400</span>
        </span>
        <input id="sl-titleFontWeight" type="range" min="${STYLE_RANGES.titleFontWeight.min}" max="${STYLE_RANGES.titleFontWeight.max}" step="${STYLE_RANGES.titleFontWeight.step}" value="${DEFAULT_PRESETS.fine.titleFontWeight}" />
      </label>
    </div>
  </div>

  <div id="status-foot" class="status-foot">正在检测底栏挂载状态…</div>

  <script>
    const DEFAULTS = ${JSON.stringify(DEFAULT_PRESETS)};
    const PRESET_NAMES = { light: '极轻', fine: '原生', standard: '加粗' };
    let state = { activePreset: 'fine', presets: JSON.parse(JSON.stringify(DEFAULTS)) };
    let saveTimer = null;

    const el = id => document.getElementById(id);
    const presetBtns = [...document.querySelectorAll('.preset-btn')];
    const strokeEls = [...document.querySelectorAll('.pv-sw')];

    function isPresetModified(id) {
      const cur = state.presets[id];
      const def = DEFAULTS[id];
      if (!cur || !def) return false;
      return cur.ringStrokeWidth !== def.ringStrokeWidth ||
        cur.grayShade !== def.grayShade ||
        cur.titleFontWeight !== def.titleFontWeight;
    }

    function applyPreviewStyle(s) {
      const root = document.documentElement;
      const shade = Number(s.grayShade) || 34;
      const ringFill = Math.min(82, shade + 18);
      const ringTrack = Math.max(10, Math.round(shade * 0.36));
      const diamond = Math.max(18, Math.round(shade * 0.9));

      for (const node of strokeEls) node.setAttribute('stroke-width', String(s.ringStrokeWidth));
      root.style.setProperty('--ar-pv-fill', 'color-mix(in srgb, var(--ar-fg) ' + ringFill + '%, transparent)');
      root.style.setProperty('--ar-pv-track', 'color-mix(in srgb, var(--ar-fg) ' + ringTrack + '%, transparent)');
      root.style.setProperty('--ar-pv-diamond', 'color-mix(in srgb, var(--ar-fg) ' + diamond + '%, transparent)');
      root.style.setProperty('--ar-pv-title-weight', String(s.titleFontWeight));

      el('sl-ringStrokeWidth').value = String(s.ringStrokeWidth);
      el('val-ringStrokeWidth').textContent = Number(s.ringStrokeWidth).toFixed(2) + ' px';
      el('sl-grayShade').value = String(s.grayShade);
      el('val-grayShade').textContent = s.grayShade + '%';
      el('sl-titleFontWeight').value = String(s.titleFontWeight);
      el('val-titleFontWeight').textContent = String(s.titleFontWeight);
    }

    function renderControls() {
      const id = state.activePreset;
      const modified = isPresetModified(id);
      for (const btn of presetBtns) {
        btn.setAttribute('data-active', btn.dataset.preset === id ? 'true' : 'false');
      }
      el('active-tag').textContent = '当前：' + (PRESET_NAMES[id] || id) + (modified ? '（已微调）' : '');
      el('reset-preset').hidden = !modified;
      applyPreviewStyle(state.presets[id]);
    }

    async function persist(patch) {
      try {
        const res = await fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (res.ok) {
          const next = await res.json();
          state = { activePreset: next.activePreset, presets: next.presets };
          renderControls();
        }
      } catch {}
    }

    function scheduleSave(values) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        void persist({ activePreset: state.activePreset, targetPreset: state.activePreset, values });
      }, 60);
    }

    for (const btn of presetBtns) {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.preset;
        state.activePreset = nextId;
        renderControls();
        void persist({ activePreset: nextId });
      });
    }

    el('reset-preset').addEventListener('click', () => {
      const id = state.activePreset;
      state.presets[id] = { ...DEFAULTS[id] };
      renderControls();
      void persist({ activePreset: id, resetPreset: id });
    });

    const sliderKeys = ['ringStrokeWidth', 'grayShade', 'titleFontWeight'];
    for (const key of sliderKeys) {
      el('sl-' + key).addEventListener('input', e => {
        const val = Number(e.target.value);
        state.presets[state.activePreset][key] = val;
        renderControls();
        scheduleSave({ ...state.presets[state.activePreset] });
      });
    }

    function footerQuotaStroke(bucket) {
      if (!bucket || !bucket.available) return 'var(--ar-pv-fill)';
      if (bucket.tone === 'low') return '#D94B4B';
      if (bucket.tone === 'medium') return '#D4940A';
      return 'var(--ar-pv-fill)';
    }

    async function refreshStatus(syncSettings = false) {
      try {
        const convId = window.sidecar?.getConversationId?.() || '';
        const res = await fetch('/api/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: convId, initial: Boolean(syncSettings) }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (syncSettings && data.settings) {
          state = { activePreset: data.settings.activePreset, presets: data.settings.presets };
          renderControls();
        }

        el('status-foot').textContent = data.cdpStatus === 'connected'
          ? '底栏双圆环已挂载 · 修改参数后实时生效'
          : '未连接底栏调试端口：请完全退出 Antigravity 并从带 --remote-debugging-port=0 的快捷方式打开';

        const c = data.context;
        if (c) {
          const ctxColor = c.color || 'var(--ar-pv-fill)';
          el('pv-ctx-pct').textContent = c.usedPct + '% used';
          el('pv-ctx-pct').toggleAttribute('data-low', Boolean(c.alert));
          el('pv-ctx-sub').textContent = c.hasData ? (c.usedLabel + ' / ' + c.limitLabel) : '0 / —';
          el('pv-ctx-arc').style.strokeDashoffset = String(100 - c.usedPct);
          el('pv-ctx-arc').style.opacity = c.usedPct > 0 ? '1' : '0';
          el('pv-ctx-arc').setAttribute('stroke', ctxColor);
          el('pv-ctx-card-ring').style.strokeDashoffset = String(100 - c.usedPct);
          el('pv-ctx-card-ring').style.opacity = c.usedPct > 0 ? '1' : '0';
          el('pv-ctx-card-ring').setAttribute('stroke', ctxColor);
        }

        const g = (data.quotaGroups || []).find(x => x.title === 'Gemini') || (data.quotaGroups || [])[0];
        if (g) {
          el('pv-q-head').textContent = g.displayName || g.title;
          if (g.weekly.available) {
            el('pv-qw-pct').textContent = g.weekly.remainingPct + '% left';
            el('pv-qw-pct').toggleAttribute('data-low', g.weekly.alert);
            el('pv-qw-reset').textContent = g.weekly.resetText;
            el('pv-qw-ring').setAttribute('stroke', g.weekly.color || '#63984F');
            el('pv-qw-ring').style.strokeDashoffset = String(100 - g.weekly.remainingPct);
            el('pv-wk-arc').setAttribute('stroke', footerQuotaStroke(g.weekly));
            el('pv-wk-arc').style.strokeDashoffset = String(100 - g.weekly.remainingPct);
          }
          if (g.fiveHour.available) {
            el('pv-q5-pct').textContent = g.fiveHour.remainingPct + '% left';
            el('pv-q5-pct').toggleAttribute('data-low', g.fiveHour.alert);
            el('pv-q5-reset').textContent = g.fiveHour.resetText;
            el('pv-q5-ring').setAttribute('stroke', g.fiveHour.color || '#63984F');
            el('pv-q5-ring').style.strokeDashoffset = String(100 - g.fiveHour.remainingPct);
            el('pv-5h-arc').setAttribute('stroke', footerQuotaStroke(g.fiveHour));
            el('pv-5h-arc').style.strokeDashoffset = String(100 - g.fiveHour.remainingPct);
          }
        }
      } catch {}
    }

    renderControls();
    refreshStatus(true);
    setInterval(() => refreshStatus(false), 3000);
  </script>
</body>
</html>`;
}

function installProcessGuards() {
  const isEpipe = err => err?.code === 'EPIPE';
  for (const stream of [process.stdout, process.stderr]) {
    stream?.on?.('error', err => { if (!isEpipe(err)) throw err; });
  }
  const onFatal = err => {
    if (isEpipe(err)) return;
    try { console.error('[agy-rings] fatal:', err); } catch {}
    process.exit(1);
  };
  process.on('uncaughtException', onFatal);
  process.on('unhandledRejection', onFatal);
}

function startLsWatchdog(lsAddr, onDown) {
  if (!lsAddr) return () => {};
  let failures = 0;
  const timer = setInterval(async () => {
    try {
      const res = await loopbackFetch(`http://${lsAddr}/healthz`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) { failures = 0; return; }
    } catch {}
    failures++;
    if (failures >= 3) onDown('language server stopped');
  }, 5000);
  timer.unref?.();
  return () => clearInterval(timer);
}

function startSelfReloadWatcher(dir, onChange) {
  let timer = null;
  let watcher = null;
  try {
    watcher = watch(dir, (_event, filename) => {
      if (filename && !filename.endsWith('.mjs') && !filename.endsWith('.json')) return;
      clearTimeout(timer);
      timer = setTimeout(() => onChange('plugin files updated'), 400);
    });
    watcher.on('error', () => {});
  } catch {}
  return () => {
    clearTimeout(timer);
    try { watcher?.close(); } catch {}
  };
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  installProcessGuards();

  const injector = startRingInjector({ inspectPane, productRoots });
  let stopping = false;
  const shutdown = async reason => {
    if (stopping) return;
    stopping = true;
    stopWatchdog();
    stopWatcher();
    try { console.log('[agy-rings] stopping:', reason); } catch {}
    try { await injector.stop(); }
    finally { process.exit(0); }
  };

  const stopWatchdog = startLsWatchdog(process.env.ANTIGRAVITY_LS_ADDRESS, shutdown);
  const stopWatcher = startSelfReloadWatcher(dirname(fileURLToPath(import.meta.url)), shutdown);
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => { void shutdown(signal); });
  }

  if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT && process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    const { SidecarApp } = await import('sidecar_sdk');
    const app = new SidecarApp();
    const html = buildPanelHtml();
    app.page('/', () => html);
    app.api('/api/status', async (data = {}) => {
      const convId = data?.conversationId || app.config?.conversationId || '';
      const info = await inspectPane(convId, null, {
        quotaRefreshReason: data?.initial ? 'sidebar' : null,
      });
      return {
        ...info,
        settings: settingsStore.read(),
        cdpStatus: injector.status(),
      };
    }, 'POST');
    app.api('/api/settings', async (data = {}) => {
      const updated = settingsStore.update(data);
      injector.notify();
      return updated;
    }, 'POST');
    await app.run();
  }
}
