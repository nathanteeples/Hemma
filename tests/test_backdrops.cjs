const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const core = fs.readFileSync(path.join(__dirname, '../custom_components/hemma/scripts/hemma-core.js'), 'utf8');
const bundle = JSON.parse(fs.readFileSync(path.join(__dirname, '../custom_components/hemma/panel/hemma-templates.json'), 'utf8'));
const helper = core.slice(core.indexOf('  // Shared by Glass button-cards'), core.indexOf('  // A card that drew before this script arrived'));
function setup() {
  let paletteCalls = [], hvCalls = [];
  const palette = { a: 'rgb(1,2,3)', b: 'rgb(4,5,6)', c: 'rgb(7,8,9)', d: 'rgb(10,11,12)' };
  const window = {
    matchMedia: () => ({ matches: false }), addEventListener() {}, dispatchEvent() {}, innerWidth: 1200, innerHeight: 900,
    _hemmaHV: { set(...args) { hvCalls.push(args); }, albumBg: () => [11, 22, 33] },
  };
  const context = vm.createContext({ window, Map, setTimeout() {}, Event: class {}, redrawForScheme() {}, TINT: { gray: '97a9ae', blue: '93a7c2' }, DEEP: { gray: '5d6a6e', blue: '59697c' }, NIGHTS: { gray: '49575c', blue: '44556d' }, NIGHT: '49575c',
    palGet(name, mode) { paletteCalls.push([name, mode]); return name ? palette : null; }, palDerive: () => palette,
  });
  vm.runInContext(helper, context);
  const elements = new Map();
  const document = { documentElement: { classList: { add() {}, toggle() {} } }, getElementById: (id) => elements.get(id),
    createElement: () => ({ textContent: '' }), head: { appendChild(el) { elements.set(el.id, el); } } };
  return { window, document, paletteCalls, hvCalls, elements };
}
const hero = bundle.templates.hemma_room.styles.card.find((x) => x['--hero-img'])['--hero-img'];
const mobile = bundle.templates.hemma_mobile_bg.custom_fields.bg_init;
function render(script, env, variables, dark = false) {
  const body = script.trim().slice(3, -3);
  return new Function('window', 'document', 'variables', 'hass', 'localStorage', body)(env.window, env.document, variables, { themes: { darkMode: dark } }, { getItem() { return null; } });
}

test('Glass desktop respects saved Gradient after a fresh page load', () => {
  const env = setup();
  const result = render(hero, env, { image: 'home-demo', hemma_hv_backdrop: 'gradient', hemma_hv_palette: 'dynamic' });
  assert.match(result, /radial-gradient/); assert.doesNotMatch(result, /url\(|rooms/);
  assert.match(result, /rgb\(4,5,6\)/); assert.equal(env.hvCalls[0][7], 'dynamic');
});
test('Glass Color remains solid even when a previous gradient palette is saved', () => {
  for (const dark of [false, true]) {
    const env = setup();
    const result = render(hero, env, { image: 'home-demo', hemma_hv_backdrop: 'color', hemma_hv_color: 'blue', hemma_hv_palette: 'dynamic' }, dark);
    const color = dark ? '#44556d' : '#93a7c2';
    assert.equal(result, `linear-gradient(${color}, ${color})`);
    assert.equal(env.paletteCalls.length, 0);
  }
});
test('switching back to Photo restores the day and night room images', () => {
  const env = setup();
  for (const dark of [false, true]) {
    const result = render(hero, env, { image: 'home-demo', hemma_hv_backdrop: '', hemma_hv_palette: 'dynamic' }, dark);
    assert.match(result, new RegExp('rooms-glass/home-demo' + (dark ? '-night' : '') + '\\.jpg'));
  }
});
test('phone Same follows Gradient without needing a configured photo', () => {
  const env = setup();
  render(mobile, env, { hemma_hv_backdrop: 'gradient', hemma_hv_palette: 'lagoon' });
  const css = env.elements.get('hemma-mobile-hero-src').textContent;
  assert.match(css, /--hemma-mobile-hero-img-day:radial-gradient/);
  assert.match(css, /--hemma-mobile-hero-img-night:radial-gradient/);
  assert.doesNotMatch(css, /rooms/);
  assert.equal(env.hvCalls[0][7], 'lagoon');
});
test('phone Photo override wins over desktop Color, and switching back restores photos', () => {
  const env = setup();
  const vars = { image: 'home-demo', hemma_hv_backdrop: 'color', hemma_hv_color: 'blue' };
  render(mobile, env, vars);
  assert.match(env.elements.get('hemma-mobile-hero-src').textContent, /linear-gradient/);
  render(mobile, env, { ...vars, hemma_hv_backdrop_phone: 'photo' });
  const css = env.elements.get('hemma-mobile-hero-src').textContent;
  assert.match(css, /rooms\/home-demo\.jpg/); assert.doesNotMatch(css, /linear-gradient/);
});
test('phone Color override remains solid while desktop uses Gradient', () => {
  const env = setup();
  const vars = { hemma_hv_backdrop: 'gradient', hemma_hv_backdrop_phone: 'color', hemma_hv_color: 'blue', hemma_hv_palette: 'dynamic' };
  assert.match(env.window.hemmaBackdrop(vars, false, false).image, /radial-gradient/);
  assert.equal(env.window.hemmaBackdrop(vars, true, true).image, 'linear-gradient(#44556d, #44556d)');
});
test('album colors are applied to a flat backdrop without inserting artwork photos', () => {
  const env = setup();
  env.window.hemmaNowArt = () => '/artwork.jpg'; env.window.hemmaAlbumColorNow = () => [10,20,30];
  const flat = env.window.hemmaBackdrop({ hemma_hv_backdrop: 'color', hemma_hv_color: 'album' }, false, false);
  assert.equal(flat.image, 'linear-gradient(rgb(11,22,33), rgb(11,22,33))');
});
