const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../custom_components/hemma/panel/hemma-panel.js'), 'utf8');
const media = source.slice(source.indexOf('const mediaWord ='), source.indexOf('const cameraAlert ='));
const tile = source.slice(source.indexOf('const tileStateWord ='), source.indexOf('const tileToggleOn ='));
function load(common) {
  const context = vm.createContext({ window: { hemmaCommonTiles: common }, _studioL: (_, fallback) => fallback, _studioT: (_, fallback) => fallback, _sx: (text) => text });
  vm.runInContext(media + tile + '\nglobalThis.formatTile = tileStateWord; globalThis.formatMedia = mediaWord;', context);
  return context;
}
test('Studio media tiles still render after common tile support is loaded', () => {
  const ctx = load({ kinds: ['dropdown'], state() { throw new Error('Media must not use common tile logic'); } });
  for (const state of ['off', 'idle', 'unavailable', 'playing']) {
    const entity = { entity_id: 'media_player.ps5', state, attributes: { media_title: 'Game' } };
    assert.doesNotThrow(() => ctx.formatTile('media', { entity: entity.entity_id }, entity, {}, {}));
    assert.equal(ctx.formatMedia(entity), state === 'playing' ? 'Game' : state[0].toUpperCase() + state.slice(1));
  }
});
test('Studio routes common tile state formatting through the shared helper', () => {
  let received;
  const ctx = load({ kinds: ['dropdown'], state(...args) { received = args; return { text: 'Comfort' }; } });
  const entity = { entity_id: 'select.mode', state: 'Comfort' };
  const hass = { states: { 'select.mode': entity } };
  assert.equal(ctx.formatTile('dropdown', { variables: { icon: 'home' } }, entity, hass.states, hass), 'Comfort');
  assert.equal(received[0], hass); assert.equal(received[1], 'dropdown'); assert.equal(received[2], entity.entity_id);
});
