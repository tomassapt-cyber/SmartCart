#!/usr/bin/env node
/**
 * SmartCart — Integrate Druni full catalog into demo seed
 * ============================================================
 *
 * Lê data/catalog/druni-full.json e integra no seed-bundle:
 *  1. Tenta MATCH com produto existente via EAN (Druni dá GTIN-13 real!)
 *  2. Senão, MATCH via fingerprint canónico (brand + name)
 *  3. Senão, ADICIONA como novo produto
 *
 * Em todos os casos, adiciona a oferta Druni como NOVO store_product
 * (não duplica nem sobrescreve outras lojas).
 *
 * Side-effect importante: produtos existentes com EAN "wells-XXX" que
 * fazem match por fingerprint com produtos Druni ficam UPGRADED para o
 * EAN real GTIN-13 do Druni. Tudo o resto (variantes Wells, etc.)
 * preserva-se.
 *
 * Uso:
 *   node scripts/integrate-druni-catalog.js
 *   node scripts/integrate-druni-catalog.js --dry-run
 *   node scripts/integrate-druni-catalog.js --max=500
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { productFingerprint, displayBrand, sinalDeProdutoDiferente } = require('./lib/product-fingerprint');
const { criarProdutoPorUrl } = require('./lib/produto-por-url');
const { criarJaNoSeed } = require('./lib/ja-no-seed');
const { upsertStoreItem } = require('./lib/store-item-merge');
const { marcarNovo, temCodigo, retirarProdutosNovosNoFicheiro } = require('./lib/sem-produtos-novos');

const ROOT = path.resolve(__dirname, '..');
const DRUNI_FULL = path.join(ROOT, 'data', 'catalog', 'druni-full.json');
const SEED_BUNDLE = path.join(ROOT, 'data', 'seed-bundle.json');

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);
const DRY_RUN = !!args['dry-run'];
const MAX_PRODUCTS = args.max ? parseInt(args.max, 10) : Infinity;
const CATEGORIES_FILTER = args.categories
  ? String(args.categories).split(',').map(s => s.trim())
  : ['skincare', 'haircare', 'fragrance'];

const CATEGORY_MAP = {
  skincare: 'skincare',
  haircare: 'hair',
  fragrance: 'perfume',
  body: 'body',
  makeup: 'makeup',
  baby: null,
  other: null,
  'category-page': null,
};

function loadJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function isRealEan(ean) {
  return /^\d{8,14}$/.test(ean || '');
}

(function main() {
  if (!fs.existsSync(DRUNI_FULL)) {
    console.error('✗ Não existe', DRUNI_FULL);
    console.error('  Corre primeiro: node scripts/scrape-druni-catalog.js');
    process.exit(1);
  }
  if (!fs.existsSync(SEED_BUNDLE)) {
    console.error('✗ Não existe', SEED_BUNDLE);
    process.exit(1);
  }

  const druniData = loadJSON(DRUNI_FULL);
  const seed = loadJSON(SEED_BUNDLE);

  if (!druniData?.products || !seed?.products) {
    console.error('✗ Ficheiros com estrutura inválida.');
    process.exit(1);
  }

  console.log(`📦 Druni full catalog: ${druniData.products.length} produtos`);
  console.log(`📦 Seed actual: ${seed.products.length} produtos, ${seed.stores.length} lojas\n`);

  // ── Filtrar Druni produtos válidos ──
  // Produto que JÁ está no site passa sempre (o filtro de foco só manda na
  // CRIAÇÃO) — ver scripts/lib/ja-no-seed.js. Antes deitava-se fora a oferta
  // de um produto existente só porque a categoria no catálogo vinha vazia.
  const jaNoSeed = criarJaNoSeed(seed, isRealEan);
  let jaExistentes = 0;
  const druniOk = druniData.products.filter(p => {
    if (!(p.status === 'ok' && p.name && p.price != null)) return false;
    if (CATEGORIES_FILTER.includes(p.category) && CATEGORY_MAP[p.category] != null) return true;
    // só ofertas vivas: uma esgotada não acrescenta nada à comparação e ocupa
    // espaço na BD; se voltar a stock, entra na corrida seguinte
    if (p.in_stock !== false && p.price > 0 && jaNoSeed(p)) { jaExistentes++; p._soJuntar = true; return true; }  // só junta oferta, nunca cria
    return false;
  });
  if (jaExistentes) console.log(`   ＋ ${jaExistentes} fora do filtro mas JÁ no site (EAN/fingerprint) — oferta juntada, nenhum produto criado`);
  console.log(`✓ Druni válidos: ${druniOk.length}`);

  const druniToIntegrate = druniOk.slice(0, MAX_PRODUCTS);
  if (MAX_PRODUCTS !== Infinity && druniToIntegrate.length < druniOk.length) {
    console.log(`📋 --max=${MAX_PRODUCTS}: ${druniToIntegrate.length} retidos`);
  }

  // ── Construir índices: EAN (real) + fingerprint ──
  const eanIndex = {};
  const fpIndex = {};
  for (const p of seed.products) {
    if (isRealEan(p.ean)) eanIndex[p.ean] = p;
    const fp = productFingerprint(p);
    if (fp && !fpIndex[fp]) fpIndex[fp] = p;
  }

  const druniSlug = 'druni';
  let druniSp = seed.store_products.find(sp => sp.store_slug === druniSlug);
  if (!druniSp) {
    druniSp = { store_slug: druniSlug, items: [] };
    seed.store_products.push(druniSp);
  }
  const druniItemByEan = {};
  for (const item of druniSp.items) druniItemByEan[item.ean] = item;

  let matchedByEan = 0;
  let matchedByFp = 0;
  let createdNew = 0;
  let storeProductsAdded = 0;
  let storeProductsUpdated = 0;
  let upgradedFromWellsEan = 0;
  const naoJuntadosPeloNome = {};   // razão → nº (ver o passo 2)
  let saltadosSoJuntar = 0;
  const reatribuidos = [];          // [endereço, EAN antigo] que o guarda tirou da ficha errada
  const tocados = new Set();        // ofertas atualizadas nesta corrida
  const productsBefore = seed.products.length;

  const produtoPorUrl = criarProdutoPorUrl(seed, 'druni');
  let matchedByUrl = 0;
  for (const dp of druniToIntegrate) {
    // 1) Match by real EAN (preferred)
    let targetProduct = null;
    let matchSource = 'new';

    if (isRealEan(dp.ean) && eanIndex[dp.ean]) {
      targetProduct = eanIndex[dp.ean];
      matchedByEan++;
      matchSource = 'ean';
    }

    // 2) Match by fingerprint — salvo quando a Druni e a ficha têm EANs
    //    verdadeiros DIFERENTES e há sinal de produto diferente (mini/viagem,
    //    ou números diferentes no nome: «3 Step» ≠ «1 Step», 50ML ≠ 100ML).
    //    2026-10-16: a Druni publica o código certo do mini (Tresemmé Keratin
    //    Smooth mini 8710908694745), mas com o mesmo nome curto do normal; o
    //    fingerprint juntava-o à ficha 8710908694813 e o «desde» caía para
    //    1,75€. Sem junção, o mini fica com ficha própria e o código dele.
    if (!targetProduct) {
      const fp = productFingerprint(dp);
      const cand = fp ? fpIndex[fp] : null;
      const doisEans = cand && isRealEan(dp.ean) && isRealEan(cand.ean)
        && String(dp.ean).replace(/^0+/, '') !== String(cand.ean).replace(/^0+/, '');
      const sinal = doisEans ? sinalDeProdutoDiferente(dp, cand) : null;
      if (sinal) naoJuntadosPeloNome[sinal] = (naoJuntadosPeloNome[sinal] || 0) + 1;
      if (cand && !sinal) {
        targetProduct = fpIndex[fp];
        matchedByFp++;
        matchSource = 'fp';

        // Side-effect: se target tem EAN "wells-X" e Druni tem EAN real,
        // upgrade do produto para o EAN real (preserva tudo o resto)
        if (isRealEan(dp.ean) && !isRealEan(targetProduct.ean)) {
          const oldEan = targetProduct.ean;
          targetProduct.ean = dp.ean;
          eanIndex[dp.ean] = targetProduct;
          delete eanIndex[oldEan];
          // Re-key todas as offers existentes para este EAN
          for (const sp of seed.store_products) {
            for (const item of sp.items) {
              if (item.ean === oldEan) item.ean = dp.ean;
            }
          }
          upgradedFromWellsEan++;
        }
      }
    }

    // ── 2b. O URL já é oferta desta loja → é esse o produto (não criar outra vez;
    //      ver scripts/lib/produto-por-url.js) ──
    //      Com o mesmo guarda do passo 2: senão o endereço da oferta antiga, que
    //      já estava na ficha errada, voltava a pô-la lá.
    if (!targetProduct) {
      const viaUrl = produtoPorUrl(dp.url);
      const outroEan = viaUrl && isRealEan(dp.ean) && isRealEan(viaUrl.ean)
        && String(dp.ean).replace(/^0+/, '') !== String(viaUrl.ean).replace(/^0+/, '');
      const recusado = viaUrl && outroEan && sinalDeProdutoDiferente(dp, viaUrl);
      if (viaUrl && !recusado) { targetProduct = viaUrl; matchedByUrl++; }
      // a oferta antiga deste endereço está na ficha errada: sai no fim do ciclo,
      // senão o dedup-store-url via o mesmo endereço em duas fichas e voltava a juntá-las
      if (recusado) reatribuidos.push([dp.url, viaUrl.ean]);
    }

    // 3) Não existe → criar. Menos os que entraram só para juntar oferta (fora
    //    do filtro): se o guarda do passo 2 recusou a junção, saltam — nunca criam.
    if (!targetProduct && dp._soJuntar) { saltadosSoJuntar++; continue; }
    if (!targetProduct) {
      const newEan = isRealEan(dp.ean) ? dp.ean : `druni-${dp.url.split('/').pop().slice(0,40)}`;
      targetProduct = {
        ean: newEan,
        name: dp.name,
        brand: displayBrand(dp.brand) || dp.brand,
        category: CATEGORY_MAP[dp.category],
        image_url: dp.image_url || null,
        _source: 'druni-catalog',
      };
      marcarNovo(targetProduct, 'druni', temCodigo(dp));   // produto novo: só aparece no site com uma 2.ª loja
      seed.products.push(targetProduct);
      eanIndex[newEan] = targetProduct;
      const fp = productFingerprint(dp);
      if (fp) fpIndex[fp] = targetProduct;
      createdNew++;
    } else {
      // Enriquecer existing: APENAS preencher imagem se em falta.
      // Imagens já existentes (de Wells, ou previamente scraped Druni)
      // ficam sticky — não são sobrescritas em re-scrapes.
      // Decisão: estabilidade > frescura. Se uma URL de imagem ainda
      // funciona, mantemos para evitar churn no demo.
      if (!targetProduct.image_url && dp.image_url) targetProduct.image_url = dp.image_url;
    }

    // ── Upsert store_product item Druni (com merge de variants) ──
    // CRÍTICO: quando 2 produtos Druni mapeiam para o mesmo EAN canónico
    // (páginas separadas para 30ml e 50ml do mesmo produto), MERGEAR
    // como variants — distinção de volume vive DENTRO do item.
    const targetEan = targetProduct.ean;
    const added = { value: 0 }, updated = { value: 0 };
    const result = upsertStoreItem(
      { storeSp: druniSp, itemByEan: druniItemByEan, addedCounter: added, updatedCounter: updated },
      targetEan, dp, druniData.scraped_at
    );
    if (result.action === 'added') storeProductsAdded++;
    else storeProductsUpdated++;
    if (druniItemByEan[targetEan]) tocados.add(druniItemByEan[targetEan]);
  }

  // Tirar das fichas erradas as ofertas que o guarda reatribuiu. Se a oferta
  // antiga não foi atualizada nesta corrida, sai inteira; se foi (outra página da
  // Druni também pertence àquela ficha), sai só a variante com este endereço.
  let ofertasTiradas = 0;
  for (const [url, eanAntigo] of reatribuidos) {
    const it = druniItemByEan[eanAntigo];
    if (!it) continue;
    if (it.url === url && !tocados.has(it)) {
      druniSp.items = druniSp.items.filter(x => x !== it);
      delete druniItemByEan[eanAntigo];
      ofertasTiradas++;
    } else if ((it.variants || []).some(v => v.url === url)) {
      it.variants = it.variants.filter(v => v.url !== url);
      ofertasTiradas++;
    }
  }

  console.log('\n══════ Resumo da integração ══════');
  console.log(`  Match por EAN real (cross-store):       ${matchedByEan}`);
  console.log(`  Match por fingerprint (brand+name):     ${matchedByFp}`);
  console.log(`  Match pelo URL da oferta existente: ${matchedByUrl}`);
  console.log(`  Produtos novos criados:                 ${createdNew}`);
  console.log(`  Wells EANs upgraded → real GTIN:        ${upgradedFromWellsEan}`);
  const nj = Object.entries(naoJuntadosPeloNome);
  if (nj.length) console.log(`  Não juntados pelo nome (outro EAN + ${nj.map(([r, n]) => `${r}: ${n}`).join(', ')}) — ficha própria (${saltadosSoJuntar} fora do filtro saltados, não criam; ${ofertasTiradas} ofertas antigas tiradas da ficha errada)`);
  console.log(`  Druni store_products: ${storeProductsAdded} adicionados, ${storeProductsUpdated} actualizados`);
  console.log('');
  console.log(`  Produtos antes: ${productsBefore}`);
  console.log(`  Produtos agora: ${seed.products.length}`);
  console.log(`  Δ: +${seed.products.length - productsBefore}`);

  // Stats by category
  const byCat = {};
  for (const p of seed.products) byCat[p.category] = (byCat[p.category] || 0) + 1;
  console.log('\n══════ Catálogo final por categoria ══════');
  Object.entries(byCat).sort((a, b) => b[1] - a[1]).forEach(([cat, n]) => {
    console.log(` ${(cat||'?').padEnd(15)} ${n}`);
  });
  console.log(` ${'TOTAL'.padEnd(15)} ${seed.products.length}`);

  if (DRY_RUN) {
    console.log('\n[DRY-RUN] Nada escrito.');
    return;
  }

  fs.writeFileSync(SEED_BUNDLE, JSON.stringify(seed), 'utf8');
  console.log(`\n✓ Escrito ${SEED_BUNDLE.replace(ROOT, '.')} (${(fs.statSync(SEED_BUNDLE).size / 1024).toFixed(0)} KB)`);

  // Pós-processo: dedup-audit em modo --apply para limpar residuais que
  // o fingerprint não apanhou (e.g., normalização imperfeita entre Wells
  // e Druni). Garante zero duplicados no seed final.
  console.log('\n▶ A correr dedup-audit (catch-all residual duplicates)...');
  const dedup = spawnSync('node', [path.join(ROOT, 'scripts', 'dedup-audit.js'), '--apply'], {
    cwd: ROOT, stdio: 'inherit',
  });
  if (dedup.status !== 0) {
    console.warn('⚠ dedup-audit falhou — continuar mesmo assim.');
  }

  // Dups cross-língua: o MESMO produto (mesma URL de loja, código p-XXXX)
  // scrapado com nomes PT vs EN gera 2 produtos canónicos. O fingerprint
  // não apanha; este passo funde-os com segurança (só EANs únicos).
  console.log('\n▶ A correr dedup-store-url (dups cross-língua mesma URL de loja)...');
  const dedupUrl = spawnSync('node', [path.join(ROOT, 'scripts', 'dedup-store-url.js'), '--apply', '--no-inject'], {
    cwd: ROOT, stdio: 'inherit',
  });
  if (dedupUrl.status !== 0) {
    console.warn('⚠ dedup-store-url falhou — continuar mesmo assim.');
  }

  // Unificar capitalização de marcas (Druni grava em ALL CAPS; Sweetcare/Wells
  // em Title Case) para a mesma marca não aparecer 2× no filtro do site.
  console.log('\n▶ A correr normalize-brand-display (unificar capitalização de marcas)...');
  const normBrand = spawnSync('node', [path.join(ROOT, 'scripts', 'normalize-brand-display.js'), '--apply', '--no-inject'], {
    cwd: ROOT, stdio: 'inherit',
  });
  if (normBrand.status !== 0) {
    console.warn('⚠ normalize-brand-display falhou — continuar mesmo assim.');
  }

  console.log('\n▶ backfill-descriptions (propagar descricoes raw→seed)...');
  const bf = spawnSync('node', [path.join(ROOT, 'scripts', 'backfill-descriptions.js')], { cwd: ROOT, stdio: 'inherit' });
  if (bf.status !== 0) console.warn('⚠ backfill-descriptions falhou — continuar.');

  // Pós-processo: resgate cross-store por CNP (synth→real, regra anti-over-merge)
  console.log('\n▶ apply-cnp-merge (resgate por CNP)...');
  if (spawnSync('node', [path.join(ROOT, 'scripts', 'apply-cnp-merge.js'), '--apply'], { cwd: ROOT, stdio: 'inherit' }).status !== 0) console.warn('⚠ apply-cnp-merge falhou — continuar.');

  retirarProdutosNovosNoFicheiro(SEED_BUNDLE, 'druni');   // produtos novos: escondidos até 2.ª loja; sem código e sozinhos saem
  console.log('\n▶ Re-injectando no demo.html + index.html...');
  const r = spawnSync('node', [path.join(ROOT, 'scripts', 'inject-seed-into-demo.js')], {
    cwd: ROOT, stdio: 'inherit',
  });
  if (r.status === 0) {
    console.log('\n✅ Integração completa.');
  }
})();
