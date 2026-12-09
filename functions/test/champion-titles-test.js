// Ranking de títulos pelo SERVIDOR (item 53, 09/12/2026: "o título de alguns jogadores não está sendo somado corretamente").
// QUALQUER jogador da liga registra os campeões de um campeonato em andamento, mas o Ranking de títulos (player_titles) as regras só deixam o ADMIN gravar. Caso real de 08/12/2026: o campeonato
// foi finalizado e a lista de campeões ficou gravada, mas o Ranking ficou sem 4 dos 5 títulos. Agora o servidor (gatilho syncChampionTitles, em functions/index.js, com a conta de
// functions/champion-titles.js) completa o Ranking quando a lista de campeões ACABOU de ser registrada.
// Confere: (1) a conta do servidor é a MESMA do app (titlesFixDoc, titlesExpected e playerKey do index.html, fatiados e executados) em milhares de casos sorteados; (2) quando o gatilho age
// (só no registro, nunca na edição do histórico, no plano gratuito, sem lista ou sem data); (3) a transação (todas as leituras antes das gravações, tudo ou nada, só o Ranking, sem título em dobro,
// total antigo preservado, plano gratuito, lista mudada enquanto esperava, lista enorme); (4) o gatilho de verdade, carregado do index.js (espera de 5 s, app antigo gravando durante a espera,
// app antigo gravando DEPOIS e a "🧮 Conferir os títulos" acertando); (5) o CI e o código.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8').replace(/\r\n/g, '\n');
const html = read('index.html'), indexJs = read('functions/index.js'), ci = read('.github/workflows/ci.yml');
const lib = require('../champion-titles');

let fails = 0, finished = false;
process.on('exit', () => { if (!finished) { process.stdout.write('\nFALHOU: o teste parou no meio (uma promessa nunca terminou; o Node sairia com código 0 sem esta rede de segurança)\n'); process.exitCode = 1; } });
const check = (label, cond, extra) => {
  if (!cond) fails++;
  console.log((cond ? 'OK   ' : 'FAIL ') + label + (cond ? '' : '\n     ' + JSON.stringify(extra)));
};
function slice(from, to) {
  const a = html.indexOf(from);
  const b = html.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('marcador não encontrado no index.html: ' + from + ' … ' + to);
  return html.slice(a, b);
}
// o código REAL do app: playerKey, champW, titlesExpected, titlesFixDoc e titlesAudit
const clientCode = [slice('const playerKey =', '\n\n'), slice('const champW = w =>', '\n'), slice('function titlesExpected(', 'function openTitlesCheck(')].join('\n');
const client = new Function(clientCode + '\nreturn { playerKey, champW, titlesExpected, titlesFixDoc, titlesAudit };')();

