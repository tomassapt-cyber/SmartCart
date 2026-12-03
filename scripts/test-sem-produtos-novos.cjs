'use strict';
// «Eu não quero produtos novos» (Tomás, 02/12/2026): uma loja só acrescenta ofertas a produtos
// que já existem. O provisório marcado serve à fusão por CNP; se não ligar a outra loja, sai. Sem rede.
// Uso: node scripts/test-sem-produtos-novos.cjs
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { marcarNovo, retirarProdutosNovos, MARCA } = require('./lib/sem-produtos-novos');

const seed = {
  products: [
    { ean: '3401381381813', name: 'Já existia, com outra loja' },
    { ean: 'camelo-ja-existia-so-camelo', name: 'Provisório antigo só da Camelo' },        // de antes: não se toca
    marcarNovo({ ean: 'camelo-novo-sozinho', name: 'Novo, só Camelo' }, 'camelo'),           // sai
    marcarNovo({ ean: 'camelo-novo-fundido', name: 'Novo, a fusão juntou-lhe a Atida' }, 'camelo'),   // fica
    marcarNovo({ ean: 'vidamais-novo', name: 'Novo da Vida+Mais' }, 'vidamais'),            // outra loja: não se toca aqui
  ],
  store_products: [
    { store_slug: 'camelo', items: [
      { ean: '3401381381813' }, { ean: 'camelo-ja-existia-so-camelo' }, { ean: 'camelo-novo-sozinho' }, { ean: 'camelo-novo-fundido' },
    ] },
    { store_slug: 'atida', items: [{ ean: '3401381381813' }, { ean: 'camelo-novo-fundido' }] },
    { store_slug: 'vidamais', items: [{ ean: 'vidamais-novo' }] },
  ],
};

const r = retirarProdutosNovos(seed, 'camelo');
assert.deepEqual(r, { retirados: 1, ofertas: 1, ficaram: 1 });
const eans = seed.products.map(p => p.ean);
assert.ok(!eans.includes('camelo-novo-sozinho'), 'produto novo só desta loja sai');
assert.ok(eans.includes('camelo-novo-fundido'), 'o que a fusão ligou a outra loja fica');
assert.equal(seed.products.find(p => p.ean === 'camelo-novo-fundido')[MARCA], undefined, '…e perde a marca');
assert.ok(eans.includes('camelo-ja-existia-so-camelo'), 'o que já existia nunca se toca');
assert.ok(eans.includes('3401381381813'));
assert.equal(seed.products.find(p => p.ean === 'vidamais-novo')[MARCA], 'vidamais', 'produtos de outra loja ficam para essa loja');
assert.deepEqual(seed.store_products[0].items.map(i => i.ean), ['3401381381813', 'camelo-ja-existia-so-camelo', 'camelo-novo-fundido'], 'a oferta do produto retirado sai também');
assert.deepEqual(seed.store_products[1].items.length, 2, 'as ofertas das outras lojas não mudam');

// segunda passagem: nada a fazer
assert.deepEqual(retirarProdutosNovos(seed, 'camelo'), { retirados: 0, ofertas: 0, ficaram: 0 });

// os dois integradores marcam o que criam e limpam depois da fusão por CNP, antes de injetar
for (const loja of ['camelo', 'vidamais']) {
  const txt = fs.readFileSync(path.join(__dirname, `integrate-${loja}-catalog.js`), 'utf8');
  assert.match(txt, /target = marcarNovo\(\{ ean: newEan/, `${loja}: o provisório é marcado`);
  const i = txt.indexOf("run('apply-cnp-merge'"), j = txt.indexOf('retirarProdutosNovosNoFicheiro(SEED_BUNDLE, STORE_SLUG)'), k = txt.indexOf("run('Re-injectar");
  assert.ok(i > 0 && j > i && k > j, `${loja}: limpa DEPOIS da fusão por CNP e ANTES de injetar`);
}

console.log('sem produtos novos: o provisório sozinho sai com a oferta, o fundido fica, o antigo nunca se toca — tudo passou');
