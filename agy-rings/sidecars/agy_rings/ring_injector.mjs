import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loopbackFetch } from './quota_reader.mjs';
import { DEFAULT_PRESETS } from './settings_store.mjs';

const TICK_MS = 1000;
const INSTANCE_TS = Date.now();

const DEFAULT_PORT_FILE =
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'win32'
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');

// Geometry constants for the 18x18 dual-ring SVG icons:
// - Left ring: continuous 360° circle (used context ratio; 0% empty -> fills clockwise)
// - Right ring: split 110° upper arc (5h remaining) + 180° lower arc (weekly remaining)
//               + symmetric 35° left/right gaps + subtle center diamond
export const RING_GEOMETRY = Object.freeze({
  cx: 9,
  cy: 9,
  r: 6.6,
  upperStartDeg: 215,
  upperEndDeg: 325,
  lowerStartDeg: 180,
  lowerEndDeg: 0,
});

export function polarPoint(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return {
    x: Number((cx + r * Math.cos(rad)).toFixed(2)),
    y: Number((cy + r * Math.sin(rad)).toFixed(2)),
  };
}

export function buildSplitArcPaths(geom = RING_GEOMETRY) {
  const { cx, cy, r, upperStartDeg, upperEndDeg, lowerStartDeg, lowerEndDeg } = geom;
  const uStart = polarPoint(cx, cy, r, upperStartDeg);
  const uEnd = polarPoint(cx, cy, r, upperEndDeg);
  const lStart = polarPoint(cx, cy, r, lowerStartDeg);
  const lEnd = polarPoint(cx, cy, r, lowerEndDeg);
  return {
    upperPath: `M ${uStart.x} ${uStart.y} A ${r} ${r} 0 0 1 ${uEnd.x} ${uEnd.y}`,
    lowerPath: `M ${lStart.x} ${lStart.y} A ${r} ${r} 0 0 0 ${lEnd.x} ${lEnd.y}`,
  };
}

export function calcDashOffset(pct) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  return Number((100 - clamped).toFixed(2));
}

export function deriveShadeTokens(grayShade = DEFAULT_PRESETS.fine.grayShade) {
  const shade = Math.max(15, Math.min(75, Math.round(Number(grayShade) || 34)));
  return {
    ringFillPct: Math.min(82, shade + 18),
    ringHoverPct: Math.min(92, shade + 34),
    ringTrackPct: Math.max(10, Math.round(shade * 0.36)),
    diamondPct: Math.max(18, Math.round(shade * 0.9)),
  };
}

