#!/usr/bin/env node
/**
 * CosMath — farmaciavidamais.pt catalog scrape (DynamoCMS/Selenia; SEM sitemap)
 * ============================================================
 * Desde 26/11/2026 lê só a LISTAGEM /pt/inicio/all-products?p=N, ao ritmo do robots.txt
 * (Crawl-delay: 10 → ~286 páginas, ~48 min). A listagem traz referência (nome da imagem:
 * 7 díg = CNP, 13 díg com controlo = EAN), nome, preço, preço riscado e disponibilidade
 * de cada produto. Antes abriam-se as fichas, 4 em paralelo a 300 ms, e o stock vinha de
 * procurar «indisponível» na ficha inteira: 2 612 de 2 612 em stock, nunca um esgotado.
 * Toda a lógica em scripts/lib/dynamo-listagem.js (partilhada com a Camelo).
 *
 * Uso: node scripts/scrape-vidamais-catalog.js [--limit=N] [--orcamento-min=M]
 */
const path = require('path');
const { executar } = require('./lib/dynamo-listagem');

const LOJA = { loja: 'vidamais', base: 'https://www.farmaciavidamais.pt', ficheiro: path.join(__dirname, '..', 'data', 'catalog', 'vidamais-full.json') };
module.exports = { LOJA };

if (require.main === module) {
  process.on('unhandledRejection', (e) => console.warn('⚠ unhandledRejection (ignorado):', e && e.code || e));
  executar(LOJA).catch(e => { console.error('FATAL', e); process.exit(1); });
}
