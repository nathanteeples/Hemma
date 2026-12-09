const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const source = fs.readFileSync(path.join(__dirname, '../custom_components/hemma/scripts/hemma-common-tiles.js'), 'utf8');
const bundle = JSON.parse(fs.readFileSync(path.join(__dirname, '../custom_components/hemma/panel/hemma-templates.json'), 'utf8'));
const entity = (id, state, attributes = {}) => ({ entity_id: id, state, attributes: { friendly_name: id, ...attributes } });
function setup() {
  const { window } = parseHTML('<html><body></body></html>');
  window.hemmaTap = undefined;
  // Linkedom has no select.value setter; a browser does.
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
    configurable: true, get() { return [...this.options].find((o) => o.hasAttribute('selected'))?.value || ''; },
    set(value) { for (const o of this.options) o.toggleAttribute('selected', o.value === String(value)); },
  });
  vm.runInNewContext(source, { window, document: window.document, HTMLElement: window.HTMLElement, customElements: window.customElements, CustomEvent: window.CustomEvent, setInterval: () => 1, clearInterval() {} });
  const calls = [];
  const hass = {
    states: {
      'select.mode': entity('select.mode', 'Eco', { options: ['Eco', 'Comfort', 'Custom & <safe>'] }),
      'input_select.helper': entity('input_select.helper', 'A', { options: ['A', 'B'] }),
      'number.temperature': entity('number.temperature', '20', { min: -10, max: 50, step: 0.5, unit_of_measurement: '°C' }),
      'input_number.level': entity('input_number.level', '0', { min: 0, max: 10, step: 1 }),
      'switch.power': entity('switch.power', 'off'),
      'input_boolean.chime': entity('input_boolean.chime', 'on'),
      'button.run': entity('button.run', '2026-12-09T12:00:00Z'),
      'input_button.run': entity('input_button.run', '2026-12-09T12:00:00Z'),
      'script.run': entity('script.run', 'off'), 'scene.run': entity('scene.run', 'scening'),
      'timer.oven': entity('timer.oven', 'active', { finishes_at: new Date(Date.now() + 62000).toISOString(), duration: '00:05:00' }),
      'sensor.oven': entity('sensor.oven', 'preheating'),
      'sensor.temperature': entity('sensor.temperature', '180', { unit_of_measurement: '°C' }),
      'binary_sensor.door': entity('binary_sensor.door', 'off'),
      'event.doorbell': entity('event.doorbell', new Date().toISOString()),
      'binary_sensor.motion': entity('binary_sensor.motion', 'on'),
    },
    services: Object.fromEntries(['select', 'input_select', 'number', 'input_number', 'switch', 'input_boolean', 'button', 'input_button', 'script', 'scene', 'timer'].map((d) => [d, Object.fromEntries(['select_option','set_value','turn_on','turn_off','press','start','pause','cancel'].map((s) => [s, {}]))])),
    async callService(domain, service, data) { calls.push({ domain, service, data }); },
  };
  const panel = (kind, id, vars = {}) => {
    const p = window.document.createElement('hemma-common-panel');
    p.setConfig({ kind, entity: id, ...vars }); p.hass = hass;
    return p;
  };
  return { window, hass, calls, panel, api: window.hemmaCommonTiles };
}

