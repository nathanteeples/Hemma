const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setup() {
  const attrs = () => ({ values: {}, children: [], setAttribute(k, v) { this.values[k] = v; }, appendChild(n) { this.children.push(n); } });
  const document = {
    querySelectorAll: () => [], body: { appendChild() {} },
    createElementNS() { return attrs(); },
    createElement() { return { style: {}, updateComplete: Promise.resolve(), remove() {}, shadowRoot: { querySelector: () => ({ path: 'M1 1h22v22z', viewBox: '0 0 24 24' }) } }; },
  };
  const window = { customIcons: {}, dispatchEvent() {} };
  const context = vm.createContext({ window, document, console, encodeURIComponent, Promise, Map,
    customElements: { whenDefined: () => Promise.resolve() },
    CustomEvent: class {}, setTimeout(fn, ms) { if (ms === 25) queueMicrotask(fn); },
    XMLSerializer: class { serializeToString(node) { return JSON.stringify(node); } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../custom_components/hemma/scripts/hemma-icons.js'), 'utf8'), context);
  return window;
}

test('bundled icons and uploaded SVGs retain their existing URLs', () => {
  const w = setup();
  assert.match(w.hemmaIconUrl('home'), /^data:image\/svg\+xml,/);
  assert.equal(w.hemmaIconUrl('custom-my-icon-123'), '/hemma_assets/icons/custom-my-icon-123.svg');
});
test('installed HA icon sets preserve viewBox and secondary paths and deduplicate loads', async () => {
  const w = setup(); let loads = 0;
  w.customIcons.test = { async getIcon(name) { loads++; assert.equal(name, 'star'); return { path: 'M1 2', secondaryPath: 'M3 4', viewBox: '0 0 48 48' }; } };
  const placeholder = w.hemmaIconUrl('test:star');
  assert.match(decodeURIComponent(placeholder), /data-hemma-icon="test:star"/);
  const [a, b] = await Promise.all([w.hemmaResolveIcon('test:star'), w.hemmaResolveIcon('test:star')]);
  assert.equal(a, b); assert.equal(loads, 1);
  const data = JSON.parse(decodeURIComponent(a.split(',')[1]));
  assert.equal(data.values.viewBox, '0 0 48 48'); assert.equal(data.children.length, 2);
  assert.equal(w.hemmaIconUrl('test:star'), a);
});
test('MDI icons resolve through HA rendering including special icon names', async () => {
  const w = setup();
  const url = await w.hemmaResolveIcon('mdi:home-assistant');
  assert.match(decodeURIComponent(url), /M1 1h22v22z/);
  assert.equal(w.hemmaIconUrl('mdi:home-assistant'), url);
});
test('failed custom icons can be retried after their provider becomes available', async () => {
  const w = setup();
  w.customIcons.test = { async getIcon() { throw new Error('offline'); } };
  await assert.rejects(w.hemmaResolveIcon('test:star'), /offline/);
  await new Promise(setImmediate);
  w.customIcons.test.getIcon = async () => ({ path: 'M1 2' });
  assert.match(await w.hemmaResolveIcon('test:star'), /^data:image\/svg\+xml,/);
});
