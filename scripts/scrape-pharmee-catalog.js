#!/usr/bin/env node
/**
 * CosMath — pharmeestore.com catalog scrape (Redicom Prolepse, Vila do Conde)
 * ============================================================
 * Pharmee: JSON-LD Product na ficha com gtin13=EAN-13 real + sku/productID=CNP.
 * Sitemap flat /sitemaps/sitemap_products_pt.xml (~3k URLs .._pNNN.html).
 *
 * Ritmo (02/12/2026): 5 s entre pedidos, rotação com orçamento (lib/rotacao-leitura.js) e,
 * se a loja cortar, espera até voltar (lib/leitura-alargada.js esperarDesbloqueio).
 *
 * Uso: node scripts/scrape-pharmee-catalog.js [--limit=N] [--orcamento-min=M]
 */
const fs = require('fs');
const { imagemDoJsonLd, imagemValida } = require('./lib/imagem-valida');
const path = require('path');
const { isNonCosmetic } = require('./lib/product-fingerprint');
const { fetchTextResilient } = require('./lib/resilient-fetch');

const ROOT = path.resolve(__dirname, '..');
const CATALOG_DIR = path.join(ROOT, 'data', 'catalog');
const OUT_FILE = path.join(CATALOG_DIR, 'pharmee-full.json');
const BASE = 'https://www.pharmeestore.com';

const { prepararRotacao, orcamentoDosArgs } = require('./lib/rotacao-leitura');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const LIMIT = args.limit ? parseInt(args.limit, 10) : Infinity;
const RESUME = !!args.resume;
const CONCURRENCY = args.concurrency ? Math.max(1, Math.min(6, parseInt(args.concurrency, 10))) : 4;
// 5 s de início a início (02/12/2026). Mesmo a 1 s (o Crawl-delay) a loja corta: desde 29/11
// as corridas vão a 0,1 fichas/s com ~22% de erros e o GitHub cancela-as às 2h30 — a
// última publicação foi a 25/11. É o padrão da Sofarma (#175): a 5 s não cortou.
const DELAY_MS = args.delay ? parseInt(args.delay, 10) : 5000;
const ORCAMENTO_MIN = orcamentoDosArgs(args);
const CHECKPOINT_EVERY = 100;
const { UA_COSMATH: UA } = require('./lib/identidade');   // robô do CosMath, não um browser
const { ritmoDaLoja, esperarDesbloqueio } = require('./lib/leitura-alargada');

function locs(xml) { return (xml.match(/<loc>([^<]+)<\/loc>/g) || []).map(m => m.replace(/<\/?loc>/g, '').trim().replace(/&amp;/g, '&')); }
function slugLooksCosmetic(u) { const slug = ((u.split('/').pop() || '').replace(/_p\d+\.html$/, '') || '').replace(/-/g, ' '); return slug && !isNonCosmetic(slug); }
function volumeFromName(name) {
  const m = (name || '').match(/(\d+(?:[.,]\d+)?)\s*(ml|gr|g|kg|l)\b/i);
  if (!m) return null; const v = parseFloat(m[1].replace(',', '.')); const u = m[2].toLowerCase();
  return (u === 'l' && v < 10) ? v * 1000 : (u === 'kg' ? v * 1000 : v);
}
function decodeUnicode(s) { return (s || '').replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))); }
const CONTROL_CHARS_RE = new RegExp('[\\x00-\\x1F]+', 'g');
function stripJsonControlChars(s) { return s.replace(CONTROL_CHARS_RE, ' '); }

