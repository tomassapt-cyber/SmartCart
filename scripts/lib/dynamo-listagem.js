/**
 * CosMath — lojas DynamoCMS/Selenia (Farmácia Camelo, Farmácia Vida+Mais) lidas pela LISTAGEM
 * ============================================================
 * 26/11/2026. As duas lojas pedem Crawl-delay: 10 no robots.txt. O leitor antigo abria
 * 2 758 fichas, 4 em paralelo a 300 ms — a 10 s seriam 7,7 h. Mas a listagem
 * /pt/inicio/all-products?p=N (12 produtos por página) já traz tudo o que a ficha dava:
 *
 *   · referência no nome da imagem: files/products/prod-<ref>.<ext> (7 díg = CNP;
 *     13 díg com dígito de controlo = EAN) — igual ao data-ref da ficha (24/24 na amostra);
 *   · nome (<h3>), preço atual e, em promoção, o preço riscado (<strike>);
 *   · disponibilidade DO PRODUTO («Disponível» / «Indisponível»).
 *
 * O leitor antigo decidia o stock procurando «indisponível» no HTML inteiro da ficha: na
 * Camelo dava 0 de 2 548 em stock, na Vida+Mais 2 612 de 2 612. A listagem corrige isso.
 * Uma volta completa: ~306 páginas (Camelo) ou ~286 (Vida+Mais) a 10 s ≈ 50 min.
 *
 * Paginação: a última página traz menos de 12 produtos; depois dela a loja volta ao
 * início (p=307 devolve a p=1) — pára-se numa página sem produtos novos.
 */
'use strict';
const { ritmoDaLoja } = require('./leitura-alargada');
const { UA_COSMATH } = require('./identidade');
const { isNonCosmetic } = require('./product-fingerprint');

const POR_PAGINA = 12;
const MAX_PAGINAS = 600;
const PAUSA_MIN_MS = 1000;          // sem Crawl-delay legível
const ESPERAS_S = [30, 60, 120];    // 429/5xx/rede: espera e tenta de novo a mesma página
const FALHAS_SEGUIDAS_MAX = 3;      // páginas seguidas perdidas → pára (a loja não está a responder)
const MAX_FICHAS = 40;              // fichas de produtos sem fotografia por volta (~7 min a 10 s)

const ENTIDADES = {
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', euro: '€', ndash: '–', mdash: '—', ordm: 'º', ordf: 'ª', reg: '®', trade: '™', deg: '°', middot: '·',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', agrave: 'à', egrave: 'è', acirc: 'â', ecirc: 'ê', ocirc: 'ô',
  atilde: 'ã', otilde: 'õ', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä', euml: 'ë', iuml: 'ï', ntilde: 'ñ',
};
function descodificar(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    const min = ENTIDADES[e.toLowerCase()];
    if (!min) return m;
    return e[0] === e[0].toUpperCase() && e.toLowerCase() !== e ? min.toUpperCase() : min;
  }).replace(/\s+/g, ' ').trim();
}

function gtinOk(d) {
  if (!/^\d{13}$/.test(d)) return false;
  let soma = 0;
  for (let i = 0; i < 12; i++) soma += (+d[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (soma % 10)) % 10) === d[12];
}
function volumeDoNome(nome) {
  const m = (nome || '').match(/(\d+(?:[.,]\d+)?)\s*(ml|gr|g|kg|l)\b/i);
  if (!m) return null; const v = parseFloat(m[1].replace(',', '.')); const u = m[2].toLowerCase();
  return (u === 'l' && v < 10) ? v * 1000 : (u === 'kg' ? v * 1000 : v);
}
const euros = (s) => [...String(s).matchAll(/(\d{1,4}(?:\.\d{3})*,\d{2})\s*(?:€|&euro;)/g)].map(m => parseFloat(m[1].replace(/\./g, '').replace(',', '.')));

/**
 * Os cartões de uma página da listagem → [{ slug, url, ref, cnp, ean, name, price, previous_price, in_stock, image_url }].
 * Um cartão sem referência ou sem preço sai com o campo a null (quem chama decide).
 */
