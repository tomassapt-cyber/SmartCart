'use strict';
// Produtos novos (Tomás, 02–03/12/2026): uma loja continua a criar o produto que não liga (é assim
// que a fusão por CNP e a impressão digital o juntam a outra loja), mas:
//   · com código (EAN real ou CNP) → fica, escondido no site até haver uma 2.ª loja com preço;
//   · sem código → sai, com a oferta, se ficou sozinho;
//   · o que outra loja já vende → produto normal.
// Produtos de antes nunca se tocam. Sem rede. Uso: node scripts/test-sem-produtos-novos.cjs
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { marcarNovo, temCodigo, novoAEspera, retirarProdutosNovos, MARCA, SEM_CODIGO } = require('./lib/sem-produtos-novos');
const cv = require('./lib/catalog-visibility');

// ── o código: EAN real, ou CNP (no campo cnp ou sku, como o apply-cnp-merge) ──
assert.equal(temCodigo({ ean: '3401381381813' }), true);
assert.equal(temCodigo({ ean: null, cnp: '6583384' }), true);
assert.equal(temCodigo({ ean: '', sku: '6583384' }), true);
assert.equal(temCodigo({ ean: null, productId: '6583384' }), false, 'o productId da Wells não é CNP que outra loja leia');
assert.equal(temCodigo({ ean: 'sweetcare-creme' }), false);
assert.equal(temCodigo({ ean: '12345' }), false);
assert.equal(temCodigo(null), false);

// ── arrumar depois da fusão ──
const seed = {
  products: [
    { ean: '3401381381813', name: 'Já existia, com outra loja' },
    { ean: 'camelo-ja-existia-so-camelo', name: 'Provisório antigo só da Camelo' },                       // de antes: não se toca
    marcarNovo({ ean: 'camelo-novo-sozinho', name: 'Novo sem código, só Camelo' }, 'camelo'),             // sai
    marcarNovo({ ean: 'camelo-novo-fundido', name: 'Novo, a fusão juntou-lhe a Atida' }, 'camelo', true),  // normal
    marcarNovo({ ean: 'camelo-novo-cnp', name: 'Novo com CNP, só Camelo' }, 'camelo', true),              // fica escondido
    marcarNovo({ ean: '5600000000017', name: 'Novo com EAN, só Camelo' }, 'camelo', true),                // fica escondido
    marcarNovo({ ean: 'vidamais-novo', name: 'Novo da Vida+Mais' }, 'vidamais'),                          // outra loja: não se toca aqui
  ],
  store_products: [
    { store_slug: 'camelo', items: [
      { ean: '3401381381813' }, { ean: 'camelo-ja-existia-so-camelo' }, { ean: 'camelo-novo-sozinho' }, { ean: 'camelo-novo-fundido' },
      { ean: 'camelo-novo-cnp' }, { ean: '5600000000017' },
    ] },
    { store_slug: 'atida', items: [{ ean: '3401381381813' }, { ean: 'camelo-novo-fundido' }] },
    { store_slug: 'vidamais', items: [{ ean: 'vidamais-novo' }] },
  ],
};

const r = retirarProdutosNovos(seed, 'camelo');
assert.deepEqual(r, { retirados: 1, ofertas: 1, ficaram: 1, escondidos: 2 });
const prod = e => seed.products.find(p => p.ean === e);
assert.equal(prod('camelo-novo-sozinho'), undefined, 'novo sem código e sozinho sai');
assert.ok(prod('camelo-novo-fundido'), 'o que a fusão ligou a outra loja fica');
assert.equal(prod('camelo-novo-fundido')[MARCA], undefined, '…e passa a produto normal');
assert.equal(prod('camelo-novo-fundido')[SEM_CODIGO], undefined);
assert.equal(prod('camelo-novo-cnp')[MARCA], 'camelo', 'novo com CNP e sozinho fica marcado');
assert.equal(prod('5600000000017')[MARCA], 'camelo', 'novo com EAN e sozinho fica marcado');
assert.ok(prod('camelo-ja-existia-so-camelo'), 'o que já existia nunca se toca');
assert.equal(prod('vidamais-novo')[MARCA], 'vidamais', 'produtos de outra loja ficam para essa loja');
assert.deepEqual(seed.store_products[0].items.map(i => i.ean),
  ['3401381381813', 'camelo-ja-existia-so-camelo', 'camelo-novo-fundido', 'camelo-novo-cnp', '5600000000017'], 'só sai a oferta do produto retirado');