function extractProductData(html) {
  const blocks = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) {
    let j;
    try { j = JSON.parse(b[1]); }
    catch { try { j = JSON.parse(stripJsonControlChars(b[1])); } catch { continue; } }
    const nodes = j['@graph'] ? j['@graph'] : (Array.isArray(j) ? j : [j]);
    for (const n of nodes) {
      const t = n && n['@type'];
      if (t !== 'Product' && !(Array.isArray(t) && t.includes('Product'))) continue;
      const name = decodeUnicode((n.name || '').toString()).replace(/\s+/g, ' ').trim();
      if (!name || isNonCosmetic(name)) return null;
      const offer = Array.isArray(n.offers) ? n.offers[0] : n.offers;
      const gtin = [n.gtin13, n.gtin, n.gtin14, offer && offer.gtin13].map(x => (x != null ? String(x).trim() : '')).find(x => /^\d{12,14}$/.test(x) && !/0{6,}/.test(x)) || null;
      const skuRaw = [n.sku, n.mpn, offer && offer.sku].map(x => (x != null ? String(x).trim() : '')).find(x => /^\d{7}$/.test(x)) || null;
      if (!gtin && !skuRaw) return null;
      let price = offer ? (offer.price || offer.lowPrice) : null;
      if (!price && offer && offer.priceSpecification) { const ps = Array.isArray(offer.priceSpecification) ? offer.priceSpecification[0] : offer.priceSpecification; if (ps) price = ps.price; }
      price = price != null ? parseFloat(price) : null;
      if (price == null || !isFinite(price) || price <= 0) return null;
      const in_stock = offer ? /InStock/i.test(offer.availability || '') : true;
      const brand = n.brand ? (typeof n.brand === 'string' ? n.brand : (n.brand.name || null)) : null;
      const image_url = imagemDoJsonLd(n.image);
      return { name, brand, ean: gtin, cnp: skuRaw, image_url: image_url ? String(image_url).replace(/\\\//g, '/') : null, price, previous_price: null, in_stock, volume_ml: volumeFromName(name), category: null, variants: [] };
    }
  }
  return null;
}

async function fetchText(url, attempt = 1) {
  try { const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-PT,pt;q=0.9' }, redirect: 'follow' }); return await r.text(); }
  catch (e) { if (attempt < 3) { await new Promise(s => setTimeout(s, 2000 * attempt)); return fetchText(url, attempt + 1); } throw e; }
}
async function fetchPage(url, attempt = 1) {
  let r;
  // sem ligação: não se repete aqui — quem chama espera que a loja volte (esperarDesbloqueio)
  try { r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-PT,pt;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(30000) }); }
  catch (e) { return { status: 'fetch_error', error: e.message }; }
  const drop = () => { try { return r.body ? r.body.cancel().catch(() => {}) : undefined; } catch { return undefined; } };
  if (r.status === 404 || r.status === 410) { await drop(); return { status: 'not_found' }; }
  if (r.status === 429 || r.status >= 500) { await drop(); if (attempt < 3) { await new Promise(s => setTimeout(s, 3000 * attempt)); return fetchPage(url, attempt + 1); } return { status: 'http_error', http: r.status }; }
  try { return { status: 'ok', html: await r.text() }; }
  catch (e) { if (attempt < 3) { await new Promise(s => setTimeout(s, 1500 * attempt)); return fetchPage(url, attempt + 1); } return { status: 'fetch_error', error: e.message }; }
}