const J = JSON.stringify;
const clone = x => JSON.parse(J(x));
const canon = v => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : (typeof v === 'number' && Number.isNaN(v) ? 'NaN' : v));
const same = (a, b) => J(canon(a)) === J(canon(b));
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const shuffle = (r, arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const CH = id => 'leagues/L1/championships/' + id;
const TT = key => 'leagues/L1/player_titles/' + key;
const ENTRY = (champId, date, team, weight = 1) => ({ date, weight, team, champId });
const TDOC = (name, entries, extra = {}) => ({ name, titles: entries.reduce((s, e) => s + e.weight, 0), last_date: entries.reduce((d, e) => (e.date > d ? e.date : d), ''), entries, ...extra });
const P = (name, weight = 1) => ({ name, weight });
const DONE = (players, extra = {}) => ({ id: 'cC', status: 'completed', date: '2026-12-08', champion: 'preto', champion_players: players, ...extra });
const OPEN = (extra = {}) => ({ id: 'cC', status: 'active', date: '2026-12-08', champion: null, champion_players: null, ...extra });
const REAL = () => ({ // o Ranking de 09/12/2026: do campeonato de 08/12 só o Marcelo tem o título
  [CH('cC')]: DONE([P('Xande'), P('Marcelo'), P('Lucas'), P('Diego'), P('Beto')]),
  [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul', 0.5)]),
  [TT('ana')]: TDOC('Ana', [ENTRY('cA', '2026-09-18', 'azul'), ENTRY('cB', '2026-11-24', 'verde')]),
  [TT('diego')]: TDOC('Diego', [ENTRY('cB', '2026-11-24', 'verde')]),
  [TT('lucas')]: TDOC('Lucas', [ENTRY('cB', '2026-11-24', 'verde')], { legado: 'campo-a-mais' }),
  [TT('marcelo')]: TDOC('Marcelo', [ENTRY('cC', '2026-12-08', 'preto')]),
});

// Um banco de mentira com TRANSAÇÃO de verdade (como o Admin SDK): ler depois de gravar é erro; as gravações só valem se a função termina e a gravação final não falha; "update" de um documento
// que não existe falha; "set" troca o documento e "update" troca só os campos dados.
function makeDb(init = {}) {
  const store = new Map(Object.entries(init).map(([k, v]) => [k, clone(v)]));
  const log = { tx: 0, reads: [], commits: [] };
  const ctl = { failCommit: false, retries: 0 };
  const snapOf = p => ({ exists: store.has(p), data: () => (store.has(p) ? clone(store.get(p)) : undefined) });
  const db = {
    doc: p => ({ path: p }),
    async runTransaction(fn) {
      log.tx++;
      let writes = [], result;
      for (let attempt = 0; attempt <= ctl.retries; attempt++) { // conflito com outra gravação: o Firestore roda a função de novo, e só a última rodada vale
        writes = []; let wrote = false;
        const tx = {
          get: async r => { if (wrote) throw new Error('leitura depois de gravar'); log.reads.push(r.path); return snapOf(r.path); },
          set: (r, d) => { wrote = true; writes.push(['set', r.path, clone(d)]); },
          update: (r, d) => { wrote = true; writes.push(['update', r.path, clone(d)]); },
        };
        result = await fn(tx);
      }
      if (ctl.failCommit) throw new Error('sem conexão');
      for (const [op, p, d] of writes) {
        if (op === 'update' && !store.has(p)) throw new Error('NOT_FOUND: update de um documento que não existe (como no Firestore de verdade)');
        store.set(p, op === 'set' ? d : { ...store.get(p), ...d });
      }
      log.commits.push(writes);
      return result;
    },
  };
  return { db, store, log, ctl };
}
const run = (W, champId = 'cC') => lib.syncChampionTitles(W.db, { leagueId: 'L1', champId });
const writesOf = W => W.log.commits.flat();
const wlabel = w => w[0] + ' ' + w[1].split('/').pop();

(async () => {
  // ══ 1. A CONTA DO SERVIDOR É A MESMA DO APP ═══════════════════════════════════════════════════════════════════════════════
  const NAMES = ['Ana', 'ÁNA', 'Beto', 'João Pé', 'joao  pe', ' José ', 'Zé-Maria', 'ç', 'Åsa', 'ñandú', "D'Artagnan", 'A B', 'a_b', '你好', 'x'.repeat(100), '', '  ', '###'];
  check('a chave do jogador (playerKey) é a mesma do app em 18 nomes difíceis (acento, maiúscula, espaços, símbolos, 100 letras, chinês, vazio)', NAMES.every(n => lib.playerKey(n) === client.playerKey(n)), NAMES.filter(n => lib.playerKey(n) !== client.playerKey(n)));
  check('o peso do campeão (champW) é o mesmo do app: 0,5 só quando é 0,5 (número ou texto), qualquer outra coisa vale 1', [1, 0.5, '0.5', 0, 2, 7, 'x', null, undefined, NaN, true, -0.5].every(w => lib.champW(w) === client.champW(w)), [1, 0.5, '0.5', 0, 2, 7, 'x', null, undefined, NaN, true, -0.5].filter(w => lib.champW(w) !== client.champW(w)));

  const DATES = ['2026-01-10', '2026-09-18', '2026-11-24', '2026-12-08', '2027-01-01'], TEAMS = ['azul', 'verde', 'preto'], CHAMPS = ['c1', 'c2', 'c3', 'c4'];
  const WEIGHTS = [1, 0.5, 1, 0.5, 'x', undefined, 7, '0.5', 0];
  const r = rng(53);
  const entry = (rr, withId) => { const e = { date: pick(rr, DATES), weight: pick(rr, WEIGHTS), team: pick(rr, TEAMS) }; if (withId) e.champId = pick(rr, CHAMPS); return e; };
  const diffs = []; let mutated = 0, changedCount = 0;
  const N = 6000;
  for (let i = 0; i < N; i++) {
    const ids = shuffle(r, CHAMPS).slice(0, 1 + Math.floor(r() * 3));
    const expected = { name: pick(r, ['Ana', 'Beto', 'João Pé']), entries: ids.map(id => ({ date: pick(r, DATES), weight: pick(r, [1, 0.5]), team: pick(r, TEAMS), champId: id })) };
    let doc = null;
    if (r() < 0.25) { // o documento já tem o título de cada campeonato esperado (e talvez outros): o caminho de "nada a acertar"
      const entries = [...expected.entries.map(e => ({ ...e })), ...Array.from({ length: Math.floor(r() * 3) }, () => ({ ...entry(r, false), weight: pick(r, [1, 0.5]) }))];
      doc = { name: 'Ana', titles: entries.reduce((s, e) => s + e.weight, 0), last_date: entries.reduce((d, e) => (e.date > d ? e.date : d), ''), entries };
    } else if (r() > 0.2) {
      const entries = Array.from({ length: Math.floor(r() * 6) }, () => entry(r, r() > 0.4));
      const sum = entries.reduce((s, e) => s + client.champW(e.weight), 0);
      doc = {};
      if (r() > 0.2) doc.name = pick(r, ['Ana', 'Beto', 'João Pé', 'Outro Nome']);
      const t = pick(r, ['none', 'nan', 'text', 'sum', 'sum', 'sum', 'more', 'zero', 'half']);
      if (t === 'nan') doc.titles = NaN; else if (t === 'text') doc.titles = '2'; else if (t === 'sum') doc.titles = sum; else if (t === 'more') doc.titles = sum + 2; else if (t === 'zero') doc.titles = 0; else if (t === 'half') doc.titles = sum + 0.5;
      if (r() > 0.3) doc.last_date = pick(r, ['', ...DATES]);
      if (r() > 0.1) doc.entries = entries;
    }
    const docBefore = J(canon(doc)), expBefore = J(canon(expected));
    const a = client.titlesFixDoc(expected, doc), b = lib.fixDoc(expected, doc);
    if (!same(a, b) && diffs.length < 3) diffs.push({ expected, doc, app: a, servidor: b });
    if (J(canon(doc)) !== docBefore || J(canon(expected)) !== expBefore) mutated++;
    if (b.changed) changedCount++;
  }
  check(`fixDoc do servidor = titlesFixDoc do app em ${N} casos sorteados (documento ausente, sem entradas, total inválido ou maior que as entradas, peso trocado, entrada repetida, registro antigo sem champId, última data) — mesmo "changed", mesmas notas, mesmo documento`, diffs.length === 0, diffs);
  check('nenhum dos dois altera o documento nem o esperado que recebe (cópia, sem mexer no que veio do banco)', mutated === 0, mutated);
  check('o sorteio é variado de verdade: há mais de 500 casos que pedem mudança e mais de 500 que não pedem nada, ou seja, os dois lados da conta foram exercitados', changedCount > 500 && N - changedCount > 500, { changedCount, N });

  const dExp = [];
  for (let i = 0; i < 3000; i++) {
    const nm = () => pick(r, ['Ana', ' ana ', 'ANA', 'João Pé', 'joao pe', 'Beto', 'Zé']);
    const list = Array.from({ length: Math.floor(r() * 6) }, () => pick(r, [{ name: nm(), weight: pick(r, WEIGHTS) }, { name: nm(), weight: 1 }, { name: nm(), weight: 0.5 }, null, { weight: 1 }, P(''), P('   ')]));
    const champ = { id: 'cX', status: pick(r, ['completed', 'completed', 'completed', 'active']), date: pick(r, DATES), champion: pick(r, TEAMS), champion_players: list, freeMode: pick(r, [undefined, false, false, true]) };
    const app = client.titlesExpected([champ]);
    const srv = new Map(lib.expectedFor(champ.id, champ).map(x => [x.key, { name: x.name, entries: [x.entry] }]));
    if (!same([...app.entries()].sort(), [...srv.entries()].sort()) && dExp.length < 3) dExp.push({ champ, app: [...app.entries()], servidor: [...srv.entries()] });
  }
  check('expectedFor do servidor = titlesExpected do app em 3000 campeonatos sorteados (em andamento, plano gratuito, lista vazia, jogador repetido com acento ou maiúscula, nome em branco, entrada nula, peso estranho)', dExp.length === 0, dExp);

  check('o servidor também não conta (e o app não grava sem data) campeonato sem data, sem time campeão ou com time que não é texto: nada é esperado', lib.expectedFor('c', DONE([P('Ana')], { date: undefined })).length === 0 && lib.expectedFor('c', DONE([P('Ana')], { date: '' })).length === 0 && lib.expectedFor('c', DONE([P('Ana')], { champion: null })).length === 0 && lib.expectedFor('c', DONE([P('Ana')], { champion: '' })).length === 0 && lib.expectedFor('c', DONE([P('Ana')], { champion: 5 })).length === 0 && lib.expectedFor('c', undefined).length === 0 && lib.expectedFor('c', null).length === 0, null);
  check('expectedFor: o mesmo jogador duas vezes ("Ana", " ana ", "ANA") conta uma vez, com o PRIMEIRO peso e o nome aparado; linha em branco e nome só com símbolos ficam de fora', J(lib.expectedFor('cZ', DONE([P(' Ana ', 0.5), P('ANA'), P('  '), P('###'), P('Beto')]))) === J([{ key: 'ana', name: 'Ana', entry: ENTRY('cZ', '2026-12-08', 'preto', 0.5) }, { key: 'beto', name: 'Beto', entry: ENTRY('cZ', '2026-12-08', 'preto', 1) }]), lib.expectedFor('cZ', DONE([P(' Ana ', 0.5), P('ANA'), P('  '), P('###'), P('Beto')])));

  // ══ 2. QUANDO O GATILHO AGE ═══════════════════════════════════════════════════════════════════════════════════════════════
  const L = [P('Beto')];
  const sync = lib.shouldSync;
  check('registro: o campeonato estava em andamento (sem lista) e passou a finalizado com a lista → age', sync(OPEN(), DONE(L)) === true && sync(OPEN({ champion_players: [] }), DONE(L)) === true && sync(undefined, DONE(L)) === true && sync(null, DONE(L)) === true, null);
  check('registro de um campeonato já finalizado mas SEM lista (registro velho) → age (a lista acaba de ser registrada)', sync(DONE(null), DONE(L)) === true && sync(DONE([]), DONE(L)) === true);
  check('edição do histórico (já tinha a lista: tira, põe ou troca o peso) → NÃO age: isso só o admin muda e o app dele acerta o Ranking na própria transação', sync(DONE(L), DONE([P('Beto'), P('Ana')])) === false && sync(DONE(L), DONE([P('Beto', 0.5)])) === false && sync(DONE(L), DONE([P('Ana')])) === false && sync(DONE(L), DONE(L, { champion: 'azul' })) === false);
  check('qualquer outra gravação do campeonato (um gol, um placar, a votação) depois de finalizado, com a lista já registrada, não age', sync(DONE(L), DONE(L, { voting: { openedAt: 'T' } })) === false && sync(DONE(L, { matches: [] }), DONE(L, { matches: [{ id: 'm1' }] })) === false);
  check('campeonato em andamento (gol, placar, convocação) não age', sync(OPEN(), OPEN({ matches: [{ id: 'm1' }] })) === false && sync(undefined, OPEN()) === false && sync(OPEN({ status: 'preset' }), OPEN()) === false);
  check('plano gratuito não conta no Ranking: não age', sync(OPEN({ freeMode: true }), DONE(L, { freeMode: true })) === false);
  check('campeonato apagado (depois = nada) ou finalizado sem lista, sem time campeão ou sem data: não age', sync(DONE(L), undefined) === false && sync(OPEN(), DONE(null)) === false && sync(OPEN(), DONE([])) === false && sync(OPEN(), DONE(L, { champion: null })) === false && sync(OPEN(), DONE(L, { date: undefined })) === false && sync(OPEN(), DONE('Beto')) === false && sync(OPEN(), DONE({ 0: P('Beto') })) === false);
  check('reabrir e finalizar de novo (depois já tinha a lista mas o "antes" estava em andamento) age, e é seguro: o título é identificado pelo champId e não soma em dobro', sync(OPEN({ champion_players: L, champion: 'preto' }), DONE(L)) === true);

  // ══ 3. A TRANSAÇÃO ════════════════════════════════════════════════════════════════════════════════════════════════════════
  const W1 = makeDb(REAL());
  const antes1 = clone([...W1.store.entries()]);
  const r1 = await run(W1);
  check('o caso real de 08/12/2026: devolve 5 jogadores na lista e 4 gravados (Marcelo já tinha o título), sem cortar a lista', J(r1) === J({ skipped: false, players: 5, written: 4, truncated: false }), r1);
  check('...o Ranking fica certo: Beto ½ → 1½, Diego 1 → 2, Lucas 1 → 2 e Xande, que nem tinha documento, nasce com 1 (nome, total, última data e a entrada de 08/12 do time preto)', W1.store.get(TT('beto')).titles === 1.5 && W1.store.get(TT('diego')).titles === 2 && W1.store.get(TT('lucas')).titles === 2 && J(W1.store.get(TT('xande'))) === J({ name: 'Xande', titles: 1, last_date: '2026-12-08', entries: [ENTRY('cC', '2026-12-08', 'preto', 1)] }) && W1.store.get(TT('beto')).last_date === '2026-12-08', [...W1.store.entries()]);
  check('...as entradas antigas continuam (Beto: a de ½ de 18/09 e a nova) e cada um ganha UMA entrada de 08/12', J(W1.store.get(TT('beto')).entries) === J([ENTRY('cA', '2026-09-18', 'azul', 0.5), ENTRY('cC', '2026-12-08', 'preto', 1)]) && W1.store.get(TT('lucas')).entries.filter(e => e.champId === 'cC').length === 1 && W1.store.get(TT('diego')).entries.length === 2);
  check('...quem já tinha documento é ATUALIZADO (update), não trocado por outro: um campo a mais que o documento do Lucas tinha ("legado") continua lá', W1.store.get(TT('lucas')).legado === 'campo-a-mais' && W1.store.get(TT('lucas')).titles === 2, W1.store.get(TT('lucas')));
  check('...Ana e Marcelo, que já estavam certos, e o campeonato não são tocados (nenhuma gravação neles)', same(W1.store.get(TT('ana')), antes1.find(([k]) => k === TT('ana'))[1]) && same(W1.store.get(TT('marcelo')), antes1.find(([k]) => k === TT('marcelo'))[1]) && same(W1.store.get(CH('cC')), antes1.find(([k]) => k === CH('cC'))[1]) && writesOf(W1).every(w => w[1].startsWith('leagues/L1/player_titles/')), writesOf(W1).map(wlabel));
  check('...é UMA transação, as gravações seguem a ordem da lista (Xande novo é "set", os outros "update": um update de documento que não existe falharia) e as leituras vêm antes (o banco de mentira recusa o contrário): o campeonato e depois cada campeão', W1.log.tx === 1 && W1.log.commits.length === 1 && J(writesOf(W1).map(wlabel)) === J(['set xande', 'update lucas', 'update diego', 'update beto']) && J(W1.log.reads) === J([CH('cC'), TT('xande'), TT('marcelo'), TT('lucas'), TT('diego'), TT('beto')]), { writes: writesOf(W1).map(wlabel), reads: W1.log.reads });

  const r2 = await run(W1);
  check('rodar de novo não muda nada (idempotente): 5 jogadores, 0 gravados, nenhuma gravação na transação e o Ranking igual', J(r2) === J({ skipped: false, players: 5, written: 0, truncated: false }) && writesOf(W1).length === 4 && W1.log.commits.length === 2 && W1.log.commits[1].length === 0, { r2, commits: W1.log.commits.map(c => c.length) });

  const W2 = makeDb(REAL()); W2.ctl.failCommit = true;
  let err2 = null; try { await run(W2); } catch (e) { err2 = e; }
  check('se a gravação falha (sem conexão) NADA é gravado: nem o Beto, nem o Diego, nem o Xande; o erro sobe (o gatilho registra a falha)', !!err2 && /sem conexão/.test(err2.message) && J([...W2.store.entries()]) === J(Object.entries(REAL()).map(([k, v]) => [k, clone(v)])) && W2.log.commits.length === 0, err2 && err2.message);
  W2.ctl.failCommit = false; const r2b = await run(W2);
  check('...e numa nova tentativa tudo entra de uma vez (4 gravados)', r2b.written === 4 && W2.store.get(TT('xande')).titles === 1 && W2.store.get(TT('beto')).titles === 1.5);
  const W3 = makeDb(REAL()); W3.ctl.retries = 1; const r3 = await run(W3);
  check('se a transação roda de novo por conflito com outra gravação, a conta recomeça: só a última rodada grava (4 gravações, não 8) e o resultado é o mesmo', r3.written === 4 && W3.log.commits[0].length === 4 && W3.store.get(TT('beto')).titles === 1.5, { r3, writes: W3.log.commits[0].length });

  const W4 = makeDb({ ...REAL(), [CH('cC')]: DONE([P('Xande'), P('Beto')], { freeMode: true }) }); const r4 = await run(W4);
  check('campeonato do plano gratuito: não mexe no Ranking (nem lê os documentos de títulos)', r4.skipped === true && r4.written === 0 && writesOf(W4).length === 0 && J(W4.log.reads) === J([CH('cC')]) && !W4.store.has(TT('xande')));
  const W5 = makeDb({ [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul')]) }); const r5 = await run(W5);
  check('campeonato que não existe mais (apagado enquanto o gatilho esperava): nada é feito', r5.skipped === true && writesOf(W5).length === 0 && W5.store.get(TT('beto')).titles === 1);
  const W6 = makeDb({ ...REAL(), [CH('cC')]: OPEN({ champion_players: [P('Xande')], champion: 'preto' }) }); const r6 = await run(W6);
  check('campeonato que voltou a "em andamento" enquanto o gatilho esperava: nada é feito', r6.skipped === true && writesOf(W6).length === 0 && !W6.store.has(TT('xande')));
  const W7 = makeDb({ ...REAL(), [CH('cC')]: DONE([P('Beto'), P('Lucas')]) }); const r7 = await run(W7);
  check('a lista é lida DE NOVO dentro da transação: se o admin mudou a lista enquanto o gatilho esperava (agora só Beto e Lucas), vale a lista de agora e Xande não ganha título', r7.players === 2 && r7.written === 2 && !W7.store.has(TT('xande')) && W7.store.get(TT('beto')).titles === 1.5 && W7.store.get(TT('lucas')).titles === 2 && W7.store.get(TT('diego')).titles === 1);

  const W8 = makeDb({ [CH('cC')]: DONE([P(' Ana ', 0.5), P('ANA'), P(''), P('###'), P('Beto', 7), P('joão  pé')]), [TT('joao_pe')]: TDOC('João Pé', [ENTRY('cA', '2026-09-18', 'azul')]) }); const r8 = await run(W8);
  check('jogador repetido na lista ("Ana", "ANA") ganha UM título (o do primeiro, ½); linha em branco e nome só com símbolos ficam de fora; peso estranho (7) vale 1; quem já tem documento ("João Pé" escrito "joão  pé" na lista) mantém o nome do Ranking', r8.players === 3 && r8.written === 3 && W8.store.get(TT('ana')).titles === 0.5 && W8.store.get(TT('ana')).entries.length === 1 && W8.store.get(TT('beto')).titles === 1 && W8.store.get(TT('joao_pe')).name === 'João Pé' && W8.store.get(TT('joao_pe')).titles === 2 && W8.store.size === 4, [...W8.store.keys()]);
  const W9 = makeDb({ [CH('cC')]: DONE([P('Ana')]), [TT('ana')]: { name: 'Ana', titles: 3, last_date: '2026-11-24', entries: [ENTRY('cB', '2026-11-24', 'verde')] } }); await run(W9);
  check('um total que as entradas não explicam (3 guardados, 1 só nas entradas: registro muito antigo) NÃO é jogado fora: o título entra e o total vira 4, não 2', W9.store.get(TT('ana')).titles === 4 && W9.store.get(TT('ana')).entries.length === 2);
  const W10 = makeDb({ [CH('cC')]: DONE([P('Ana')]), [TT('ana')]: TDOC('Ana', [ENTRY('cC', '2026-12-08', 'preto', 0.5), ENTRY('cB', '2026-11-24', 'verde'), ENTRY('cC', '2026-12-08', 'preto', 1)]) }); await run(W10);
  check('o título deste campeonato que já está no documento com peso errado ou repetido é acertado e não somado de novo (½ + 1 + 1 = 2½ vira 2: sobra uma entrada do campeonato, a de peso 1)', W10.store.get(TT('ana')).entries.filter(e => e.champId === 'cC').length === 1 && W10.store.get(TT('ana')).entries.find(e => e.champId === 'cC').weight === 1 && W10.store.get(TT('ana')).titles === 2, W10.store.get(TT('ana')));
  const W11 = makeDb({ [CH('cC')]: DONE(Array.from({ length: 250 }, (_, i) => P('Jogador ' + i))) }); const r11 = await run(W11);
  check('uma lista enorme (250 campeões) é cortada no teto de 200, e o retorno avisa (o limite de uma transação é 500 operações)', lib.MAX_PLAYERS === 200 && r11.players === 200 && r11.written === 200 && r11.truncated === true && W11.store.has(TT('jogador_199')) && !W11.store.has(TT('jogador_200')), r11);
  const W12 = makeDb({ [CH('cC')]: DONE(Array.from({ length: 200 }, (_, i) => P('Jogador ' + i))) }); const r12 = await run(W12);
  check('com exatamente 200 campeões não corta nada', r12.players === 200 && r12.written === 200 && r12.truncated === false);

  // ══ 4. O GATILHO DE VERDADE (carregado do index.js) ═══════════════════════════════════════════════════════════════════════
  let current = makeDb({});
  const fakeDb = { doc: p => current.db.doc(p), runTransaction: fn => current.db.runTransaction(fn) };
  const adminMock = { initializeApp() {}, firestore: () => fakeDb, messaging: () => ({}), storage: () => ({ bucket: () => ({ name: 'seriebaceoma.firebasestorage.app' }) }) };
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'firebase-functions/v2/firestore') return { onDocumentWritten: (p, h) => h };
    if (request === 'firebase-functions/v2/scheduler') return { onSchedule: (p, h) => h };
    if (request === 'firebase-admin') return adminMock;
    if (request === 'firebase-functions') return { logger: { info() {}, warn() {}, error() {} } };
    if (request === 'firebase-admin/firestore') return { FieldValue: { increment: n => ({ __increment: n }), delete: () => ({ __delete: true }) }, FieldPath: class {} };
    if (request === 'firebase-functions/v2/https') return { onCall: (o, h) => h, onRequest: (o, h) => h, HttpsError: class extends Error { constructor(code, message) { super(message); this.code = code; } } };
    if (request === 'firebase-functions/params') return { defineSecret: () => ({ value: () => '' }) };
    if (request === '@google-cloud/firestore') return { v1: { FirestoreAdminClient: class { databasePath(p, d) { return `projects/${p}/databases/${d}`; } async exportDocuments() { return [{ name: 'op-fake' }]; } } } };
    if (request === 'mercadopago') return { MercadoPagoConfig: class {}, PreApproval: class {}, Preference: class {}, Payment: class {}, WebhookSignatureValidator: class { static validate() {} } };
    return origLoad.call(this, request, ...rest);
  };
  const fns = require('../index.js');
  Module._load = origLoad;
  check('o index.js exporta o gatilho syncChampionTitles (uma função de verdade)', typeof fns.syncChampionTitles === 'function');

  const realSetTimeout = global.setTimeout, realLog = console.log;
  const timers = [], logs = [];
  const fakeTimers = { on() { timers.length = 0; logs.length = 0; global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return 0; }; console.log = (...a) => { logs.push(a.join(' ')); }; }, off() { global.setTimeout = realSetTimeout; console.log = realLog; } };
  const evt = (before, after, params = { leagueId: 'L1', champId: 'cC' }) => ({ params, data: { before: { data: () => before }, after: { data: () => after } } });
  try {
    // (a) um jogador que NÃO é admin registra os campeões: o app dele gravou só o campeonato; o servidor completa o Ranking depois da espera
    current = makeDb(REAL()); fakeTimers.on();
    const pa = fns.syncChampionTitles(evt(OPEN(), DONE([P('Xande'), P('Marcelo'), P('Lucas'), P('Diego'), P('Beto')])));
    const waited = timers.length === 1 && timers[0].ms === 5000, nothingYet = current.log.tx === 0 && writesOf(current).length === 0;
    timers[0].fn(); await pa; fakeTimers.off();
    check('registro por quem não é admin: o gatilho ESPERA 5 segundos antes de gravar (nada é lido nem gravado antes) e depois completa o Ranking: Beto 1½, Diego 2, Lucas 2, Xande 1', waited && nothingYet && current.log.tx === 1 && current.store.get(TT('beto')).titles === 1.5 && current.store.get(TT('diego')).titles === 2 && current.store.get(TT('lucas')).titles === 2 && current.store.get(TT('xande')).titles === 1 && current.store.get(TT('marcelo')).titles === 1, { waited, nothingYet, timers: timers.map(t => t.ms) });
    check('...e registra no log o que fez ("4 de 5 jogador(es) gravados")', logs.some(l => /títulos do campeonato cC em L1: 4 de 5 jogador\(es\) gravados$/.test(l)), logs);

    // (b) um app ANTIGO (aberto antes desta mudança), de um admin, ainda grava os títulos sozinho logo depois de finalizar: se isso cai DENTRO da espera, o servidor vê tudo pronto e não soma em dobro
    const oldAppWrites = (store, { champId, date, team, players }) => { // o laço do saveChampion de antes (3 de dezembro de 2026 para trás), igual: lê, soma o peso e acrescenta a entrada
      for (const p of players) {
        const key = lib.playerKey(p.name.trim()); if (!key) continue;
        const entry = { date, weight: p.weight, team, champId };
        if (store.has(TT(key))) { const d = store.get(TT(key)); const all = [...(d.entries || []), entry]; store.set(TT(key), { ...d, name: p.name.trim(), titles: (d.titles || 0) + p.weight, last_date: all.reduce((ld, e) => (e.date > ld ? e.date : ld), ''), entries: all }); }
        else store.set(TT(key), { name: p.name.trim(), titles: p.weight, last_date: date, entries: [entry] });
      }
    };
    const LIST = [P('Xande'), P('Marcelo', 0.5), P('Lucas'), P('Diego'), P('Beto')];
    const base = REAL(); delete base[TT('marcelo')];
    current = makeDb({ ...base, [CH('cC')]: DONE(LIST) }); fakeTimers.on();
    const pb = fns.syncChampionTitles(evt(OPEN(), DONE(LIST)));
    oldAppWrites(current.store, { champId: 'cC', date: '2026-12-08', team: 'preto', players: LIST }); // o app antigo grava durante a espera
    const totalsOld = ['beto', 'diego', 'lucas', 'xande', 'marcelo'].map(k => current.store.get(TT(k)).titles);
    timers[0].fn(); await pb; fakeTimers.off();
    check('app ANTIGO gravando os títulos DURANTE a espera: o servidor encontra tudo pronto (cada título já tem o champId), não grava nada e ninguém fica com título em dobro (Beto 1½, Diego 2, Lucas 2, Xande 1, Marcelo ½)', J(totalsOld) === '[1.5,2,2,1,0.5]' && writesOf(current).length === 0 && ['beto', 'diego', 'lucas', 'xande', 'marcelo'].every(k => current.store.get(TT(k)).entries.filter(e => e.champId === 'cC').length === 1) && J(['beto', 'diego', 'lucas', 'xande', 'marcelo'].map(k => current.store.get(TT(k)).titles)) === J(totalsOld), { totalsOld, writes: writesOf(current).length });

    // (c) o risco que sobra: o app antigo gravar DEPOIS do servidor (rede lenta, mais de 5 s). O título fica repetido; a "🧮 Conferir os títulos" mostra e acerta
    current = makeDb({ ...base, [CH('cC')]: DONE(LIST) }); fakeTimers.on();
    const pc = fns.syncChampionTitles(evt(OPEN(), DONE(LIST))); timers[0].fn(); await pc; fakeTimers.off();
    oldAppWrites(current.store, { champId: 'cC', date: '2026-12-08', team: 'preto', players: LIST });
    const champsC = [{ id: 'cC', status: 'completed', date: '2026-12-08', champion: 'preto', champion_players: LIST }];
    const ranksC = () => [...current.store.entries()].filter(([k]) => k.includes('/player_titles/')).map(([k, v]) => ({ id: k.split('/').pop(), ...clone(v) }));
    const rowsC = client.titlesAudit(champsC, ranksC());
    check('RISCO que sobra (documentado): se um app antigo gravar DEPOIS do servidor, o título fica repetido; a "🧮 Conferir os títulos" mostra os 5 como "título repetido" e o acerto devolve o total certo (Beto 1½, Diego 2, Lucas 2, Xande 1, Marcelo ½)', rowsC.length === 5 && rowsC.every(x => x.notes.length === 1 && x.notes[0].kind === 'dup') && J(Object.fromEntries(rowsC.map(x => [x.key, x.doc.titles]))) === J({ beto: 1.5, diego: 2, lucas: 2, marcelo: 0.5, xande: 1 }) && rowsC.every(x => x.from === x.to + (x.key === 'marcelo' ? 0.5 : 1)), rowsC.map(x => [x.key, x.from, x.to, x.notes.map(n => n.kind)]));

    // (d) o app NOVO do admin: grava o campeonato e o Ranking na mesma transação (a conta do titlesFixDoc); depois o servidor não muda nada
    const rankNew = { ...base }; const exp = client.titlesExpected([DONE(LIST, { id: 'cC' })]);
    for (const [k, e] of exp) rankNew[TT(k)] = client.titlesFixDoc(e, rankNew[TT(k)] || null).doc;
    current = makeDb({ ...rankNew, [CH('cC')]: DONE(LIST) }); const beforeD = clone([...current.store.entries()]); fakeTimers.on();
    const pd = fns.syncChampionTitles(evt(OPEN(), DONE(LIST))); timers[0].fn(); await pd; fakeTimers.off();
    check('registro pelo app do admin (campeonato e Ranking na mesma transação): o gatilho dispara, espera, vê que está tudo certo e não grava nada', writesOf(current).length === 0 && J([...current.store.entries()]) === J(beforeD), { writes: writesOf(current).map(wlabel) });

    // (e) o que NÃO deve fazer nada: nem esperar, nem abrir transação
    const tick = () => new Promise(res => setImmediate(res)); // deixa as promessas andarem (o setImmediate não é trocado pelo relógio de mentira)
    const quiet = async (label, e) => {
      current = makeDb(REAL()); fakeTimers.on();
      let threw = null, settled = false;
      fns.syncChampionTitles(e).then(() => { settled = true; }, x => { threw = x; settled = true; }); // não dá "await": se o gatilho ficar esperando o relógio, isso é uma falha e não pode pendurar o teste
      await tick(); await tick();
      const ok = settled && !threw && timers.length === 0 && current.log.tx === 0 && writesOf(current).length === 0;
      fakeTimers.off();
      check(label, ok, { settled, threw: threw && threw.message, timers: timers.length, tx: current.log.tx });
    };
    await quiet('edição do histórico pelo admin (já tinha a lista): o gatilho nem espera nem abre transação', evt(DONE([P('Beto')]), DONE([P('Beto'), P('Ana')])));
    await quiet('um gol ou placar durante o campeonato (em andamento): nada', evt(OPEN({ matches: [] }), OPEN({ matches: [{ id: 'm1' }] })));
    await quiet('campeonato do plano gratuito finalizado: nada', evt(OPEN({ freeMode: true }), DONE([P('Beto')], { freeMode: true })));
    await quiet('campeonato apagado (o "depois" não existe): nada', evt(DONE([P('Beto')]), undefined));
    await quiet('evento sem dados (nem antes nem depois): nada e sem erro', { params: { leagueId: 'L1', champId: 'cC' }, data: undefined });
    await quiet('finalizado sem lista de campeões: nada', evt(OPEN(), DONE(null)));
    await quiet('documento recém-criado ainda em andamento (sem "antes"): nada', evt(undefined, OPEN()));

    // (f) campeonato criado já finalizado, sem "antes": age
    current = makeDb({ [CH('cC')]: DONE([P('Ana')]) }); fakeTimers.on();
    const pf = fns.syncChampionTitles(evt(undefined, DONE([P('Ana')]))); const waitedF = timers.length === 1; timers[0].fn(); await pf; fakeTimers.off();
    check('documento criado já finalizado com a lista (sem "antes"): age (espera e grava o título)', waitedF && current.store.get(TT('ana')).titles === 1);

    // (g) lista enorme: o log avisa que cortou
    current = makeDb({ [CH('cC')]: DONE(Array.from({ length: 250 }, (_, i) => P('Jogador ' + i))) }); fakeTimers.on();
    const pg = fns.syncChampionTitles(evt(OPEN(), DONE(Array.from({ length: 250 }, (_, i) => P('Jogador ' + i))))); timers[0].fn(); await pg; fakeTimers.off();
    check('lista enorme: o log diz "200 de 200 jogador(es) gravados (a lista passava de 200 jogadores: o resto ficou de fora)"', logs.some(l => /200 de 200 jogador\(es\) gravados \(a lista passava de 200 jogadores: o resto ficou de fora\)$/.test(l)), logs);

    // (h) falha na gravação: o erro sobe (o Cloud Functions registra a falha) e nada fica pela metade
    current = makeDb(REAL()); current.ctl.failCommit = true; fakeTimers.on();
    const ph = fns.syncChampionTitles(evt(OPEN(), DONE([P('Xande'), P('Marcelo'), P('Lucas'), P('Diego'), P('Beto')]))); timers[0].fn();
    let errH = null; try { await ph; } catch (x) { errH = x; } fakeTimers.off();
    check('falha na gravação: o gatilho falha em voz alta (para aparecer no log do servidor) e nada fica pela metade', !!errH && /sem conexão/.test(errH.message) && current.log.commits.length === 0 && !current.store.has(TT('xande')) && current.store.get(TT('beto')).titles === 0.5, errH && errH.message);
  } finally { fakeTimers.off(); }

  // ══ 5. NO CÓDIGO E NO CI ══════════════════════════════════════════════════════════════════════════════════════════════════
  const trig = (() => { const i = indexJs.indexOf('exports.syncChampionTitles = onDocumentWritten('); return i < 0 ? '' : indexJs.slice(i, indexJs.indexOf('// ── 2. Nova cobrança avulsa', i)); })();
  check('index.js: o gatilho vigia o MESMO caminho dos outros (leagues/{leagueId}/championships/{champId}), carrega a conta de ./champion-titles e só age depois do shouldSync', /exports\.syncChampionTitles = onDocumentWritten\(\n  "leagues\/\{leagueId\}\/championships\/\{champId\}",/.test(indexJs) && /const championTitles = require\("\.\/champion-titles"\);/.test(indexJs) && /if \(!championTitles\.shouldSync\(before, after\)\) return;[\s\S]*await new Promise\(resolve => setTimeout\(resolve, CHAMPION_TITLES_WAIT_MS\)\);[\s\S]*championTitles\.syncChampionTitles\(db, \{ leagueId, champId \}\)/.test(trig) && /const CHAMPION_TITLES_WAIT_MS = 5000;/.test(indexJs), trig.slice(0, 400));
  check('index.js: o gatilho nunca grava no campeonato (só o Ranking, pela conta do módulo): sem .update( nem .set( no trecho; e só há UM gatilho com esse nome', !/\.update\(|\.set\(/.test(trig) && (indexJs.match(/exports\.syncChampionTitles/g) || []).length === 1);
  const modSrc = fs.readFileSync(path.join(__dirname, '..', 'champion-titles.js'), 'utf8');
  check('champion-titles.js: só grava em player_titles (as duas gravações usam o documento do jogador, nunca o do campeonato, que só é lido) e o laço das leituras vem antes do laço das gravações', modSrc.includes('const ref = db.doc(`leagues/${leagueId}/player_titles/${w.key}`);') && (modSrc.match(/tx\.(?:set|update)\(ref, fix\.doc\)/g) || []).length === 2 && (modSrc.match(/tx\.(?:set|update)\(/g) || []).length === 2 && modSrc.includes('tx.get(champRef)') && modSrc.indexOf('reads.push(') < modSrc.indexOf('tx.update(ref, fix.doc)'));
  const stepS = /- name: (Testes do servidor \(Ranking de títulos[^\n]*)\n\s+working-directory: functions\n\s+run: node test\/champion-titles-test\.js/.exec(ci);
  check('CI: o teste do servidor do Ranking de títulos roda (passo "Testes do servidor (Ranking de títulos …)" executando test/champion-titles-test.js, sem ": " no nome)', !!stepS && !/: /.test(stepS[1]), stepS && stepS[1]);

  console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
  finished = true;
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FALHOU com erro:', e && e.stack || e); process.exit(1); });