function cartoesDaListagem(html, base) {
  const b = base.replace(/\/$/, '');
  return String(html).split(/<div class=["']productcard["']>/).slice(1).map((c) => {
    const slug = (c.match(/href=["'][^"']*?pt\/inicio\/prod\/([a-z0-9-]+)["']/i) || [])[1] || null;
    const img = c.match(/files\/products\/prod-(\d{6,14})\.(png|jpe?g|webp|gif)/i);
    const ref = img ? img[1] : null;
    const nome = descodificar((c.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || '').replace(/<[^>]+>/g, '').trim() || null;
    // bloco do preço: do «productcard-price» até ao bloco seguinte (campanha, disponibilidade ou ações)
    let bloco = '';
    const i = c.indexOf('productcard-price');
    if (i >= 0) bloco = c.slice(i).split(/<div class=["']productcard-(?:campaign|availability)|<div class=["']actions/)[0];
    const riscados = euros((bloco.match(/<(strike|del|s)\b[^>]*>[\s\S]*?<\/\1>/gi) || []).join(' '));
    const atuais = euros(bloco.replace(/<(strike|del|s)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
    const price = atuais.length ? atuais[atuais.length - 1] : null;
    const antes = riscados.length ? Math.max(...riscados) : null;
    const rotulo = descodificar((c.match(/card-product-availability[^>]*>\s*<label[^>]*>([\s\S]*?)<\/label>/i) || [])[1] || '') || null;
    return {
      slug, url: slug ? `${b}/pt/inicio/prod/${slug}` : null,
      ref, cnp: ref && /^\d{7}$/.test(ref) ? ref : null, ean: ref && gtinOk(ref) ? ref : null,
      name: nome, price: price > 0 ? price : null,
      previous_price: antes && price && antes > price ? antes : null,
      in_stock: rotulo ? !/indispon|esgotad|sem stock/i.test(rotulo) : true,
      image_url: img ? `${b}/files/products/prod-${ref}.${img[2].toLowerCase()}` : null,
      rotulo,
    };
  });
}

/** produto no formato do catálogo (o mesmo que o leitor das fichas escrevia), ou null se não serve */
function produtoDoCartao(c, scraped_at) {
  if (!c.slug || !c.name || !(c.price > 0) || (!c.cnp && !c.ean)) return null;
  if (isNonCosmetic(c.name) || isNonCosmetic(c.slug.replace(/-/g, ' '))) return null;
  return {
    url: c.url, status: 'ok', scraped_at,
    name: c.name, brand: null, ean: c.ean, cnp: c.cnp, sku: c.cnp,
    image_url: c.image_url, price: c.price, previous_price: c.previous_price, in_stock: c.in_stock,
    volume_ml: volumeDoNome(c.name), category: null, variants: [],
  };
}

/**
 * Página N da listagem, ORDENADA POR NOME. A ordem por defeito («Mais relevantes») não é
 * estável: na 1.ª volta de 26/11 a Bio-Oil 125 e 200 ml nunca apareceram (no dia seguinte
 * estavam na p=189) — com 50 min de volta, os produtos escorregam de página e ficam por ver
 * (38 ofertas na Camelo, 40 na Vida+Mais). `orderby=title&order=asc` é o seletor «Nome (A–Z)»
 * da própria loja (modules/dynamo/website/js/filtros-loja.js).
 */
const urlDaPagina = (base, p) => `${base}/pt/inicio/all-products?p=${p}&orderby=title&order=asc`;

async function pedirTexto(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA_COSMATH, 'Accept-Language': 'pt-PT,pt;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
  const corpo = await r.text();
  return { status: r.status, corpo, retryAfter: Number(r.headers.get('retry-after')) || null };
}

/**
 * Percorre a listagem ao ritmo do robots.txt, dentro do orçamento de tempo.
 * @returns {{ produtos, cartoes, paginas, perdidas, parcial, anunciados, pausaMs, crawlDelay, descartados }}
 */
async function recolherListagem({ base, orcamentoMs = Infinity, limite = Infinity, refConhecida = () => null, maxFichas = MAX_FICHAS, ritmo = ritmoDaLoja, pedir = pedirTexto, dormir = (ms) => new Promise((s) => setTimeout(s, ms)), agora = () => Date.now(), log = console.log } = {}) {
  const b = base.replace(/\/$/, '');
  const { atrasoMs: pausaMs, crawlDelay } = await ritmo(b, { concorrencia: 1, atrasoMs: PAUSA_MIN_MS });
  log(`  🐢 ${pausaMs / 1000} s entre páginas${crawlDelay ? ` (Crawl-delay ${crawlDelay} s do robots.txt)` : ''}${Number.isFinite(orcamentoMs) ? ` · orçamento ${Math.round(orcamentoMs / 60000)} min` : ''}`);
  const t0 = agora();
  const vistos = new Map();
  const produtos = [];
  const descartados = { sem_ref: 0, sem_preco: 0, nao_cosmetico: 0 };
  // Produto SEM FOTOGRAFIA (imagem genérica default-250.jpg): a referência não vem no quadro.
  // 1.º a memória (o catálogo anterior tem o CNP do mesmo endereço); 2.º a ficha, no fim da
  // volta, ao mesmo ritmo e com teto — 02/12: 19 ofertas da Vida+Mais perdiam-se assim.
  const porFicha = [];
  let daMemoria = 0, deFicha = 0;
  let paginas = 0, perdidas = 0, seguidas = 0, parcial = false, anunciados = null, ultimo = null;

  const esperarVez = async () => {
    if (ultimo != null) { const falta = pausaMs - (agora() - ultimo); if (falta > 0) await dormir(falta); }
    ultimo = agora();
  };

  for (let p = 1; p <= MAX_PAGINAS; p++) {
    if (agora() - t0 > orcamentoMs) { parcial = true; log(`  ⏱ orçamento esgotado na página ${p} — o resto fica com a leitura anterior`); break; }
    let res = null;
    for (let t = 0; ; t++) {
      await esperarVez();
      try { res = await pedir(urlDaPagina(b, p)); } catch (e) { res = { status: 0, erro: e.message }; }
      if (res.status === 200 || t >= ESPERAS_S.length) break;
      const s = res.retryAfter && res.retryAfter <= 600 ? res.retryAfter : ESPERAS_S[t];
      log(`  ⏳ p=${p}: ${res.status ? 'HTTP ' + res.status : 'rede: ' + res.erro} — espera ${s} s e tenta de novo`);
      await dormir(s * 1000);
    }
    if (res.status !== 200) {
      perdidas++; seguidas++;
      log(`  ⚠ p=${p} perdida (${res.status ? 'HTTP ' + res.status : 'rede'})`);
      if (seguidas >= FALHAS_SEGUIDAS_MAX) { parcial = true; log(`  ✗ ${seguidas} páginas seguidas perdidas — paro`); break; }
      continue;
    }
    seguidas = 0; paginas++;
    if (anunciados == null) { const m = res.corpo.match(/<strong>\s*(\d+)\s*produtos\s*<\/strong>/i); if (m) anunciados = Number(m[1]); }
    const cartoes = cartoesDaListagem(res.corpo, b);
    const scraped_at = new Date(agora()).toISOString();
    let novos = 0;
    for (const c of cartoes) {
      if (!c.slug || vistos.has(c.slug)) continue;
      vistos.set(c.slug, c); novos++;
      if (!c.cnp && !c.ean && !c.ref) {
        const m = refConhecida(c.url);
        if (m && (m.cnp || m.ean)) { c.cnp = m.cnp || null; c.ean = m.ean || null; daMemoria++; }
      }
      const prod = produtoDoCartao(c, scraped_at);
      if (prod) produtos.push(prod);
      else if (!c.cnp && !c.ean) {
        // só vale a pena abrir a ficha se o resto do quadro serve
        if (!c.ref && c.price > 0 && produtoDoCartao({ ...c, cnp: '0000000' }, scraped_at)) porFicha.push(c);
        else descartados.sem_ref++;
      }
      else if (!(c.price > 0)) descartados.sem_preco++;
      else descartados.nao_cosmetico++;
    }
    if (p % 25 === 0) log(`  p=${p}: ${vistos.size} cartões · ${produtos.length} produtos`);
    if (novos === 0) break;                          // a loja voltou ao início (ou página vazia)
    if (cartoes.length < POR_PAGINA) break;          // a última página
    if (produtos.length >= limite) break;
  }

  // fichas dos produtos sem fotografia que a memória não conhece
  for (const c of porFicha) {
    if (deFicha >= maxFichas || agora() - t0 > orcamentoMs || produtos.length >= limite) { descartados.sem_ref++; continue; }
    await esperarVez();
    let res;
    try { res = await pedir(c.url); } catch (e) { res = { status: 0 }; }
    const m = res.status === 200 && (res.corpo.match(/data-ref=["'](\d{6,14})["']/) || res.corpo.match(/product-reference[^>]*>\s*Ref:?\s*(\d{6,14})/i));
    const ref = m ? m[1] : null;
    const cnp = ref && /^\d{7}$/.test(ref) ? ref : null, ean = ref && gtinOk(ref) ? ref : null;
    const prod = (cnp || ean) && produtoDoCartao({ ...c, cnp, ean }, new Date(agora()).toISOString());
    if (prod) { produtos.push(prod); deFicha++; } else descartados.sem_ref++;
  }
  if (daMemoria || porFicha.length) log(`  sem fotografia: ${daMemoria} pela memória · ${deFicha} pela ficha (${porFicha.length} abertas no máx. ${maxFichas})`);
  return { produtos: produtos.slice(0, limite), cartoes: vistos.size, paginas, perdidas, parcial, anunciados, pausaMs, crawlDelay, descartados, daMemoria, deFicha };
}

/**
 * O leitor de uma loja: lê a listagem, mostra o resumo e escreve data/catalog/<loja>-full.json.
 * Opções da linha de comandos: --limit=N (ensaio, não escreve) e --orcamento-min=M.
 */
async function executar({ loja, base, ficheiro, argv = process.argv.slice(2) }) {
  const fs = require('fs');
  const path = require('path');
  const args = Object.fromEntries(argv.map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
  const limite = args.limit ? parseInt(args.limit, 10) : Infinity;
  const orcamentoMin = typeof args['orcamento-min'] === 'string' ? Number(args['orcamento-min']) : Infinity;
  fs.mkdirSync(path.dirname(ficheiro), { recursive: true });
  console.log(`📋 ${loja}: a percorrer ${base}/pt/inicio/all-products (${POR_PAGINA}/pág)…`);
  // memória das referências: o catálogo anterior (url → CNP/EAN), para os produtos sem fotografia
  const memoria = new Map();
  try { for (const x of JSON.parse(fs.readFileSync(ficheiro, 'utf8')).products || []) if (x.url && (x.cnp || x.ean)) memoria.set(x.url, { cnp: x.cnp || null, ean: x.ean || null }); } catch { /* sem catálogo anterior */ }
  const r = await recolherListagem({ base, limite, orcamentoMs: orcamentoMin * 60000, refConhecida: (u) => memoria.get(u) || null });
  const p = r.produtos;
  console.log(`\n══════ ${loja} ══════`);
  console.log(`  páginas lidas: ${r.paginas}${r.perdidas ? ` (perdidas ${r.perdidas})` : ''} · cartões ${r.cartoes}${r.anunciados ? ` de ${r.anunciados} anunciados` : ''}${r.parcial ? ' · VOLTA INCOMPLETA' : ''}`);
  console.log(`  produtos: ${p.length} · CNP ${p.filter(x => x.cnp).length} · EAN ${p.filter(x => x.ean).length} · em stock ${p.filter(x => x.in_stock).length} · com preço riscado ${p.filter(x => x.previous_price).length}`);
  console.log(`  de fora: sem referência ${r.descartados.sem_ref} · sem preço ${r.descartados.sem_preco} · não-cosmética ${r.descartados.nao_cosmetico}`);
  if (!p.length) { console.error('✗ 0 produtos — NÃO sobrescrevo o catálogo existente (a listagem mudou?).'); process.exit(1); }
  if (limite !== Infinity) { console.log(`[--limit=${limite}] ensaio: catálogo de produção NÃO escrito.`); return r; }
  // uma volta completa muito abaixo da anterior é página mudada, não loja encolhida
  if (!r.parcial && fs.existsSync(ficheiro)) {
    try {
      const antes = (JSON.parse(fs.readFileSync(ficheiro, 'utf8')).products || []).length;
      if (antes > 200 && p.length < antes * 0.6) { console.error(`✗ só ${p.length} produtos contra ${antes} da última vez (<60%) — NÃO sobrescrevo.`); process.exit(1); }
    } catch { /* ficheiro anterior ilegível: segue */ }
  }
  // volta incompleta: o integrador só acrescenta/atualiza — o que não se leu fica com a data antiga
  fs.writeFileSync(ficheiro, JSON.stringify({ scraped_at: new Date().toISOString(), source: `${base.replace(/^https?:\/\/(www\.)?/, '')} (listagem all-products a ${r.pausaMs / 1000} s; ref da imagem = CNP/EAN)`, in_progress: false, parcial: r.parcial, products: p }), 'utf8');
  console.log(`\n✓ ${ficheiro} (${Math.round(fs.statSync(ficheiro).size / 1024)} KB)`);
  return r;
}

module.exports = { cartoesDaListagem, produtoDoCartao, recolherListagem, executar, urlDaPagina, descodificar, gtinOk, POR_PAGINA, PAUSA_MIN_MS };
