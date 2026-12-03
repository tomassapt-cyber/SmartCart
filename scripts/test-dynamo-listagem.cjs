'use strict';
// DynamoCMS (Camelo, Vida+Mais) lidas pela listagem — 26/11/2026. Sem rede.
// Uso: node scripts/test-dynamo-listagem.cjs
const assert = require('node:assert/strict');
const { cartoesDaListagem, produtoDoCartao, recolherListagem, urlDaPagina, descodificar, gtinOk } = require('./lib/dynamo-listagem');

const B = 'https://www.farmaciacamelo.pt';
// cartões com a forma real das duas lojas (Camelo: preço simples; Vida+Mais: <strike> antes do preço)
const cartao = ({ slug, ref, ext = 'png', nome, preco = '<span class="pricenormal productcard-price-current">19,90 &euro;</span>', rotulo = '<label style="color: #28a745;">Dispon&iacute;vel</label>' }) =>
  `<div class="col-12 col-md-3"> <div class="productcard"> <a class="productcard-media" href="pt/inicio/prod/${slug}" aria-label="${nome}">` +
  (ref ? `<div class="img-holder" style="background-image: url('files/products/prod-${ref}.${ext}?w=250&h=250&q=65');"></div>` : `<div class="img-holder" style="background-image: url('modules/dynamo/website/themes/Default/img/default-250.jpg');"></div>`) +
  `</a><h5><a href="pt/inicio/cat/x"> X </a></h5><a class="productcard-title" href="pt/inicio/prod/${slug}"> <h3>${nome}</h3> </a>` +
  (preco === null ? '' : `<div class="productcard-price">${preco}</div> `) +
  (rotulo === null ? '' : `<div class="productcard-availability"><h5 class="card-product-availability"> ${rotulo} </h5></div> `) +
  `<div class="productcard-campaign"></div> <div class="actions"><a class="btnAddToCart" href="#">Adicionar</a></div></div></div>`;
const pagina = (cartoes, total = 3664) => `<html><div class="lista-total mr-3 mb-2"><strong>${total} produtos</strong></div>${cartoes.join('')}</html>`;

// ── cartões ──
let [c] = cartoesDaListagem(pagina([cartao({ slug: 'trikare-k-champo-200ml', ref: '6639708', ext: 'jpg', nome: 'Trikare K Champ&ocirc; Antisseborreico - 200ml' })]), B);
assert.equal(c.url, `${B}/pt/inicio/prod/trikare-k-champo-200ml`, 'o mesmo endereço que as fichas tinham');
assert.equal(c.cnp, '6639708'); assert.equal(c.ean, null);
assert.equal(c.name, 'Trikare K Champô Antisseborreico - 200ml', 'entidades descodificadas (a ficha deixava «&ocirc;»)');
assert.equal(c.price, 19.9); assert.equal(c.previous_price, null);
assert.equal(c.in_stock, true);
assert.equal(c.image_url, `${B}/files/products/prod-6639708.jpg`, 'a extensão verdadeira, sem os parâmetros de tamanho');

// esgotado: o rótulo do PRODUTO, não a palavra algures na página
[c] = cartoesDaListagem(pagina([cartao({ slug: 'zzzquil-spray-30ml', ref: '7408633', nome: 'ZzzQuil Spray - 30ml', rotulo: '<label style="color: red;">Indispon&iacute;vel</label>' })]), B);
assert.equal(c.in_stock, false);
const doisCartoes = cartoesDaListagem(pagina([
  cartao({ slug: 'a-creme-50ml', ref: '1111111', nome: 'A Creme 50ml' }),
  cartao({ slug: 'b-creme-50ml', ref: '2222222', nome: 'B Creme 50ml', rotulo: '<label style="color: red;">Esgotado</label>' }),
]), B);
assert.deepEqual(doisCartoes.map(x => x.in_stock), [true, false], 'um esgotado não contagia o vizinho');

// Vida+Mais em promoção: preço riscado primeiro, preço a pagar depois
[c] = cartoesDaListagem(pagina([cartao({ slug: 'nuxe-sun-spray-spf30-150ml', ref: '7251850', nome: 'Nuxe Sun Spray SPF30 150ml',
  preco: '<div class="productcard-cont-price"> <span class="princepromo"><strike>29,90 &euro;</strike></span> <span class="princepromo">17,94 &euro;</span> </div>' })]), 'https://www.farmaciavidamais.pt');
assert.equal(c.price, 17.94, 'o preço a pagar, não o riscado');
assert.equal(c.previous_price, 29.9);
[c] = cartoesDaListagem(pagina([cartao({ slug: 'x-1l', ref: '7251851', nome: 'X 1L', preco: '<span class="pricenormal">1.234,50 &euro;</span>' })]), B);
assert.equal(c.price, 1234.5, 'milhares com ponto');