function loadCheckpoint() { if (!RESUME || !fs.existsSync(OUT_FILE)) return null; try { const d = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')); if (!Array.isArray(d.products)) return null; return { products: d.products, done: new Set(d.products.map(p => p.url)) }; } catch { return null; } }
function saveCheckpoint(products, inProgress = true) { if (LIMIT !== Infinity) return; fs.writeFileSync(OUT_FILE, JSON.stringify({ scraped_at: new Date().toISOString(), source: 'pharmeestore.com (Redicom; JSON-LD gtin13+sku=CNP)', in_progress: inProgress, products }), 'utf8'); }

async function main() {
  if (!fs.existsSync(CATALOG_DIR)) fs.mkdirSync(CATALOG_DIR, { recursive: true });
  // INDICE, nao um sitemap fixo. A loja passou a publicar os produtos por
  // IDIOMA (sitemap_products_pt_1.xml, _es_1, _fr_1, _en_1) e o caminho antigo
  // /sitemaps/sitemap_products_pt.xml deixou de existir. O fetchText antigo
  // devolvia o corpo sem olhar ao status, por isso a pagina de erro vinha
  // parseada como XML, dava 0 <loc>, e o log dizia apenas "0 produtos" -- sem
  // maneira de distinguir um bloqueio de uma loja vazia.
  console.log('📋 A descarregar o indice de sitemaps da pharmee…');
  const idxXml = await fetchTextResilient(BASE + '/sitemap.xml', { expect: 'xml', minLocs: 1, headers: { 'User-Agent': UA } });
  const filhos = locs(idxXml).filter(u => /sitemap_products_pt(_\d+)?\.xml$/i.test(u));
  if (!filhos.length) throw new Error(`o indice ${BASE}/sitemap.xml nao lista nenhum sitemap_products_pt -- a loja mudou de estrutura`);
  console.log(`  ${filhos.length} sitemap(s) de produtos pt: ${filhos.map(u => u.split('/').pop()).join(', ')}`);
  const locsTodos = [];
  for (const sm of filhos) {
    const xml = await fetchTextResilient(sm, { expect: 'xml', minLocs: 1, headers: { 'User-Agent': UA } });
    locsTodos.push(...locs(xml));
    await new Promise(s => setTimeout(s, 400));
  }
  let urls = [...new Set(locsTodos.filter(u => /_p\d+\.html$/.test(u)))];
  const t0 = urls.length;
  urls = urls.filter(slugLooksCosmetic);
  console.log(`  ${t0} fichas → ${urls.length} após filtro de slug não-cosmético`);
  // a 5 s as ~2 700 fichas são ~3,7 h: lê-se primeiro o que está há mais tempo sem leitura,
  // até ao orçamento; o resto fica com a data antiga (o integrador só acrescenta/atualiza)
  const rot = prepararRotacao({ loja: 'pharmee', itens: urls, orcamentoMin: ORCAMENTO_MIN });
  console.log('  ' + rot.resumo);
  urls = rot.fila;
  const gravarMemoria = () => { if (LIMIT === Infinity) rot.gravar(); };   // o ensaio com --limit não conta como lido
  if (LIMIT !== Infinity) urls = urls.slice(0, LIMIT);
  const cp = loadCheckpoint();
  const products = cp ? cp.products : [];
  const done = cp ? cp.done : new Set();
  if (cp) console.log(`  Resume: ${done.size} já scraped`);
  const queue = urls.filter(u => !done.has(u));
  // Crawl-delay (26/11/2026): o robots.txt pede 1 s e íamos 5 em paralelo a 250 ms
  // (~6 fichas/s). Desde 24/11 a loja trava ao fim de ~500 fichas, a corrida
  // arrasta-se a 0,3/s e o GitHub corta-a às 2h30. Um pedido de cada vez, à espera pedida.
  const ritmo = await ritmoDaLoja(BASE, { concorrencia: CONCURRENCY, atrasoMs: DELAY_MS });
  console.log(`\n🚀 A scrapar ${queue.length} fichas (${ritmo.concorrencia} em paralelo, ${ritmo.atrasoMs} ms entre pedidos${ritmo.crawlDelay ? `, Crawl-delay ${ritmo.crawlDelay} s do robots.txt` : ''})…\n`);
  const start = Date.now(); let i = 0;
  const stats = { ok: 0, skipped: 0, not_found: 0, error: 0 };
  const motivos = new Map();   // porque falhou: sem isto o log só dizia «err:697»
  // corte da loja: sem ligação, ou 429/503 depois das tentativas curtas
  const bloqueio = r => r.status === 'fetch_error' || (r.status === 'http_error' && (r.http === 429 || r.http === 503));
  let adiadas = 0, bloqueios = 0, esperaMs = 0;
  async function worker() {
    while (i < queue.length) {
      if (rot.fimDoTempo()) { adiadas = queue.length - i; i = queue.length; break; }
      const url = queue[i++];
      let r = await fetchPage(url);
      if (bloqueio(r)) {
        // esperar que a loja volte, tentando a MESMA ficha de minuto a minuto, em vez de queimar fichas
        bloqueios++;
        console.log(`  🚧 a loja cortou (${r.http ? 'HTTP ' + r.http : r.error}) — tento a mesma ficha de minuto a minuto`);
        const d = await esperarDesbloqueio(async () => { const x = await fetchPage(url); return bloqueio(x) ? { status: 'fetch_error' } : x; }, { fimDoTempo: rot.fimDoTempo });
        esperaMs += d.esperouMs;
        if (!d.r) { console.log(`  ✗ continua sem responder ao fim de ${Math.round(d.esperouMs / 60000)} min — paro; o resto fica para a próxima`); adiadas = queue.length - i + 1; i = queue.length; break; }
        ritmo.atrasoMs = Math.min(10000, Math.round(ritmo.atrasoMs * 1.5));
        console.log(`  ✓ voltou ao fim de ${Math.round(d.esperouMs / 60000)} min — passo a ${ritmo.atrasoMs} ms entre pedidos`);
        r = d.r;
      }
      const scraped_at = new Date().toISOString();
      // a imagem vem relativa ("/api/api.php/getImage/…") → absoluta pelo URL da ficha
      if (r.status === 'ok') { const d = extractProductData(r.html); if (d) { d.image_url = imagemValida(d.image_url, url); products.push(JSON.parse(JSON.stringify({ url, status: 'ok', scraped_at, ...d }))); stats.ok++; } else stats.skipped++; rot.lida(url); }
      else if (r.status === 'not_found') { stats.not_found++; rot.lida(url); }
      else { stats.error++; const m = r.http ? `HTTP ${r.http}` : `rede: ${String(r.error || '').slice(0, 50)}`; motivos.set(m, (motivos.get(m) || 0) + 1); }
      const total = stats.ok + stats.skipped + stats.not_found + stats.error;
      if (total % CHECKPOINT_EVERY === 0) { saveCheckpoint(products); gravarMemoria(); const rate = total / ((Date.now() - start) / 1000); console.log(`  [${total}/${queue.length}] ok:${stats.ok} skip:${stats.skipped} 404:${stats.not_found} err:${stats.error} · ${rate.toFixed(2)}/s · ETA ${Math.round((queue.length - total) / rate / 60)}m`); }
      await new Promise(s => setTimeout(s, ritmo.crawlDelay ? ritmo.atrasoMs : ritmo.atrasoMs + Math.random() * ritmo.atrasoMs * 0.3));
    }
  }
  await Promise.all(Array.from({ length: ritmo.concorrencia }, worker));
  gravarMemoria();
  if (motivos.size) console.log(`  erros por motivo: ${[...motivos].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${n}× ${m}`).join(' · ')}`);
  if (bloqueios) console.log(`  cortes da loja: ${bloqueios} (${Math.round(esperaMs / 60000)} min à espera)`);
  if (adiadas) console.log(`  ⏱ orçamento esgotado: ${adiadas} fichas ficam para a próxima corrida (as lidas há menos tempo)`);
  if (products.length === 0) { console.error('✗ 0 produtos — NÃO sobrescrevo o catálogo existente.'); process.exit(1); }
  saveCheckpoint(products, false);
  if (LIMIT !== Infinity) console.log(`[--limit=${LIMIT}] smoke-test: catálogo de produção NÃO escrito.`);
  console.log(`\n══════ pharmee scrape ══════`);
  console.log(`  Produtos: ${products.length} · com EAN: ${products.filter(p => p.ean).length} · com CNP: ${products.filter(p => p.cnp).length} · in_stock: ${products.filter(p => p.in_stock).length}`);
  console.log(`  skipped/404/erro: ${stats.skipped}/${stats.not_found}/${stats.error}`);
  if (LIMIT === Infinity) console.log(`\n✓ ${OUT_FILE} (${Math.round(fs.statSync(OUT_FILE).size / 1024)} KB)`);
}

module.exports = { extractProductData };
if (require.main === module) {
  process.on('unhandledRejection', (e) => console.warn('⚠ unhandledRejection (ignorado):', e && e.code || e));
  main().catch(e => { console.error('FATAL', e); process.exit(1); });
}
