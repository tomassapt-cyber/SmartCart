'use strict';
// Pharmee (2026-12-02): 5 s entre pedidos, rotação com orçamento e espera quando a loja corta.
// Desde 29/11 todas as corridas foram canceladas às 2h30 (0,1 fichas/s, ~22% de erros). Sem rede.
// Uso: node scripts/test-pharmee-ritmo.cjs
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { esperarDesbloqueio } = require('./lib/leitura-alargada');
const { ordenar } = require('./lib/rotacao-leitura');

const leitor = fs.readFileSync(path.join(__dirname, 'scrape-pharmee-catalog.js'), 'utf8');
assert.match(leitor, /const DELAY_MS = args\.delay \? parseInt\(args\.delay, 10\) : 5000;/, '5 s por defeito');
const fetchPage = leitor.slice(leitor.indexOf('async function fetchPage'), leitor.indexOf('function loadCheckpoint'));
const catchDaLigacao = fetchPage.split('\n').find(l => /^\s*catch \(e\) \{ return \{ status: 'fetch_error'/.test(l));
assert.ok(catchDaLigacao, 'falha de ligação devolve logo, sem 3 tentativas seguidas');
assert.match(fetchPage, /AbortSignal\.timeout\(30000\)/, 'ligação pendurada conta como falha');
assert.match(leitor, /prepararRotacao\(\{ loja: 'pharmee'/, 'rotação: primeiro o lido há mais tempo');
assert.match(leitor, /rot\.fimDoTempo\(\)/, 'orçamento de tempo');
assert.match(leitor, /rot\.lida\(url\)/, 'a memória regista as fichas lidas');
assert.match(leitor, /esperarDesbloqueio\(/, 'espera quando a loja corta');
assert.match(leitor, /r\.http === 429 \|\| r\.http === 503/, '429/503 também contam como corte');

const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'pharmee-catalog.yml'), 'utf8');
assert.match(wf, /--delay=5000 --orcamento-min=120/, 'orçamento de 120 min num job de 150');
assert.match(wf, /actions\/cache\/restore@v4[\s\S]*key: rotacao-pharmee-/, 'memória da rotação na cache');

(async () => {
  // a espera devolve a ficha quando a loja volta (aqui ao 3.º minuto)
  let t = 0, vezes = 0;
  const d = await esperarDesbloqueio(async () => (++vezes < 3 ? { status: 'fetch_error' } : { status: 'ok' }), { agora: () => t, dormir: async ms => { t += ms; } });
  assert.equal(d.r.status, 'ok'); assert.equal(d.tentativas, 3);
  // a rotação põe à frente o que foi lido há mais tempo
  const fila = ordenar(['a', 'b', 'c'], { idadeSeed: new Map([['a', '2026-11-25'], ['b', '2026-11-20'], ['c', '2026-11-28']]), lidas: {}, url: x => x, nuncaLidasNoFim: true });
  assert.deepEqual(fila, ['b', 'a', 'c']);
  console.log('pharmee ritmo: 5 s, rotação com orçamento, espera ao corte (429/503/sem ligação) — tudo passou');
})().catch(e => { console.error(e); process.exit(1); });
