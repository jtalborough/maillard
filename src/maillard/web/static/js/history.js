// ---------------------------------------------------------------------------
// History — Roast history list + detail view with curve chart + cuppings
// ---------------------------------------------------------------------------
const History = {
  data: [],
  detailChart: null,
  labelStyles: [],
  siteHost: '',
  _labelConfigLoaded: false,

  async render(container) {
    clearTimeout(this._labelPreviewTimer);
    const view = this._view = Symbol();
    container.innerHTML = '<div class="text-slate-400 text-sm">Loading...</div>';
    this.data = await apiGet('/api/roasts') || [];
    if (view === this._view) this._renderList(container);
  },

  _renderList(container) {
    let html = `
      <div class="flex justify-between items-center mb-4">
        <span class="text-sm text-slate-400">${this.data.length} roasts</span>
      </div>`;

    if (this.data.length === 0) {
      html += '<div class="text-slate-500 text-sm italic">No roasts recorded yet.</div>';
    } else {
      html += '<div class="space-y-2">';
      this.data.forEach(r => {
        const date = r.start_time ? new Date(r.start_time).toLocaleDateString() : '—';
        const time = r.total_time_seconds ? App.formatTime(r.total_time_seconds) : '—';
        const statusColor = r.status === 'completed' ? 'text-green-400' : ['aborted', 'abandoned'].includes(r.status) ? 'text-red-400' : 'text-yellow-400';
        html += `
          <div class="bg-slate-800 rounded-lg p-3 cursor-pointer hover:bg-slate-750"
               onclick="History.showDetail('${r.id}')">
            <div class="flex justify-between items-center">
              <div>
                <div class="text-sm font-medium text-slate-200">${this._esc(r.coffee_name || 'Unknown coffee')}</div>
                <div class="text-xs text-slate-400">
                  ${date} · ${this._esc(r.profile_name || 'No profile')} · ${time}
                </div>
              </div>
              <div class="text-right">
                <span class="text-xs ${statusColor} font-medium">${r.status}</span>
                ${r.excluded ? '<span class="text-xs text-slate-400 rounded bg-slate-700 px-1">Discarded</span>' : ''}
                ${r.drop_temp ? `<div class="text-xs text-slate-500">${r.drop_temp.toFixed(1)}°C</div>` : ''}
                ${r.dtr ? `<div class="text-xs text-slate-500">DTR ${r.dtr.toFixed(1)}%</div>` : ''}
                ${r.cupping_avg_total ? `<div class="text-xs text-amber-400">Cup ${r.cupping_avg_total.toFixed(1)}/60${r.cupping_count > 1 ? ` (${r.cupping_count})` : ''}</div>` : ''}
              </div>
            </div>
            <button class="mt-2 text-xs text-amber-300 text-left" onclick="event.stopPropagation(); History.showDetail('${r.id}', true)">
              Labels → ${this._progress(r.bags_packed, r.bag_weights_grams || [])}
              ${r.label_status ? ' · Last job ' + this._esc(r.label_status) : ''}
            </button>
          </div>`;
      });
      html += '</div>';
    }

    container.innerHTML = html;
  },

  async showDetail(roastId, labels = false, correction = null) {
    clearTimeout(this._labelPreviewTimer);
    const view = this._view = Symbol();
    const container = document.getElementById('drawer-body');
    container.innerHTML = '<div class="text-slate-400 text-sm">Loading...</div>';

    const [r, site] = await Promise.all([
      apiGet(`/api/roasts/${roastId}`),
      apiGet(`/api/roasts/${roastId}/sync`),
      this._ensureLabelConfig(),
    ]);
    if (view !== this._view) return;
    if (!r || r.status === 'error') {
      container.innerHTML = '<div class="text-red-400 text-sm">Failed to load roast.</div>';
      return;
    }

    const siteStatus = !site?.configured ? 'not configured' : (site.sync_status || 'pending');
    const siteColors = { synced: 'text-green-400', pending: 'text-amber-400', failed: 'text-red-400' };
    let siteBadge = `<span class="rounded bg-slate-800 px-2 py-1 ${siteColors[siteStatus] || 'text-slate-400'}">${this._esc(siteStatus)}</span>`;
    if (siteStatus === 'synced' && /^https?:\/\//.test(site.url || '')) {
      siteBadge = `<a href="${this._esc(site.url)}" target="_blank" rel="noopener noreferrer">${siteBadge}</a>`;
    }
    const date = r.start_time ? new Date(r.start_time).toLocaleString() : '—';
    const statusColor = r.status === 'completed' ? 'text-green-400' : ['aborted', 'abandoned'].includes(r.status) ? 'text-red-400' : 'text-yellow-400';

    let html = `
      <div class="space-y-4">
        <div class="flex justify-between items-center">
          <button onclick="History.render(document.getElementById('drawer-body'))" class="text-xs text-slate-400 hover:text-slate-300">&larr; Back</button>
          <div class="flex items-center gap-2">
            <span class="text-xs ${statusColor} font-medium">${r.status}</span>
                ${r.excluded ? '<span class="text-xs text-slate-400 rounded bg-slate-700 px-1">Discarded</span>' : ''}
            <button onclick="History.setDiscarded('${r.id}', ${!r.excluded})" class="text-xs text-slate-400 hover:text-slate-300">${r.excluded ? 'Restore to AI history' : 'Discard from AI history'}</button>
            <button onclick="History.deleteRoast('${r.id}')" class="text-xs text-red-400 hover:text-red-300 hover:bg-red-900/30 px-1.5 py-0.5 rounded" title="Delete roast">Delete</button>
          </div>
        </div>

        <div>
          <h3 class="text-sm font-semibold text-slate-200">${this._esc(r.coffee_name || 'Unknown coffee')}</h3>
          ${r.roast_name ? `<div class="text-xs text-slate-500 italic">${this._esc(r.roast_name)}</div>` : ''}
          <div class="text-xs mt-0.5">
            ${r.code
              ? `<span class="font-mono font-bold tracking-widest text-amber-300" title="Roast code (QR / ${this._esc(this._siteHost())}/r/${this._esc(r.code)})">${this._esc(r.code)}</span>`
              : `<button onclick="History.ensureCode('${r.id}')" class="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-1.5 py-0.5 rounded">Assign roast code</button>`}
            ${r.control_mode ? `<span class="ml-2 text-slate-500">${this._esc(r.control_mode)}</span>` : ''}
          </div>
          <div class="text-xs text-slate-400">${this._esc(r.profile_name || 'No profile')} · ${date}</div>
        </div>

        <!-- Metrics -->
        <div class="grid grid-cols-3 gap-2 text-center">
          ${this._metric('Charge', r.charge_temp, '°C')}
          ${this._metric('TP', r.turning_point_temp, '°C', r.turning_point_time)}
          ${this._metric('Dry End', r.dry_end_temp, '°C', r.dry_end_time)}
          ${this._metric('FC', r.fc_start_temp, '°C', r.fc_start_time)}
          ${this._metric('Drop', r.drop_temp, '°C', r.drop_time)}
          ${this._metric('DTR', r.dtr, '%')}
          ${this._metric('Total', null, '', r.total_time_seconds)}
          ${this._metric('Batch', r.batch_size_grams, 'g')}
          ${this._metric('W Loss', r.weight_loss, '%')}
        </div>

        <div class="flex items-center gap-2 text-xs"><span class="text-slate-400">SITE</span>
          ${siteBadge}
          ${siteStatus === 'failed' ? this._esc(site.outbox?.last_error || '') : ''}
          <button onclick="History.syncNow('${r.id}')" class="bg-slate-700 rounded px-2 py-1">Sync now</button>
        </div>

        <!-- Weights -->
        <div class="grid grid-cols-2 gap-2 items-end">
          <div>
            <label class="text-xs text-slate-400">Green (g)</label>
            <input id="roast-green-weight" type="number" min="0" max="5000" step="0.1"
              value="${r.green_weight_grams ?? r.batch_size_grams ?? ''}"
              class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm mt-0.5" />
          </div>
          <div>
            <label class="text-xs text-slate-400">Roasted (g)</label>
            <input id="roast-roasted-weight" oninput="History.suggestBags()" type="number" min="0" max="5000" step="0.1"
              value="${r.roasted_weight_grams ?? ''}"
              class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm mt-0.5" />
          </div>
          <div>
            <label class="text-xs text-slate-400">Bag size (g)</label>
            <input id="roast-bag-size" type="number" min="1" step="0.1" value="${r.bag_size_grams ?? 340}" oninput="History.suggestBags()" class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm" />
          </div>
          <div>
            <label class="text-xs text-slate-400">Bags packed (editable)</label>
            <input id="roast-bags-packed" type="number" min="0" step="1" value="${r.bags_packed ?? (r.roasted_weight_grams != null ? Math.floor(r.roasted_weight_grams / (r.bag_size_grams || 340)) : '')}" oninput="this.dataset.edited='true'" data-edited="${r.bags_packed != null}" class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm" />
          </div>
          <div class="col-span-2">
            <label class="text-xs text-slate-400">Presale drop (optional; choose before saving bags)</label>
            <input id="roast-drop-id" value="${this._esc(r.drop_id || '')}" placeholder="Optional drop id; existing link cannot change" class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm" />
          </div>
          <button onclick="History.saveWeights('${r.id}')" class="text-xs bg-amber-700 hover:bg-amber-600 text-white px-2 py-1.5 rounded">Save weights</button>
        </div>
        <div id="roast-weights-msg" class="text-xs text-slate-400 hidden"></div>

        <!-- Curve chart -->
        <div class="bg-slate-800 rounded-lg p-2" style="height:200px;">
          <canvas id="history-chart"></canvas>
        </div>

        <section id="labels" class="space-y-2">
          <h3 class="text-sm font-semibold">Bag labels</h3>
          <p id="label-bag-progress" class="text-xs text-slate-300"></p>
          <div id="label-history" class="space-y-2 text-xs break-words max-h-64 overflow-y-auto"></div>
        <!-- Label Settings -->
        <div class="border-t border-slate-700 pt-3">
          <h4 id="draft-title" class="text-xs font-semibold text-amber-300 mb-2">${correction ? `EDIT COPY · BAG ${correction.bag} · ${correction.grams} g` : 'EDIT LABEL DRAFT'}</h4>
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label for="label-title-override" class="text-xs text-slate-400">Label Title</label>
              <input id="label-title-override" type="text" maxlength="120"
                value="${this._esc(r.coffee?.name || r.coffee_name || '')}"
                class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm mt-0.5" />
            </div>
            <div>
              <label for="label-origin-override" class="text-xs text-slate-400">Label Origin</label>
              <input id="label-origin-override" type="text" maxlength="120"
                value="${this._esc(r.coffee?.origin || '')}"
                class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm mt-0.5" />
            </div>
            <p class="col-span-2 text-xs text-slate-400">${correction ? (correction.id ? 'Editing a copy. The original label and bag weight stay unchanged.' : 'Legacy reconstruction from current settings. Original fields unavailable.') : 'Draft edits apply to preview and new bags. Saving a draft never prints or changes the coffee.'}</p>
            <div>
              <label for="label-drop-override" class="text-xs text-slate-400">Label drop override</label>
              <input id="label-drop-override" type="text" maxlength="10"
                placeholder="${this._esc(this._dropLabelValue(r) || 'Optional')}"
                class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm mt-0.5" />
              <p class="text-xs text-slate-500">Blank keeps the ${correction?.id ? 'original label' : 'saved roast'} drop.</p>
            </div>
            <div class="${correction ? 'hidden' : ''}">
              <label for="label-bond-number" class="text-xs text-slate-400">Roast drop # (update separately)</label>
              <input id="label-bond-number" type="text" maxlength="10" placeholder="004 or RB001"
                autocapitalize="characters" spellcheck="false" autocomplete="off"
                value="${this._esc(this._dropLabelValue(r))}"
                class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm mt-0.5" />
            </div>
            <div>
              <label for="label-flavor-notes" class="text-xs text-slate-400">Flavor Notes</label>
              <input id="label-flavor-notes" type="text" maxlength="1000" placeholder="citrus, floral, honey"
                value="${this._esc((r.flavor_notes || []).join(', '))}"
                class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm mt-0.5" />
            </div>
            <div>
              <label for="label-roast-name" class="text-xs text-slate-400">Roast Name</label>
              <div class="flex gap-1 mt-0.5">
                <input id="label-roast-name" type="text" maxlength="120" placeholder="bold-ember-drift"
                  value="${this._esc(r.roast_name || '')}"
                  class="min-w-0 flex-1 bg-slate-800 border border-slate-600 rounded px-2 py-1 text-sm" />
                <button ${correction ? 'hidden' : ''} onclick="History.regenerateName('${r.id}')" class="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-1.5 py-1 rounded" title="Generate new name">↻</button>
              </div>
            </div>
          </div>
          <div class="flex items-center flex-wrap gap-2 mt-2">
            <button id="save-draft" class="text-xs rounded bg-blue-700 px-2 py-1">${correction ? 'Back to new bag draft' : 'Save label draft'}</button>
            <span id="draft-state" class="text-xs text-slate-300" role="status"></span>
          </div>
          <div class="${correction ? 'hidden' : 'flex'} flex-wrap items-center gap-2 mt-2">
            <button onclick="History.saveLabelSettings('${r.id}')" class="text-xs bg-amber-700 hover:bg-amber-600 text-white px-2 py-1 rounded">Update roast drop, flavor notes &amp; name</button>
            <span id="label-settings-msg" class="text-xs text-green-400 hidden">Saved!</span>
          </div>
        </div>

        <!-- Label -->
        <div class="border-t border-slate-700 pt-3">
          <div class="space-y-2 mb-2">
            <div class="flex items-center gap-2">
              <h4 class="text-xs font-semibold text-slate-400">STYLE</h4>
              <select id="label-style" aria-label="Label style" class="min-w-0 text-xs bg-slate-800 border border-slate-600 rounded px-1.5 py-0.5 text-slate-300">
                <option value="">Loading...</option>
              </select>
            </div>
            <div class="flex flex-wrap gap-1 items-center">
              <button onclick="History.previewLabel('${r.id}')" class="text-xs bg-blue-700 hover:bg-blue-600 text-white px-2 py-0.5 rounded">${correction ? 'Preview correction' : 'Preview draft'}</button>
              <button id="btn-print-anyway" class="text-xs underline disabled:opacity-40" disabled>Print anyway</button>
              <label for="label-net-weight" class="text-xs text-slate-400">Bag net weight (g)</label>
              <input id="label-net-weight" type="number" min="50" max="2000" step="any" inputmode="decimal"
                class="w-24 bg-slate-800 border border-slate-600 rounded px-2 py-0.5 text-sm text-slate-200" />
              <button id="btn-print-label" class="text-xs bg-amber-700 hover:bg-amber-600 text-white px-2 py-0.5 rounded disabled:opacity-40 disabled:cursor-not-allowed" disabled title="Enter bag net weight in grams">Print next bag</button>
              <button id="btn-preview-last" class="text-xs text-slate-300 px-2 py-0.5 disabled:opacity-40" disabled>Preview last</button>
              <button id="btn-reprint-label" class="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-2 py-0.5 rounded disabled:opacity-40 disabled:cursor-not-allowed" disabled>Reprint last</button>
              <button onclick="History.generateLabel('${r.id}')" class="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-2 py-0.5 rounded">Roast text</button>
            </div>
          </div>
          <p class="text-xs text-slate-500 mb-1">Coffee only, tare the bag</p>
          <p id="label-print-readiness" class="text-xs text-slate-300" aria-live="polite"></p>
          <p id="label-print-result" class="text-xs text-slate-300" role="status"></p>
          <label class="text-xs"><input type="checkbox" ${r.published ? 'checked' : ''} onchange="History.publishOnSite('${r.id}', this.checked)"> Publish on site</label>
          <div id="label-preview" class="hidden mb-2">
            <p id="preview-title" class="text-sm text-amber-300"></p>
            <img id="label-preview-img" class="w-full rounded border border-slate-600" alt="Label preview" />
            <div id="label-qr-url" class="text-xs break-all"></div>
            <p id="label-preview-error" class="text-xs text-red-400" role="status"></p>
          </div>
          <div id="label-output" class="hidden">
            <textarea id="label-text" rows="6" readonly class="w-full bg-slate-800 border border-amber-700/50 rounded px-2 py-1.5 text-sm text-slate-200 font-mono"></textarea>
            <button onclick="History.copyLabel()" class="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-2 py-1 rounded mt-1">Copy to Clipboard</button>
          </div>
        </div>

        </section>
        <!-- Notes -->
        <div>
          <label class="text-xs text-slate-400">Notes</label>
          <textarea id="roast-notes" rows="2" class="w-full bg-slate-800 border border-slate-600 rounded px-2 py-1.5 text-sm mt-0.5">${this._esc(r.notes || '')}</textarea>
          <button onclick="History.saveNotes('${r.id}')" class="text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 px-2 py-1 rounded mt-1">Save Notes</button>
        </div>

        <!-- Cuppings -->
        <div class="border-t border-slate-700 pt-3">
          <div class="flex justify-between items-center mb-2">
            <h4 class="text-xs font-semibold text-slate-400">CUPPING NOTES</h4>
            <button onclick="Cuppings.showForm('${r.id}')" class="text-xs bg-green-700 hover:bg-green-600 text-white px-2 py-0.5 rounded">+ Add Cupping</button>
          </div>
          <div id="cupping-list"></div>
        </div>
      </div>`;

    container.innerHTML = html;

    this._bagWeights = Array.isArray(r.bag_weights_grams) ? r.bag_weights_grams : [];
    this._bagsPacked = Number.isFinite(r.bags_packed) ? r.bags_packed : null;
    this._printReadiness = null;
    this._jobs = r.label_jobs || [];
    this._roastId = r.id;
    this._lastDrop = r.last_label_drop;
    this._loadLabelStyles();
    this._correction = correction;
    this._initDraft(r);
    this._previewLast = false;
    this._renderBagProgress();
    this._applyPrintEnabled();

    document.getElementById('btn-print-label').addEventListener('click', () => this.printLabel(r.id));
    document.getElementById('btn-print-anyway').addEventListener('click', () => this.printAnyway(r.id));
    document.getElementById('btn-preview-last').addEventListener('click', () => this.previewLabel(r.id, this._lastSource()));
    document.getElementById('btn-reprint-label').addEventListener('click', () => {
      this._reprint(r.id, this._lastSource());
    });
    const weightInput = document.getElementById('label-net-weight');
    if (weightInput) {
      weightInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        this._applyPrintEnabled();
        const btn = document.getElementById('btn-print-label');
        if (btn && !btn.disabled) this.printLabel(r.id);
      });
      if (labels) document.getElementById(correction ? 'draft-title' : 'labels').scrollIntoView();
    }

    // Draw curve chart
    if (r.curve_data) this._drawCurve(r.curve_data, r);

    this._updatePrintButton(r.id);

    this.previewLabel(r.id);

    // Render cuppings
    Cuppings.renderList(r.cuppings || [], r.id);
  },

  _draftInputs: {
    coffee_name: 'label-title-override', origin: 'label-origin-override',
    drop_label: 'label-drop-override', flavor_notes: 'label-flavor-notes',
    roast_name: 'label-roast-name', style: 'label-style',
  },

  _getLabelOverrides() {
    return Object.fromEntries(Object.entries(this._draftInputs).map(([key, id]) =>
      [key, document.getElementById(id)?.value || '']));
  },

  _initDraft(r) {
    const copy = this._correction;
    const key = `maillard:label:${r.id}` + (copy ? `:copy:${copy.bag}:${copy.id || 'legacy'}` : '');
    const state = document.getElementById('draft-state');
    const save = document.getElementById('save-draft');
    const weight = document.getElementById('label-net-weight');
    const bond = document.getElementById('label-bond-number');
    let local;
    try { local = JSON.parse(localStorage.getItem(key)); } catch {}
    const f = copy?.fields;
    const draft = local?.draft || (f ? {
      coffee_name: f.coffee_name || '', origin: f.origin || '', style: copy.style,
      drop_label: this._dropLabelValue(f), roast_name: f.roast_name || '', flavor_notes: f.flavor_notes || '',
    } : r.label_draft);
    if (local?.bag === this._bagWeights.length) weight.value = local.weight || '';
    if (copy) {
      weight.disabled = true;
      weight.value = copy.grams;
    }
    if (local?.bond != null) bond.value = local.bond;
    const bondState = document.getElementById('label-settings-msg');
    const showBondState = () => {
      bondState.classList.toggle('hidden', bond.value === this._dropLabelValue(r));
      bondState.textContent = 'Roast drop has unsaved changes';
    };
    showBondState();
    state.textContent = local?.draft ? 'Unsaved edits restored from this browser'
      : copy ? 'Separate copy · edits kept in this browser' : r.label_draft ? 'Saved draft' : 'Using roast defaults';
    const cache = (pending) => {
      try {
        localStorage.setItem(key, JSON.stringify({
          draft: pending, bag: this._bagWeights.length, weight: weight.value,
          bond: bond.value === this._dropLabelValue(r) ? null : bond.value,
        }));
        return true;
      } catch { return false; }
    };
    let pending = local?.draft;
    const edit = (event) => {
      if (event.target !== weight && event.target !== bond) pending = this._getLabelOverrides();
      const cached = cache(pending);
      if (pending) state.textContent = copy ? 'Copy edited · kept in this browser' : 'Unsaved edits · kept in this browser';
      if (!cached) state.textContent = copy ? 'Copy unavailable after leaving this page' : 'Browser storage unavailable · save before leaving';
      if (event.target === bond) return showBondState();
      this._applyPrintEnabled();
      clearTimeout(this._labelPreviewTimer);
      this._labelPreviewTimer = setTimeout(() => {
        if (state.isConnected) this.previewLabel(r.id);
      }, 400);
    };
    for (const [name, id] of Object.entries(this._draftInputs)) {
      const input = document.getElementById(id);
      if (draft?.[name] != null) input.value = draft[name];
      input.addEventListener(name === 'style' ? 'change' : 'input', edit);
    }
    weight.addEventListener('input', edit);
    bond.addEventListener('input', edit);
    this._onRoastSaved = (result) => {
      r.bond_number = result.bond_number;
      r.drop_series = result.drop_series;
      cache(pending);
    };
    if (copy) {
      save.onclick = () => this.showDetail(r.id, true);
      return;
    }
    save.onclick = async () => {
      const snapshot = this._getLabelOverrides();
      save.disabled = true;
      state.textContent = 'Saving draft…';
      const result = await apiPut(`/api/labels/draft/${r.id}`, snapshot);
      save.disabled = false;
      if (!state.isConnected || JSON.stringify(snapshot) !== JSON.stringify(this._getLabelOverrides())) return;
      if (result?.status === 'ok') {
        pending = null;
        state.textContent = cache(null) ? 'Draft saved' : 'Saved · browser cache unavailable';
      } else {
        state.textContent = result?.error || (typeof result?.detail === 'string' ? result.detail : 'Draft save failed · try again');
      }
    };
  },

  _getSelectedStyle() {
    const sel = document.getElementById('label-style');
    return sel ? sel.value : '';
  },

  _brandName() {
    const selected = (this.labelStyles || []).find(style => style.id === this._getSelectedStyle());
    return (selected && selected.brand_name) || 'Example Roastery';
  },

  _siteHost() {
    return this.siteHost || 'roastery.example.com';
  },

  async _ensureLabelConfig() {
    if (this._labelConfigLoaded) return;
    const styles = await apiGet('/api/label-styles');
    if (!Array.isArray(styles)) return;
    this.labelStyles = styles;
    const configured = styles.find(style => style.site_host);
    this.siteHost = (configured && configured.site_host) || 'roastery.example.com';
    this._labelConfigLoaded = true;
  },

  _loadLabelStyles() {
    const sel = document.getElementById('label-style');
    if (!sel) return;
    if (!this.labelStyles.length) {
      sel.innerHTML = '<option value="">Classic</option>';
    } else {
      sel.innerHTML = this.labelStyles.map(s =>
        `<option value="${s.id}" title="${this._esc(s.description)}"${s.id === 'drop' ? ' selected' : ''}>${this._esc(s.name)}</option>`
      ).join('');
    }
  },

  _netWeightGrams() {
    const el = document.getElementById('label-net-weight');
    if (!el || el.value === '') return null;
    const n = Number(el.value);
    if (!Number.isFinite(n)) return null;
    const grams = Math.floor(n);
    if (grams < 50 || grams > 2000) return null;
    return grams;
  },

  _progress(packed, weights) {
    const count = weights.length;
    return `${packed ?? '?'} packed · ${count} bag labels recorded · ${packed == null ? '?' : Math.max(0, packed - count)} remaining`;
  },

  _lastSource() {
    return this._jobs?.findLast(j => j.bag === this._bagWeights.length && j.status === 'submitted') || true;
  },

  _reprint(id, source) {
    const message = source === true ? 'Original fields unavailable. Recreate the last weight using current settings?'
      : `Reprint bag ${source.bag} from its saved label? Bag count and stock stay unchanged.`;
    if (!confirm(message)) return;
    if (this._printReadiness?.sync_ok) this.printLabel(id, false, source);
    else this.printAnyway(id, source);
  },

  _editCopyButton(source) {
    const edit = document.createElement('button');
    edit.className = 'text-blue-300 mr-3 py-1';
    edit.textContent = source.id ? 'Edit as copy' : 'Reconstruct this bag';
    edit.onclick = () => this.showDetail(this._roastId, true, source);
    return edit;
  },

  _renderBagProgress() {
    const el = document.getElementById('label-bag-progress');
    if (!el) return;
    el.textContent = this._progress(this._bagsPacked, this._bagWeights);
    const history = document.getElementById('label-history');
    if (!history) return;
    const legacy = this._lastSource() === true && this._bagWeights.length;
    document.getElementById('btn-reprint-label').textContent = legacy ? 'Recreate last' : 'Reprint last';
    document.getElementById('btn-preview-last').textContent = legacy ? 'Preview recreation' : 'Preview last';
    history.textContent = this._jobs.length ? 'Submitted means sent to the printer or queue. Check physical output.'
      : 'No detailed jobs recorded.';
    this._bagWeights.forEach((grams, i) => {
      if (this._jobs.some(j => !j.reprint && j.bag === i + 1 && j.status === 'submitted')) return;
      const row = document.createElement('div');
      const drop = i + 1 === this._bagWeights.length ? this._lastDrop : null;
      row.textContent = `Bag ${i + 1} · ${grams} g · Legacy record · time and full label unavailable`
        + (drop?.number ? ` · Drop ${drop.series || ''}${String(drop.number).padStart(3, '0')}` : '');
      row.append(this._editCopyButton({bag: i + 1, grams}));
      history.append(row);
    });
    for (const job of [...this._jobs].reverse()) {
      const row = document.createElement('div');
      row.className = 'rounded bg-slate-800 p-2 space-y-1 break-all';
      const f = job.fields;
      const title = document.createElement('p');
      title.className = job.status === 'submitted' ? 'text-green-400' : 'text-amber-300';
      title.textContent = `Bag ${job.bag} · ${job.grams} g · ${job.correction ? 'Correction · ' : job.reprint ? 'Reprint · ' : ''}${job.status} · ${job.transport} · ${new Date(job.at).toLocaleString()}`;
      const description = document.createElement('p');
      description.textContent = [f.coffee_name, f.origin, f.roast_name, f.flavor_notes,
        f.bond_number ? 'Drop ' + (f.drop_series || '') + String(f.bond_number).padStart(3, '0') : '',
        job.style, f.weight_display, f.qr_url, job.override ? 'QR check skipped' : ''].filter(Boolean).join(' · ');
      row.append(title, description);
      if (job.status === 'submitted') {
        const preview = document.createElement('button');
        preview.className = 'text-blue-300 mr-3 py-1';
        preview.textContent = 'Preview saved label';
        preview.onclick = () => {
          this.previewLabel(this._roastId, job);
          document.getElementById('label-preview').scrollIntoView();
        };
        const print = document.createElement('button');
        print.className = 'text-amber-300 disabled:opacity-40 py-1';
        print.dataset.reprint = 'true';
        print.textContent = 'Reprint exact label';
        print.onclick = () => this._reprint(this._roastId, job);
        row.append(preview, this._editCopyButton(job), print);
      }
      history.append(row);
    }
  },

  _applyPrintEnabled() {
    const btn = document.getElementById('btn-print-label');
    if (!btn) return;
    const readiness = this._printReadiness;
    const printed = this._bagWeights.length;
    const full = !this._correction && this._bagsPacked != null && printed >= this._bagsPacked;
    btn.textContent = this._correction ? `Print corrected label · bag ${this._correction.bag}`
      : full ? 'Print next bag' : `Print next bag (#${printed + 1})`;
    const busy = btn.dataset.busy === 'true';
    const reason = !readiness ? 'Checking print readiness…'
      : readiness.error ? readiness.error
      : !readiness.weights_ok ? 'Save roasted weight and bags packed first.'
      : !readiness.printer ? 'Printer not configured.'
      : '';
    const bagReason = full ? 'All bags already labeled. Use Reprint last.'
      : this._netWeightGrams() == null ? 'Enter bag net weight in grams (50–2000).'
      : '';
    const syncReason = readiness && !reason && !readiness.sync_ok ? 'Sync and publish the roast to enable Print. Print anyway skips the QR page check.' : '';
    btn.disabled = busy || !!(reason || bagReason || syncReason);
    const anyway = document.getElementById('btn-print-anyway');
    anyway.disabled = busy || !!(reason || bagReason) || !syncReason;
    document.getElementById('btn-reprint-label').disabled = busy || !!reason || printed < 1;
    for (const button of document.querySelectorAll?.('[data-reprint]') || []) {
      button.disabled = busy || !!reason;
    }
    document.getElementById('btn-preview-last').disabled = printed < 1;
    document.getElementById('label-print-readiness').textContent = [reason || bagReason, syncReason].filter(Boolean).join(' ');
  },

  async _updatePrintButton(roastId) {
    const btn = document.getElementById('btn-print-label');
    if (!btn) return;
    const readiness = await apiGet(`/api/labels/print-readiness/${roastId}`);
    if (btn !== document.getElementById('btn-print-label')) return;
    if (readiness?.label_jobs) {
      const changed = this._bagWeights.length !== readiness.bag_weights_grams.length;
      this._jobs = readiness.label_jobs;
      this._bagWeights = readiness.bag_weights_grams;
      this._bagsPacked = readiness.bags_packed;
      if (changed && !this._correction) {
        const weight = document.getElementById('label-net-weight');
        weight.value = '';
        weight.dispatchEvent(new Event('input'));
      }
      this._renderBagProgress();
    }
    this._printReadiness = readiness || { error: 'Unable to check print readiness.' };
    this._applyPrintEnabled();
  },

  async previewLabel(roastId, reprint = false) {
    const previewContainer = document.getElementById('label-preview');
    const previewImg = document.getElementById('label-preview-img');
    if (!previewContainer || !previewImg) return;
    clearTimeout(this._labelPreviewTimer);
    const title = document.getElementById('preview-title');
    if (title) title.textContent = !reprint && this._correction ? `Correction · bag ${this._correction.bag}`
      : !reprint ? 'Draft preview' : reprint === true
      ? 'Recreated preview · original fields unavailable' : `Saved label · bag ${reprint.bag} · ${new Date(reprint.at).toLocaleString()}`;
    this._previewLast = reprint;
    const request = Symbol();
    this._previewRequest = request;
    const qrUrl = document.getElementById('label-qr-url');
    const error = document.getElementById('label-preview-error');
    previewContainer.classList.remove('hidden');
    previewImg.alt = 'Loading preview…';
    previewImg.removeAttribute('src');
    qrUrl.textContent = '';
    error.textContent = '';

    const body = this._labelRequest(roastId, reprint);
    const result = await apiPost('/api/labels/preview', body);
    if (this._previewRequest !== request || previewImg !== document.getElementById('label-preview-img')) return;
    if (result?.status === 'ok' && result.image) {
      previewImg.src = result.image;
      previewImg.alt = reprint ? 'Last label preview' : 'New label preview';
      qrUrl.textContent = result.qr_url;
    } else {
      previewImg.alt = 'Preview unavailable';
      error.textContent = result?.error || 'Could not load label preview.';
    }
  },

  _labelRequest(roastId, reprint) {
    if (reprint?.id) return { roast_id: roastId, reprint: true, source_id: reprint.id };
    const body = {
      roast_id: roastId, style: this._getSelectedStyle(), overrides: this._getLabelOverrides(), reprint,
    };
    if (!reprint && this._correction) {
      return {...body, reprint: true, correct_bag: this._correction.bag, source_id: this._correction.id};
    }
    const grams = this._netWeightGrams();
    if (!reprint && grams != null) body.net_weight_grams = grams;
    return body;
  },

  async publishOnSite(roastId, published) {
    const result = await apiPut(`/api/roasts/${roastId}`, { published });
    if (result?.error) {
      App.logEvent(result.error, 'text-red-400');
      return;
    }
    await this.syncNow(roastId);
  },

  async printAnyway(roastId, reprint = false) {
    if (confirm('Submit the label even if the QR page is unavailable?')) {
      await this.printLabel(roastId, true, reprint);
    }
  },

  async printLabel(roastId, override = false, reprint = false) {
    this._applyPrintEnabled();
    const btn = document.getElementById('btn-print-label');
    const trigger = document.getElementById(reprint ? 'btn-reprint-label' : override ? 'btn-print-anyway' : 'btn-print-label');
    if (!trigger || trigger.disabled) return;
    if (!reprint && this._correction && !confirm(`Send correction for bag ${this._correction.bag} at ${this._correction.grams} g? No new bag will be counted.`)) return;
    if (this._jobs?.at(-1)?.status === 'unknown' && !confirm('Previous outcome unknown. Have you checked the printer and queue for duplicates?')) return;
    const status = document.getElementById('label-print-result');
    btn.dataset.busy = 'true';
    status.className = 'text-xs text-slate-300';
    status.textContent = 'Submitting label…';
    this._applyPrintEnabled();

    const body = { ...this._labelRequest(roastId, reprint), override };
    if (!body.reprint) body.expected_bag = this._bagWeights.length + 1;
    if (globalThis.crypto) body.request_id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    try {
      const result = await apiPost('/api/labels/print', body);
      if (btn !== document.getElementById('btn-print-label')) return;
      if (result?.status === 'ok') {
        status.className = result.warning ? 'text-xs text-amber-400' : 'text-xs text-green-400';
        status.textContent = [result.message, result.warning].filter(Boolean).join('. ');
        if (Array.isArray(result.bag_weights_grams)) {
          this._jobs = result.label_jobs || [];
          this._bagWeights = result.bag_weights_grams;
          this._renderBagProgress();
        }
        if (!body.reprint && !result.warning) {
          const input = document.getElementById('label-net-weight');
          if (this._netWeightGrams() === body.net_weight_grams) input.value = '';
          input.dispatchEvent?.(new Event('input'));
          input.focus();
        }
      } else {
        status.className = 'text-xs text-red-400';
        status.textContent = result?.error || 'Could not confirm submission. Check the printer before retrying.';
      }
    } finally {
      if (btn === document.getElementById('btn-print-label')) {
        await this._updatePrintButton(roastId);
        btn.dataset.busy = 'false';
        this._applyPrintEnabled();
      }
    }
  },

  _drawCurve(curve, roast) {
    const ctx = document.getElementById('history-chart')?.getContext('2d');
    if (!ctx) return;

    if (this.detailChart) this.detailChart.destroy();

    const labels = (curve.time_seconds || []).map(t => App.formatTime(t));
    const ror = (curve.bt_ror || []).map(v => v ?? null);

    // Event annotations
    const annotations = {};
    (curve.events || []).forEach(ev => {
      const colors = {
        charge: '#22c55e', turning_point: '#a78bfa', dry_end: '#eab308',
        fc_start: '#f97316', fc_end: '#fb923c', sc_start: '#ef4444', drop: '#dc2626',
      };
      annotations[ev.type] = {
        type: 'line',
        xMin: App.formatTime(ev.time),
        xMax: App.formatTime(ev.time),
        borderColor: colors[ev.type] || '#94a3b8',
        borderWidth: 1,
        borderDash: [4, 2],
        label: {
          content: ev.type.replace(/_/g, ' '),
          display: true,
          position: 'start',
          color: '#94a3b8',
          font: { size: 8 },
        },
      };
    });

    this.detailChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'BT', data: curve.bt || [], borderColor: '#f87171',
            borderWidth: 1.5, pointRadius: 0, tension: 0.3, yAxisID: 'y',
          },
          {
            label: 'ET', data: curve.et || [], borderColor: '#60a5fa',
            borderWidth: 1.5, pointRadius: 0, tension: 0.3, yAxisID: 'y',
          },
          {
            label: 'RoR', data: ror, borderColor: '#4ade80', borderDash: [4, 2],
            borderWidth: 1, pointRadius: 0, tension: 0.3, yAxisID: 'y1',
          },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        animation: { duration: 0 },
        plugins: {
          legend: { position: 'top', labels: { color: '#94a3b8', font: { size: 9 } } },
          annotation: { annotations },
        },
        scales: {
          x: { ticks: { color: '#64748b', maxTicksLimit: 10, font: { size: 9 } }, grid: { color: '#1e293b' } },
          y: { type: 'linear', position: 'left', ticks: { color: '#64748b', font: { size: 9 } }, grid: { color: '#1e293b' }, min: 0, max: 280 },
          y1: { type: 'linear', position: 'right', ticks: { color: '#64748b', font: { size: 9 } }, grid: { drawOnChartArea: false }, min: -5, max: 30 },
        },
      },
    });
  },

  async generateLabel(roastId) {
    const r = await apiGet(`/api/roasts/${roastId}`);
    if (!r) return;

    const coffee = r.coffee || {};
    const date = r.start_time ? new Date(r.start_time).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : 'Unknown date';
    const roastLevel = r.roast_level || r.profile_name || 'Custom roast';

    const parts = [];
    parts.push(`${coffee.name || r.coffee_name || 'Single Origin'}`);
    if (coffee.origin) parts.push(`Origin: ${coffee.origin}`);
    if (coffee.processing) parts.push(`Process: ${coffee.processing}`);
    if (coffee.varietal && coffee.varietal.length) parts.push(`Varietal: ${coffee.varietal.join(', ')}`);
    if (coffee.altitude) parts.push(`Altitude: ${coffee.altitude} MASL`);
    parts.push(`Roast: ${roastLevel}`);
    parts.push(`Roasted: ${date}`);
    if (r.drop_temp) parts.push(`Drop temp: ${r.drop_temp.toFixed(1)}\u00b0C`);
    if (r.total_time_seconds) parts.push(`Total time: ${App.formatTime(r.total_time_seconds)}`);
    if (r.dtr) parts.push(`DTR: ${r.dtr.toFixed(1)}%`);
    if (r.batch_size_grams) parts.push(`Batch: ${r.batch_size_grams}g`);
    parts.push('');
    parts.push(this._brandName());
    parts.push('Roasted with Maillard');

    const label = parts.join('\n');
    const el = document.getElementById('label-text');
    const container = document.getElementById('label-output');
    if (el && container) {
      el.value = label;
      container.classList.remove('hidden');
    }
  },

  copyLabel() {
    const el = document.getElementById('label-text');
    if (!el) return;
    navigator.clipboard.writeText(el.value).then(() => {
      App.logEvent('Label copied to clipboard', 'text-green-400');
    }).catch(() => {
      el.select();
      document.execCommand('copy');
      App.logEvent('Label copied', 'text-green-400');
    });
  },

  async setDiscarded(roastId, excluded) {
    const result = await apiPatch(`/api/roasts/${roastId}`, { excluded });
    if (result && result.excluded === excluded) this.showDetail(roastId);
  },

  async deleteRoast(roastId) {
    if (!confirm('Delete this roast and all its cuppings? This cannot be undone.')) return;
    const result = await apiDelete(`/api/roasts/${roastId}`);
    if (result && result.status === 'deleted') {
      App.logEvent('Roast deleted', 'text-green-400');
      await this.render(document.getElementById('drawer-body'));
    }
  },

  _dropLabelValue(r) {
    if (!r || r.bond_number == null || r.bond_number === '') return '';
    const number = String(r.bond_number);
    return r.drop_series ? `${r.drop_series}${number.padStart(3, '0')}` : number;
  },

  async saveLabelSettings(roastId) {
    const bondVal = document.getElementById('label-bond-number').value.trim();
    const flavorVal = document.getElementById('label-flavor-notes').value.trim();
    const roastNameVal = document.getElementById('label-roast-name').value.trim();

    const payload = {
      drop_label: bondVal,
      flavor_notes: flavorVal ? flavorVal.split(',').map(s => s.trim()).filter(Boolean) : null,
      roast_name: roastNameVal || null,
    };

    const msg = document.getElementById('label-settings-msg');
    const result = await apiPut(`/api/roasts/${roastId}`, payload);
    if (!msg?.isConnected) return;
    if (!result?.id) {
      if (msg) {
        msg.textContent = result?.error || 'Could not update roast';
        msg.classList.remove('hidden', 'text-green-400');
        msg.classList.add('text-red-400');
      }
      return;
    }
    if (result && !result.status?.startsWith('error')) {
      if (msg) {
        msg.textContent = 'Saved!';
        msg.classList.remove('hidden', 'text-red-400');
        msg.classList.add('text-green-400');
        setTimeout(() => { if (msg.textContent === 'Saved!') msg.classList.add('hidden'); }, 2000);
      }
      const input = document.getElementById('label-bond-number');
      if (input && input.value.trim() === bondVal) {
        input.value = this._dropLabelValue(result);
        this._onRoastSaved(result);
      }
      const override = document.getElementById('label-drop-override');
      if (override) override.placeholder = this._dropLabelValue(result) || 'Optional';
      const previewContainer = document.getElementById('label-preview');
      if (previewContainer && !previewContainer.classList.contains('hidden')) {
        this.previewLabel(roastId, this._previewLast);
      }
    }
  },

  suggestBags() {
    const bags = document.getElementById('roast-bags-packed');
    const weight = Number(document.getElementById('roast-roasted-weight').value);
    const size = Number(document.getElementById('roast-bag-size').value);
    if (bags && bags.dataset.edited !== 'true' && size > 0) bags.value = Math.floor(weight / size);
  },

  async saveWeights(roastId) {
    const msg = document.getElementById('roast-weights-msg');
    const g = document.getElementById('roast-green-weight').value;
    const r = document.getElementById('roast-roasted-weight').value;
    const result = await apiPost(`/api/roasts/${roastId}/weights`, {
      green_weight_grams: g ? parseFloat(g) : null,
      roasted_weight_grams: r ? parseFloat(r) : null,
      bags_packed: document.getElementById('roast-bags-packed').value === '' ? null : Number(document.getElementById('roast-bags-packed').value),
      bag_size_grams: Number(document.getElementById('roast-bag-size').value),
      drop_id: document.getElementById('roast-drop-id').value.trim() || null,
    });
    if (!msg?.isConnected) return;
    msg.classList.remove('hidden');
    if (result && result.status === 'ok') {
      msg.className = 'text-xs text-green-400';
      msg.textContent = `Saved ${result.bags_packed ?? 0} bags. Weight loss ${result.weight_loss ?? '?'}%.`;
      this._bagsPacked = Number.isFinite(result.bags_packed) ? result.bags_packed : null;
      this._renderBagProgress();
      await this._updatePrintButton(roastId);
    } else {
      msg.className = 'text-xs text-red-400';
      msg.textContent = (result && result.error) || 'Save failed';
    }
  },

  async ensureCode(roastId) {
    const result = await apiPost(`/api/roasts/${roastId}/ensure-code`);
    if (result && result.status === 'ok') this.showDetail(roastId);
  },

  async regenerateName(roastId) {
    const input = document.getElementById('label-roast-name');
    const old = input.value;
    const result = await apiPost(`/api/roasts/${roastId}/regenerate-name`);
    if (result && result.status === 'ok' && result.roast_name) {
      if (!input.isConnected || input.value !== old) return;
      input.value = result.roast_name;
      input.dispatchEvent(new Event('input'));
    }
  },

  async syncNow(roastId) {
    const result = await apiPost(`/api/roasts/${roastId}/sync`, {});
    App.logEvent(result.error || `Site sync: ${result.sync_status}`, result.error ? 'text-red-400' : 'text-green-400');
    if (this._roastId === roastId && document.getElementById('labels')) await this.showDetail(roastId, true, this._correction);
  },

  async saveNotes(roastId) {
    const notes = document.getElementById('roast-notes').value.trim() || null;
    const result = await apiPut(`/api/roasts/${roastId}`, { notes });
    if (result && !result.status?.startsWith('error')) {
      App.logEvent('Roast notes saved', 'text-green-400');
    }
  },

  _metric(label, value, unit, timeSec) {
    let display = '—';
    if (timeSec != null && value != null) {
      display = `${value.toFixed?.(1) ?? value}${unit} @ ${App.formatTime(timeSec)}`;
    } else if (timeSec != null) {
      display = App.formatTime(timeSec);
    } else if (value != null) {
      display = `${value.toFixed?.(1) ?? value}${unit}`;
    }
    return `<div class="bg-slate-800 rounded p-1.5">
      <div class="text-xs text-slate-500">${label}</div>
      <div class="text-xs text-slate-200 font-medium">${display}</div>
    </div>`;
  },

  _esc(s) { return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); },
};
