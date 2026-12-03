'use strict';
// Etiqueta de origem (2026-12-03): cada integrador que cria produtos grava em `_source` o seu
// próprio nome (<loja>-catalog). A Primor e a Perfumes Club gravavam 'cocooncenter-catalog'
// (copiar-colar), e a auditoria aos produtos com uma só loja atribuía-os à loja errada.
// Sem rede. Uso: node scripts/test-etiqueta-source.cjs
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const S = __dirname;
let vistos = 0;
for (const f of fs.readdirSync(S)) {
  const m = /^integrate-(.+)-catalog\.js$/.exec(f);
  if (!m) continue;
  const texto = fs.readFileSync(path.join(S, f), 'utf8');
  for (const [, origem] of texto.matchAll(/_source:\s*'([^']+)'/g)) {
    vistos++;
    // a Bairro Saúde grava 'bairro-saude-catalog' desde o início; fica como está
    const aceites = [`${m[1]}-catalog`, ...(m[1] === 'bairro' ? ['bairro-saude-catalog'] : [])];
    assert.ok(aceites.includes(origem), `${f}: _source '${origem}' devia ser '${m[1]}-catalog'`);
  }
}
assert.ok(vistos >= 40, `só ${vistos} etiquetas encontradas: o padrão mudou?`);

// a lib partilhada usa o slug da loja
const lib = fs.readFileSync(path.join(S, 'lib', 'integrar-farmacia.js'), 'utf8');
assert.match(lib, /_source:\s*`\$\{SLUG\}-catalog`/);

console.log(`ok — ${vistos} etiquetas _source certas`);
