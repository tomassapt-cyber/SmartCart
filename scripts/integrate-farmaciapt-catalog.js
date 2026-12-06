#!/usr/bin/env node
/**
 * GirlMath — Integrate Farmácia.pt catalog into seed
 * ============================================================
 *
 * Lê data/catalog/farmaciapt-full.json e funde no seed-bundle:
 *  1. Match por fingerprint (brand+name canónico — multilang).
 *  2. Se não houver match, ADICIONA como novo produto com EAN sintético.
 *
 * Farmácia.pt é Shopify → não expõe `barcode` na API pública. Tudo o
 * matching é por fingerprint. O `sku` Shopify é apenas referência
 * interna da loja, não GTIN.
 *
 * Em ambos os casos, faz upsert da oferta Farmácia.pt como store_product
 * com variantes (volume_ml + price + previous_price + in_stock + url).
 *
 * Side-effects:
 *  - Quando match por fingerprint encontra produto com EAN sintético
 *    de outra loja (wells-X, druni-X, sweetcare-X), NÃO mexe no EAN
 *    porque não temos GTIN-real para upgradear (ao contrário de Druni).
 *  - Imagens são "sticky" — só preenche image_url se em falta.
 *
 * Uso:
 *   node scripts/integrate-farmaciapt-catalog.js
 *   node scripts/integrate-farmaciapt-catalog.js --dry-run
 *   node scripts/integrate-farmaciapt-catalog.js --max=200
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { productFingerprint, displayBrand, fuzzyMatch, normalizeBrand } = require('./lib/product-fingerprint');
const { criarProdutoPorUrl } = require('./lib/produto-por-url');
const { criarJaNoSeed } = require('./lib/ja-no-seed');
const { upsertStoreItem } = require('./lib/store-item-merge');
const { marcarNovo, temCodigo, retirarProdutosNovosNoFicheiro } = require('./lib/sem-produtos-novos');

const ROOT = path.resolve(__dirname, '..');
const FARMACIAPT_FULL = path.join(ROOT, 'data', 'catalog', 'farmaciapt-full.json');
const SEED_BUNDLE = path.join(ROOT, 'data', 'seed-bundle.json');

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);
const DRY_RUN = !!args['dry-run'];
const MAX_PRODUCTS = args.max ? parseInt(args.max, 10) : Infinity;

const STORE_SLUG = 'farmaciapt';

function loadJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function isRealEan(ean) {
  // GTIN-12/13/14 (não 8 díg — evita íman de EANs curtos, bug Nivea/Barral).
  return /^\d{12,14}$/.test(ean || '');
}

function syntheticEan(p) {
  // EAN sintético derivado do URL slug (Farmácia.pt não tem 'handle', usa URL).
  // Estável entre runs — URL é o ID único do produto.
  const url = p.url || '';
  const slug = url.split('/').pop().slice(0, 50).replace(/[^a-z0-9-]/g, '');
  return `farmaciapt-${slug}`;
}

(function main() {
  if (!fs.existsSync(FARMACIAPT_FULL)) {
    console.error('✗ Não existe', FARMACIAPT_FULL);
    console.error('  Corre primeiro: node scripts/scrape-farmaciapt-catalog.js');
    process.exit(1);
  }
  if (!fs.existsSync(SEED_BUNDLE)) {
    console.error('✗ Não existe', SEED_BUNDLE);
    process.exit(1);
  }

  const efData = loadJSON(FARMACIAPT_FULL);
  const seed = loadJSON(SEED_BUNDLE);

  if (!efData?.products || !seed?.products) {
    console.error('✗ Ficheiros com estrutura inválida.');
    process.exit(1);
  }

  console.log(`📦 Farmácia.pt catalog: ${efData.products.length} produtos`);
  console.log(`📦 Seed actual:       ${seed.products.length} produtos, ${seed.stores.length} lojas\n`);

  // Filtrar categorias fora do foco dermo/farmácia (decisão 2026-05-25)
  // makeup + perfume excluídos. Mantemos: skincare, hair, body.
  const ALLOWED_CATEGORIES = new Set(['skincare', 'hair', 'haircare', 'body']);
  const beforeFilter = efData.products.length;
  // Ofertas EXISTENTES nunca ficam presas ao filtro dermo (auditoria
  // 2026-07-03): URL com oferta nesta loja passa sempre — update de preço.
  const _existingUrls = new Set(((seed.store_products.find(g => g.store_slug === 'farmaciapt') || {}).items || []).map(it => it.url).filter(Boolean));
  // Produto que JÁ está no site passa sempre (o filtro de foco só manda na
  // CRIAÇÃO) — ver scripts/lib/ja-no-seed.js. Antes deitava-se fora a oferta
  // de um produto existente só porque a categoria no catálogo vinha vazia.
  const jaNoSeed = criarJaNoSeed(seed, isRealEan);
  let keptKnown = 0, jaExistentes = 0;
  let efToIntegrate = efData.products.filter(p => {
    if (ALLOWED_CATEGORIES.has(p.category)) return true;
    if (p.url && _existingUrls.has(p.url)) { keptKnown++; return true; }
    // só ofertas vivas: uma esgotada não acrescenta nada à comparação e ocupa
    // espaço na BD; se voltar a stock, entra na corrida seguinte
    if (p.in_stock !== false && p.price > 0 && jaNoSeed(p)) { jaExistentes++; return true; }  // só junta oferta, nunca cria
    return false;
  });
  if (jaExistentes) console.log(`   ＋ ${jaExistentes} fora do filtro mas JÁ no site (EAN/fingerprint) — oferta juntada, nenhum produto criado`);
  if (keptKnown) console.log(`   ↻ ${keptKnown} fora do filtro mas com oferta existente — mantidos p/ refresh`);
  console.log(`🎯 Filtro categoria (dermo focus): ${beforeFilter} → ${efToIntegrate.length} produtos`);
  console.log(`   (skip ${beforeFilter - efToIntegrate.length} de makeup/perfume/outros)\n`);

  efToIntegrate = efToIntegrate.slice(0, MAX_PRODUCTS);
  if (MAX_PRODUCTS !== Infinity && efToIntegrate.length < beforeFilter) {
    console.log(`📋 --max=${MAX_PRODUCTS}: ${efToIntegrate.length} retidos\n`);
  }

  // ── Índices ──
  // EAN: indexar tanto reais como sintéticos para acelerar lookups.
  // Fingerprint: principal mecanismo de match para Farmácia.pt.
  // productsByBrand: usado pelo fuzzyMatch para shortlist de candidatos
  // (evita iterar todo o seed em cada produto).
  const eanIndex = {};
  const fpIndex = {};
  const productsByBrand = {};
  for (const p of seed.products) {
    eanIndex[p.ean] = p;
    const fp = productFingerprint(p);
    if (fp && !fpIndex[fp]) fpIndex[fp] = p;
    const b = normalizeBrand(p.brand);
    if (b) {
      if (!productsByBrand[b]) productsByBrand[b] = [];
      productsByBrand[b].push(p);
    }
  }

  let efSp = seed.store_products.find(sp => sp.store_slug === STORE_SLUG);
  if (!efSp) {
    efSp = { store_slug: STORE_SLUG, items: [] };
    seed.store_products.push(efSp);
  }

  // ── Auto-registo da loja em seed.stores[] (self-healing) ─────────────────
  // As ofertas vivem em store_products, mas a loja só aparece no site se
  // existir o objecto de metadados em seed.stores[]. Antes, seed.stores era
  // populado SÓ por build-demo-seed.js a partir de data/stores.json — se esse
  // build não corresse depois de adicionar a loja, as 1000s de ofertas ficavam
  // invisíveis. Aqui garantimos o registo a partir de data/stores.json, com a
  // mesma forma que build-demo-seed.js usa. NÃO toca em nomes de produtos.
  if (!seed.stores.some(s => s.slug === STORE_SLUG)) {
    const FREE_SHIP_BY_TIER = { 1: 29, 2: 30, 3: 39, 4: 49, 5: 30, 6: 25, 7: 30 };
    let def = null;
    try {
      const storesDoc = loadJSON(path.join(ROOT, 'data', 'stores.json'));
      def = (storesDoc.stores || []).find(s => s.id === STORE_SLUG);
    } catch (e) { /* fallback abaixo */ }
    const storeEntry = {
      slug: STORE_SLUG,
      name: (def && def.nome) || 'Farmácia.pt',
      base_url: (def && def.url) || 'https://farmacia.pt',
      logo_url: (def && def.logo_url) || null,
      free_shipping_threshold:
        (def && def.free_shipping_threshold) ||
        (def && FREE_SHIP_BY_TIER[def.tier]) || 39,
      shipping_zones: (def && def.shipping_zones) || { mainland: 0, madeira: 1.5, acores: 1.5 },
    };
    seed.stores.push(storeEntry);
    console.log(`🏬 Loja "${storeEntry.name}" registada em seed.stores[] (estava em falta).`);
  }

  // Limpar ofertas Farmácia.pt com preço "fake" (placeholder do build-catalog
  // inicial). Detectamos isso porque essas ofertas têm `source: undefined`
  // ou `source: 'manual'` e EANs que estão noutras lojas com preço idêntico.
  // Estratégia conservadora: SÓ remover ofertas Farmácia.pt cujos EANs vão
  // ser re-inseridos por este integrate. Isto evita matar ofertas válidas
  // por engano.
  const efItemByEan = {};
  for (const item of efSp.items) efItemByEan[item.ean] = item;

  let matchedByFp = 0;
  let matchedByFuzzy = 0;
  let createdNew = 0;
  let storeProductsAdded = 0;
  let storeProductsUpdated = 0;
  const productsBefore = seed.products.length;
  // Para debug — guardar 20 amostras de fuzzy match para o user inspeccionar
  const fuzzySamples = [];

  // Farmácia.pt expõe GTIN-13 real → matching por EAN funciona forte (cross-store)
  let matchedByEan = 0;
  let upgradedFromSynthetic = 0;

  const produtoPorUrl = criarProdutoPorUrl(seed, 'farmaciapt');
  let matchedByUrl = 0;
  for (const ep of efToIntegrate) {
    // ── 0. Match por EAN real (preferencial — Farmácia.pt dá GTIN-13) ──
    let targetProduct = null;
    if (isRealEan(ep.ean) && eanIndex[ep.ean]) {
      targetProduct = eanIndex[ep.ean];
      matchedByEan++;
    }

    // ── 1. Match por fingerprint exacto (fallback se EAN não bater) ──
    if (!targetProduct) {
      const fp = productFingerprint(ep);
      if (fp && fpIndex[fp]) {
        targetProduct = fpIndex[fp];
        matchedByFp++;
        // Side-effect: se target tem EAN sintético e Farmácia.pt tem EAN real,
        // upgrade do produto para o EAN real (igual ao padrão Druni)
        if (isRealEan(ep.ean) && !isRealEan(targetProduct.ean)) {
          const oldEan = targetProduct.ean;
          targetProduct.ean = ep.ean;
          eanIndex[ep.ean] = targetProduct;
          delete eanIndex[oldEan];
          for (const sp of seed.store_products) {
            for (const item of sp.items) {
              if (item.ean === oldEan) item.ean = ep.ean;
            }
          }
          upgradedFromSynthetic++;
        }
      }
    }

    // ── 2. Match por fuzzy DESLIGADO — causava false positives perigosos ──
    // Caso 'Effaclar Duo +M' a ser fundido com 'Effaclar Duo+' mostrou que
    // o fuzzy 0.65 + Jaccard agrupa produtos da mesma linha que NÃO são
    // o mesmo SKU. Sem barcode/EAN público no Shopify (Farmácia.pt),
    // só podemos confiar no fingerprint exacto. Produtos sem match exacto
    // entram como novos (preferimos catálogo ligeiramente inflado a preços
    // errados a apresentar ao utilizador).
    //
    // (manter o código abaixo comentado para referência caso queiramos
    //  reactivar com threshold ≥0.90 + signature tokens no futuro)
    //
    // if (!targetProduct) {
    //   const fz = fuzzyMatch(ep, productsByBrand[normalizeBrand(ep.brand)] || [], 0.65);
    //   if (fz) { targetProduct = fz.product; matchedByFuzzy++; }
    // }

    // ── 2b. O URL já é oferta desta loja → é esse o produto (não criar outra vez;
    //      ver scripts/lib/produto-por-url.js) ──
    if (!targetProduct) { const viaUrl = produtoPorUrl(ep.url); if (viaUrl) { targetProduct = viaUrl; matchedByUrl++; } }

    // ── 3. Não match → criar como novo (preferir EAN real Farmácia.pt) ──
    if (!targetProduct) {
      const newEan = isRealEan(ep.ean) ? ep.ean : syntheticEan(ep);
      // Se já existe com este EAN/slug, reusa.
      if (eanIndex[newEan]) {
        targetProduct = eanIndex[newEan];
      } else {
        targetProduct = {
          ean: newEan,
          name: ep.name,
          brand: displayBrand(ep.brand) || ep.brand,
          category: ep.category === 'haircare' ? 'hair' : ep.category,
          image_url: ep.image_url || null,
          _source: 'farmaciapt-catalog',
        };
        marcarNovo(targetProduct, STORE_SLUG, temCodigo(ep));   // produto novo: só aparece no site com uma 2.ª loja
        seed.products.push(targetProduct);
        eanIndex[newEan] = targetProduct;
        const newFp = productFingerprint(ep);
        if (newFp && !fpIndex[newFp]) fpIndex[newFp] = targetProduct;
        createdNew++;
      }
    } else {
      // Match: enriquece campos em falta sem sobrescrever (sticky)
      if (!targetProduct.image_url && ep.image_url) targetProduct.image_url = ep.image_url;
    }

    // ── Upsert da oferta Farmácia.pt com variant merge ──
    // upsertStoreItem trata da união de variantes: se já existe um item
    // Farmácia.pt para este EAN, mantém variantes antigas + acrescenta novas.
    // Para Farmácia.pt o "produto" do Shopify geralmente é 1 variante (volume).
    const added = { value: 0 }, updated = { value: 0 };
    const result = upsertStoreItem(
      { storeSp: efSp, itemByEan: efItemByEan, addedCounter: added, updatedCounter: updated },
      targetProduct.ean, ep, efData.scraped_at
    );
    if (result.action === 'added') storeProductsAdded++;
    else storeProductsUpdated++;
  }

  console.log('══════ Resumo da integração ══════');
  console.log(`  Match por fingerprint exacto:           ${matchedByFp}`);
  console.log(`  Match por fuzzy (mesma marca + Jaccard):${matchedByFuzzy}`);
  console.log(`  Match pelo URL da oferta existente: ${matchedByUrl}`);
  console.log(`  Produtos novos criados:                 ${createdNew}`);
  console.log(`  Farmácia.pt store_products:               +${storeProductsAdded} adicionados, ${storeProductsUpdated} actualizados`);
  console.log('');
  console.log(`  Produtos seed antes: ${productsBefore}`);
  console.log(`  Produtos seed agora: ${seed.products.length}`);
  console.log(`  Δ: +${seed.products.length - productsBefore}`);

  if (fuzzySamples.length) {
    console.log(`\n══════ Amostra de fuzzy matches (validar manualmente) ══════`);
    fuzzySamples.forEach((s, i) => {
      console.log(`  ${i+1}. score=${s.score}`);
      console.log(`     EF:   ${s.ef}`);
      console.log(`     SEED: ${s.seed}`);
    });
  }

  // Stats — ofertas Farmácia.pt agora vs antes
  console.log(`\n  Ofertas Farmácia.pt totais: ${efSp.items.length}`);
  const withDiscount = efSp.items.filter(i => i.previous_price && i.previous_price > i.price).length;
  console.log(`    com desconto activo:   ${withDiscount}`);

  if (DRY_RUN) {
    console.log('\n[DRY-RUN] Nada escrito.');
    return;
  }

  fs.writeFileSync(SEED_BUNDLE, JSON.stringify(seed), 'utf8');
  console.log(`\n✓ Escrito ${SEED_BUNDLE.replace(ROOT, '.')} (${(fs.statSync(SEED_BUNDLE).size / 1024).toFixed(0)} KB)`);

  // Pós-processo: dedup-audit catch-all
  console.log('\n▶ A correr dedup-audit (catch-all)...');
  const dedup = spawnSync('node', [path.join(ROOT, 'scripts', 'dedup-audit.js'), '--apply'], {
    cwd: ROOT, stdio: 'inherit',
  });
  if (dedup.status !== 0) {
    console.warn('⚠ dedup-audit falhou — continuar mesmo assim.');
  }

  console.log('\n▶ dedup-store-url (dups cross-língua mesma URL de loja)...');
  const du = spawnSync('node', [path.join(ROOT, 'scripts', 'dedup-store-url.js'), '--apply', '--no-inject'], { cwd: ROOT, stdio: 'inherit' });
  if (du.status !== 0) console.warn('⚠ dedup-store-url falhou — continuar.');

  console.log('\n▶ normalize-brand-display (unificar capitalização de marcas)...');
  const nb = spawnSync('node', [path.join(ROOT, 'scripts', 'normalize-brand-display.js'), '--apply', '--no-inject'], { cwd: ROOT, stdio: 'inherit' });
  if (nb.status !== 0) console.warn('⚠ normalize-brand-display falhou — continuar.');

  console.log('\n▶ backfill-descriptions (propagar descricoes raw→seed)...');
  const bf = spawnSync('node', [path.join(ROOT, 'scripts', 'backfill-descriptions.js')], { cwd: ROOT, stdio: 'inherit' });
  if (bf.status !== 0) console.warn('⚠ backfill-descriptions falhou — continuar.');

  // Pós-processo: resgate cross-store por CNP (synth→real, regra anti-over-merge)
  console.log('\n▶ apply-cnp-merge (resgate por CNP)...');
  if (spawnSync('node', [path.join(ROOT, 'scripts', 'apply-cnp-merge.js'), '--apply'], { cwd: ROOT, stdio: 'inherit' }).status !== 0) console.warn('⚠ apply-cnp-merge falhou — continuar.');

  retirarProdutosNovosNoFicheiro(SEED_BUNDLE, STORE_SLUG);   // produtos novos: escondidos até 2.ª loja; sem código e sozinhos saem
  console.log('\n▶ Re-injectando no demo.html + index.html...');
  const r = spawnSync('node', [path.join(ROOT, 'scripts', 'inject-seed-into-demo.js')], {
    cwd: ROOT, stdio: 'inherit',
  });
  if (r.status === 0) {
    console.log('\n✅ Integração Farmácia.pt completa.');
  }
})();