assert.equal(seed.store_products[1].items.length, 2, 'as ofertas das outras lojas não mudam');

// segunda passagem: nada sai, os escondidos continuam à espera
assert.deepEqual(retirarProdutosNovos(seed, 'camelo'), { retirados: 0, ofertas: 0, ficaram: 0, escondidos: 2 });

// ── no site: o novo sozinho não aparece; com uma 2.ª loja com preço, aparece ──
const agora = new Date().toISOString();
const oferta = (ean, price = 10) => ({ ean, price, in_stock: true, verified_at: agora, url: `https://loja.pt/${ean}` });
const site = (lojas) => {
  const s = {
    products: [
      { ean: '5600000000017', name: 'Creme hidratante 50 ml', brand: 'Marca', category: 'face', [MARCA]: 'camelo' },
      { ean: '3401381381813', name: 'Gel de limpeza 200 ml', brand: 'Marca', category: 'face' },   // antigo, 1 loja: continua visível
    ],
    store_products: lojas,
  };
  const v = cv.applyVisibilityFilter(s, () => false);
  return { eans: s.products.map(p => p.ean), v };
};
let t = site([{ store_slug: 'camelo', items: [oferta('5600000000017'), oferta('3401381381813')] }]);
assert.deepEqual(t.eans, ['3401381381813'], 'o novo sozinho fica escondido; o antigo com 1 loja não muda');
assert.equal(t.v.novosAEspera, 1);
t = site([{ store_slug: 'camelo', items: [oferta('5600000000017')] }, { store_slug: 'atida', items: [oferta('5600000000017', 0)] }]);
assert.deepEqual(t.eans, [], 'uma 2.ª loja sem preço não conta');
t = site([{ store_slug: 'camelo', items: [oferta('5600000000017')] }, { store_slug: 'atida', items: [oferta('5600000000017', 11)] }]);
assert.deepEqual(t.eans, ['5600000000017'], 'com uma 2.ª loja com preço, aparece');
assert.equal(t.v.novosAEspera, 0);
assert.equal(novoAEspera({ ean: 'x' }), false);

// ── todos os integradores que criam produtos marcam-nos e arrumam-nos depois da fusão, antes de injetar ──
const S = __dirname;
const criam = fs.readdirSync(S).filter(f => /^integrate-.+-catalog\.js$/.test(f))
  .filter(f => /seed\.products\.push\(/.test(fs.readFileSync(path.join(S, f), 'utf8')));
assert.ok(criam.length >= 45, `só ${criam.length} integradores criam produtos: o padrão mudou?`);
for (const f of [...criam, path.join('lib', 'integrar-farmacia.js')]) {
  const txt = fs.readFileSync(path.join(S, f), 'utf8');
  assert.match(txt, /require\('\.\/(lib\/)?sem-produtos-novos'\)/, `${f}: usa a lib`);
  assert.match(txt, /marcarNovo\([^;]*temCodigo\(/, `${f}: marca o produto criado, com o código da entrada`);
  const iFusao = txt.search(/apply-cnp-merge\.js/);
  assert.match(txt, /retirarProdutosNovosNoFicheiro\(SEED_BUNDLE, /, `${f}: arruma os produtos novos`);
  // a Manuela Serra corre os passos por uma lista: lá conta o lugar do passo 'produtos-novos'
  const iPasso = txt.indexOf("'produtos-novos',");
  const iArrumar = iPasso > 0 ? iPasso : txt.search(/retirarProdutosNovosNoFicheiro\(SEED_BUNDLE, /);
  const iInject = txt.lastIndexOf('inject-seed-into-demo.js');
  if (iFusao > 0) assert.ok(iArrumar > iFusao, `${f}: arruma DEPOIS da fusão por CNP`);
  if (iInject > 0) assert.ok(iArrumar < iInject, `${f}: arruma ANTES de injetar`);
}

console.log(`produtos novos: com código ficam escondidos até 2.ª loja, sem código saem, o antigo nunca se toca; ${criam.length} integradores + a lib das farmácias — tudo passou`);