// ============================================================================
// Page-side runtime (serialized into the Antigravity renderer via CDP)
// ============================================================================
function createPageRuntime(owner, bundleHash, paths, defaultStyle) {
  const HOST_ATTR = 'data-agy-rings-host';
  const NON_MAIN = '[data-side-panel-composer], [data-testid="side-question-tab-content"], [data-testid="subagent-tab-composer"], [data-testid="voice-dock-composer"]';
  const paneMap = new Map();
  let disposed = false;
  let nextPaneKey = 1;
  let quotaHoverNonce = 0;
  let quotaManualNonce = 0;

  const escapeHtml = value => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const clampPct = val => Math.max(0, Math.min(100, Number(val) || 0));

  const conversationIdOf = el => {
    const id = el?.getAttribute('data-cascade-id');
    return /^[0-9a-f-]{36}$/i.test(id || '') ? id : '';
  };

  const findMainFooters = () => {
    const items = [];
    for (const footerRow of document.querySelectorAll('.agy-composer-footer')) {
      if (footerRow.closest(NON_MAIN)) continue;
      const view = footerRow.closest('[data-testid="conversation-view"]');
      if (!view && !footerRow.closest('[data-testid="agent-input-box"]')?.closest('[data-media-drop-scope]')) continue;
      if (!footerRow.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) continue;
      const r = footerRow.getBoundingClientRect();
      if (Math.min(r.bottom, innerHeight) <= Math.max(r.top, 0) ||
          Math.min(r.right, innerWidth) <= Math.max(r.left, 0)) continue;
      const children = [...footerRow.children].filter(node => node.tagName === 'DIV');
      const rightGroup = children.length >= 2 ? children[children.length - 1] : footerRow;
      items.push({
        footerRow,
        mountTarget: rightGroup,
        view: view || null,
        hasView: Boolean(view),
      });
    }
    return items;
  };

  const readCompactionEstimate = (el, convId) => {
    if (!el || !convId) return null;
    try {
      const fiberKey = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
      for (let fiber = fiberKey && el[fiberKey], depth = 0; fiber && depth < 100; fiber = fiber.return, depth++) {
        const values = [fiber.memoizedProps?.value];
        for (let dep = fiber.dependencies?.firstContext; dep; dep = dep.next) values.push(dep.memoizedValue);
        for (const val of values) {
          const state = val?.getAgentStates?.()?.get?.(convId)?.provider?.getState?.();
          if (state?.conversationId !== convId) continue;
          const usage = state.contextWindowUsage;
          if (usage?.estimatedAfterCompaction !== true) return null;
          const { estimatedTokensUsed: tokens, maxContextTokens: limit, generatorMetadataIndex } = usage;
          if (Number.isSafeInteger(tokens) && tokens > 0 &&
              Number.isSafeInteger(limit) && limit > 0 &&
              Number.isSafeInteger(generatorMetadataIndex) && generatorMetadataIndex >= 0) {
            return { tokens, limit, generatorMetadataIndex };
          }
          return null;
        }
      }
    } catch {}
    return null;
  };

  const readModelLabel = footerRow => {
    const trigger = footerRow.querySelector('button[data-testid="model-selector-trigger"]');
    if (trigger?.textContent) return trigger.textContent.trim();
    const leftGroup = footerRow.querySelector(':scope > div:first-child');
    return leftGroup?.textContent?.trim() || '';
  };

  const matchQuota = (groups, modelLabel) => {
    if (!Array.isArray(groups) || groups.length === 0) return null;
    const mt = String(modelLabel || '').toLowerCase();
    if (mt) {
      for (const g of groups) {
        if (g.title === 'Gemini') continue;
        if ((g.rawName.includes('claude') || g.rawName.includes('gpt')) &&
            (mt.includes('claude') || mt.includes('sonnet') || mt.includes('opus') || mt.includes('gpt'))) {
          return g;
        }
        const tokens = g.rawName
          .split(/[^a-z0-9]+/)
          .filter(tok => tok.length >= 3 && !['gemini', 'model', 'models', 'and', 'the', 'for'].includes(tok));
        if (tokens.some(tok => mt.includes(tok))) return g;
      }
      const keys = ['neon', 'carbon', 'argon', 'hydrogen', 'flash', 'claude', 'sonnet', 'opus', 'gpt'];
      const active = keys.filter(k => mt.includes(k));
      if (active.length > 0) {
        const byDesc = groups.find(g => active.some(k => g.modelsInGroup && g.modelsInGroup.includes(k)));
        if (byDesc) return byDesc;
      }
    }
    return groups.find(g => g.title === 'Gemini') || groups[0] || null;
  };

  const STYLES = `
    :host {
      display: inline-flex;
      align-items: center;
      flex-shrink: 0;
      margin-left: 2px;
      margin-right: 4px;
      user-select: none;
      --ar-fg: var(--foreground, #18181b);
      --ar-muted: color-mix(in srgb, var(--ar-fg) 56%, transparent);
      --ar-card: var(--card, var(--background, #ffffff));
      --ar-hover-bg: var(--secondary, color-mix(in srgb, var(--ar-fg) 8%, transparent));
      --ar-border: color-mix(in srgb, var(--ar-fg) 11%, transparent);
      --ar-track: color-mix(in srgb, var(--ar-fg) 14%, transparent);
      --ar-fill: color-mix(in srgb, var(--ar-fg) 52%, transparent);
      --ar-fill-hi: color-mix(in srgb, var(--ar-fg) 68%, transparent);
      --ar-diamond: color-mix(in srgb, var(--ar-fg) 31%, transparent);
      --ar-warn: #D4940A;
      --ar-alert: #D94B4B;
      --ar-q-track: color-mix(in srgb, var(--ar-fg) 18%, transparent);
      --ar-title-weight: 400;
      --ar-ring-sw: 2;
      --ar-font: "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    }
    .ar-strip {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      font-family: var(--ar-font);
      -webkit-font-smoothing: antialiased;
    }
    .ar-btn {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      padding: 0;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: var(--ar-fg);
      cursor: default;
      outline: none;
      transition: background 0.14s ease;
    }
    .ar-btn:hover,
    .ar-btn[data-open="true"] {
      background: var(--ar-hover-bg);
    }
    .ar-quota-btn {
      cursor: pointer;
    }
    .ar-svg {
      width: 16px;
      height: 16px;
      display: block;
      overflow: visible;
    }
    .ar-track {
      fill: none;
      stroke: var(--ar-track);
      stroke-linecap: round;
      transition: stroke-width 0.16s ease, stroke 0.16s ease;
    }
    .ar-arc {
      fill: none;
      stroke: var(--ar-fill);
      stroke-linecap: round;
      transition: stroke-dashoffset 0.28s cubic-bezier(0.16, 1, 0.3, 1), stroke-width 0.16s ease, stroke 0.18s ease, opacity 0.16s ease;
    }
    .ar-arc[data-tone="warn"] {
      stroke: var(--ar-warn);
    }
    .ar-arc[data-tone="alert"] {
      stroke: var(--ar-alert);
    }
    .ar-diamond {
      fill: var(--ar-diamond);
      transition: fill 0.16s ease;
    }
    .ar-btn:hover .ar-arc {
      stroke: var(--ar-fill-hi);
    }
    .ar-btn:hover .ar-arc[data-tone="warn"] {
      stroke: var(--ar-warn);
    }
    .ar-btn:hover .ar-arc[data-tone="alert"] {
      stroke: var(--ar-alert);
    }
    .ar-btn:hover .ar-diamond {
      fill: var(--ar-fill);
    }

    /* Native Antigravity View Usage floating card (shared by Context & Quota) */
    .ar-pop {
      position: fixed;
      z-index: 2147483000;
      min-width: 238px;
      max-width: 288px;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid var(--ar-border);
      background: var(--ar-card);
      color: var(--ar-fg);
      font-family: var(--ar-font);
      font-size: 12.5px;
      line-height: 1.4;
      font-variation-settings: "ROND" 0, "slnt" 0;
      box-shadow: 0 10px 28px -8px rgba(0, 0, 0, 0.22), 0 2px 8px -2px rgba(0, 0, 0, 0.10);
      pointer-events: none;
      opacity: 0;
      transform: translate3d(0, 4px, 0);
      transition: opacity 0.14s ease, transform 0.14s cubic-bezier(0.16, 1, 0.3, 1);
      visibility: hidden;
    }
    .ar-pop[data-visible="true"] {
      opacity: 1;
      transform: translate3d(0, 0, 0);
      visibility: visible;
    }
    .ar-q-head {
      font-size: 13px;
      font-weight: 500;
      font-variation-settings: "ROND" 0, "slnt" 0, "wght" 500;
      color: var(--ar-fg);
      margin-bottom: 10px;
      white-space: nowrap;
    }
    .ar-q-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .ar-q-item {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 18px;
    }
    .ar-q-left {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .ar-q-name,
    .ar-q-reset,
    .ar-q-pct {
      font-size: 12.5px;
      font-weight: var(--ar-title-weight);
      font-variation-settings: "ROND" 0, "slnt" 0, "wght" var(--ar-title-weight);
      color: var(--ar-muted);
      line-height: 1.38;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .ar-ctx-sub {
      font-size: 11px;
      opacity: 0.88;
    }
    .ar-q-pct[data-low="true"] {
      color: var(--ar-alert);
      font-weight: 500;
      font-variation-settings: "ROND" 0, "slnt" 0, "wght" 500;
    }
    .ar-q-right {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      flex-shrink: 0;
    }
    .ar-q-ring {
      width: 15px;
      height: 15px;
      display: block;
      flex-shrink: 0;
      overflow: visible;
    }
    .ar-sub {
      font-size: 12px;
      color: var(--ar-muted);
      white-space: nowrap;
    }
  `;

  function createWidget(footerRow, mountTarget) {
    for (const stale of footerRow.querySelectorAll(`[${HOST_ATTR}]`)) stale.remove();

    const host = document.createElement('div');
    host.setAttribute(HOST_ATTR, '');
    host.setAttribute('translate', 'no');
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = `
      <style>${STYLES}</style>
      <div class="ar-strip">
        <button type="button" class="ar-btn ar-ctx-btn" aria-label="Context window usage">
          <svg class="ar-svg" viewBox="0 0 18 18" aria-hidden="true">
            <circle class="ar-track ar-sw" cx="9" cy="9" r="6.6" stroke-width="${defaultStyle.ringStrokeWidth}" />
            <circle class="ar-arc ar-ctx-arc ar-sw" cx="9" cy="9" r="6.6" stroke-width="${defaultStyle.ringStrokeWidth}"
              pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"
              transform="rotate(-90 9 9)" />
          </svg>
        </button>
        <button type="button" class="ar-btn ar-quota-btn" aria-label="Model quota remaining (click to refresh)">
          <svg class="ar-svg" viewBox="0 0 18 18" aria-hidden="true">
            <path class="ar-track ar-sw" d="${paths.upperPath}" stroke-width="${defaultStyle.ringStrokeWidth}" />
            <path class="ar-arc ar-q-top ar-sw" d="${paths.upperPath}" stroke-width="${defaultStyle.ringStrokeWidth}"
              pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
            <path class="ar-track ar-sw" d="${paths.lowerPath}" stroke-width="${defaultStyle.ringStrokeWidth}" />
            <path class="ar-arc ar-q-bottom ar-sw" d="${paths.lowerPath}" stroke-width="${defaultStyle.ringStrokeWidth}"
              pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" />
            <rect class="ar-diamond" x="7.5" y="7.5" width="3" height="3" rx="0.45" transform="rotate(45 9 9)" />
          </svg>
        </button>
      </div>
      <div class="ar-pop" role="tooltip"></div>
    `;

    const ctxBtn = shadow.querySelector('.ar-ctx-btn');
    const ctxArc = shadow.querySelector('.ar-ctx-arc');
    const quotaBtn = shadow.querySelector('.ar-quota-btn');
    const topArc = shadow.querySelector('.ar-q-top');
    const bottomArc = shadow.querySelector('.ar-q-bottom');
    const strokeEls = shadow.querySelectorAll('.ar-sw');
    const pop = shadow.querySelector('.ar-pop');

    let latestData = null;
    let activeStyle = defaultStyle;
    let activeTarget = null; // 'ctx' | 'quota' | null

    const setArcTone = (el, tone) => {
      if (tone === 'warn' || tone === 'alert') el.setAttribute('data-tone', tone);
      else el.removeAttribute('data-tone');
    };

    const applyStyle = style => {
      const s = style || defaultStyle;
      activeStyle = s;
      const sw = Number(s.ringStrokeWidth) || defaultStyle.ringStrokeWidth;
      const shade = Math.max(15, Math.min(75, Math.round(Number(s.grayShade) || defaultStyle.grayShade)));
      const weight = Math.max(300, Math.min(600, Math.round(Number(s.titleFontWeight) || defaultStyle.titleFontWeight)));

      const ringFillPct = Math.min(82, shade + 18);
      const ringHoverPct = Math.min(92, shade + 34);
      const ringTrackPct = Math.max(10, Math.round(shade * 0.36));
      const diamondPct = Math.max(18, Math.round(shade * 0.9));

      for (const el of strokeEls) el.setAttribute('stroke-width', String(sw));
      host.style.setProperty('--ar-ring-sw', String(sw));
      host.style.setProperty('--ar-fill', `color-mix(in srgb, var(--ar-fg) ${ringFillPct}%, transparent)`);
      host.style.setProperty('--ar-fill-hi', `color-mix(in srgb, var(--ar-fg) ${ringHoverPct}%, transparent)`);
      host.style.setProperty('--ar-track', `color-mix(in srgb, var(--ar-fg) ${ringTrackPct}%, transparent)`);
      host.style.setProperty('--ar-diamond', `color-mix(in srgb, var(--ar-fg) ${diamondPct}%, transparent)`);
      host.style.setProperty('--ar-title-weight', String(weight));
    };

    const positionPopover = anchor => {
      const rect = anchor.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      const width = popRect.width || 240;
      const height = popRect.height || 64;
      let left = rect.left + rect.width / 2 - width / 2;
      left = Math.max(8, Math.min(window.innerWidth - width - 8, left));
      let top = rect.top - height - 8;
      if (top < 8) top = rect.bottom + 8;
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    };

    const renderRingRow = ({ topLine, subLine, subClass = '', pctText, pct, strokeColor, highlightLow }) => {
      const clamped = clampPct(pct);
      const offset = Number((100 - clamped).toFixed(2));
      const sw = Number(activeStyle?.ringStrokeWidth) || 2;
      const lowAttr = highlightLow ? ' data-low="true"' : '';
      const resetCls = subClass ? `ar-q-reset ${subClass}` : 'ar-q-reset';
      return `
        <div class="ar-q-item">
          <div class="ar-q-left">
            <span class="ar-q-name">${escapeHtml(topLine)}</span>
            <span class="${resetCls}">${escapeHtml(subLine)}</span>
          </div>
          <div class="ar-q-right">
            <span class="ar-q-pct"${lowAttr}>${escapeHtml(pctText)}</span>
            <svg class="ar-q-ring" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="6.75" fill="none" stroke="var(--ar-q-track)" stroke-width="${sw}" />
              ${clamped > 0
                ? `<circle cx="9" cy="9" r="6.75" fill="none" stroke="${escapeHtml(strokeColor)}" stroke-width="${sw}" stroke-linecap="butt" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${offset}" transform="rotate(-90 9 9)" />`
                : ''}
            </svg>
          </div>
        </div>
      `;
    };

    const renderPopover = () => {
      if (!activeTarget || !latestData) {
        pop.removeAttribute('data-visible');
        ctxBtn.removeAttribute('data-open');
        quotaBtn.removeAttribute('data-open');
        return;
      }

      if (activeTarget === 'ctx') {
        const ctx = latestData.context;
        const usedPct = clampPct(ctx.usedPct);
        const subLine = ctx.hasData ? `${ctx.usedLabel} / ${ctx.limitLabel}` : '0 / —';
        const ringColor = ctx.color || 'var(--ar-fill)';
        pop.innerHTML = renderRingRow({
          topLine: 'Context window',
          subLine,
          subClass: 'ar-ctx-sub',
          pctText: `${usedPct}% used`,
          pct: usedPct,
          strokeColor: ringColor,
          highlightLow: Boolean(ctx.alert),
        });
        ctxBtn.setAttribute('data-open', 'true');
        quotaBtn.removeAttribute('data-open');
        pop.setAttribute('data-visible', 'true');
        positionPopover(ctxBtn);
        return;
      }

      const modelLabel = readModelLabel(footerRow);
      const group = matchQuota(latestData.quotaGroups, modelLabel);
      if (!group) {
        pop.innerHTML = `<div class="ar-sub">No quota data</div>`;
      } else {
        const rows = [];
        if (group.fiveHour?.available) {
          rows.push(renderRingRow({
            topLine: '5h limit',
            subLine: group.fiveHour.resetText,
            pctText: `${clampPct(group.fiveHour.remainingPct)}% left`,
            pct: group.fiveHour.remainingPct,
            strokeColor: group.fiveHour.color || '#63984F',
            highlightLow: Boolean(group.fiveHour.alert),
          }));
        }
        if (group.weekly?.available) {
          rows.push(renderRingRow({
            topLine: 'Weekly limit',
            subLine: group.weekly.resetText,
            pctText: `${clampPct(group.weekly.remainingPct)}% left`,
            pct: group.weekly.remainingPct,
            strokeColor: group.weekly.color || '#63984F',
            highlightLow: Boolean(group.weekly.alert),
          }));
        }
        pop.innerHTML = `
          <div class="ar-q-head">${escapeHtml(group.displayName || group.title)}</div>
          <div class="ar-q-list">${rows.join('') || '<div class="ar-sub">No active limits</div>'}</div>
        `;
      }
      quotaBtn.setAttribute('data-open', 'true');
      ctxBtn.removeAttribute('data-open');
      pop.setAttribute('data-visible', 'true');
      positionPopover(quotaBtn);
    };

    ctxBtn.addEventListener('pointerenter', () => {
      activeTarget = 'ctx';
      renderPopover();
    });
    ctxBtn.addEventListener('pointerleave', () => {
      if (activeTarget === 'ctx') {
        activeTarget = null;
        renderPopover();
      }
    });

    quotaBtn.addEventListener('pointerenter', () => {
      activeTarget = 'quota';
      quotaHoverNonce += 1;
      renderPopover();
    });
    quotaBtn.addEventListener('click', () => {
      activeTarget = 'quota';
      quotaManualNonce += 1;
      renderPopover();
    });
    quotaBtn.addEventListener('pointerleave', () => {
      if (activeTarget === 'quota') {
        activeTarget = null;
        renderPopover();
      }
    });

    const applyData = payload => {
      latestData = payload;
      applyStyle(payload.style);

      // Left ring: Context USED percentage (0% empty -> fills clockwise)
      // Normal (<50%): Codex minimal gray; >=50%: amber; >=80%: red
      const ctx = payload.context;
      const ctxUsedPct = clampPct(ctx.usedPct);
      ctxArc.style.strokeDashoffset = String(Number((100 - ctxUsedPct).toFixed(2)));
      ctxArc.style.opacity = ctxUsedPct > 0 ? '1' : '0';
      setArcTone(ctxArc, ctx.tone === 'high' ? 'alert' : ctx.tone === 'medium' ? 'warn' : null);

      // Right ring: Split Quota REMAINING (100% full -> depletes as used)
      // Normal (>50%): Codex minimal gray; 21%-50%: amber; <=20%: red
      const modelLabel = readModelLabel(footerRow);
      const group = matchQuota(payload.quotaGroups, modelLabel);
      const hasQuota = Boolean(group && (group.fiveHour.available || group.weekly.available));
      quotaBtn.hidden = !hasQuota;

      if (group) {
        const pct5h = group.fiveHour.available ? clampPct(group.fiveHour.remainingPct) : 0;
        topArc.style.strokeDashoffset = String(Number((100 - pct5h).toFixed(2)));
        topArc.style.opacity = group.fiveHour.available && pct5h > 0 ? '' : '0';
        setArcTone(topArc, group.fiveHour.tone === 'low' ? 'alert' : group.fiveHour.tone === 'medium' ? 'warn' : null);

        const pctWk = group.weekly.available ? clampPct(group.weekly.remainingPct) : 0;
        bottomArc.style.strokeDashoffset = String(Number((100 - pctWk).toFixed(2)));
        bottomArc.style.opacity = group.weekly.available && pctWk > 0 ? '' : '0';
        setArcTone(bottomArc, group.weekly.tone === 'low' ? 'alert' : group.weekly.tone === 'medium' ? 'warn' : null);
      }

      if (activeTarget) renderPopover();
    };

    applyStyle(defaultStyle);
    mountTarget.insertBefore(host, mountTarget.firstChild);

    const modelObserver = new MutationObserver(() => {
      if (latestData) applyData(latestData);
    });
    modelObserver.observe(footerRow, { childList: true, subtree: true, characterData: true });

    return {
      host,
      mountTarget,
      applyData,
      dispose() {
        modelObserver.disconnect();
        host.remove();
      },
    };
  }

  const syncFooters = () => {
    const found = findMainFooters();
    const activeSet = new Set(found.map(f => f.footerRow));
    const pathId = location.pathname.match(/\/c\/([0-9a-f-]{36})/i)?.[1] || '';

    for (const [footerRow, entry] of [...paneMap]) {
      if (!activeSet.has(footerRow) || !footerRow.isConnected) {
        entry.widget.dispose();
        paneMap.delete(footerRow);
      }
    }

    const panes = [];
    for (const item of found) {
      let entry = paneMap.get(item.footerRow);
      if (!entry || entry.widget.mountTarget !== item.mountTarget || !entry.widget.host.isConnected) {
        entry?.widget.dispose();
        entry = {
          key: `pane-${nextPaneKey++}`,
          footerRow: item.footerRow,
          view: item.view,
          widget: createWidget(item.footerRow, item.mountTarget),
        };
        paneMap.set(item.footerRow, entry);
      } else {
        entry.view = item.view;
      }
      const domId = conversationIdOf(item.view);
      const conversationId = domId || (item.hasView ? pathId : '');
      const estimate = conversationId ? readCompactionEstimate(item.footerRow, conversationId) : null;
      panes.push({ key: entry.key, conversationId, estimate });
    }
    return panes;
  };

  const api = {
    owner,
    hash: bundleHash,
    readState(caller) {
      if (caller < owner) return 'superseded';
      if (disposed) return null;
      return {
        owner,
        hash: bundleHash,
        path: location.pathname,
        panes: syncFooters(),
        quotaRefresh: {
          hoverNonce: quotaHoverNonce,
          manualNonce: quotaManualNonce,
        },
      };
    },
    apply(paneKey, payload, caller) {
      if (caller < owner) return 'superseded';
      if (caller !== owner || disposed) return false;
      for (const entry of paneMap.values()) {
        if (entry.key === paneKey) {
          entry.widget.applyData(payload);
          return true;
        }
      }
      return false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const entry of paneMap.values()) entry.widget.dispose();
      paneMap.clear();
      for (const orphan of document.querySelectorAll(`[${HOST_ATTR}]`)) orphan.remove();
      if (globalThis.__agyRingsDeck === api) delete globalThis.__agyRingsDeck;
    },
  };

  globalThis.__agyRingsDeck?.dispose?.();
  globalThis.__agyRingsDeck = api;
  return true;
}

export function buildRuntimeCode(owner = INSTANCE_TS) {
  const paths = buildSplitArcPaths();
  const defaultStyle = DEFAULT_PRESETS.fine;
  const source = createPageRuntime.toString();
  const hash = createHash('sha256')
    .update(source + JSON.stringify(paths) + JSON.stringify(defaultStyle))
    .digest('hex')
    .slice(0, 16);
  const code = `(() => {
    const owner = ${Number(owner)};
    if (globalThis.__agyRingsDeck?.owner > owner) return 'superseded';
    const init = ${source};
    return init(owner, ${JSON.stringify(hash)}, ${JSON.stringify(paths)}, ${JSON.stringify(defaultStyle)});
  })()`;
  return { code, hash };
}

function createOriginVerifier(productRoots, env = process.env) {
  let cached = null;
  return async () => {
    const addr = env.ANTIGRAVITY_LS_ADDRESS?.trim();
    const token = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
    const match = /^(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(addr || '');
    if (!match || Number(match[2]) > 65535 || !token) return null;
    const httpPort = Number(match[2]);

    for (const root of productRoots) {
      let hub;
      try {
        hub = JSON.parse(readFileSync(join(root, 'daemon', `hub_${httpPort}.json`), 'utf8'));
      } catch {
        continue;
      }
      if (hub?.httpPort !== httpPort || !Number.isInteger(hub.httpsPort)) continue;
      const origin = `https://127.0.0.1:${hub.httpsPort}`;
      if (cached && cached.origin === origin && cached.addr === addr && cached.verified) {
        return origin;
      }
      try {
        const res = await loopbackFetch(`http://${match[1]}:${httpPort}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': token },
          body: '{}',
          signal: AbortSignal.timeout(3000),
        });
        await res.body?.cancel();
        if (res.ok) {
          cached = { origin, addr, verified: true };
          return origin;
        }
      } catch {}
    }
    return null;
  };
}

export function startRingInjector({ inspectPane, productRoots = [], portFile = DEFAULT_PORT_FILE, env = process.env }) {
  const owner = INSTANCE_TS;
  const bundle = buildRuntimeCode(owner);
  const verifyOrigin = createOriginVerifier(productRoots, env);
  const sockets = new Map();
  let stopped = false;
  let busy = false;
  let rerunPending = false;
  let cdpStatus = 'checking';
  let lastPagesAt = 0;
  let cachedPages = [];

  const retire = (id, entry) => {
    if (entry.closed) return;
    entry.closed = true;
    for (const resolve of entry.pending.values()) resolve(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    if (sockets.get(id) === entry) sockets.delete(id);
  };

  const sendCommand = (entry, method, params = {}) => new Promise(resolve => {
    if (entry.ws.readyState !== 1) return resolve(undefined);
    const id = entry.nextId++;
    const timer = setTimeout(() => { entry.pending.delete(id); resolve(undefined); }, 3000);
    entry.pending.set(id, msg => { clearTimeout(timer); resolve(msg?.result); });
    try { entry.ws.send(JSON.stringify({ id, method, params })); }
    catch { clearTimeout(timer); entry.pending.delete(id); resolve(undefined); }
  });

  const evaluate = async (entry, ctxId, expression) => {
    if (!ctxId || ctxId !== entry.contextId) return undefined;
    const res = await sendCommand(entry, 'Runtime.evaluate', {
      uniqueContextId: ctxId,
      expression,
      returnByValue: true,
    });
    return res?.result?.value;
  };

  const connectTarget = async target => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = {
      ws,
      pending: new Map(),
      nextId: 1,
      contextId: null,
      frameId: null,
      origin: new URL(target.url).origin,
      lastPayloads: new Map(),
      lastQuotaHoverNonce: null,
      lastQuotaManualNonce: null,
      closed: false,
    };

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { retire(target.id, entry); reject(new Error('ws timeout')); }, 3000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); retire(target.id, entry); reject(new Error('ws error')); };
    });

    if (stopped) {
      retire(target.id, entry);
      throw new Error('stopped');
    }

    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.executionContextCreated') {
          const ctx = msg.params.context;
          if (ctx.auxData?.isDefault && ctx.auxData.frameId === entry.frameId) {
            entry.contextId = ctx.origin === entry.origin ? ctx.uniqueId : null;
            entry.lastPayloads.clear();
            entry.lastQuotaHoverNonce = null;
            entry.lastQuotaManualNonce = null;
          }
        } else if (
          msg.method === 'Runtime.executionContextsCleared' ||
          (msg.method === 'Runtime.executionContextDestroyed' && msg.params.executionContextUniqueId === entry.contextId)
        ) {
          entry.contextId = null;
        }
        const cb = entry.pending.get(msg.id);
        if (cb) {
          entry.pending.delete(msg.id);
          cb(msg);
        }
      } catch {}
    };
    ws.onerror = ws.onclose = () => retire(target.id, entry);
    sockets.set(target.id, entry);

    const tree = await sendCommand(entry, 'Page.getFrameTree', {});
    entry.frameId = tree?.frameTree?.frame?.id;
    if (!entry.frameId || !await sendCommand(entry, 'Runtime.enable', {})) {
      retire(target.id, entry);
      throw new Error('frame init failed');
    }
    return entry;
  };

  const discoverPages = async () => {
    if (lastPagesAt && Date.now() - lastPagesAt < 4000) return cachedPages;
    let portText;
    try {
      portText = readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim();
    } catch {
      cdpStatus = 'missing';
      return [];
    }
    if (!/^\d{1,5}$/.test(portText)) {
      cdpStatus = 'unreachable';
      return [];
    }
    const port = Number(portText);
    if (port < 1 || port > 65535) {
      cdpStatus = 'unreachable';
      return [];
    }

    try {
      const res = await loopbackFetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const targets = await res.json();
      const verifiedOrigin = await verifyOrigin();
      const wsOrigin = `ws://127.0.0.1:${port}`;

      cachedPages = targets.filter(t => {
        if (!verifiedOrigin || t?.type !== 'page' || !t.id || !t.url || !t.webSocketDebuggerUrl) return false;
        try {
          if (new URL(t.url).origin !== verifiedOrigin) return false;
          const wsUrl = new URL(t.webSocketDebuggerUrl);
          return wsUrl.origin === wsOrigin && wsUrl.pathname === `/devtools/page/${t.id}`;
        } catch {
          return false;
        }
      });

      lastPagesAt = Date.now();
      cdpStatus = cachedPages.length > 0 ? 'connected' : 'unreachable';

      const validIds = new Set(cachedPages.map(t => t.id));
      for (const [id, entry] of sockets) {
        if (!validIds.has(id)) retire(id, entry);
      }
      return cachedPages;
    } catch {
      cdpStatus = 'unreachable';
      return [];
    }
  };

  const tick = async () => {
    if (stopped) return;
    if (busy) {
      rerunPending = true;
      return;
    }
    busy = true;
    try {
      const list = await discoverPages();
      for (const target of list) {
        if (stopped) break;
        try {
          const entry = sockets.get(target.id) || await connectTarget(target);
          const ctxId = entry.contextId;
          if (!ctxId) continue;

          let state = await evaluate(entry, ctxId, `globalThis.__agyRingsDeck?.readState(${owner}) ?? null`);
          if (state === 'superseded') {
            await stop();
            process.exit(0);
          }
          if (!state || state.owner !== owner || state.hash !== bundle.hash) {
            const ok = await evaluate(entry, ctxId, bundle.code);
            if (ok === 'superseded') {
              await stop();
              process.exit(0);
            }
            if (!ok) continue;
            entry.lastPayloads.clear();
            entry.lastQuotaHoverNonce = null;
            entry.lastQuotaManualNonce = null;
            state = await evaluate(entry, ctxId, `globalThis.__agyRingsDeck?.readState(${owner}) ?? null`);
          }
          if (!state || !Array.isArray(state.panes)) continue;

          let quotaRefreshReason = null;
          const qr = state.quotaRefresh;
          if (qr && Number.isInteger(qr.hoverNonce) && Number.isInteger(qr.manualNonce)) {
            if (entry.lastQuotaHoverNonce === null || entry.lastQuotaManualNonce === null) {
              entry.lastQuotaHoverNonce = qr.hoverNonce;
              entry.lastQuotaManualNonce = qr.manualNonce;
            } else {
              if (qr.manualNonce > entry.lastQuotaManualNonce) {
                quotaRefreshReason = 'manual';
              } else if (qr.hoverNonce > entry.lastQuotaHoverNonce) {
                quotaRefreshReason = 'hover';
              }
              entry.lastQuotaHoverNonce = qr.hoverNonce;
              entry.lastQuotaManualNonce = qr.manualNonce;
            }
          }

          const activeKeys = new Set(state.panes.map(p => p.key));
          for (const key of entry.lastPayloads.keys()) {
            if (!activeKeys.has(key)) entry.lastPayloads.delete(key);
          }

          for (let i = 0; i < state.panes.length; i++) {
            const pane = state.panes[i];
            if (stopped) break;
            const payload = await inspectPane(
              pane.conversationId,
              pane.estimate,
              i === 0 && quotaRefreshReason ? { quotaRefreshReason } : undefined
            );
            const serialized = JSON.stringify(payload);
            if (entry.lastPayloads.get(pane.key) === serialized) continue;
            const applied = await evaluate(
              entry,
              ctxId,
              `globalThis.__agyRingsDeck?.apply(${JSON.stringify(pane.key)}, ${serialized}, ${owner}) ?? false`
            );
            if (applied === true) {
              entry.lastPayloads.set(pane.key, serialized);
            }
          }
        } catch {
          // Ignore transient target errors; next tick will recover.
        }
      }
    } finally {
      busy = false;
      if (rerunPending && !stopped) {
        rerunPending = false;
        void tick();
      }
    }
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await Promise.all([...sockets].map(async ([id, entry]) => {
      try {
        await evaluate(entry, entry.contextId, `globalThis.__agyRingsDeck?.owner === ${owner} && globalThis.__agyRingsDeck.dispose()`);
      } finally {
        retire(id, entry);
      }
    }));
  };

  const timer = setInterval(() => { void tick(); }, TICK_MS);
  timer.unref?.();
  void tick();

  return {
    stop,
    notify: () => { void tick(); },
    status: () => cdpStatus,
  };
}