// referência: EAN-13 só com dígito de controlo certo; sem imagem não há referência
[c] = cartoesDaListagem(pagina([cartao({ slug: 'chicco-biberao', ref: '8058664138388', nome: 'Chicco Biberão 150ml' })]), B);
assert.equal(c.ean, '8058664138388'); assert.equal(c.cnp, null);
assert.ok(gtinOk('8058664138388') && !gtinOk('8058664138389'));
[c] = cartoesDaListagem(pagina([cartao({ slug: 'y', ref: '8058664138389', nome: 'Y Creme' })]), B);
assert.equal(c.ean, null); assert.equal(c.cnp, null);
assert.equal(produtoDoCartao(c, 't'), null, 'sem CNP nem EAN não entra');
[c] = cartoesDaListagem(pagina([cartao({ slug: 'z', ref: null, nome: 'Z Creme' })]), B);
assert.equal(c.ref, null);

// sem preço (produto «sob consulta») não entra; sem rótulo conta como disponível
[c] = cartoesDaListagem(pagina([cartao({ slug: 'zp-dermil', ref: '9558114', nome: 'ZP Dermil Champô - 120gr', preco: null, rotulo: null })]), B);
assert.equal(c.price, null); assert.equal(c.in_stock, true);
assert.equal(produtoDoCartao(c, 't'), null);

// produto no formato do catálogo
[c] = cartoesDaListagem(pagina([cartao({ slug: 'avene-cicalfate-40ml', ref: '6914418', nome: 'Avène Cicalfate+ Creme 40ml' })]), B);
const p = produtoDoCartao(c, '2026-11-26T12:00:00.000Z');
assert.deepEqual(p, { url: `${B}/pt/inicio/prod/avene-cicalfate-40ml`, status: 'ok', scraped_at: '2026-11-26T12:00:00.000Z', name: 'Avène Cicalfate+ Creme 40ml', brand: null, ean: null, cnp: '6914418', sku: '6914418', image_url: `${B}/files/products/prod-6914418.png`, price: 19.9, previous_price: null, in_stock: true, volume_ml: 40, category: null, variants: [] });

assert.equal(descodificar('Ol&eacute;o &Aacute;rnica &#233; &#xE9; &amp; 10&nbsp;ml'), 'Oléo Árnica é é & 10 ml');

// ── recolha: ritmo, fim da paginação, volta ao início, 429, orçamento ──
const loja = (n) => Array.from({ length: n }, (_, i) => cartao({ slug: `creme-${i}-50ml`, ref: String(1000000 + i), nome: `Creme ${i} 50ml` }));
const relogio = () => { const r = { t: 0, sonos: [] }; r.agora = () => r.t; r.dormir = async (ms) => { r.sonos.push(ms); r.t += ms; }; return r; };
const ritmo10 = async () => ({ concorrencia: 1, atrasoMs: 10000, crawlDelay: 10 });
const mudo = () => {};
const pag = (url) => Number(new URL(url).searchParams.get('p'));

