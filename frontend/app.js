(() => {
  'use strict';

  const API_BASE = 'http://127.0.0.1:8000';
  const HISTORY_LIMIT = 20;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // [key, label, unit, min, max, step, sliderMin, sliderMax] — bounds synced with app.py WineInput
  const GROUP_SPECS = [
    ['Keasaman', [
      ['fixed_acidity', 'Keasaman Tetap', 'g/dm³', 0.1, 20, 0.1, 4, 16],
      ['volatile_acidity', 'Keasaman Volatil', 'g/dm³', 0.01, 3, 0.01, 0.1, 1.6],
      ['citric_acid', 'Asam Sitrat', 'g/dm³', 0, 2, 0.01, 0, 1.0],
      ['pH', 'Tingkat pH', 'pH', 2, 5, 0.01, 2.7, 4.0],
    ]],
    ['Sulfur & Mineral', [
      ['free_sulfur_dioxide', 'SO₂ Bebas', 'mg/dm³', 1, 150, 1, 1, 75],
      ['total_sulfur_dioxide', 'SO₂ Total', 'mg/dm³', 1, 400, 1, 6, 220],
      ['sulphates', 'Sulfat', 'g/dm³', 0.01, 3, 0.01, 0.3, 1.6],
      ['chlorides', 'Klorida', 'g/dm³', 0.001, 1, 0.001, 0.01, 0.35],
    ]],
    ['Struktur & Alkohol', [
      ['residual_sugar', 'Gula Residu', 'g/dm³', 0.1, 50, 0.1, 0.9, 15],
      ['density', 'Densitas', 'g/cm³', 0.98, 1.05, 0.0001, 0.99, 1.004],
      ['alcohol', 'Kadar Alkohol', '% vol', 5, 20, 0.1, 8.4, 15],
    ]],
  ];

  const PARAMETER_GROUPS = GROUP_SPECS.map(([title, rows]) => ({
    title,
    fields: rows.map(([key, label, unit, min, max, step, sliderMin, sliderMax]) => ({
      key, label, unit, min, max, step, sliderMin, sliderMax,
    })),
  }));
  const PARAMETERS = PARAMETER_GROUPS.flatMap((g) => g.fields);
  const PARAM_BY_KEY = Object.fromEntries(PARAMETERS.map((p) => [p.key, p]));

  // Ordered matching PARAMETERS: fixed, volatile, citric, pH, freeSO2, totalSO2, sulphates, chlorides, sugar, density, alcohol
  const PRESET_VECTORS = {
    high: [8.5, 0.28, 0.48, 3.28, 18, 42, 0.82, 0.062, 2.1, 0.9952, 12.8],
    medium: [7.9, 0.48, 0.24, 3.34, 15, 48, 0.63, 0.078, 2.2, 0.9968, 10.6],
    low: [7.4, 0.88, 0.0, 3.51, 11, 64, 0.46, 0.095, 1.9, 0.9978, 9.2],
  };
  const PRESETS = Object.fromEntries(
    Object.entries(PRESET_VECTORS).map(([k, vals]) => [
      k,
      Object.fromEntries(PARAMETERS.map((p, i) => [p.key, vals[i]])),
    ]),
  );
  const PRESET_INDEX = { high: 0, medium: 1, low: 2 };

  const RADAR_AXES = [
    ['alcohol', 'Alkohol', 8.4, 14.5],
    ['sulphates', 'Sulfat', 0.33, 1.3],
    ['citric_acid', 'Sitrat', 0.0, 0.8],
    ['fixed_acidity', 'Asam Tetap', 4.6, 14.0],
    ['total_sulfur_dioxide', 'SO₂ Total', 10, 180],
    ['volatile_acidity', 'Volatil', 0.12, 1.2],
  ].map(([key, label, min, max]) => ({ key, label, min, max }));

  const LABEL_STYLES = {
    High: { badge: 'badge-high', bar: 'bar-high', verdict: 'Kualitas Tinggi' },
    Medium: { badge: 'badge-medium', bar: 'bar-medium', verdict: 'Kualitas Sedang' },
    Low: { badge: 'badge-low', bar: 'bar-low', verdict: 'Kualitas Rendah' },
  };

  const state = {
    selectedLogId: null,
    lastJsonPair: null,
    historyRows: [],
    displayedConfidence: 0,
    counterRafId: null,
  };

  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'className') node.className = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('aria-') || k === 'role' || k === 'scope') node.setAttribute(k, String(v));
      else node[k] = v;
    }
    node.append(...children);
    return node;
  };
  const svgEl = (tag, attrs = {}, text = '') => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text) node.textContent = text;
    return node;
  };

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const timeFmt = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const pctFmt = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const presetButtons = [...document.querySelectorAll('.preset-seg')];

  const formatTime = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : timeFmt.format(d);
  };

  const toPct = (raw) => {
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n <= 1 ? n * 100 : n)) : 0;
  };

  const parsePayload = (payload) => {
    if (payload && typeof payload === 'object') return payload;
    if (typeof payload !== 'string') return {};
    try {
      const parsed = JSON.parse(payload);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  };

  const extractApiError = (body, status) => {
    if (body && Array.isArray(body.detail)) {
      const issues = body.detail.map((item) => {
        const field = Array.isArray(item.loc) ? item.loc.at(-1) : '';
        const msg = String(item.msg || '').replace(/^Value error,\s*/i, '');
        if (!field || field === 'body') return msg;
        return `${PARAM_BY_KEY[field]?.label || field}: ${msg}`;
      });
      return `Validasi server gagal (HTTP 422): ${issues.join('; ')}`;
    }
    return body && typeof body.detail === 'string'
      ? `${body.detail} (HTTP ${status})`
      : `Server mengembalikan galat HTTP ${status}.`;
  };

  async function apiFetch(path, { method = 'GET', body, timeoutMs = 8000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const raw = await res.text();
      let data = null;
      if (raw) {
        try { data = JSON.parse(raw); } catch { data = { detail: raw }; }
      }
      if (!res.ok) {
        const err = new Error(extractApiError(data, res.status));
        err.status = res.status;
        throw err;
      }
      return data;
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error(`Permintaan ke backend melebihi batas waktu (${Math.round(timeoutMs / 1000)} dtk).`);
      }
      if (err instanceof TypeError) {
        throw new Error(
          window.location.protocol === 'file:'
            ? 'Halaman dibuka lewat file:// (diblokir CORS loopback). Jalankan python3 -m http.server 5500 --bind 127.0.0.1 --directory frontend lalu buka http://127.0.0.1:5500.'
            : 'Backend tidak terjangkau. Jalankan uvicorn app:app --reload di http://127.0.0.1:8000.',
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // --- Live 6-Axis SVG Radar ---
  const [CX, CY, RADIUS] = [120, 110, 72];
  const radarPt = (i, r) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / RADAR_AXES.length;
    const c = Math.max(0.08, Math.min(1, r));
    return [CX + Math.cos(a) * RADIUS * c, CY + Math.sin(a) * RADIUS * c];
  };
  const toPtsStr = (pts) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const payloadPts = (p) => RADAR_AXES.map((ax, i) => {
    const v = Number(p[ax.key]);
    return radarPt(i, Number.isFinite(v) ? (v - ax.min) / (ax.max - ax.min) : 0.2);
  });

  function initRadar() {
    const grid = $('radar-grid');
    const labels = $('radar-labels');
    for (const ring of [0.35, 0.68, 1]) {
      grid.append(svgEl('polygon', { points: toPtsStr(RADAR_AXES.map((_, i) => radarPt(i, ring))) }));
    }
    RADAR_AXES.forEach((ax, i) => {
      const [x, y] = radarPt(i, 1);
      grid.append(svgEl('line', { x1: CX, y1: CY, x2: x.toFixed(1), y2: y.toFixed(1) }));
      const [lx, ly] = radarPt(i, 1.24);
      const anchor = lx < CX - 10 ? 'end' : lx > CX + 10 ? 'start' : 'middle';
      labels.append(svgEl('text', { x: lx.toFixed(1), y: (ly + 3).toFixed(1), 'text-anchor': anchor }, ax.label));
    });
    $('radar-benchmark').setAttribute('points', toPtsStr(payloadPts(PRESETS.high)));
  }

  function renderRadar(payload) {
    const pts = payloadPts(payload);
    $('radar-active').setAttribute('points', toPtsStr(pts));
    $('radar-dots').replaceChildren(
      ...pts.map(([x, y]) => svgEl('circle', {
        cx: x.toFixed(1), cy: y.toFixed(1), r: 2.8, fill: '#6D1D3A', stroke: '#FFFFFF', 'stroke-width': 1.2,
      })),
    );
  }

  // Sync slider vars for WebKit track fill and Safari typed-attr fallback
  function syncSliderStyle(slider, unit) {
    const min = Number(slider.min || 0);
    const max = Number(slider.max || 100);
    slider.style.setProperty('--attr-min', String(min));
    slider.style.setProperty('--attr-max', String(max));
    slider.style.setProperty('--control-value', String(Math.max(min, Math.min(max, Number(slider.value)))));
    slider.setAttribute('aria-valuetext', `${slider.value} ${unit}`);
  }

  // --- Post-interaction validation (:user-invalid + ARIA live region) ---
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const dirtyMap = new WeakMap();
  const flagged = new WeakSet();
  const announced = new WeakSet();
  let announceTimer;
  let lastAnnounced = null;

  const announcer = el('div', { 'aria-live': 'polite', className: 'visually-hidden' });
  document.body.append(announcer);

  const linkError = (input, shown) => {
    const errId = input.dataset.error;
    if (!errId) return;
    const ids = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== errId);
    if (shown) ids.push(errId);
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' '));
    else input.removeAttribute('aria-describedby');
  };

  const announceError = (input) => {
    const errNode = $(input.dataset.error);
    if (!errNode) return;
    const lbl = input.labels?.[0]?.textContent?.replace(/\s+/g, ' ').trim() || input.name;
    clearTimeout(announceTimer);
    announcer.textContent = '';
    lastAnnounced = input;
    announceTimer = setTimeout(() => {
      announcer.textContent = `${lbl}: ${errNode.textContent.replace(/\s+/g, ' ').trim()}`;
    }, 500);
  };

  const syncAria = (input, shouldAnnounce = false) => {
    if (!input.matches?.('input[type="number"]')) return;
    const invalid = supportsUserInvalid
      ? input.matches(':user-invalid')
      : input.classList.contains('user-invalid-fallback');

    if (!supportsUserInvalid) input.closest('.param-row')?.classList.toggle('row-invalid-fallback', invalid);

    if (invalid) {
      if (shouldAnnounce && !announced.has(input)) {
        announceError(input);
        announced.add(input);
      }
      input.setAttribute('aria-invalid', 'true');
      linkError(input, true);
      flagged.add(input);
    } else if (flagged.has(input) || input.getAttribute('aria-invalid') !== 'true') {
      input.setAttribute('aria-invalid', 'false');
      linkError(input, false);
      flagged.delete(input);
      announced.delete(input);
      if (lastAnnounced === input) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  function syncSulfurConstraint() {
    const freeEl = $('input-free_sulfur_dioxide');
    const totalEl = $('input-total_sulfur_dioxide');
    if (!freeEl || !totalEl) return;
    const errText = $('error-free_sulfur_dioxide')?.lastElementChild;
    const tooHigh = Number(freeEl.value) > Number(totalEl.value);
    const msg = tooHigh ? 'SO₂ bebas harus kurang dari atau sama dengan SO₂ total.' : '';
    freeEl.setCustomValidity(msg);
    if (errText) errText.textContent = msg || 'Isi nilai 1–150 mg/dm³.';
  }

  function buildParameterInputs() {
    const frag = document.createDocumentFragment();
    for (const group of PARAMETER_GROUPS) {
      const list = el('div', { className: 'tonal-group divide-y divide-black/[0.055]' });

      for (const p of group.fields) {
        const slider = el('input', {
          type: 'range', id: `slider-${p.key}`, min: String(p.sliderMin), max: String(p.sliderMax),
          step: String(p.step), value: String(PRESETS.medium[p.key]), className: 'mac-slider',
          'aria-label': `Slider ${p.label}`,
        });
        syncSliderStyle(slider, p.unit);

        const input = el('input', {
          type: 'number', id: `input-${p.key}`, name: p.key, required: true,
          min: String(p.min), max: String(p.max), step: String(p.step), value: String(PRESETS.medium[p.key]),
          inputMode: 'decimal', className: 'param-input', dataset: { error: `error-${p.key}` }, 'aria-invalid': 'false',
        });

        slider.addEventListener('input', () => {
          input.value = slider.value;
          syncSliderStyle(slider, p.unit);
          setActivePreset(null);
          if (p.key.includes('sulfur_dioxide')) {
            syncSulfurConstraint();
            syncAria($('input-free_sulfur_dioxide'));
          } else {
            syncAria(input);
          }
          renderRadar(readFormPayload());
        });

        input.addEventListener('input', () => {
          const n = Number(input.value);
          if (Number.isFinite(n)) {
            slider.value = String(Math.max(p.sliderMin, Math.min(p.sliderMax, n)));
            syncSliderStyle(slider, p.unit);
          }
          renderRadar(readFormPayload());
        });

        const row = el(
          'div', { className: 'param-row' },
          el('div', { className: 'param-row-grid' },
            el('label', { htmlFor: `input-${p.key}`, className: 'param-label text-xs font-medium text-ink', textContent: p.label }),
            el('div', { className: 'param-slider-col' }, slider),
            el('div', { className: 'param-value-col' }, input, el('span', { className: 'param-unit', 'aria-hidden': 'true', textContent: p.unit })),
          ),
          el('div', { id: `error-${p.key}`, className: 'field-error' },
            el('span', { role: 'img', 'aria-label': 'Galat', className: 'error-dot', textContent: '!' }),
            el('span', { textContent: `Isi nilai ${p.min}–${p.max} ${p.unit}.` }),
          ),
        );
        list.append(row);
      }

      frag.append(el('fieldset', { className: 'space-y-1.5' },
        el('legend', { className: 'px-1 text-[11px] font-semibold tracking-wide text-muted', textContent: group.title }),
        list,
      ));
    }
    $('fields-container').replaceChildren(frag);
  }

  function wireValidationSync() {
    const form = $('predict-form');
    const applyFallback = (input) => {
      input.classList.toggle('user-invalid-fallback', !input.validity.valid);
      syncAria(input, !input.validity.valid);
    };

    form.addEventListener('blur', (e) => {
      const input = e.target;
      if (!input.matches?.('input[type="number"]')) return;
      if (input.name.includes('sulfur_dioxide')) syncSulfurConstraint();
      if (!supportsUserInvalid) {
        const st = dirtyMap.get(input) || { interacted: false, blurred: false };
        st.blurred = true;
        dirtyMap.set(input, st);
        if (st.interacted) applyFallback(input);
      } else {
        syncAria(input, true);
      }
    }, true);

    form.addEventListener('input', (e) => {
      const input = e.target;
      if (!input.matches?.('input[type="number"]')) return;
      setActivePreset(null);
      if (input.name.includes('sulfur_dioxide')) {
        syncSulfurConstraint();
        const freeEl = $('input-free_sulfur_dioxide');
        if (freeEl && freeEl !== input) syncAria(freeEl);
      }
      if (!supportsUserInvalid) {
        const st = dirtyMap.get(input) || { interacted: false, blurred: false };
        st.interacted = true;
        dirtyMap.set(input, st);
        if (st.blurred) applyFallback(input);
      } else if (input.hasAttribute('aria-invalid')) {
        syncAria(input);
      }
    });

    form.addEventListener('invalid', (e) => {
      const input = e.target;
      if (!input.matches?.('input[type="number"]')) return;
      announced.add(input);
      if (!supportsUserInvalid) {
        dirtyMap.set(input, { interacted: true, blurred: true });
        applyFallback(input);
      } else {
        syncAria(input);
      }
    }, true);
  }

  // --- Pure DOM Renderers ---
  function renderStatus(online) {
    $('status-dot').className = `status-dot ${online ? 'dot-online' : 'dot-offline'}`;
    $('status-text').textContent = online ? 'Online' : 'Offline — jalankan uvicorn app:app --reload';
    $('status-pill').className = `pill-neutral ${online ? 'pill-online' : 'pill-offline'}`;
  }

  function setActivePreset(key) {
    const seg = $('preset-segmented');
    const active = key !== null && key in PRESET_INDEX;
    seg.dataset.hasActive = String(active);
    if (active) seg.style.setProperty('--seg-index', String(PRESET_INDEX[key]));
    for (const btn of presetButtons) btn.setAttribute('aria-pressed', String(btn.dataset.preset === key));
  }

  function matchPresetKey(payload) {
    return Object.entries(PRESETS).find(([, p]) => PARAMETERS.every((f) => Number(payload[f.key]) === p[f.key]))?.[0] ?? null;
  }

  function populateInputs(payload, presetKey = null) {
    for (const p of PARAMETERS) {
      const input = $(`input-${p.key}`);
      const slider = $(`slider-${p.key}`);
      if (!input || payload[p.key] === undefined) continue;
      const val = Number(payload[p.key]);
      input.value = String(val);
      input.setCustomValidity('');
      input.classList.remove('user-invalid-fallback');
      input.closest('.param-row')?.classList.remove('row-invalid-fallback');
      dirtyMap.delete(input);
      if (slider && Number.isFinite(val)) {
        slider.value = String(Math.max(p.sliderMin, Math.min(p.sliderMax, val)));
        syncSliderStyle(slider, p.unit);
      }
    }
    syncSulfurConstraint();
    PARAMETERS.forEach((p) => syncAria($(`input-${p.key}`)));
    renderAlert($('form-alert'), '');
    setActivePreset(presetKey ?? matchPresetKey(payload));
    renderRadar(readFormPayload());
  }

  const renderAlert = (node, msg) => {
    node.textContent = msg;
    node.classList.toggle('hidden', !msg);
  };

  function setBusy(isBusy) {
    const btn = $('submit-btn');
    btn.disabled = isBusy;
    btn.setAttribute('aria-busy', String(isBusy));
    $('submit-label').textContent = isBusy ? 'Menjalankan inferensi...' : 'Prediksi Kualitas';
    $('submit-spinner').classList.toggle('hidden', !isBusy);
    $('submit-icon').classList.toggle('hidden', isBusy);
  }

  function animateConfidence(target) {
    if (state.counterRafId) cancelAnimationFrame(state.counterRafId);
    if (reducedMotion.matches) {
      state.displayedConfidence = target;
      $('confidence-value').textContent = `${pctFmt.format(target)}%`;
      return;
    }
    const start = state.displayedConfidence;
    const t0 = performance.now();
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / 380);
      state.displayedConfidence = start + (target - start) * (1 - Math.pow(1 - k, 3));
      $('confidence-value').textContent = `${pctFmt.format(state.displayedConfidence)}%`;
      if (k < 1) state.counterRafId = requestAnimationFrame(tick);
    };
    state.counterRafId = requestAnimationFrame(tick);
  }

  function renderResult(res, reqPayload, sourceLabel = 'Inferensi terbaru') {
    const label = res.predicted_label || 'Medium';
    const style = LABEL_STYLES[label] || { badge: 'badge-neutral', bar: 'bar-low', verdict: label };
    const pct = toPct(res.confidence);
    const pctText = `${pctFmt.format(pct)}%`;

    $('result-empty').classList.add('hidden');
    $('result-content').classList.remove('hidden');
    $('ai-section').classList.remove('hidden');

    $('result-meta').textContent = `#${res.id ?? '—'} · ${formatTime(res.created_at)} · ${sourceLabel}`;
    const badge = $('quality-badge');
    badge.className = `badge-pill ${style.badge}`;
    badge.textContent = label;
    $('quality-verdict').textContent = style.verdict;

    animateConfidence(pct);
    const meter = $('confidence-meter');
    meter.setAttribute('aria-valuenow', pct.toFixed(1));
    meter.setAttribute('aria-valuetext', pctText);
    const bar = $('confidence-bar');
    bar.className = `confidence-fill h-full rounded-full ${style.bar}`;
    bar.style.width = `${pct.toFixed(1)}%`;

    const explanation = res.ai_explanation || 'Analisis AI tidak tersedia.';
    const isLocal = explanation.startsWith('Ringkasan lokal');
    const srcBadge = $('ai-source-badge');
    srcBadge.textContent = isLocal ? 'Fallback Lokal' : 'Gemini 3.5 Flash Lite';
    srcBadge.className = `badge-pill font-mono-ui text-[10.5px] ${isLocal ? 'source-local' : 'source-gemini'}`;
    $('ai-explanation').textContent = explanation;

    const cleanRes = {
      id: res.id, predicted_label: res.predicted_label, confidence: res.confidence,
      ai_explanation: res.ai_explanation, created_at: res.created_at,
    };
    state.lastJsonPair = { request: reqPayload ?? {}, response: cleanRes };
    $('raw-request-json').textContent = JSON.stringify(state.lastJsonPair.request, null, 2);
    $('raw-response-json').textContent = JSON.stringify(cleanRes, null, 2);
    if (reqPayload && Object.keys(reqPayload).length) renderRadar(reqPayload);
  }

  function renderStats(stats) {
    const total = Number(stats?.total) || 0;
    const by = stats?.by_label || {};
    const [high, med, low] = [Number(by.High) || 0, Number(by.Medium) || 0, Number(by.Low) || 0];
    $('masthead-count').textContent = `${total} log`;
    $('stats-total').textContent = String(total);
    $('stats-high').textContent = String(high);
    $('stats-medium').textContent = String(med);
    $('stats-low').textContent = String(low);

    const denom = total > 0 ? total : high + med + low;
    $('stats-bar-high').style.width = denom ? `${(high / denom) * 100}%` : '0%';
    $('stats-bar-medium').style.width = denom ? `${(med / denom) * 100}%` : '0%';
    $('stats-bar-low').style.width = denom ? `${(low / denom) * 100}%` : '0%';
    $('stats-bar').setAttribute(
      'aria-label',
      denom ? `Distribusi kualitas: High ${high}, Medium ${med}, Low ${low} dari ${total} prediksi` : 'Distribusi kualitas prediksi: belum ada data',
    );
  }

  function renderEmptyHistory(text) {
    $('history-tbody').replaceChildren(
      el('tr', {}, el('td', { colSpan: 6, className: 'py-8 text-center text-xs text-muted', textContent: text })),
    );
  }

  function renderHistory(logs) {
    state.historyRows = Array.isArray(logs) ? logs : [];
    if (!state.historyRows.length) return renderEmptyHistory('Belum ada riwayat prediksi tersimpan di SQLite.');

    const tbody = $('history-tbody');
    const frag = document.createDocumentFragment();

    for (const item of state.historyRows) {
      const payload = parsePayload(item.input_payload);
      const badgeStyle = LABEL_STYLES[item.predicted_label]?.badge || 'badge-neutral';
      const tr = el('tr', { dataset: { logId: String(item.id), selected: String(state.selectedLogId === item.id) } },
        el('th', { scope: 'row' },
          el('button', {
            type: 'button', className: 'inspect-id-btn', textContent: `#${item.id}`,
            'aria-label': `Lihat detail prediksi #${item.id}`,
          }),
        ),
        el('td', { className: 'tabular-nums text-xs text-muted whitespace-nowrap', textContent: formatTime(item.created_at) }),
        el('td', { className: 'font-mono-ui text-xs text-ink whitespace-nowrap tabular-nums', textContent: `${payload.alcohol ?? '—'}% / ${payload.pH ?? '—'} / ${payload.volatile_acidity ?? '—'}` }),
        el('td', {}, el('span', { className: `badge-pill ${badgeStyle}`, textContent: item.predicted_label || '—' })),
        el('td', { className: 'font-mono-ui text-xs font-semibold text-ink whitespace-nowrap tabular-nums', textContent: `${pctFmt.format(toPct(item.confidence))}%` }),
        // Keep full untruncated string in DOM; CSS handles visual ellipsis
        el('td', {}, el('span', { className: 'ai-excerpt', textContent: item.ai_explanation || '—' })),
      );

      tr.addEventListener('click', () => {
        state.selectedLogId = item.id;
        populateInputs(payload, null);
        renderResult(item, payload, 'Riwayat SQLite');
        tbody.querySelectorAll('tr[data-log-id]').forEach((n) => {
          n.dataset.selected = String(n.dataset.logId === String(item.id));
        });
      });
      frag.append(tr);
    }
    tbody.replaceChildren(frag);
  }

  // --- Data Flows ---
  async function checkHealth() {
    try {
      await apiFetch('/health', { timeoutMs: 4000 });
      renderStatus(true);
      return true;
    } catch (err) {
      if (err.status === 404) {
        try {
          await apiFetch('/', { timeoutMs: 4000 });
          renderStatus(true);
          return true;
        } catch { /* fall through */ }
      }
      renderStatus(false);
      return false;
    }
  }

  async function loadDashboard() {
    $('refresh-btn').disabled = true;
    $('refresh-icon').classList.add('spin-active');
    renderAlert($('history-alert'), '');

    if (!(await checkHealth())) {
      renderAlert($('history-alert'), 'Backend belum aktif. Jalankan uvicorn app:app --reload lalu klik Refresh.');
      if (!state.historyRows.length) renderEmptyHistory('Belum terhubung ke backend.');
      $('refresh-btn').disabled = false;
      $('refresh-icon').classList.remove('spin-active');
      return;
    }

    const [histRes, statsRes] = await Promise.allSettled([
      apiFetch(`/history?limit=${HISTORY_LIMIT}`, { timeoutMs: 8000 }),
      apiFetch('/stats', { timeoutMs: 8000 }),
    ]);

    if (histRes.status === 'fulfilled') {
      const val = histRes.value;
      renderHistory(Array.isArray(val) ? val : (val?.items ?? val?.history ?? []));
    } else {
      renderAlert($('history-alert'), `Gagal memuat riwayat: ${histRes.reason.message}`);
    }

    if (statsRes.status === 'fulfilled' && statsRes.value) renderStats(statsRes.value);
    $('refresh-btn').disabled = false;
    $('refresh-icon').classList.remove('spin-active');
  }

  const readFormPayload = () => Object.fromEntries(PARAMETERS.map((p) => [p.key, Number($(`input-${p.key}`).value)]));

  async function handleSubmit(e) {
    e.preventDefault();
    renderAlert($('form-alert'), '');
    syncSulfurConstraint();
    if (!$('predict-form').reportValidity()) return;

    const payload = readFormPayload();
    setBusy(true);
    try {
      const res = await apiFetch('/predict', { method: 'POST', body: payload, timeoutMs: 20000 });
      renderStatus(true);
      state.selectedLogId = res.id ?? null;
      renderResult(res, payload, 'Inferensi terbaru');
      await loadDashboard();
    } catch (err) {
      renderAlert($('form-alert'), err.message);
      if (!err.status) renderStatus(false);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyJson() {
    if (!state.lastJsonPair) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.lastJsonPair, null, 2));
      $('copy-json-label').textContent = 'Tersalin';
    } catch {
      $('copy-json-label').textContent = 'Gagal menyalin';
    }
    setTimeout(() => { $('copy-json-label').textContent = 'Salin JSON'; }, 1600);
  }

  // --- Bootstrap ---
  initRadar();
  buildParameterInputs();
  wireValidationSync();
  populateInputs(PRESETS.medium, 'medium');

  presetButtons.forEach((btn) => btn.addEventListener('click', () => {
    if (PRESETS[btn.dataset.preset]) populateInputs(PRESETS[btn.dataset.preset], btn.dataset.preset);
  }));
  $('predict-form').addEventListener('submit', handleSubmit);
  $('refresh-btn').addEventListener('click', loadDashboard);
  $('status-pill').addEventListener('click', loadDashboard);
  $('copy-json-btn').addEventListener('click', handleCopyJson);

  if (window.lucide?.createIcons) window.lucide.createIcons();
  else window.addEventListener('load', () => window.lucide?.createIcons?.(), { once: true });

  loadDashboard();
})();
