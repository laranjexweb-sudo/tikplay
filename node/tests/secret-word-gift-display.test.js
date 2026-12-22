const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'public', 'web-game.html');
const cssPath = path.join(root, 'public', 'style.css');
const html = fs.readFileSync(htmlPath, 'utf8');
const css = fs.readFileSync(cssPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);

test('public page inline scripts remain syntactically valid', () => {
  assert.equal(scripts.length, 2);
  scripts.forEach((script, index) => assert.doesNotThrow(() => new vm.Script(script, { filename: `web-game-inline-${index + 1}.js` })));
});

test('gift prompts are text-only and no longer request the gift image map', () => {
  assert.match(html, /fetch\("\/api\/gifts"\)/);
  assert.doesNotMatch(html, /\/api\/gift-image-map|rouletteGiftImg|rouletteRiddleIcon|dicaGiftImage|giftImagePath|setGiftPromptImage/);
  assert.doesNotMatch(html, /class="(?:roulette-gift-icon|size-lock-img|size-lock-emoji|dica-gift-image)"/);
  assert.doesNotMatch(css, /\.roulette-gift-icon|\.size-lock-img|\.size-lock-emoji|\.dica-gift-image|@keyframes dicaFloat/);
  assert.match(html, /REVELAR O TAMANHO DA PALAVRA/);
  assert.match(html, /REVELAR A PRIMEIRA LETRA/);
  assert.match(html, /id="dicaGiftName"/);
  assert.match(html, /liberou uma dica!/);
});

test('gift name resolution accepts catalog ids, localized names, English names, and objects', async () => {
  const mapSource = html.match(/const GIFT_PT_MAP = \{[\s\S]*?\n\};/);
  const helpersSource = html.match(/let giftCatalog = \[\];[\s\S]*?\nfunction renderActiveGift\(/);
  assert.ok(mapSource && helpersSource);
  const requested = [];
  const context = {
    Map,
    state: { currentGameId: null },
    fetch: async (url) => {
      requested.push(url);
      return { ok: true, json: async () => ({ success: true, gifts: [
        { id: '10', name: 'Rose', name_pt: 'Rosa', diamond_count: 2 },
        { id: '11', name: 'Hand Heart', name_pt: '', diamond_count: 25 },
        { id: '12', name: 'Long name', name_pt: 'Coração com as Mãos', diamond_count: 5 },
      ] }) };
    },
  };
  const helpers = helpersSource[0].replace(/\nfunction renderActiveGift\($/, '');
  const source = `${mapSource[0]}\n${helpers}\nfunction renderActiveGift() {}`;
  vm.runInNewContext(source, context);
  await vm.runInNewContext('loadGiftCatalog()', context);
  assert.deepEqual(requested, ['/api/gifts']);
  assert.equal(vm.runInNewContext('getGiftPtName("10")', context), 'Rosa');
  assert.equal(vm.runInNewContext('getGiftPtName("Rose")', context), 'Rosa');
  assert.equal(vm.runInNewContext('getGiftPtName("Hand Heart")', context), 'Coração com as Mãos');
  assert.equal(vm.runInNewContext('getGiftPtName({ id: 12 })', context), 'Coração com as Mãos');
  assert.equal(vm.runInNewContext('getGiftDiamonds({ gift_id: "11" })', context), 25);
  for (const value of ['999999', 'undefined', 'null', '[object Object]', 'https://cdn.example/gift.webp', '/gift-images/10.webp', null, { id: '999999' }]) {
    assert.equal(vm.runInNewContext(`getGiftPtName(${JSON.stringify(value)})`, context), '');
  }
});

test('hint queue timing and countdown duration are preserved', () => {
  assert.match(html, /\}, 2500\);/);
  assert.match(html, /\}, 500\);/);
  assert.match(html, /setTimeout\(processDicaQueue, 400\)/);
  assert.match(css, /animation: dicaShrink 2\.5s linear forwards/);
  assert.match(html, /dicaQueue\.push\(/);
});

test('participation guidance uses neutral wording without gift-request commands', () => {
  const guidance = html.match(/function orientationMessages\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(guidance);
  assert.match(guidance, /Participação:/);
  assert.match(guidance, /Formato de palpite no chat:/);
  assert.doesNotMatch(guidance, /\b(?:envie|manda|mande|faça|faca|ajude|ajudar)\b/i);
});
