/**
 * CosMath — produtos novos: só aparecem no site quando há com quem comparar
 * ============================================================
 * Decisão do Tomás (02/12/2026): «Eu não quero produtos novos.» Afinada a
 * 03/12, depois da auditoria aos produtos com uma só loja (95% tinham sido
 * criados pela própria loja que os vende):
 *
 *   · produto novo COM código (EAN real, ou CNP que o apply-cnp-merge liga
 *     entre farmácias) → fica no catálogo, mas ESCONDIDO no site até haver uma
 *     2.ª loja com preço (catalog-visibility.js). Assim os lançamentos novos
 *     não se perdem: quando outra loja o tiver, aparece sozinho.
 *   · produto novo SEM código (só nome: SweetCare, Wells, parte da Druni) →
 *     sai, com a oferta, se a fusão não o ligou a outra loja. Medido a 03/12:
 *     só 3–8% destes chegam a ganhar uma 2.ª loja, contra 20–64% dos de CNP.
 *
 * Como: o integrador continua a criar o produto (é assim que a fusão por CNP
 * e a impressão digital o ligam ao de outra loja), MARCADO (`_novo_de`). No fim
 * da pós-integração, retirarProdutosNovos:
 *   · marcado e já vendido por outra loja → perde a marca: produto normal;
 *   · marcado, sozinho, sem código → sai, com a oferta;
 *   · marcado, sozinho, com código → fica marcado (escondido no site).
 * Produtos que já existiam a 03/12 nunca são tocados.
 */
'use strict';
const fs = require('fs');

const MARCA = '_novo_de';
const SEM_CODIGO = '_sem_codigo';

const isRealEan = s => /^\d{12,14}$/.test(String(s || '').trim());
const isCnp = s => /^\d{7}$/.test(String(s || '').trim());

/** a entrada da loja traz um código que outra loja pode partilhar (o mesmo critério do apply-cnp-merge) */
function temCodigo(ep) { return !!ep && (isRealEan(ep.ean) || isCnp(ep.cnp) || isCnp(ep.sku)); }

/**
 * marca um produto acabado de criar por esta loja.
 * comCodigo=false (por omissão, como no #178): sai se ficar sozinho.
 */
function marcarNovo(produto, loja, comCodigo = false) {
  produto[MARCA] = loja;
  if (comCodigo) delete produto[SEM_CODIGO]; else produto[SEM_CODIGO] = true;
  return produto;
}

/** produto novo à espera de uma 2.ª loja: o site não o mostra enquanto não houver com quem comparar */
function novoAEspera(produto) { return !!(produto && produto[MARCA]); }

/**
 * Arruma os produtos novos desta loja depois da fusão.
 * @returns {{ retirados: number, ofertas: number, ficaram: number, escondidos: number }}
 */
function retirarProdutosNovos(seed, loja) {
  const lojas = new Map();   // ean → Set(lojas que o vendem)
  for (const g of seed.store_products || []) for (const i of g.items || []) {
    if (!lojas.has(i.ean)) lojas.set(i.ean, new Set());
    lojas.get(i.ean).add(g.store_slug);
  }
  const sair = new Set();
  let ficaram = 0, escondidos = 0;
  for (const p of seed.products) {
    if (p[MARCA] !== loja) continue;
    const quem = lojas.get(p.ean) || new Set();
    if ([...quem].some(s => s !== loja)) { delete p[MARCA]; delete p[SEM_CODIGO]; ficaram++; }
    else if (p[SEM_CODIGO]) sair.add(p.ean);
    else escondidos++;
  }
  if (sair.size) seed.products = seed.products.filter(p => !(p[MARCA] === loja && sair.has(p.ean)));
  let ofertas = 0;
  const g = (seed.store_products || []).find(x => x.store_slug === loja);
  if (g && sair.size) { const antes = g.items.length; g.items = g.items.filter(i => !sair.has(i.ean)); ofertas = antes - g.items.length; }
  return { retirados: sair.size, ofertas, ficaram, escondidos };
}

/** o mesmo, sobre o ficheiro do seed (corre depois da pós-integração, antes de injetar) */
function retirarProdutosNovosNoFicheiro(seedPath, loja) {
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  const r = retirarProdutosNovos(seed, loja);
  if (r.retirados || r.ficaram) fs.writeFileSync(seedPath, JSON.stringify(seed), 'utf8');
  console.log(`\n🆕 produtos novos (${loja}): ${r.ficaram} ligados a outra loja (passam a normais) · ${r.escondidos} com código à espera de 2.ª loja (escondidos no site) · ${r.retirados} sem código e sozinhos retirados (${r.ofertas} ofertas)`);
  return r;
}

module.exports = { MARCA, SEM_CODIGO, temCodigo, marcarNovo, novoAEspera, retirarProdutosNovos, retirarProdutosNovosNoFicheiro };
