// Common entity controls shared by button-card dashboards, Home, and Studio.
(function () {
  const KINDS = ['dropdown', 'number_slider', 'toggle', 'action_button', 'sensor', 'timer', 'doorbell', 'smart_range'];
  const ICONS = { dropdown: 'mdi:form-dropdown', number_slider: 'mdi:tune-variant', toggle: 'plug', action_button: 'play', sensor: 'status', timer: 'clock', doorbell: 'doorbell', smart_range: 'stove' };
  const domain = (id) => String(id || '').split('.')[0];
  const available = (st) => !!st && !['unknown', 'unavailable'].includes(st.state);
  const format = (hass, st) => {
    if (!st) return 'Not configured';
    if (!available(st)) return st.state === 'unavailable' ? 'Unavailable' : 'Unknown';
    try { if (hass.formatEntityState) return hass.formatEntityState(st); } catch (_) {}
    return st.state + ((st.attributes || {}).unit_of_measurement ? ' ' + st.attributes.unit_of_measurement : '');
  };
  function remaining(st, now = Date.now()) {
    if (!available(st)) return format({}, st);
    const a = st.attributes || {};
    if (st.state === 'active' && Number.isFinite(Date.parse(a.finishes_at))) {
      const seconds = Math.max(0, Math.ceil((Date.parse(a.finishes_at) - now) / 1000));
      return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((v) => String(v).padStart(2, '0')).join(':');
    }
    return a.remaining || a.duration || st.state;
  }
  function state(hass, kind, entity, vars = {}, now = Date.now()) {
    const states = hass.states || {}, st = states[entity], icon = vars.icon || ICONS[kind] || 'status';
    const r = { text: format(hass, st), on: false, icon, color: kind === 'smart_range' ? '#FF9230' : '#00C3D0', hide: false };
    if (!available(st) && !(['doorbell', 'action_button'].includes(kind) && st && st.state === 'unknown')) return r;
    r.on = ['on', 'active', 'running'].includes(st.state);
    if (kind === 'timer') { r.on = st.state === 'active'; r.text = st.state === 'idle' ? 'Ready' : st.state === 'paused' ? 'Paused · ' + remaining(st, now) : remaining(st, now); }
    if (kind === 'action_button') { r.on = st.state === 'on'; r.text = st.state === 'on' ? 'Running' : 'Tap to open'; }
    if (kind === 'doorbell') {
      const ring = states[vars.ring_entity] || st, motion = states[vars.motion_entity];
      const stamp = domain(ring.entity_id || vars.ring_entity || entity) === 'event' ? Date.parse(ring.state) : NaN;
      r.on = ring.state === 'on' || (Number.isFinite(stamp) && stamp <= now && now - stamp < 60000);
      r.text = r.on ? 'Doorbell rang' : motion && motion.state === 'on' ? 'Motion detected' : Number.isFinite(stamp) ? 'Last ring ' + new Date(stamp).toLocaleString(hass.locale && hass.locale.language || undefined) : 'Ready';
    }
    if (kind === 'smart_range') {
      const power = states[vars.power_entity], temp = states[vars.temperature_entity];
      r.on = (available(power) && power.state === 'on') || /cooking|baking|broiling|preheat|heating|burner|^on$|^running$/.test(String(st.state).toLowerCase());
      if (available(temp)) r.text += ' · ' + format(hass, temp);
    }
    return r;
  }
  function command(hass, id, action, value) {
    const st = (hass.states || {})[id], d = domain(id), a = (st && st.attributes) || {};
    if (!st || st.state === 'unavailable' || (st.state === 'unknown' && action !== 'run')) throw new Error('This entity is unavailable.');
    let service, data = { entity_id: id };
    if (action === 'select' && ['select', 'input_select'].includes(d)) {
      if (!(a.options || []).includes(value)) throw new Error('Choose one of the available options.');
      service = 'select_option'; data.option = value;
    } else if (action === 'number' && ['number', 'input_number'].includes(d)) {
      const n = Number(value), min = Number(a.min), max = Number(a.max), step = Number(a.step);
      if (value === '' || !Number.isFinite(n) || !Number.isFinite(min) || !Number.isFinite(max) || min > max || n < min || n > max) throw new Error('Enter a value within the entity’s limits.');
      const snapped = step > 0 ? min + Math.round((n - min) / step) * step : n;
      service = 'set_value'; data.value = Number(Math.min(max, Math.max(min, snapped)).toFixed(10));
    } else if (action === 'toggle' && ['switch', 'input_boolean'].includes(d)) service = st.state === 'on' ? 'turn_off' : 'turn_on';
    else if (action === 'run') service = ({ button: 'press', input_button: 'press', script: 'turn_on', scene: 'turn_on' })[d];
    else if (d === 'timer' && ['start', 'pause', 'cancel'].includes(action)) service = action;
    if (!service) throw new Error('This action is not supported for the selected entity.');
    if (!((hass.services || {})[d] || {})[service]) throw new Error('This action is not available in Home Assistant.');
    return { domain: d, service, data };
  }
  window.hemmaCommonTiles = { kinds: KINDS, icons: ICONS, state, command, remaining };

  const CSS = `:host{display:block;color:var(--primary-text-color,#fff);font:15px system-ui;padding:24px 20px;box-sizing:border-box;max-height:85dvh;overflow:auto}h2{font-size:23px;margin:0 0 8px}p{margin:6px 0 18px;opacity:.75}.body{display:grid;gap:14px}label{display:grid;gap:8px;font-weight:600}select,input,button{font:inherit;color:inherit;box-sizing:border-box;border-radius:13px;border:1px solid var(--divider-color,#8886);padding:12px;background:var(--card-background-color,#343436);min-height:44px;width:100%}select{appearance:none;-webkit-appearance:none;padding-right:44px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='m4 6 4 4 4-4' fill='none' stroke='%239ba5aa' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-size:16px 16px;background-position:right 14px center}select option{color:var(--primary-text-color,#fff);background:var(--card-background-color,#343436)}input[type=range]{accent-color:var(--primary-color,#00c3d0);padding:0;min-height:36px}button{cursor:pointer;font-weight:600}button:disabled,input:disabled,select:disabled{opacity:.5;cursor:default}.row{display:flex;gap:8px;align-items:center}.row>*{min-width:0;flex:1}.read{display:flex;justify-content:space-between;gap:16px;border-bottom:1px solid var(--divider-color,#7774);padding:10px 0}.read span:last-child{text-align:right}.error{color:var(--error-color,#ff6961);min-height:20px;font-size:13px;margin:16px 0 0}.hint{font-size:13px}hemma-camera-panel{display:block;max-height:340px;overflow:auto}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--primary-color,#00c3d0);outline-offset:2px}`;
  class HemmaCommonPanel extends HTMLElement {
    constructor() { super(); this.attachShadow({ mode: 'open' }); }
    setConfig(config) { this._config = config || {}; this._render(); }
    set hass(hass) { this._hass = hass; if (!this._busy && !this.shadowRoot.activeElement) this._render(); else this._summary(); }
    connectedCallback() { this._render(); this._tick = setInterval(() => this._summary(), 1000); }
    disconnectedCallback() { clearInterval(this._tick); }
    getCardSize() { return 5; }
    _el(tag, text, parent = this._body) { const el = document.createElement(tag); if (text != null) el.textContent = text; if (parent) parent.appendChild(el); return el; }
    _st(id) { return (this._hass.states || {})[id]; }
    _summary() {
      if (!this._hass || !this._config) return;
      const out = this.shadowRoot.querySelector('.summary');
      if (out) out.textContent = state(this._hass, this._config.kind, this._config.entity, this._config).text;
      const camera = this.shadowRoot.querySelector('hemma-camera-panel'); if (camera) camera.hass = this._hass;
    }
    _mode(id) {
      const tap = window.hemmaTap;
      const modes = tap ? [tap.modeOf(this._config.entity), tap.modeOf(id)] : [];
      return modes.includes('view') ? 'view' : modes.some((m) => m === 'ask' || m === 'confirm') ? 'ask' : 'normal';
    }
    async _send(id, action, value) {
      const err = this.shadowRoot.querySelector('.error');
      try {
        if (this._mode(id) === 'view') throw new Error('This tile is view only.');
        if (this._mode(id) === 'ask' && !(await window.hemmaTap.ask('Apply this change?', 'Apply', null, true))) { this._render(); return; }
        const c = command(this._hass, id, action, value);
        this._busy = true; err.textContent = '';
        this.shadowRoot.querySelectorAll('button,select,input').forEach((el) => el.disabled = true);
        await this._hass.callService(c.domain, c.service, c.data);
        this._busy = false; this._render();
      } catch (e) {
        this._busy = false; this._render();
        this.shadowRoot.querySelector('.error').textContent = e.message || 'Could not complete the action. Please try again.';
      }
    }
    _read(id, label) {
      if (!id) return;
      const row = this._el('div'); row.className = 'read';
      this._el('span', label || ((this._st(id) || {}).attributes || {}).friendly_name || id, row);
      this._el('span', format(this._hass, this._st(id)), row);
    }
    _select(id, label) {
      if (!id) return;
      const st = this._st(id), a = (st && st.attributes) || {}, wrap = this._el('label', label || a.friendly_name || 'Option');
      const select = this._el('select', null, wrap); select.setAttribute('aria-label', label || a.friendly_name || 'Option');
      if (!available(st) || !(a.options || []).length) { this._el('option', !available(st) ? 'Unavailable' : 'No options', select); select.disabled = true; return; }
      for (const value of a.options) { const option = this._el('option', value, select); option.value = value; }
      select.value = st.state;
      if (!(a.options || []).includes(st.state)) { const option = this._el('option', 'Choose an option', select); option.value = ''; option.disabled = true; select.value = ''; }
      select.disabled = this._mode(id) === 'view' || !(((this._hass.services || {})[domain(id)] || {}).select_option);
      select.onchange = () => this._send(id, 'select', select.value);
    }
    _number(id, label) {
      if (!id) return;
      const st = this._st(id), a = (st && st.attributes) || {}, wrap = this._el('label', (label || a.friendly_name || 'Value') + (a.unit_of_measurement ? ' (' + a.unit_of_measurement + ')' : ''));
      if (!available(st) || !Number.isFinite(Number(a.min)) || !Number.isFinite(Number(a.max))) { this._el('span', 'Numeric control unavailable', wrap); return; }
      const slider = this._el('input', null, wrap); slider.type = 'range'; slider.min = a.min; slider.max = a.max; slider.step = Number(a.step) > 0 ? a.step : 'any'; slider.value = st.state; slider.setAttribute('aria-label', label || a.friendly_name || 'Value');
      const row = this._el('div', null, wrap); row.className = 'row';
      const number = this._el('input', null, row); number.type = 'number'; number.min = slider.min; number.max = slider.max; number.step = slider.step; number.value = st.state; number.setAttribute('aria-label', 'Exact ' + (label || a.friendly_name || 'value'));
      const apply = this._el('button', 'Apply', row); apply.type = 'button';
      slider.disabled = number.disabled = apply.disabled = this._mode(id) === 'view' || !(((this._hass.services || {})[domain(id)] || {}).set_value);
      slider.oninput = () => number.value = slider.value;
      slider.onchange = () => this._send(id, 'number', slider.value);
      apply.onclick = () => this._send(id, 'number', number.value);
    }
    _button(id, action, text, parent = this._body) {
      const b = this._el('button', text, parent); b.type = 'button';
      try { command(this._hass, id, action); if (this._mode(id) === 'view') b.disabled = true; } catch (_) { b.disabled = true; }
      b.onclick = () => this._send(id, action); return b;
    }
    _toggle(id, label) { if (id) this._button(id, 'toggle', (label ? label + ' · ' : '') + ((this._st(id) || {}).state === 'on' ? 'Turn off' : 'Turn on')); }
    _render() {
      if (!this._hass || !this._config) return;
      const c = this._config, st = this._st(c.entity), a = (st && st.attributes) || {};
      this.shadowRoot.replaceChildren();
      this._el('style', CSS, this.shadowRoot);
      this._el('h2', c.name || a.friendly_name || 'Control', this.shadowRoot);
      const summary = this._el('p', '', this.shadowRoot); summary.className = 'summary';
      this._body = this._el('div', null, this.shadowRoot); this._body.className = 'body';
      if (c.kind === 'dropdown') this._select(c.entity);
      else if (c.kind === 'number_slider') this._number(c.entity);
      else if (c.kind === 'toggle') this._toggle(c.entity);
      else if (c.kind === 'action_button') this._button(c.entity, 'run', 'Run ' + (c.name || a.friendly_name || 'action'));
      else if (c.kind === 'timer') {
        const row = this._el('div'); row.className = 'row';
        this._button(c.entity, 'start', st && st.state === 'paused' ? 'Resume' : st && st.state === 'active' ? 'Restart' : 'Start', row);
        if (st && st.state === 'active') this._button(c.entity, 'pause', 'Pause', row);
        if (st && st.state !== 'idle') this._button(c.entity, 'cancel', 'Cancel', row);
      } else if (c.kind === 'smart_range') {
        this._read(c.entity, 'Oven status'); this._read(c.temperature_entity, 'Current temperature'); this._read(c.remaining_entity, 'Time remaining'); this._read(c.door_entity, 'Oven door');
        for (const id of c.burner_entities || []) this._read(id);
        this._select(c.mode_entity, 'Cooking mode'); this._number(c.target_entity, 'Target temperature'); this._toggle(c.power_entity, 'Oven power');
        if (!c.mode_entity && !c.target_entity && !c.power_entity) this._el('p', 'Choose any control entities your range exposes in this tile’s settings.').className = 'hint';
      } else if (c.kind === 'doorbell') {
        const camera = c.camera_entity || (domain(c.entity) === 'camera' ? c.entity : null);
        if (camera && customElements.get('hemma-camera-panel')) { const el = this._el('hemma-camera-panel'); el.setConfig({ entity: camera, cameras: [camera] }); el.hass = this._hass; }
        this._read(c.ring_entity || (domain(c.entity) !== 'camera' ? c.entity : null), 'Doorbell'); this._read(c.motion_entity, 'Motion'); this._toggle(c.chime_entity, 'Chime');
      } else this._read(c.entity, 'State');
      const info = this._el('button', 'More information'); info.type = 'button'; info.disabled = this._mode(c.entity) === 'view'; info.onclick = () => this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId: c.entity }, bubbles: true, composed: true }));
      const error = this._el('p', '', this.shadowRoot); error.className = 'error'; error.setAttribute('role', 'status');
      this._summary();
    }
  }
  if (!customElements.get('hemma-common-panel')) customElements.define('hemma-common-panel', HemmaCommonPanel);
})();