test('all eight tile types ship with working popup templates and picker entries', () => {
  const { api } = setup();
  const editor = fs.readFileSync(path.join(__dirname, '../custom_components/hemma/panel/hemma-panel.js'), 'utf8');
  for (const kind of api.kinds) {
    const name = 'hemma_' + kind + (kind === 'doorbell' ? '_tile' : '');
    const tpl = bundle.templates[name]; assert.ok(tpl, name);
    assert.equal(tpl.tap_action.hemma_popup.content.type, 'custom:hemma-common-panel');
    assert.equal(tpl.tap_action.hemma_popup.content.kind, kind);
    assert.ok(editor.includes(`id: "${kind}"`));
  }
});
test('dropdown uses actual options, escapes labels, and sends select_option', async () => {
  const { panel, calls } = setup(); const p = panel('dropdown', 'select.mode');
  const select = p.shadowRoot.querySelector('select');
  assert.equal(select.options.length, 3); assert.equal(select.value, 'Eco');
  assert.equal(p.shadowRoot.querySelector('safe'), null);
  select.value = 'Comfort'; await select.onchange();
  assert.equal(calls[0].domain, 'select'); assert.equal(calls[0].service, 'select_option'); assert.equal(calls[0].data.option, 'Comfort');
});
test('helper dropdown routes to input_select and rejects arbitrary options', async () => {
  const { api, hass, panel, calls } = setup();
  assert.throws(() => api.command(hass, 'input_select.helper', 'select', 'invalid'), /available options/);
  const p = panel('dropdown', 'input_select.helper'), input = p.shadowRoot.querySelector('select'); input.value = 'B'; await input.onchange();
  assert.equal(calls[0].domain, 'input_select');
});
test('numeric slider sends one set_value on release with device bounds and fractional step', async () => {
  const { api, hass, panel, calls } = setup();
  const p = panel('number_slider', 'number.temperature'), slider = p.shadowRoot.querySelector('input[type=range]');
  assert.equal(Number(slider.min), -10); assert.equal(Number(slider.max), 50); assert.equal(Number(slider.step), 0.5);
  slider.value = '21.5'; slider.oninput(); assert.equal(calls.length, 0); await slider.onchange();
  assert.equal(calls[0].data.value, 21.5); assert.equal(calls[0].service, 'set_value');
  assert.throws(() => api.command(hass, 'number.temperature', 'number', 51), /limits/);
  assert.throws(() => api.command(hass, 'number.temperature', 'number', ''), /limits/);
  assert.equal(api.command(hass, 'input_number.level', 'number', 0).data.value, 0);
});
test('switch and button helpers use their own supported services', () => {
  const { api, hass } = setup();
  assert.equal(api.command(hass, 'switch.power', 'toggle').service, 'turn_on');
  assert.equal(api.command(hass, 'input_boolean.chime', 'toggle').service, 'turn_off');
  for (const d of ['button','input_button','script','scene']) assert.equal(api.command(hass, d + '.run', 'run').service, d.includes('button') ? 'press' : 'turn_on');
});
test('timers expose start/pause/cancel and calculate remaining time', async () => {
  const { api, hass, panel, calls } = setup(); const p = panel('timer', 'timer.oven');
  assert.deepEqual([...p.shadowRoot.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')), ['Restart','Pause','Cancel','More information']);
  await [...p.shadowRoot.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Pause').onclick();
  assert.equal(calls[0].service, 'pause');
  const now = Date.now(); hass.states['timer.oven'].attributes.finishes_at = new Date(now + 61000).toISOString();
  assert.equal(api.remaining(hass.states['timer.oven'], now), '00:01:01');
});
test('range popup renders linked sensors and each supported control', () => {
  const { panel } = setup();
  const p = panel('smart_range', 'sensor.oven', { temperature_entity: 'sensor.temperature', target_entity: 'number.temperature', mode_entity: 'select.mode', power_entity: 'switch.power', door_entity: 'binary_sensor.door' });
  assert.match(p.shadowRoot.querySelector('.body').textContent, /180 °C/); assert.ok(p.shadowRoot.querySelector('select')); assert.ok(p.shadowRoot.querySelector('input[type=range]'));
  assert.match(p.shadowRoot.querySelector('.body').textContent, /Oven power/);
});
test('doorbell distinguishes a recent ring, an old event, and motion', () => {
  const { api, hass, panel } = setup(); const now = Date.now();
  assert.equal(api.state(hass, 'doorbell', 'event.doorbell', {}, now).on, true);
  hass.states['event.doorbell'].state = new Date(now - 3600000).toISOString();
  assert.match(api.state(hass, 'doorbell', 'event.doorbell', { motion_entity: 'binary_sensor.motion' }, now).text, /Motion/);
  const p = panel('doorbell', 'event.doorbell', { motion_entity: 'binary_sensor.motion', chime_entity: 'input_boolean.chime' }); assert.match(p.shadowRoot.querySelector('.body').textContent, /Chime/);
});
test('unavailable entities disable controls and unsupported services make no calls', async () => {
  const { hass, api, panel, calls } = setup(); hass.states['select.mode'].state = 'unavailable';
  const p = panel('dropdown', 'select.mode'); assert.equal(p.shadowRoot.querySelector('select').disabled, true);
  assert.throws(() => api.command(hass, 'select.mode', 'select', 'Eco'), /unavailable/);
  delete hass.services.number.set_value;
  assert.throws(() => api.command(hass, 'number.temperature', 'number', 20), /not available/); assert.equal(calls.length, 0);
});
test('View Only and Ask First apply to linked range controls', async () => {
  const { window, panel, calls } = setup();
  window.hemmaTap = { modeOf: (id) => id === 'sensor.oven' ? 'view' : 'normal' };
  const p = panel('smart_range', 'sensor.oven', { power_entity: 'switch.power' });
  assert.equal([...p.shadowRoot.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').includes('Oven power')).disabled, true);
  await p._send('switch.power', 'toggle'); assert.equal(calls.length, 0);
  let asks = 0; window.hemmaTap = { modeOf: () => 'ask', async ask() { asks++; return false; } };
  await p._send('switch.power', 'toggle'); assert.equal(asks, 1); assert.equal(calls.length, 0);
});
test('service failures remain visible in the popup', async () => {
  const { hass, panel } = setup(); hass.callService = async () => { throw new Error('Device rejected the change'); };
  const p = panel('toggle', 'switch.power'); await p._send('switch.power', 'toggle');
  assert.match(p.shadowRoot.querySelector('.error').textContent, /Device rejected/);
});

test('a button that has never been pressed can still be activated', async () => {
  const { api, hass, panel, calls } = setup(); hass.states['button.run'].state = 'unknown';
  assert.equal(api.command(hass, 'button.run', 'run').service, 'press');
  const p = panel('action_button', 'button.run'); assert.equal(p.shadowRoot.querySelector('button').disabled, false);
  await p.shadowRoot.querySelector('button').onclick(); assert.equal(calls.length, 1);
});

test('icon actions keep accessible names and tooltips', () => {
  const { panel } = setup();
  for (const [kind, id] of [['timer','timer.oven'], ['toggle','switch.power'], ['action_button','button.run'], ['number_slider','number.temperature']]) {
    const p = panel(kind, id);
    for (const button of p.shadowRoot.querySelectorAll('button')) {
      assert.ok(button.getAttribute('aria-label')); assert.equal(button.title, button.getAttribute('aria-label'));
      assert.ok(button.querySelector('ha-icon,.glyph'));
    }
  }
});