(async () => {
  // 30 produtos: páginas de 12, 12 e 6 → pára na 3.ª (menos de 12)
  let todos = loja(30), r = relogio(), pedidos = [];
  let res = await recolherListagem({ base: B, ritmo: ritmo10, agora: r.agora, dormir: r.dormir, log: mudo,
    pedir: async (url) => { pedidos.push(url); r.t += 800; const p = pag(url); return { status: 200, corpo: pagina(todos.slice((p - 1) * 12, p * 12), 30) }; } });
  assert.equal(res.paginas, 3); assert.equal(res.produtos.length, 30); assert.equal(res.parcial, false); assert.equal(res.anunciados, 30);
  assert.deepEqual(pedidos.map(u => String(pag(u))), ['1', '2', '3']);
  assert.ok(pedidos.every(u => /[?&]orderby=title&order=asc$/.test(u)), 'ordem estável, por nome (a «relevância» muda durante a volta)');
  assert.equal(urlDaPagina(B, 7), `${B}/pt/inicio/all-products?p=7&orderby=title&order=asc`);
  assert.ok(r.sonos.every(ms => ms <= 10000) && r.sonos.reduce((a, b) => a + b, 0) >= 2 * 10000 - 2 * 800, '10 s de início a início');
  assert.equal(res.pausaMs, 10000);

  // 24 produtos certos: a p=3 devolve a p=1 (a loja volta ao início) → pára sem duplicar
  todos = loja(24); r = relogio(); pedidos = [];
  res = await recolherListagem({ base: B, ritmo: ritmo10, agora: r.agora, dormir: r.dormir, log: mudo,
    pedir: async (url) => { pedidos.push(url); const p = pag(url); const i = p > 2 ? 0 : p - 1; return { status: 200, corpo: pagina(todos.slice(i * 12, i * 12 + 12), 24) }; } });
  assert.equal(pedidos.length, 3); assert.equal(res.produtos.length, 24);
  assert.equal(new Set(res.produtos.map(x => x.url)).size, 24);

  // 429 com Retry-After: espera o pedido e repete a MESMA página
  todos = loja(6); r = relogio(); pedidos = [];
  let vez = 0;
  res = await recolherListagem({ base: B, ritmo: ritmo10, agora: r.agora, dormir: r.dormir, log: mudo,
    pedir: async (url) => { pedidos.push(url); return vez++ === 0 ? { status: 429, corpo: '', retryAfter: 45 } : { status: 200, corpo: pagina(todos, 6) }; } });
  assert.ok(r.sonos.includes(45000)); assert.equal(res.produtos.length, 6); assert.deepEqual(pedidos.map(u => String(pag(u))), ['1', '1']);

  // loja que não responde: 3 páginas seguidas perdidas → pára, volta incompleta
  r = relogio();
  res = await recolherListagem({ base: B, ritmo: ritmo10, agora: r.agora, dormir: r.dormir, log: mudo, pedir: async () => { throw new Error('fetch failed'); } });
  assert.equal(res.parcial, true); assert.equal(res.perdidas, 3); assert.equal(res.produtos.length, 0);

  // orçamento: 5 min a 10 s por página → pára por volta da 30.ª, marcada como incompleta
  todos = loja(12 * 100); r = relogio();
  res = await recolherListagem({ base: B, ritmo: ritmo10, orcamentoMs: 5 * 60000, agora: r.agora, dormir: r.dormir, log: mudo,
    pedir: async (url) => { const p = pag(url); return { status: 200, corpo: pagina(todos.slice((p - 1) * 12, p * 12), 1200) }; } });
  assert.equal(res.parcial, true); assert.ok(res.paginas >= 29 && res.paginas <= 32, `páginas ${res.paginas}`);

  // produtos SEM FOTOGRAFIA (imagem genérica): referência pela memória, senão pela ficha (com teto)
  const semFoto = [
    cartao({ slug: 'nuxe-super-serum-50ml', ref: null, nome: 'Nuxe Super Serum 50ml' }),          // a memória conhece
    cartao({ slug: 'bioderma-novo-40ml', ref: null, nome: 'Bioderma Novo 40ml' }),                 // só a ficha
    cartao({ slug: 'avene-novo-40ml', ref: null, nome: 'Avène Novo 40ml' }),                       // ficha sem referência
    cartao({ slug: 'uriage-novo-40ml', ref: null, nome: 'Uriage Novo 40ml', preco: null }),        // sem preço: nem se abre
    cartao({ slug: 'a-com-foto-50ml', ref: '1234567', nome: 'A Com Foto 50ml' }),
  ];
  r = relogio(); pedidos = [];
  res = await recolherListagem({ base: B, ritmo: ritmo10, agora: r.agora, dormir: r.dormir, log: mudo,
    refConhecida: (u) => (u.endsWith('/nuxe-super-serum-50ml') ? { cnp: '7641274', ean: null } : null),
    pedir: async (url) => {
      pedidos.push(url);
      if (url.includes('all-products')) return { status: 200, corpo: pagina(semFoto, 5) };
      if (url.endsWith('/bioderma-novo-40ml')) return { status: 200, corpo: '<div class="product-reference">Ref: 7000001</div><span data-ref="7000001"></span>' };
      return { status: 200, corpo: '<html>sem referência</html>' };
    } });
  const porUrl = new Map(res.produtos.map(x => [x.url.split('/').pop(), x]));
  assert.equal(porUrl.get('nuxe-super-serum-50ml').cnp, '7641274', 'pela memória (catálogo anterior)');
  assert.equal(porUrl.get('nuxe-super-serum-50ml').image_url, null, 'a imagem genérica não entra');
  assert.equal(porUrl.get('bioderma-novo-40ml').cnp, '7000001', 'pela ficha');
  assert.ok(!porUrl.has('avene-novo-40ml') && !porUrl.has('uriage-novo-40ml'));
  assert.ok(porUrl.has('a-com-foto-50ml'));
  assert.deepEqual(pedidos.filter(u => !u.includes('all-products')).map(u => u.split('/').pop()), ['bioderma-novo-40ml', 'avene-novo-40ml'], 'só se abrem as fichas que podem servir');
  assert.equal(res.daMemoria, 1); assert.equal(res.deFicha, 1); assert.equal(res.descartados.sem_ref, 2);
  // teto de fichas por volta
  r = relogio(); pedidos = [];
  res = await recolherListagem({ base: B, ritmo: ritmo10, agora: r.agora, dormir: r.dormir, log: mudo, maxFichas: 0,
    pedir: async (url) => { pedidos.push(url); return { status: 200, corpo: pagina(semFoto, 5) }; } });
  assert.equal(pedidos.length, 1, 'com teto 0 não se abre ficha nenhuma');

  console.log('dynamo-listagem: CNP/EAN da imagem, stock por produto, preço riscado, 10 s entre páginas, fim e volta ao início, 429, orçamento, sem fotografia (memória/ficha) — tudo passou');
})().catch(e => { console.error(e); process.exit(1); });
