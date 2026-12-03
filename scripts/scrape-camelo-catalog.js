#!/usr/bin/env node
/**
 * CosMath — farmaciacamelo.pt catalog scrape (DynamoCMS/Selenia; SEM sitemap)
 * ============================================================
 * Desde 26/11/2026 lê só a LISTAGEM /pt/inicio/all-products?p=N, ao ritmo do robots.txt
 * (Crawl-delay: 10 → ~306 páginas, ~51 min). A listagem traz referência (nome da imagem:
 * 7 díg = CNP, 13 díg com controlo = EAN), nome, preço, preço riscado e disponibilidade
 * de cada produto. Antes abriam-se as 2 758 fichas, 4 em paralelo a 300 ms, e o stock
 * vinha de procurar «indisponível» na ficha inteira: 0 de 2 548 em stock.
 * Toda a lógica em scripts/lib/dynamo-listagem.js (partilhada com a Vida+Mais).
 *
 * Uso: node scripts/scrape-camelo-catalog.js [--limit=N] [--orcamento-min=M]
 */
const path = require('path');
const { executar } = require('./lib/dynamo-listagem');

const LOJA = { loja: 'camelo', base: 'https://www.farmaciacamelo.pt', ficheiro: path.join(__dirname, '..', 'data', 'catalog', 'camelo-full.json') };
module.exports = { LOJA };

if (require.main === module) {
  process.on('unhandledRejection', (e) => console.warn('⚠ unhandledRejection (ignorado):', e && e.code || e));
  executar(LOJA).catch(e => { console.error('FATAL', e); process.exit(1); });
}
