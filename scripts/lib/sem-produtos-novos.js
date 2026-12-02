/**
 * CosMath — uma loja só acrescenta ofertas a produtos que já existem
 * ============================================================
 * Decisão do Tomás (02/12/2026): «Eu não quero produtos novos.»
 *
 * Os integradores antigos (ex.: Camelo, Vida+Mais) criam um produto provisório
 * para o que não ligam — e é ASSIM que a fusão por CNP (apply-cnp-merge, com as
 * guardas de EAN real, marca e volume) depois liga a oferta ao produto certo de
 * outra loja. Por isso o integrador continua a criá-lo, MARCADO (`_novo_de`), e
 * no fim da pós-integração:
 *   · produto marcado que ficou só com esta loja → sai, com a oferta;
 *   · produto marcado que a fusão juntou a outra loja → fica, sem a marca.
 * Produtos que já existiam nunca são tocados.
 */
'use strict';
const fs = require('fs');

const MARCA = '_novo_de';

/** marca um produto acabado de criar por esta loja */
function marcarNovo(produto, loja) { produto[MARCA] = loja; return produto; }

/**
 * Tira do seed os produtos novos desta loja que ficaram sem outra loja.
 * @returns {{ retirados: number, ofertas: number, ficaram: number }}
 */
function retirarProdutosNovos(seed, loja) {
  const lojas = new Map();   // ean → Set(lojas que o vendem)
  for (const g of seed.store_products || []) for (const i of g.items || []) {
    if (!lojas.has(i.ean)) lojas.set(i.ean, new Set());
    lojas.get(i.ean).add(g.store_slug);
  }
  const sair = new Set();
  let ficaram = 0;
  for (const p of seed.products) {
    if (p[MARCA] !== loja) continue;
    const quem = lojas.get(p.ean) || new Set();
    if ([...quem].some(s => s !== loja)) { delete p[MARCA]; ficaram++; }
    else sair.add(p.ean);
  }
  if (sair.size) seed.products = seed.products.filter(p => !(p[MARCA] === loja && sair.has(p.ean)));
  let ofertas = 0;
  const g = (seed.store_products || []).find(x => x.store_slug === loja);
  if (g && sair.size) { const antes = g.items.length; g.items = g.items.filter(i => !sair.has(i.ean)); ofertas = antes - g.items.length; }
  return { retirados: sair.size, ofertas, ficaram };
}

/** o mesmo, sobre o ficheiro do seed (corre depois da pós-integração, antes de injetar) */
function retirarProdutosNovosNoFicheiro(seedPath, loja) {
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  const r = retirarProdutosNovos(seed, loja);
  if (r.retirados || r.ficaram) fs.writeFileSync(seedPath, JSON.stringify(seed), 'utf8');
  console.log(`\n🚫 sem produtos novos (${loja}): ${r.retirados} produtos novos só desta loja retirados (${r.ofertas} ofertas) · ${r.ficaram} ligados a outra loja ficam`);
  return r;
}

module.exports = { MARCA, marcarNovo, retirarProdutosNovos, retirarProdutosNovosNoFicheiro };
