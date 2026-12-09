// Registrar os campeões e conferir o Ranking de títulos (item 53, pedido de 09/12/2026: "o título de alguns jogadores não está sendo somado corretamente").
// Caso real: o campeonato de 08/12/2026 foi finalizado e a lista de campeões ficou gravada, mas o Ranking de títulos (player_titles, que só o ADMIN grava) ficou sem o título de 4 dos 5 campeões:
// o app primeiro encerrava o campeonato e só depois gravava o Ranking, jogador por jogador, sem desfazer nada se falhasse no meio (e quem não é admin não pode gravar o Ranking).
// Regra do dono: QUALQUER jogador registra os campeões do campeonato em andamento (só mudar o histórico é do admin). Agora o admin grava o campeonato e os títulos NUMA transação; quem não é admin
// grava só o campeonato e o servidor (functions/champion-titles.js) completa o Ranking. Confere: o registrar de quem é e de quem não é admin (o banco de mentira imita as regras do Firestore), a janela e o
// botão (iguais para todos), a "🧮 Conferir os títulos" do Painel Admin (o que falta, peso trocado, entrada repetida, o total que só muda pelo que foi acertado, tudo ou nada, lotes de 100, sem mexer em quem
// está certo), o caso real de ponta a ponta (app de quem não é admin + servidor, conferido pela conferência do app), o manual, o CI e as regras do Firestore. O código do app é o REAL do index.html
// (fatiado e executado com um aplicativo falso).
const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8').replace(/\r\n/g, '\n');
const html = read('index.html'), manual = read('manual.html'), ci = read('.github/workflows/ci.yml'), rules = read('firestore.rules'), indexJs = read('functions/index.js');
const lib = require('../champion-titles'); // a conta do SERVIDOR (gatilho syncChampionTitles), para o teste de ponta a ponta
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
const escCode = slice('const esc = s =>', 'function toast(');
const keyCode = slice('const playerKey =', '\n\n');
const teamCode = slice('const T = {', 'function enabledColors()');
const fdtCode = slice('const fdt = d =>', '\n');
const defCode = slice('function defPlayers() {', 'const playerKey =');
const editCode = slice('/* ── Editar os campeões de um campeonato JÁ finalizado (item 49)', '/* ── Conferir os títulos (Painel Admin)');
const auditCode = slice('/* ── Conferir os títulos (Painel Admin)', 'async function addRegisteredPlayer(');
const mChampCode = slice('function mChamp() {', 'const esc = s =>');
const upCode = slice('function upP(i,field,val) {', 'function nextPlayerInput(i) {'); // upP, addP e removeP
const saveCode = slice('async function saveChampion() {', 'async function swapMatchesInChamp(');
const closeCode = slice('function closeModal() {', '\n\n');

const J = JSON.stringify;
const clone = x => JSON.parse(J(x));
const P = (name, weight = 1) => ({ name, weight });
const CH = id => 'leagues/L1/championships/' + id;
const TT = key => 'leagues/L1/player_titles/' + key;
const ENTRY = (champId, date, team, weight = 1) => ({ date, weight, team, champId });
const TDOC = (name, entries, extra = {}) => ({ name, titles: entries.reduce((s, e) => s + e.weight, 0), last_date: entries.reduce((d, e) => (e.date > d ? e.date : d), ''), entries, ...extra });
const PLAYERS = ['Ana', 'Beto', 'Carla', 'Diego', 'João Pé', 'Lucas', 'Marcelo', 'Xande'].map(name => ({ name, active: true }));
const ACTIVE = (o = {}) => ({ id: 'c1', status: 'active', date: '2026-12-08', format: 3, teams: ['preto', 'azul', 'verde'], champion: null, champion_players: null, matches: [], ...o });
const regModal = (players, extra = {}) => ({ type: 'champion', champion: 'preto', players, ...extra });

// Um banco de mentira com TRANSAÇÃO de verdade: as gravações só valem se a função termina e a gravação final não falha; ler depois de gravar é erro (como no Firestore).
function makeEnv({ champs, store: init, players = PLAYERS, admin = true, db = true, voting = { openedAt: 'T0', pos: ['bola'], neg: ['murcha'] } } = {}) {
  const store = new Map(Object.entries(init || { [CH('c1')]: ACTIVE() }));
  const log = { reads: [], commits: [], tx: 0 };
  const ctl = { failCommit: false, modalDuring: null, duringTx: null };
  const calls = { toasts: [], renders: 0, confirms: [] };
  const els = { 'modal-root': { innerHTML: '' }, inputs: [] };
  const snapOf = p => ({ exists: store.has(p), data: () => (store.has(p) ? clone(store.get(p)) : undefined) });
  const DB = {
    doc: p => ({ path: p }),
    async runTransaction(fn, rules = true) { // rules: o app passa pelas regras do Firestore; o servidor (Admin SDK) não
      log.tx++;
      ctl.modalDuring = st.modal ? st.modal.type : null; // o que a tela mostra enquanto a transação roda
      let writes = [], result;
      for (let attempt = 0; attempt <= (ctl.retries || 0); attempt++) { // conflito com outra gravação: o Firestore roda a função de novo, e só a última rodada vale
        writes = []; let wrote = false;
        const tx = {
          get: async r => { if (wrote) throw new Error('leitura depois de gravar'); log.reads.push(r.path); return snapOf(r.path); },
          update: (r, d) => { wrote = true; writes.push(['update', r.path, clone(d)]); },
          set: (r, d) => { wrote = true; writes.push(['set', r.path, clone(d)]); },
          delete: r => { wrote = true; writes.push(['delete', r.path]); },
        };
        result = await fn(tx);
      }
      if (ctl.duringTx) ctl.duringTx(); // outra pessoa mexe nos dados DEPOIS de lida a transação e ANTES de gravar (aqui só a ordem importa: a gravação final é tudo ou nada)
      if (ctl.failCommit) throw new Error('sem conexão');
      if (rules && !admin && writes.some(w => w[1].includes('/player_titles/'))) throw new Error('Missing or insufficient permissions.'); // as regras: o Ranking de títulos só o admin grava
      for (const [op, p, d] of writes) {
        if (op === 'update' && !store.has(p)) throw new Error('NOT_FOUND: update de um documento que não existe (como no Firestore de verdade)');
        if (op === 'delete') store.delete(p);
        else if (op === 'set') store.set(p, d);
        else store.set(p, { ...(store.get(p) || {}), ...d });
      }
      log.commits.push(writes);
      return result; // o servidor (syncChampionTitles) devolve um resumo
    },
  };
  const st = { champs: champs || [ACTIVE()], players, ranks: [], modal: null, leagueId: 'L1' };
  const env = {
    st, isAdmin: () => admin, DB: db ? DB : null, ldoc: p => DB.doc('leagues/L1/' + p),
    toast: (m, t) => { calls.toasts.push([m, t]); }, render: () => { calls.renders++; },
    confirm: msg => { calls.confirms.push(msg); return true; },
    mScore: () => '', activeChamp: () => (st.champs || []).find(c => c.status === 'active') || null, today: () => '2026-12-09',
    votingSnapshotFor: c => (voting ? { ...clone(voting), forChamp: c.id } : null),
    document: { getElementById: id => els[id] || null, querySelectorAll: () => els.inputs },
  };
  const names = Object.keys(env);
  const body = [escCode, keyCode, teamCode, fdtCode, defCode, editCode, auditCode, mChampCode, upCode, saveCode, closeCode].join('\n') + `
return { champW, championEditCheck, championEditWhy, championTitleChange, saveChampion, saveChampionEdit, openChampionEdit, mChamp, defPlayers, playerKey,
  titlesExpected, titlesFixDoc, titlesAudit, openTitlesCheck, applyTitlesCheck, mTitlesCheck, titleHalfFmt, closeModal };`;
  const api = new Function(...names, body)(...names.map(n => env[n]));
  const serverDb = { doc: DB.doc, runTransaction: fn => DB.runTransaction(fn, false) }; // o servidor (Admin SDK): não passa pelas regras
  return { api, st, store, log, ctl, calls, els, DB, serverDb };
}
const refreshRanks = e => { e.st.ranks = [...e.store.entries()].filter(([p]) => p.startsWith('leagues/L1/player_titles/')).map(([p, d]) => ({ id: p.split('/').pop(), ...clone(d) })); }; // o que o onSnapshot entrega
const writesOf = log => log.commits.flat();
const lastToast = e => (e.calls.toasts.length ? e.calls.toasts[e.calls.toasts.length - 1][0] : null);
const plain = s => s.replace(/<\/(?:td|th|tr|p|li|div|h3|h2|ul|table)>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

(async () => {
  // ══ 1. QUALQUER JOGADOR REGISTRA OS CAMPEÕES; O RANKING É COMPLETADO PELO SERVIDOR ═════════════════════════════════════════════
  const rankBase = () => ({ [CH('c1')]: ACTIVE(), [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul', 0.5)]) });
  const a1 = makeEnv({ admin: false, store: rankBase() }); a1.st.modal = regModal([P('Beto'), P('diego'), P('Lucas')]);
  await a1.api.saveChampion();
  const ca1 = a1.store.get(CH('c1'));
  check('quem NÃO é admin registra do mesmo jeito: o campeonato vira finalizado, com o time campeão e a lista (grafia do cadastro: "diego" vira "Diego"), guarda o resto como estava e abre a votação', ca1.status === 'completed' && ca1.champion === 'preto' && J(ca1.champion_players) === '[{"name":"Beto","weight":1},{"name":"Diego","weight":1},{"name":"Lucas","weight":1}]' && ca1.date === '2026-12-08' && J(ca1.teams) === '["preto","azul","verde"]' && J(ca1.voting) === '{"openedAt":"T0","pos":["bola"],"neg":["murcha"],"forChamp":"c1"}', ca1);
  check('...numa transação só, que lê e grava SÓ o campeonato: o app de quem não é admin não encosta no Ranking de títulos (as regras do Firestore só deixam o admin gravar: um documento de títulos na gravação faria tudo ser recusado)', a1.log.tx === 1 && a1.log.commits.length === 1 && J(writesOf(a1.log).map(w => w[0] + ' ' + w[1])) === J(['update ' + CH('c1')]) && J(a1.log.reads) === J([CH('c1')]), { reads: a1.log.reads, writes: writesOf(a1.log).map(w => w[1]) });
  check('...o Ranking fica como estava no app dele (Beto ½; Diego e Lucas sem documento) e a tela passa para o resumo, com um aviso verde de que os títulos entram no Ranking em instantes', a1.store.get(TT('beto')).titles === 0.5 && a1.store.get(TT('beto')).entries.length === 1 && !a1.store.has(TT('diego')) && !a1.store.has(TT('lucas')) && J(a1.st.modal) === '{"type":"champSummary","champId":"c1"}' && J(a1.calls.toasts) === J([['Campeões registrados! Os títulos entram no Ranking em instantes.', 'ok']]), { modal: a1.st.modal, toasts: a1.calls.toasts });
  const sv1 = lib.shouldSync(ACTIVE(), ca1) === true ? await lib.syncChampionTitles(a1.serverDb, { leagueId: 'L1', champId: 'c1' }) : null;
  check('o servidor reconhece esse registro (a lista acabou de ser registrada) e completa o Ranking numa transação: Beto ½ → 1½, Diego 1 e Lucas 1 (3 gravados)', J(sv1) === J({ skipped: false, players: 3, written: 3, truncated: false }) && a1.store.get(TT('beto')).titles === 1.5 && a1.store.get(TT('diego')).titles === 1 && J(a1.store.get(TT('lucas'))) === J({ name: 'Lucas', titles: 1, last_date: '2026-12-08', entries: [ENTRY('c1', '2026-12-08', 'preto', 1)] }), { sv1, ranking: [...a1.store.entries()].filter(([k]) => k.includes('player_titles')) });
  a1.st.champs = [{ id: 'c1', ...a1.store.get(CH('c1')) }]; refreshRanks(a1);
  check('a conferência do app ("🧮 Conferir os títulos"), que é independente da conta do servidor, não acha NENHUMA diferença depois do registro por quem não é admin + servidor', a1.api.titlesAudit().length === 0, a1.api.titlesAudit());
  const rr = makeEnv({ admin: false, store: rankBase() });
  let rerr = null; try { await rr.DB.runTransaction(async tx => { tx.set(rr.DB.doc(TT('lucas')), { name: 'Lucas', titles: 1, last_date: '2026-12-08', entries: [] }); }); } catch (e) { rerr = e; }
  check('o banco de mentira imita as regras de verdade: quem não é admin que tentar gravar o Ranking de títulos é recusado e nada é gravado (por isso o app dele não tenta, e o servidor, que não passa pelas regras, é quem grava)', !!rerr && /Missing or insufficient permissions/.test(rerr.message) && !rr.store.has(TT('lucas')) && rr.log.commits.length === 0, rerr && rerr.message);
  const af = makeEnv({ admin: false, store: { [CH('c1')]: ACTIVE({ freeMode: true }) }, champs: [ACTIVE({ freeMode: true })] }); af.st.modal = regModal([P('Beto')]);
  await af.api.saveChampion();
  check('quem não é admin registrando um campeonato do plano gratuito: finaliza sem o aviso do Ranking (o plano gratuito não conta no Ranking, não há o que esperar)', af.store.get(CH('c1')).status === 'completed' && af.calls.toasts.length === 0 && af.st.modal.type === 'champSummary');
  const aj = makeEnv({ admin: false, store: { ...rankBase(), [CH('c1')]: ACTIVE({ status: 'completed', champion: 'preto', champion_players: [P('Ana')] }) } }); aj.st.modal = regModal([P('Beto')]);
  await aj.api.saveChampion();
  check('quem não é admin tentando registrar um campeonato que já foi registrado: recusado, sem gravar nada, e a mensagem manda pedir a um administrador (a edição é dele)', aj.log.commits.length === 0 && /já foram registrados.*peça a um administrador.*✏️ Editar campeões/.test(lastToast(aj)) && J(aj.store.get(CH('c1')).champion_players) === '[{"name":"Ana","weight":1}]', aj.calls.toasts);
  const ab = makeEnv({ admin: false, store: rankBase() }); ab.st.modal = regModal([P('Ana'), P('ANA')]);
  await ab.api.saveChampion();
  check('as recusas valem para todos: o mesmo jogador duas vezes ("Ana" e "ANA") também é recusado quando quem registra não é admin', ab.log.tx === 0 && /aparece duas vezes/.test(lastToast(ab)) && ab.store.get(CH('c1')).status === 'active');
  const a2 = makeEnv({ admin: false }); a2.st.modal = { type: 'champion', edit: true, champId: 'c1', champion: 'preto', players: [P('Ana')], sig: '' };
  await a2.api.saveChampion();
  check('quem não é admin não passa pelo "Salvar alterações" da edição (a edição do histórico é só do admin e tem a própria trava)', a2.log.tx === 0 && /Apenas administradores podem editar os campeões/.test(lastToast(a2)));
  const a3 = makeEnv({ db: false }); a3.st.modal = regModal([P('Beto')]);
  await a3.api.saveChampion();
  check('sem banco de dados conectado o registrar não faz nada (nem aviso, como sempre foi)', a3.log.tx === 0 && a3.calls.toasts.length === 0 && a3.st.modal.type === 'champion');
  const a4 = makeEnv(); a4.st.modal = null;
  await a4.api.saveChampion();
  check('sem janela aberta o registrar não faz nada', a4.log.tx === 0 && a4.calls.toasts.length === 0);

  // ══ 2. REGISTRAR: UMA TRANSAÇÃO COM O CAMPEONATO E OS TÍTULOS ═════════════════════════════════════════════════════════════
  const bStore = () => ({
    [CH('c1')]: ACTIVE(),
    [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul', 0.5)]),
    [TT('diego')]: TDOC('Diego', [ENTRY('cB', '2026-11-24', 'verde')]),
  });
  const b = makeEnv({ store: bStore() });
  b.st.modal = regModal([P('Beto'), P('diego'), P('Lucas'), P('Xande', 7), P('Marcelo', 0.5), P(''), P('  ')]);
  await b.api.saveChampion();
  const cb = b.store.get(CH('c1'));
  check('o campeonato vira finalizado, com o time campeão e a lista (grafia do cadastro "diego" vira "Diego", peso estranho vira 1, linhas em branco ficam de fora) e guarda o resto como estava (data, times, formato)', cb.date === '2026-12-08' && J(cb.teams) === '["preto","azul","verde"]' && cb.format === 3 && cb.status === 'completed' && cb.champion === 'preto' && J(cb.champion_players) === '[{"name":"Beto","weight":1},{"name":"Diego","weight":1},{"name":"Lucas","weight":1},{"name":"Xande","weight":1},{"name":"Marcelo","weight":0.5}]', cb);
  check('é UMA transação só: o campeonato e o título de cada um dos 5 campeões entram na mesma gravação (6 gravações) e a tela mostra "Salvando" enquanto isso', b.log.tx === 1 && b.log.commits.length === 1 && b.log.commits[0].length === 6 && b.ctl.modalDuring === 'saving', { tx: b.log.tx, writes: b.log.commits.map(c => c.map(w => w[0] + ' ' + w[1])), modal: b.ctl.modalDuring });
  check('todas as leituras vêm antes das gravações (o banco de mentira recusa ler depois de gravar) e na ordem: o campeonato, depois cada campeão da lista', J(b.log.reads) === J([CH('c1'), TT('beto'), TT('diego'), TT('lucas'), TT('xande'), TT('marcelo')]), b.log.reads);
  const tBeto = b.store.get(TT('beto')), tDiego = b.store.get(TT('diego'));
  check('quem já tinha título recebe a entrada nova (data do campeonato, peso, time, champId) e o total soma: Beto ½ + 1 = 1½ e Diego 1 + 1 = 2; a última data passa para a deste campeonato', tBeto.titles === 1.5 && tBeto.last_date === '2026-12-08' && J(tBeto.entries) === J([ENTRY('cA', '2026-09-18', 'azul', 0.5), ENTRY('c1', '2026-12-08', 'preto', 1)]) && tDiego.titles === 2 && tDiego.entries.length === 2 && tDiego.name === 'Diego', { tBeto, tDiego });
  check('quem ainda não tinha documento no Ranking ganha um novo (nome, total, última data e a entrada): Lucas 1, Xande 1 e Marcelo ½', J(b.store.get(TT('lucas'))) === J({ name: 'Lucas', titles: 1, last_date: '2026-12-08', entries: [ENTRY('c1', '2026-12-08', 'preto', 1)] }) && b.store.get(TT('xande')).titles === 1 && b.store.get(TT('marcelo')).titles === 0.5 && b.store.get(TT('marcelo')).entries[0].weight === 0.5);
  check('quem já tinha documento é "update" e quem não tinha é "set" (um update de documento que não existe falharia)', J(writesOf(b.log).map(w => w[0] + ' ' + w[1].split('/').pop())) === J(['update c1', 'update beto', 'update diego', 'set lucas', 'set xande', 'set marcelo']), writesOf(b.log).map(w => w[0] + ' ' + w[1]));
  check('depois de gravar a tela passa para o resumo do campeonato', J(b.st.modal) === '{"type":"champSummary","champId":"c1"}' && b.calls.toasts.length === 0, b.st.modal);

  // ══ 3. REGISTRAR: O QUE É RECUSADO (nada é gravado) ═══════════════════════════════════════════════════════════════════════
  const refuse = async (rows, rx, label) => {
    const e = makeEnv({ store: bStore() }); e.st.modal = regModal(rows);
    await e.api.saveChampion();
    check(label, e.log.tx === 0 && e.store.get(CH('c1')).status === 'active' && e.st.modal.type === 'champion' && rx.test(lastToast(e)) && J([...e.store.keys()].sort()) === J(Object.keys(bStore()).sort()), { toasts: e.calls.toasts, modal: e.st.modal });
  };
  await refuse([P('Ana'), P('Beto'), P('ANA')], /Ana aparece duas vezes na lista/i, 'o mesmo jogador duas vezes ("Ana" e "ANA") é recusado: o título contaria em dobro');
  await refuse([P('João Pé'), P('joao  pe')], /aparece duas vezes/, 'o mesmo jogador com acento, maiúscula ou espaço diferente também é repetido');
  await refuse([P(''), P('   ')], /^Adicione ao menos um jogador\.$/, 'sem nenhum jogador: "Adicione ao menos um jogador."');
  await refuse([P('###')], /não é um nome válido/, 'nome só com símbolos é recusado');
  await refuse([P('x'.repeat(41))], /no máximo 40 letras/, 'nome acima de 40 letras é recusado');
  const cFill = makeEnv({ store: bStore() }); cFill.st.modal = regModal([P(''), P('')]); cFill.els.inputs = [{ value: 'Beto' }, { value: 'Lucas' }];
  await cFill.api.saveChampion();
  check('o que está nos campos é copiado antes de tudo (o preenchimento automático do celular não passa pelo oninput) e o registrar usa esses nomes', J(cFill.store.get(CH('c1')).champion_players.map(p => p.name)) === '["Beto","Lucas"]' && cFill.log.tx === 1);
  const cSpell = makeEnv({ store: bStore() }); cSpell.st.modal = regModal([P('joao   pe'), P('ANA')]);
  await cSpell.api.saveChampion();
  check('o nome vai com a grafia do cadastro do elenco: "joao   pe" vira "João Pé" (documento joao_pe) e "ANA" vira "Ana"', J(cSpell.store.get(CH('c1')).champion_players.map(p => p.name)) === '["João Pé","Ana"]' && cSpell.store.get(TT('joao_pe')).name === 'João Pé' && cSpell.store.get(TT('ana')).name === 'Ana');

  // ══ 4. REGISTRAR: TUDO OU NADA ════════════════════════════════════════════════════════════════════════════════════════════
  const d = makeEnv({ store: bStore() }); d.ctl.failCommit = true; d.st.modal = regModal([P('Beto'), P('Diego'), P('Lucas')]);
  await d.api.saveChampion();
  check('se a gravação falha (sem conexão) NADA é gravado: o campeonato continua em andamento e nenhum título entra, nem o dos jogadores que vinham antes na lista', d.store.get(CH('c1')).status === 'active' && d.store.get(CH('c1')).champion === null && d.store.get(TT('beto')).titles === 0.5 && d.store.get(TT('diego')).titles === 1 && !d.store.has(TT('lucas')) && d.log.commits.length === 0, [...d.store.keys()]);
  check('...e a janela volta como estava, com o que foi digitado, e o erro aparece; dá para tocar em Salvar de novo', d.st.modal.type === 'champion' && J(d.st.modal.players.map(p => p.name)) === '["Beto","Diego","Lucas"]' && /^Erro ao salvar campeão: sem conexão$/.test(lastToast(d)), { modal: d.st.modal, toasts: d.calls.toasts });
  d.ctl.failCommit = false; await d.api.saveChampion();
  check('...e na segunda tentativa tudo entra de uma vez, sem título em dobro (Beto 1½, Diego 2, Lucas 1)', d.store.get(CH('c1')).status === 'completed' && d.store.get(TT('beto')).titles === 1.5 && d.store.get(TT('diego')).titles === 2 && d.store.get(TT('lucas')).titles === 1 && d.log.commits.length === 1);
  const dMiss = makeEnv({ store: { [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul')]) } }); dMiss.st.modal = regModal([P('Beto')]);
  await dMiss.api.saveChampion();
  check('campeonato que não existe mais no banco: nada é gravado e o erro diz "Campeonato não encontrado."', dMiss.log.commits.length === 0 && dMiss.store.get(TT('beto')).titles === 1 && /Erro ao salvar campeão: Campeonato não encontrado\./.test(lastToast(dMiss)) && dMiss.st.modal.type === 'champion');

  // ══ 5. REGISTRAR: NÃO DUAS VEZES, SEM TÍTULO EM DOBRO ═════════════════════════════════════════════════════════════════════
  const e1 = makeEnv({ store: { ...bStore(), [CH('c1')]: ACTIVE({ status: 'completed', champion: 'preto', champion_players: [P('Ana')] }) } }); // a tela ainda mostra "em andamento" (dado velho), o banco já está finalizado
  e1.st.modal = regModal([P('Beto'), P('Diego')]);
  await e1.api.saveChampion();
  check('campeonato que já foi registrado (outra pessoa ou outro aparelho acabou de registrar) é recusado, com o caminho para mudar a lista, e nenhum título entra em dobro', e1.log.commits.length === 0 && e1.store.get(TT('beto')).titles === 0.5 && e1.store.get(TT('diego')).titles === 1 && J(e1.store.get(CH('c1')).champion_players) === '[{"name":"Ana","weight":1}]' && /já foram registrados.*✏️ Editar campeões/.test(lastToast(e1)) && !/peça a um administrador/.test(lastToast(e1)), { toasts: e1.calls.toasts });
  const e2 = makeEnv({ store: { [CH('c1')]: ACTIVE(), [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul'), ENTRY('c1', '2026-12-08', 'preto', 1)]) } }); e2.st.modal = regModal([P('Beto', 0.5)]);
  await e2.api.saveChampion();
  const t2 = e2.store.get(TT('beto'));
  check('se o documento do jogador já tem uma entrada DESTE campeonato (resto de uma tentativa antiga), ela é trocada e não repetida: sobra uma só, com o peso novo, e o total é refeito', t2.entries.filter(x => x.champId === 'c1').length === 1 && t2.entries.find(x => x.champId === 'c1').weight === 0.5 && t2.titles === 1.5 && t2.entries.length === 2, t2);

  const e3 = makeEnv({ store: { [CH('c1')]: ACTIVE(), [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul'), ENTRY('c1', '2026-12-08', 'preto', 1)]), [TT('diego')]: TDOC('Diego', [ENTRY('cB', '2026-11-24', 'verde')]) } }); e3.st.modal = regModal([P('Beto'), P('Diego')]);
  await e3.api.saveChampion();
  check('quem já tem o título deste campeonato certinho no documento (resto de uma tentativa antiga) não é regravado: só o campeonato e o Diego entram na gravação, e o Beto continua com 2 títulos e uma entrada deste campeonato', J(writesOf(e3.log).map(w => w[0] + ' ' + w[1].split('/').pop())) === J(['update c1', 'update diego']) && e3.store.get(TT('beto')).titles === 2 && e3.store.get(TT('beto')).entries.length === 2 && e3.store.get(TT('diego')).titles === 2, writesOf(e3.log).map(w => w[0] + ' ' + w[1]));

  // ══ 6. REGISTRAR: PLANO GRATUITO, VOTAÇÃO E CAMPEONATO ANTIGO ═════════════════════════════════════════════════════════════
  const f = makeEnv({ store: { [CH('c1')]: ACTIVE({ freeMode: true }), [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul')]) }, champs: [ACTIVE({ freeMode: true })] }); f.st.modal = regModal([P('Beto'), P('Lucas')]);
  await f.api.saveChampion();
  check('campeonato do plano gratuito: finaliza e guarda a lista, mas NÃO mexe no Ranking (nem lê os documentos de títulos)', f.store.get(CH('c1')).status === 'completed' && f.store.get(CH('c1')).champion_players.length === 2 && f.store.get(TT('beto')).titles === 1 && !f.store.has(TT('lucas')) && J(f.log.reads) === J([CH('c1')]) && writesOf(f.log).length === 1, { reads: f.log.reads, writes: writesOf(f.log).length });
  const v1 = makeEnv(); v1.st.modal = regModal([P('Beto')]); await v1.api.saveChampion();
  check('a votação abre junto: o resumo da votação do campeonato é gravado no campeonato (como sempre)', J(v1.store.get(CH('c1')).voting) === '{"openedAt":"T0","pos":["bola"],"neg":["murcha"],"forChamp":"c1"}', v1.store.get(CH('c1')));
  const v2 = makeEnv({ store: { [CH('c1')]: ACTIVE({ voting: { openedAt: 'ANTES' } }) } }); v2.st.modal = regModal([P('Beto')]); await v2.api.saveChampion();
  check('votação que já estava aberta não é reaberta nem trocada', J(v2.store.get(CH('c1')).voting) === '{"openedAt":"ANTES"}');
  const v3 = makeEnv({ voting: null }); v3.st.modal = regModal([P('Beto')]); await v3.api.saveChampion();
  check('campeonato sem votação possível (sem jogadores elegíveis) não grava o campo da votação', !('voting' in v3.store.get(CH('c1'))) && v3.store.get(CH('c1')).status === 'completed');
  const h = makeEnv({ champs: [], store: { [CH('h1')]: ACTIVE({ id: 'h1', date: '2026-06-06', regularEnded: true }) } }); h.st.modal = regModal([P('Beto'), P('Lucas', 0.5)], { champId: 'h1', champDate: '2026-06-06' });
  await h.api.saveChampion();
  check('campeonato antigo (registrado pela tela de criar): usa o id e a data dele; cada título entra com a data do campeonato e o champId dele, e não abre votação', h.store.get(CH('h1')).status === 'completed' && h.store.get(TT('beto')).entries[0].date === '2026-06-06' && h.store.get(TT('beto')).entries[0].champId === 'h1' && h.store.get(TT('lucas')).titles === 0.5 && h.store.get(TT('lucas')).last_date === '2026-06-06' && !('voting' in h.store.get(CH('h1'))), h.store.get(CH('h1')));
  const gl = makeEnv({ store: { [CH('c1')]: ACTIVE({ status: 'completed', champion: 'preto', champion_players: null }) } }); gl.st.modal = regModal([P('Beto')]);
  await gl.api.saveChampion();
  check('campeonato já finalizado mas SEM lista de campeões (registro velho) ainda pode ser registrado: a lista e o título entram e a votação não é aberta de novo', gl.store.get(CH('c1')).champion_players.length === 1 && !!gl.store.get(TT('beto')) && gl.store.get(TT('beto')).titles === 1 && !('voting' in gl.store.get(CH('c1'))), gl.store.get(CH('c1')));
  const noAct = makeEnv({ champs: [] }); noAct.st.modal = regModal([P('Beto')]); await noAct.api.saveChampion();
  check('sem campeonato em andamento (e sem id) não há o que registrar: nada é gravado', noAct.log.tx === 0 && noAct.calls.toasts.length === 0);

  // ══ 7. A JANELA E O BOTÃO SÃO IGUAIS PARA TODOS ═══════════════════════════════════════════════════════════════════════════
  const m1 = makeEnv({ admin: false }); m1.st.modal = regModal(m1.api.defPlayers());
  const hN = m1.api.mChamp();
  const m2 = makeEnv(); m2.st.modal = regModal(m2.api.defPlayers());
  const hA = m2.api.mChamp();
  check('quem não é admin vê a MESMA janela de registrar do admin: o time campeão, o formulário com 5 linhas, "Salvar e Concluir" e "Fechar (salvar depois)", sem aviso de "só o administrador" e sem botão "Entendi"', /🏆/.test(hN) && /Preto/.test(hN) && (hN.match(/class="player-row"/g) || []).length === 5 && /Salvar e Concluir/.test(hN) && /Fechar \(salvar depois\)/.test(hN) && !/Entendi|administrador/.test(hN) && hN === hA, hN.slice(0, 400));
  const m3 = makeEnv({ admin: false }); m3.st.modal = { type: 'saving' };
  check('a tela "Salvando..." e as outras janelas não mudam', /Salvando\.\.\./.test(m3.api.mChamp()) && (() => { m3.st.modal = { type: 'outra' }; return m3.api.mChamp() === ''; })());
  const m5 = makeEnv({ champs: [ACTIVE({ status: 'completed', champion: 'preto', champion_players: [P('Ana')] })] }); m5.api.openChampionEdit('c1');
  check('a janela de EDITAR campeões (só admin) segue como era: formulário com ✏️ e "Salvar alterações"', m5.st.modal.edit === true && /✏️/.test(m5.api.mChamp()) && /Salvar alterações/.test(m5.api.mChamp()) && !/Entendi/.test(m5.api.mChamp()));
  check('no código, o botão "🏆 Registrar Jogadores Campeões" da tela do campeonato é de todos (sem checar admin) e os avisos "Falta o administrador registrar…" e "Quem registra os jogadores campeões é o administrador" não existem mais', /html\+=`<button class="btn btn-gold" onclick="openChampModal\(\)">🏆 Registrar Jogadores Campeões<\/button>`;/.test(html) && !/Falta o administrador registrar/.test(html) && !/Quem registra os jogadores campeões é o <b>administrador<\/b>/.test(html));

  // ══ 8. CONFERIR OS TÍTULOS: O QUE O RANKING DEVERIA TER ═══════════════════════════════════════════════════════════════════
  const E0 = makeEnv(), A = E0.api;
  const ex = A.titlesExpected([
    { id: 'a', status: 'completed', date: '2026-01-01', champion: 'azul', champion_players: [P('Ana'), P('ana', 0.5), P(''), P('  '), null, P('Beto', 0.5), P('Carla', 'x'), { name: '  Dani  ' }] },
    { id: 'b', status: 'active', date: '2026-01-02', champion: 'azul', champion_players: [P('Edu')] },
    { id: 'c', status: 'completed', date: '2026-01-03', champion: 'azul', freeMode: true, champion_players: [P('Edu')] },
    { id: 'd', status: 'completed', date: '2026-01-04', champion: null, champion_players: [P('Edu')] },
    { id: 'e', status: 'completed', date: '2026-01-05', champion: 'azul' },
    { id: 'f', status: 'completed', date: '2026-01-06', champion: 'azul', champion_players: { 0: P('Edu') } },
    null, undefined,
  ]);
  check('só entra campeonato FINALIZADO, com campeão, fora do plano gratuito e com a lista de campeões (em andamento, gratuito, sem campeão, sem lista, lista torta e vazio ficam de fora)', J([...ex.keys()].sort()) === '["ana","beto","carla","dani"]', [...ex.keys()]);
  check('o mesmo jogador duas vezes na lista de um campeonato conta uma vez (a primeira), linha em branco é ignorada, peso estranho ou ausente vale 1 e cada entrada leva data, peso, time e champId', J(ex.get('ana')) === J({ name: 'Ana', entries: [ENTRY('a', '2026-01-01', 'azul', 1)] }) && ex.get('beto').entries[0].weight === 0.5 && ex.get('carla').entries[0].weight === 1 && ex.get('dani').entries[0].weight === 1, [...ex.entries()]);
  check('o nome do jogador é guardado sem os espaços das pontas ("  Dani  " vira "Dani") e o peso ausente vale 1', ex.get('dani').name === 'Dani' && ex.get('dani').entries[0].weight === 1, ex.get('dani'));
  check('sem campeonatos nada é esperado (lista vazia, ausente ou sem nada pronto)', A.titlesExpected([]).size === 0 && A.titlesExpected(null).size === 0 && A.titlesExpected(undefined).size === 0);
  const twoChamps = A.titlesExpected([
    { id: 'x2', status: 'completed', date: '2026-02-02', champion: 'verde', champion_players: [P('Ana')] },
    { id: 'x1', status: 'completed', date: '2026-01-01', champion: 'azul', champion_players: [P('Ana', 0.5)] },
  ]);
  check('o mesmo jogador campeão de dois campeonatos tem duas entradas esperadas, uma de cada champId', twoChamps.get('ana').entries.length === 2 && twoChamps.get('ana').entries.map(x => x.champId).sort().join() === 'x1,x2');

  // ══ 9. CONFERIR OS TÍTULOS: ACERTAR O DOCUMENTO DE UM JOGADOR ═════════════════════════════════════════════════════════════
  const exB = { name: 'Ana', entries: [ENTRY('cB', '2026-11-24', 'verde', 1)] };
  const fx = (doc, exp = exB) => A.titlesFixDoc(exp, doc);
  const nulo = fx(null);
  check('jogador sem documento no Ranking: nasce com o título do campeonato (nome, total, última data, entrada) e entra na conferência', nulo.changed === true && J(nulo.doc) === J({ name: 'Ana', titles: 1, last_date: '2026-11-24', entries: [ENTRY('cB', '2026-11-24', 'verde', 1)] }) && nulo.notes.length === 1 && nulo.notes[0].kind === 'add', nulo);
  const falta = fx(TDOC('Ana', [ENTRY('cA', '2026-09-18', 'azul')]));
  check('jogador com outros títulos mas SEM o deste campeonato: a entrada que faltava entra, o total soma e a última data avança', falta.changed === true && falta.doc.titles === 2 && falta.doc.last_date === '2026-11-24' && falta.doc.entries.length === 2 && falta.notes.length === 1 && falta.notes[0].kind === 'add', falta);
  const certo = fx(TDOC('Ana', [ENTRY('cB', '2026-11-24', 'verde')]));
  check('jogador que já está certo não é tocado: "changed" falso e nenhuma nota', certo.changed === false && certo.notes.length === 0 && certo.doc.titles === 1);
  const peso = fx(TDOC('Ana', [ENTRY('cB', '2026-11-24', 'verde', 0.5)]));
  check('peso trocado (o campeonato diz 1, o Ranking guarda ½): o peso é refeito e o total muda pela diferença (½ vira 1)', peso.changed === true && peso.doc.titles === 1 && peso.doc.entries[0].weight === 1 && peso.notes[0].kind === 'weight' && peso.notes.length === 1, peso);
  const pesoMeio = fx(TDOC('Ana', [ENTRY('cA', '2026-09-18', 'azul'), ENTRY('cB', '2026-11-24', 'verde', 1)]), { name: 'Ana', entries: [ENTRY('cB', '2026-11-24', 'verde', 0.5)] });
  check('o contrário (o campeonato diz ½, o Ranking guarda 1): o total cai ½ (2 vira 1½)', pesoMeio.doc.titles === 1.5 && pesoMeio.doc.entries.find(x => x.champId === 'cB').weight === 0.5);
  const dup = fx(TDOC('Ana', [ENTRY('cB', '2026-11-24', 'verde'), ENTRY('cA', '2026-09-18', 'azul'), ENTRY('cB', '2026-11-24', 'verde')]));
  check('o mesmo campeonato duas vezes no documento do jogador: a repetida sai e o total cai 1 (3 vira 2); nada mais sai', dup.changed === true && dup.doc.titles === 2 && dup.doc.entries.length === 2 && dup.doc.entries.filter(x => x.champId === 'cB').length === 1 && dup.doc.entries.some(x => x.champId === 'cA') && dup.notes.length === 1 && dup.notes[0].kind === 'dup', dup);
  const dup3 = fx(TDOC('Ana', [ENTRY('cB', '2026-11-24', 'verde'), ENTRY('cA', '2026-09-18', 'azul'), ENTRY('cB', '2026-11-24', 'verde'), ENTRY('cB', '2026-11-24', 'verde')]));
  check('o mesmo campeonato três vezes (com outro no meio): sobra uma só, o de outro campeonato fica e o total cai 2 (4 vira 2)', dup3.doc.entries.filter(x => x.champId === 'cB').length === 1 && dup3.doc.entries.some(x => x.champId === 'cA') && dup3.doc.entries.length === 2 && dup3.doc.titles === 2 && dup3.notes.length === 2 && dup3.notes.every(n => n.kind === 'dup'), dup3);
  const antigoData = fx({ name: 'Ana', titles: 1, last_date: '2026-10-10', entries: [{ date: '2026-10-10', weight: 1, team: 'verde' }] });
  const antigoTime = fx({ name: 'Ana', titles: 1, last_date: '2026-11-24', entries: [{ date: '2026-11-24', weight: 1, team: 'azul' }] });
  const outroId = fx({ name: 'Ana', titles: 1, last_date: '2026-11-24', entries: [{ date: '2026-11-24', weight: 1, team: 'verde', champId: 'zz' }] });
  check('o registro antigo só vale se bate em DATA, TIME e PESO e não tem champId: entrada de outra data, de outro time ou de OUTRO campeonato (champId zz) não esconde o título que falta', [antigoData, antigoTime, outroId].every(x => x.changed === true && x.doc.titles === 2 && x.doc.entries.length === 2 && x.notes.length === 1 && x.notes[0].kind === 'add'), [antigoData, antigoTime, outroId]);
  const antigoIgual = fx({ name: 'Ana', titles: 1, last_date: '2026-11-24', entries: [{ date: '2026-11-24', weight: 1, team: 'verde' }] });
  check('registro ANTIGO sem champId que bate em data, time e peso: o título já está lá, nada é acrescentado', antigoIgual.changed === false && antigoIgual.doc.entries.length === 1 && antigoIgual.doc.titles === 1);
  const antigoOutro = fx({ name: 'Ana', titles: 1, last_date: '2026-11-24', entries: [{ date: '2026-11-24', weight: 0.5, team: 'verde' }] });
  check('registro antigo que NÃO bate (peso diferente): é outro título; o que faltava entra e o antigo fica', antigoOutro.changed === true && antigoOutro.doc.entries.length === 2 && antigoOutro.doc.titles === 2 && antigoOutro.notes[0].kind === 'add');
  const base = fx({ name: 'Ana', titles: 3, last_date: '2026-11-24', entries: [ENTRY('cB', '2026-11-24', 'verde')] }, { name: 'Ana', entries: [ENTRY('cB', '2026-11-24', 'verde'), ENTRY('cC', '2026-12-08', 'preto')] });
  check('um total que as entradas não explicam (3 guardados, 1 nas entradas: registro muito antigo) NÃO é jogado fora: entra 1 e o total vira 4, não 2', base.doc.titles === 4 && base.doc.entries.length === 2 && base.changed === true, base);
  const semTotal = fx({ name: 'Ana', entries: [ENTRY('cB', '2026-11-24', 'verde')] });
  const totalTexto = fx({ name: 'Ana', titles: '2', last_date: '2026-11-24', entries: [ENTRY('cB', '2026-11-24', 'verde')] });
  const totalNaN = fx({ name: 'Ana', titles: NaN, last_date: '2026-11-24', entries: [ENTRY('cB', '2026-11-24', 'verde')] });
  check('total guardado que não é número (ausente, texto ou NaN) é refeito pela soma das entradas e conta como diferença, mesmo sem nada faltando', semTotal.changed === true && semTotal.doc.titles === 1 && semTotal.notes.length === 0 && totalTexto.changed === true && totalTexto.doc.titles === 1 && totalNaN.changed === true && totalNaN.doc.titles === 1);
  const outras = fx(TDOC('Ana', [ENTRY('zz', '2025-05-05', 'azul'), ENTRY('cB', '2026-11-24', 'verde')]));
  check('entrada de campeonato que não está na lista de nenhum finalizado (zz) não é mexida e continua no total', outras.changed === false && outras.doc.entries.some(x => x.champId === 'zz') && outras.doc.titles === 2);
  const tarde = fx({ name: 'Ana', titles: 0, last_date: '2027-01-01', entries: [] });
  check('a última data nunca anda para trás (a guardada é 2027-01-01; o título é de 2026-11-24)', tarde.doc.last_date === '2027-01-01' && tarde.doc.titles === 1);
  const orig = TDOC('Beto Silva', [ENTRY('cA', '2026-09-18', 'azul')]); const origCopia = clone(orig); const fixO = fx(orig, { name: 'Beto', entries: [ENTRY('cB', '2026-11-24', 'verde')] });
  check('o documento recebido não é alterado no lugar e o nome guardado (Beto Silva) é mantido', J(orig) === J(origCopia) && fixO.doc.name === 'Beto Silva' && fixO.doc.entries !== orig.entries);
  check('o total fica certo com meios (½ + ½ + 1 = 2) e sem erro de conta', fx(TDOC('Ana', [ENTRY('cA', '2026-01-01', 'azul', 0.5), ENTRY('cX', '2026-02-02', 'azul', 0.5)]), { name: 'Ana', entries: [ENTRY('cB', '2026-11-24', 'verde', 1)] }).doc.titles === 2);

  // ══ 10. CONFERIR OS TÍTULOS: O CASO REAL DE 08/12/2026 ════════════════════════════════════════════════════════════════════
  const REAL_CHAMPS = () => [
    { id: 'cC', status: 'completed', date: '2026-12-08', champion: 'preto', champion_players: [P('Xande'), P('Marcelo'), P('Lucas'), P('Diego'), P('Beto')] },
    { id: 'cB', status: 'completed', date: '2026-11-24', champion: 'verde', champion_players: [P('Diego'), P('Lucas'), P('Ana')] },
    { id: 'cA', status: 'completed', date: '2026-09-18', champion: 'azul', champion_players: [P('Beto', 0.5), P('Ana')] },
  ];
  const REAL_STORE = () => ({
    [TT('beto')]: TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul', 0.5)]),
    [TT('ana')]: TDOC('Ana', [ENTRY('cA', '2026-09-18', 'azul'), ENTRY('cB', '2026-11-24', 'verde')]),
    [TT('diego')]: TDOC('Diego', [ENTRY('cB', '2026-11-24', 'verde')]),
    [TT('lucas')]: TDOC('Lucas', [ENTRY('cB', '2026-11-24', 'verde')]),
    [TT('marcelo')]: TDOC('Marcelo', [ENTRY('cC', '2026-12-08', 'preto')]), // entrou depois, por ✏️ Editar campeões: é o único com o título de 08/12
  });
  const R = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(R);
  const rows = R.api.titlesAudit();
  check('o caso real: Beto ½ → 1½, Diego 1 → 2, Lucas 1 → 2 e Xande (sem documento) 0 → 1, em ordem de nome; Ana e Marcelo, que estão certos, não aparecem', J(rows.map(r => [r.name, r.from, r.to])) === '[["Beto",0.5,1.5],["Diego",1,2],["Lucas",1,2],["Xande",0,1]]', rows.map(r => [r.name, r.from, r.to]));
  const grafia = makeEnv({ champs: [{ id: 'cG', status: 'completed', date: '2026-12-01', champion: 'verde', champion_players: [P('joao   pe')] }], store: { [TT('joao_pe')]: TDOC('João Pé', [ENTRY('cH', '2026-10-10', 'azul')]) } }); refreshRanks(grafia);
  const rowG = grafia.api.titlesAudit();
  check('quem já tem documento aparece com o nome do Ranking ("João Pé"), mesmo que a lista de campeões tenha outra grafia ("joao pe"); e o documento também mantém esse nome', rowG.length === 1 && rowG[0].name === 'João Pé' && rowG[0].key === 'joao_pe' && rowG[0].doc.name === 'João Pé' && rowG[0].from === 1 && rowG[0].to === 2, rowG);
  check('cada linha diz o que falta (o título de 08/12/2026 do time preto) e só Xande é um documento novo', rows.every(r => r.notes.length === 1 && r.notes[0].kind === 'add' && r.notes[0].ex.champId === 'cC' && r.notes[0].ex.team === 'preto') && J(rows.map(r => r.isNew)) === '[false,false,false,true]' && rows.every(r => /^[a-z]/.test(r.key)));
  check('a conferência de uma liga sem diferença devolve lista vazia (liga nova, ou depois de acertar)', makeEnv({ champs: [], store: {} }).api.titlesAudit().length === 0 && (() => { const k = makeEnv({ champs: REAL_CHAMPS().slice(1, 2), store: { [TT('diego')]: TDOC('Diego', [ENTRY('cB', '2026-11-24', 'verde')]), [TT('lucas')]: TDOC('Lucas', [ENTRY('cB', '2026-11-24', 'verde')]), [TT('ana')]: TDOC('Ana', [ENTRY('cB', '2026-11-24', 'verde')]) } }); refreshRanks(k); return k.api.titlesAudit().length === 0; })());

  // ══ 11. CONFERIR OS TÍTULOS: ABRIR A JANELA ═══════════════════════════════════════════════════════════════════════════════
  const R0 = makeEnv({ admin: false, champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(R0); R0.api.openTitlesCheck();
  check('quem não é admin não abre a conferência e é avisado', R0.st.modal === null && R0.calls.renders === 0 && /Apenas administradores conferem os títulos/.test(lastToast(R0)));
  R.api.openTitlesCheck();
  check('o admin abre a janela com as 4 linhas da conferência e a tela é redesenhada', R.st.modal.type === 'titlesCheck' && R.st.modal.rows.length === 4 && R.calls.renders === 1);
  const hT = R.api.mTitlesCheck();
  check('a janela mostra o título, quantos jogadores, cada um com o total de hoje e o que deveria ser (½ → 1½, 1 → 2, 0 → 1) e o motivo, e os botões "Acertar o Ranking" e "Fechar"', /🧮/.test(hT) && /Conferir os títulos/.test(hT) && /não bate com a lista de campeões de 4 jogadores/.test(hT) && /Beto<\/b><span[^>]*>½ → <b[^>]*>1½<\/b>/.test(hT) && /Diego<\/b><span[^>]*>1 → <b[^>]*>2<\/b>/.test(hT) && /Xande<\/b><span[^>]*>0 → <b[^>]*>1<\/b>/.test(hT) && (hT.match(/falta o título de 08\/12\/2026 \(Preto\)/g) || []).length === 4 && /onclick="applyTitlesCheck\(\)">Acertar o Ranking<\/button>/.test(hT) && /onclick="closeModal\(\)">Fechar<\/button>/.test(hT), hT);
  check('a janela explica que só as diferenças são gravadas, tudo ou nada', /Ao acertar, o app grava só essas diferenças, tudo ou nada\. Quem não aparece aqui não muda\./.test(hT));
  check('os botões ficam um embaixo do outro, como nas outras janelas do app (o .btn já tem largura total: lado a lado, com "flex", o Fechar estourava a linha no laboratório de telas em 09/12/2026)', !/<button[^>]*style="[^"]*flex/.test(hT) && /<button class="btn btn-gold" onclick="applyTitlesCheck\(\)">Acertar o Ranking<\/button>\s*<button class="btn btn-ghost" onclick="closeModal\(\)">Fechar<\/button>/.test(hT) && (hT.match(/Fechar<\/button>/g) || []).length === 1, hT);
  check('com 1 jogador a frase fica no singular e outro tipo de janela não desenha nada', /de 1 jogador:/.test((() => { const s = makeEnv({ champs: [REAL_CHAMPS()[1]], store: { [TT('diego')]: TDOC('Diego', [ENTRY('cB', '2026-11-24', 'verde')]), [TT('ana')]: TDOC('Ana', [ENTRY('cB', '2026-11-24', 'verde')]) } }); refreshRanks(s); s.api.openTitlesCheck(); return s.api.mTitlesCheck(); })()) && (() => { const s = makeEnv(); s.st.modal = { type: 'outra' }; return s.api.mTitlesCheck() === ''; })());
  const UIS = makeEnv({
    champs: [
      { id: 'cB', status: 'completed', date: '2026-11-24', champion: 'verde', champion_players: [P('Ana'), P('Beto', 0.5), P('Carla'), P('Diego')] },
      { id: 'cA', status: 'completed', date: '2026-09-18', champion: 'azul', champion_players: [P('Ana'), P('Diego')] },
    ],
    store: {
      [TT('beto')]: TDOC('Beto', [ENTRY('cB', '2026-11-24', 'verde', 1)]), // o campeonato diz ½ e o Ranking guarda 1
      [TT('carla')]: TDOC('Carla', [ENTRY('cB', '2026-11-24', 'verde'), ENTRY('cB', '2026-11-24', 'verde')]), // o mesmo campeonato duas vezes
      [TT('diego')]: { name: 'Diego', titles: 'x', last_date: '2026-11-24', entries: [ENTRY('cB', '2026-11-24', 'verde'), ENTRY('cA', '2026-09-18', 'azul')] }, // total guardado inválido
    },
  });
  refreshRanks(UIS); UIS.api.openTitlesCheck();
  const hU = UIS.api.mTitlesCheck();
  check('os motivos de cada linha: vários títulos que faltam (separados por ";"), peso errado, título repetido e total guardado inválido, cada um com o antes e o depois', /Ana<\/b>.*?falta o título de 24\/11\/2026 \(Verde\); falta o título de 18\/09\/2026 \(Azul\)/s.test(hU) && /o peso do título de 24\/11\/2026 \(Verde\) estava errado/.test(hU) && /o título de 24\/11\/2026 \(Verde\) estava repetido/.test(hU) && /o total guardado dele estava inválido/.test(hU) && /Beto<\/b><span[^>]*>1 → <b[^>]*>½<\/b>/.test(hU) && /Carla<\/b><span[^>]*>2 → <b[^>]*>1<\/b>/.test(hU) && /Diego<\/b><span[^>]*>0 → <b[^>]*>2<\/b>/.test(hU) && /Ana<\/b><span[^>]*>0 → <b[^>]*>2<\/b>/.test(hU), hU);
  const xss = makeEnv({ champs: [{ id: 'cX', status: 'completed', date: '2026-12-01', champion: 'z<u>z', champion_players: [P('<img src=x onerror=alert(1)>')] }], store: {} }); xss.api.openTitlesCheck();
  const hX = xss.api.mTitlesCheck();
  check('nome e time com marcação de página são escritos como texto (nada vira elemento) e time desconhecido aparece pelo id', !/<img/.test(hX) && /&lt;img/.test(hX) && !/<u>/.test(hX) && /\(z&lt;u>z\)/.test(hX), hX);
  const ok0 = makeEnv({ champs: [], store: {} }); ok0.api.openTitlesCheck(); const hOk = ok0.api.mTitlesCheck();
  check('sem diferença a janela diz "Tudo certo" e só tem o botão Fechar (nada para acertar)', /✅ Tudo certo: o Ranking de títulos bate com a lista de campeões/.test(hOk) && !/Acertar o Ranking/.test(hOk) && /onclick="closeModal\(\)">Fechar<\/button>/.test(hOk));
  check('o total é escrito do jeito do Ranking: 0 → "0", ½ → "½", 1½, 2, 2½', J([0, 0.5, 1, 1.5, 2, 2.5].map(n => R.api.titleHalfFmt(n))) === '["0","½","1","1½","2","2½"]');

  // ══ 12. CONFERIR OS TÍTULOS: ACERTAR (TUDO OU NADA) ═══════════════════════════════════════════════════════════════════════
  const before = clone([...R.store.entries()]);
  await R.api.applyTitlesCheck();
  const after = new Map(R.store);
  check('acertar grava SÓ os 4 jogadores da conferência, numa transação: Beto, Diego e Lucas atualizados e Xande criado; Ana e Marcelo não são tocados', R.log.tx === 1 && J(R.log.commits[0].map(w => w[0] + ' ' + w[1].split('/').pop())) === J(['update beto', 'update diego', 'update lucas', 'set xande']) && J(after.get(TT('ana'))) === J(before.find(([k]) => k === TT('ana'))[1]) && J(after.get(TT('marcelo'))) === J(before.find(([k]) => k === TT('marcelo'))[1]), R.log.commits);
  check('os totais ficam certos: Beto 1½, Diego 2, Lucas 2 e Xande 1 (documento novo com a entrada de 08/12)', after.get(TT('beto')).titles === 1.5 && after.get(TT('diego')).titles === 2 && after.get(TT('lucas')).titles === 2 && J(after.get(TT('xande'))) === J({ name: 'Xande', titles: 1, last_date: '2026-12-08', entries: [ENTRY('cC', '2026-12-08', 'preto', 1)] }), { beto: after.get(TT('beto')), xande: after.get(TT('xande')) });
  check('as entradas antigas continuam e cada jogador ganha UMA entrada de 08/12 (Beto: a de ½ de 18/09 e a nova)', J(after.get(TT('beto')).entries) === J([ENTRY('cA', '2026-09-18', 'azul', 0.5), ENTRY('cC', '2026-12-08', 'preto', 1)]) && after.get(TT('lucas')).entries.length === 2 && after.get(TT('lucas')).last_date === '2026-12-08');
  check('as leituras vêm antes das gravações (o banco de mentira recusa o contrário), a tela mostra "Salvando" e no fim a janela fecha e avisa quantos foram acertados', J(R.log.reads) === J([TT('beto'), TT('diego'), TT('lucas'), TT('xande')]) && R.ctl.modalDuring === 'saving' && R.st.modal === null && /^✅ Ranking de títulos acertado: 4 jogadores\.$/.test(lastToast(R)) && R.calls.toasts[R.calls.toasts.length - 1][1] === 'ok');
  refreshRanks(R);
  check('conferir de novo depois de acertar não mostra mais ninguém (e acertar duas vezes não soma em dobro)', R.api.titlesAudit().length === 0 && (() => { R.api.openTitlesCheck(); return R.st.modal.rows.length === 0; })());
  const R2 = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(R2); R2.api.openTitlesCheck(); R2.ctl.failCommit = true;
  const antes2 = clone([...R2.store.entries()]); const rows2 = clone(R2.st.modal.rows);
  await R2.api.applyTitlesCheck();
  check('se a gravação falha (sem conexão) NADA é gravado: o Ranking fica exatamente como estava', J([...R2.store.entries()]) === J(antes2) && R2.log.commits.length === 0, [...R2.store.keys()]);
  check('...e a janela volta com as mesmas linhas e o erro aparece, para tentar de novo', R2.st.modal.type === 'titlesCheck' && J(R2.st.modal.rows) === J(rows2) && /^Erro ao acertar os títulos: sem conexão$/.test(lastToast(R2)));
  R2.ctl.failCommit = false; await R2.api.applyTitlesCheck();
  check('...e na segunda tentativa o Ranking é acertado (Beto 1½, Xande 1)', R2.store.get(TT('beto')).titles === 1.5 && R2.store.get(TT('xande')).titles === 1 && R2.st.modal === null);
  const R3 = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(R3); R3.api.openTitlesCheck();
  R3.store.set(TT('beto'), TDOC('Beto', [ENTRY('cA', '2026-09-18', 'azul', 0.5), ENTRY('cC', '2026-12-08', 'preto', 1)])); // outro admin acertou o Beto enquanto a janela estava aberta
  await R3.api.applyTitlesCheck();
  check('se outra pessoa já acertou um jogador enquanto a janela estava aberta, ele não é gravado de novo (Beto fica em 1½, não 2½) e os outros são acertados', R3.store.get(TT('beto')).titles === 1.5 && R3.store.get(TT('beto')).entries.length === 2 && R3.store.get(TT('diego')).titles === 2 && !R3.log.commits[0].some(w => w[1] === TT('beto')) && /^✅ Ranking de títulos acertado: 3 jogadores\.$/.test(lastToast(R3)), { commits: R3.log.commits, toasts: R3.calls.toasts });
  const R8 = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(R8); R8.api.openTitlesCheck(); R8.st.champs = []; // o campeonato foi excluído enquanto a janela estava aberta
  await R8.api.applyTitlesCheck();
  check('se não sobrou nada a acertar (a lista de campeões mudou enquanto a janela estava aberta), nada é gravado e o aviso diz isso, em vez de "4 jogadores acertados"', writesOf(R8.log).length === 0 && R8.st.modal === null && lastToast(R8) === 'Nada precisou ser acertado: o Ranking já estava certo.', { writes: writesOf(R8.log).length, toasts: R8.calls.toasts });
  const R9 = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(R9); R9.api.openTitlesCheck(); R9.st.champs[0].champion_players = R9.st.champs[0].champion_players.filter(p => p.name !== 'Xande'); // o admin tirou o Xande da lista enquanto a janela estava aberta
  await R9.api.applyTitlesCheck();
  check('a conta é refeita na hora de gravar: quem saiu da lista de campeões enquanto a janela estava aberta (Xande) não ganha título, os outros 3 são acertados', !R9.store.has(TT('xande')) && R9.store.get(TT('beto')).titles === 1.5 && R9.store.get(TT('lucas')).titles === 2 && writesOf(R9.log).length === 3 && /acertado: 3 jogadores/.test(lastToast(R9)), { keys: [...R9.store.keys()], toasts: R9.calls.toasts });
  const RR = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(RR); RR.api.openTitlesCheck(); RR.ctl.retries = 1;
  await RR.api.applyTitlesCheck();
  check('se a transação precisa rodar de novo por conflito com outra gravação, a conta recomeça: o aviso diz 4 jogadores (não 8) e só a última rodada grava', /^✅ Ranking de títulos acertado: 4 jogadores\.$/.test(lastToast(RR)) && RR.log.commits[0].length === 4 && RR.store.get(TT('beto')).titles === 1.5, { toasts: RR.calls.toasts, writes: RR.log.commits[0].length });
  const R1 = makeEnv({ champs: [REAL_CHAMPS()[1]], store: { [TT('diego')]: TDOC('Diego', [ENTRY('cB', '2026-11-24', 'verde')]), [TT('ana')]: TDOC('Ana', [ENTRY('cB', '2026-11-24', 'verde')]) } }); refreshRanks(R1); R1.api.openTitlesCheck();
  await R1.api.applyTitlesCheck();
  check('com um jogador só o aviso fica no singular ("1 jogador.") e o título entra (Lucas 1)', /^✅ Ranking de títulos acertado: 1 jogador\.$/.test(lastToast(R1)) && R1.store.get(TT('lucas')).titles === 1, R1.calls.toasts);
  const R4 = makeEnv({ admin: false, champs: REAL_CHAMPS(), store: REAL_STORE() }); refreshRanks(R4); R4.st.modal = { type: 'titlesCheck', rows: [{ key: 'beto' }] };
  await R4.api.applyTitlesCheck();
  check('quem não é admin não acerta (mesmo com a janela forçada aberta): nada é gravado', R4.log.tx === 0 && /Apenas administradores acertam os títulos/.test(lastToast(R4)));
  const R5 = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); R5.st.modal = { type: 'outra', rows: [{ key: 'beto' }] }; await R5.api.applyTitlesCheck();
  const R6 = makeEnv({ champs: REAL_CHAMPS(), store: REAL_STORE() }); R6.st.modal = { type: 'titlesCheck', rows: [] }; await R6.api.applyTitlesCheck();
  const R7 = makeEnv({ db: false, champs: REAL_CHAMPS(), store: REAL_STORE() }); R7.st.modal = { type: 'titlesCheck', rows: [{ key: 'beto' }] }; await R7.api.applyTitlesCheck();
  check('acertar sem janela de conferência aberta, sem linhas ou sem banco conectado não grava nada (e sem aviso nenhum); sem linhas só fecha a janela', R5.log.tx === 0 && R5.calls.toasts.length === 0 && R5.calls.renders === 0 && R5.st.modal.type === 'outra' && R6.log.tx === 0 && R6.st.modal === null && R6.calls.toasts.length === 0 && R6.calls.renders === 1 && R7.log.tx === 0 && R7.calls.toasts.length === 0 && R7.calls.renders === 0 && R7.st.modal.type === 'titlesCheck');
  const big = Array.from({ length: 250 }, (_, i) => P('Jogador ' + i));
  const B = makeEnv({ champs: [{ id: 'cBig', status: 'completed', date: '2026-12-01', champion: 'verde', champion_players: big }], store: {} }); B.api.openTitlesCheck();
  const rowsB = B.st.modal.rows.length;
  await B.api.applyTitlesCheck();
  check('uma conferência grande (250 jogadores) é gravada em lotes de 100 (3 transações), todos acertados', rowsB === 250 && B.log.tx === 3 && J(B.log.commits.map(c => c.length)) === '[100,100,50]' && [...B.store.keys()].length === 250 && B.store.get(TT('jogador_249')).titles === 1 && /acertado: 250 jogadores/.test(lastToast(B)), B.log.commits.map(c => c.length));

  // ══ 13. DO APP AO SERVIDOR, PONTA A PONTA: O CASO REAL DE 08/12/2026 ═════════════════════════════════════════════════════════
  const preReal = () => { const s = REAL_STORE(); delete s[TT('marcelo')]; return { ...s, [CH('cC')]: ACTIVE({ id: 'cC' }) }; }; // o Ranking de ANTES do registro de 08/12: ninguém tinha o título de 08/12
  const listaReal = () => [P('Xande'), P('Marcelo'), P('Lucas'), P('Diego'), P('Beto')];
  const real1 = makeEnv({ admin: false, champs: [ACTIVE({ id: 'cC' })], store: preReal() }); real1.st.modal = regModal(listaReal());
  await real1.api.saveChampion();
  const ranking1 = () => [...real1.store.entries()].filter(([k]) => k.includes('/player_titles/')).map(([k, v]) => [k.split('/').pop(), v.titles]);
  check('o caso real, passo 1: um jogador que NÃO é admin registra os 5 campeões: o campeonato fica finalizado e o Ranking continua como estava (era exatamente o defeito: ninguém completava o Ranking)', real1.store.get(CH('cC')).status === 'completed' && J(ranking1()) === '[["beto",0.5],["ana",2],["diego",1],["lucas",1]]', ranking1());
  const sv = await lib.syncChampionTitles(real1.serverDb, { leagueId: 'L1', champId: 'cC' });
  refreshRanks(real1);
  check('o caso real, passo 2: o servidor completa o Ranking (5 jogadores na lista, 5 gravados): Beto 1½, Diego 2, Lucas 2, Xande 1 e Marcelo 1; Ana, que não é desse campeonato, fica em 2', J(sv) === J({ skipped: false, players: 5, written: 5, truncated: false }) && J(Object.fromEntries(ranking1())) === J({ beto: 1.5, ana: 2, diego: 2, lucas: 2, xande: 1, marcelo: 1 }), { sv, ranking: ranking1() });
  check('o caso real, passo 3: a conferência do app, olhando TODOS os campeonatos finalizados (08/12, 24/11 e 18/09), não acha nenhuma diferença no Ranking', real1.api.titlesAudit(REAL_CHAMPS(), real1.st.ranks).length === 0, real1.api.titlesAudit(REAL_CHAMPS(), real1.st.ranks).map(x => [x.name, x.from, x.to]));
  const svAgain = await lib.syncChampionTitles(real1.serverDb, { leagueId: 'L1', champId: 'cC' });
  check('o servidor rodando de novo (o gatilho disparou duas vezes, por exemplo) não muda nada: 0 gravados e o Ranking igual', svAgain.written === 0 && J(Object.fromEntries(ranking1())) === J({ beto: 1.5, ana: 2, diego: 2, lucas: 2, xande: 1, marcelo: 1 }));
  const real2 = makeEnv({ admin: true, champs: [ACTIVE({ id: 'cC' })], store: preReal() }); real2.st.modal = regModal(listaReal());
  await real2.api.saveChampion();
  refreshRanks(real2);
  check('o mesmo registro feito pelo ADMIN: o app dele grava o campeonato e o Ranking juntos (a conferência não acha diferença na hora, sem esperar o servidor)', real2.store.get(CH('cC')).status === 'completed' && real2.log.tx === 1 && real2.api.titlesAudit(REAL_CHAMPS(), real2.st.ranks).length === 0 && real2.store.get(TT('xande')).titles === 1 && real2.store.get(TT('beto')).titles === 1.5 && real2.calls.toasts.length === 0, { toasts: real2.calls.toasts, audit: real2.api.titlesAudit(REAL_CHAMPS(), real2.st.ranks).length });
  const before2 = clone([...real2.store.entries()]);
  const sv2 = await lib.syncChampionTitles(real2.serverDb, { leagueId: 'L1', champId: 'cC' });
  check('...e o servidor, quando o gatilho dispara depois, vê tudo certo e NÃO grava nada (sem título em dobro)', sv2.written === 0 && J([...real2.store.entries()]) === J(before2), sv2);
  const real3 = makeEnv({ admin: false, champs: [ACTIVE({ id: 'cC' })], store: preReal() }); real3.st.modal = regModal(listaReal()); real3.ctl.failCommit = true;
  await real3.api.saveChampion();
  check('se a gravação do campeonato falha (sem conexão) nada é gravado: o campeonato continua em andamento, a janela volta como estava e o servidor não tem o que completar (o gatilho só age com a lista registrada)', real3.store.get(CH('cC')).status === 'active' && lib.shouldSync(ACTIVE({ id: 'cC' }), real3.store.get(CH('cC'))) === false && real3.st.modal.type === 'champion' && /^Erro ao salvar campeão: sem conexão$/.test(lastToast(real3)));

  // ══ 14. NO CÓDIGO: A TELA, AS REGRAS, O MANUAL E O CI ═════════════════════════════════════════════════════════════════════
  check('o Painel Admin tem o botão "🧮 Conferir os títulos" logo depois do "🧹 Limpar títulos órfãos" (Ações)', /<button onclick="cleanOrphanTitles\(\)" class="btn btn-ghost"[^>]*>\s*🧹 Limpar títulos órfãos\s*<\/button>\s*<button onclick="openTitlesCheck\(\)" class="btn btn-ghost"[^>]*>\s*🧮 Conferir os títulos\s*<\/button>/.test(html));
  check('a janela da conferência entra na lista de janelas desenhadas (logo depois do Painel Admin)', html.includes('+mAdminPanel()+mTitlesCheck()+mMjTeamDetail()'));
  check('o registrar NÃO tem trava de admin (qualquer jogador registra): o campeonato (e, só para o admin, os títulos) vão numa transação só, não mais o campeonato primeiro e os títulos depois, um a um', !/if \(!isAdmin\(\)\)/.test(saveCode) && !/Só o administrador registra/.test(saveCode) && /const admin = isAdmin\(\);/.test(saveCode) && /await DB\.runTransaction\(async tx => \{\n      const ref = ldoc\(`championships\/\$\{champId\}`\);/.test(saveCode) && !/await ldoc\(`championships\/\$\{champId\}`\)\.update\(upd\)/.test(saveCode) && !/await pref\.(?:update|set)\(/.test(saveCode));
  check('só o admin lê e grava o Ranking (quem não é admin nem lê os documentos de títulos), a conta é a do titlesFixDoc (a mesma do servidor e da conferência, não mais o championTitleChange) e quem não é admin recebe o aviso verde', /if \(admin && !cur\.freeMode\) for \(const p of players\)/.test(saveCode) && /titlesFixDoc\(\{ name: p\.name, entries: \[\{ date: champDate, weight: p\.weight, team: champTeam, champId \}\] \}/.test(saveCode) && !/championTitleChange\(/.test(saveCode) && /if \(!admin && !freeChamp\) toast\('Campeões registrados! Os títulos entram no Ranking em instantes\.', 'ok'\);/.test(saveCode));
  check('as regras do Firestore continuam deixando só o admin gravar o Ranking de títulos (é por isso que o servidor completa o Ranking quando um jogador comum registra os campeões)', /match \/leagues\/\{leagueId\}\/player_titles\/\{docId\} \{\n      allow read: if isLeagueActiveUser\(leagueId\);\n      allow write: if isLeagueAdmin\(leagueId\);\n    \}/.test(rules));
  check('o servidor tem o gatilho syncChampionTitles (functions/index.js) e a conta fica em functions/champion-titles.js (testes em champion-titles-test.js)', /exports\.syncChampionTitles = onDocumentWritten\(/.test(indexJs) && /require\("\.\/champion-titles"\)/.test(indexJs) && typeof lib.syncChampionTitles === 'function' && typeof lib.shouldSync === 'function');
  const secR = (() => { const i = manual.indexOf('id="registrar-campeoes"'); return i < 0 ? '' : manual.slice(i, manual.indexOf('<h3', i + 30)); })();
  const pr = plain(secR);
  check('manual (seção 03): "Quem registra os campeões" diz que qualquer jogador registra (mudar a lista é do admin), que o servidor atualiza o Ranking sozinho (com o aviso), tudo ou nada, sem repetir jogador, uma vez só (o admin edita) e o que acontecia antes', /Qualquer jogador da liga pode registrar/.test(pr) && !/Só o admin registra/.test(pr) && /mudar a lista depois de registrada, no Histórico, é com o admin/.test(pr) && /O Ranking de títulos se atualiza sozinho/.test(pr) && /o servidor põe o título de cada campeão no Ranking em poucos segundos/.test(pr) && /Se quem registra é admin, o app dele grava o campeonato e os títulos juntos/.test(pr) && /Campeões registrados! Os títulos entram no Ranking em instantes\./.test(pr) && /ou grava tudo, ou nada/.test(pr) && /não pode aparecer duas vezes/.test(pr) && /Um campeonato já registrado não é registrado de novo/.test(pr) && /o admin usa ✏️ Editar campeões/.test(pr) && /títulos faltando no Ranking/.test(pr) && /🧮 Conferir os títulos/.test(pr), pr.slice(0, 1400));
  check('manual: a seção "Quem registra os campeões" vem antes de "Corrigir os campeões depois de finalizado" e liga para a conferência', manual.indexOf('id="registrar-campeoes"') > 0 && manual.indexOf('id="registrar-campeoes"') < manual.indexOf('id="editar-campeoes"') && /href="#conferir-titulos"/.test(secR));
  const secC = (() => { const i = manual.indexOf('id="conferir-titulos"'); return i < 0 ? '' : manual.slice(i, manual.indexOf('<h3', i + 30)); })();
  const pc = plain(secC);
  check('manual (Painel Admin): "Conferir os títulos" diz o caminho (Painel Admin → Ações), que mostra só quem está diferente com o antes e o depois, que nada muda até Acertar o Ranking, só a diferença, tudo ou nada e plano gratuito', /Painel Admin → Ações → 🧮 Conferir os títulos/.test(pc) && /só quem está diferente/.test(pc) && /½ → 1½/.test(pc) && /Nada muda até tocar em Acertar o Ranking/.test(pc) && /só pela diferença acertada/.test(pc) && /Tudo ou nada/.test(pc) && /não mostra mais ninguém/.test(pc) && /plano gratuito/.test(pc.toLowerCase()), pc.slice(0, 900));
  check('manual: não conta nada de uma liga específica (sem nomes de jogadores nem datas reais nos exemplos de títulos)', !/Xande|Diego|Lucas|Marcelo/.test(pr + pc) && !/mxfc8gijsg7ap/.test(manual));
  const stepM = /- name: (Testes do app \(registrar os campeões e conferir o Ranking de títulos[^\n]*)\n\s+working-directory: functions\n\s+run: node test\/client-champion-register-test\.js/.exec(ci);
  check('CI: o teste do registrar os campeões e da conferência roda (passo "Testes do app (registrar os campeões …)" executando test/client-champion-register-test.js, sem ": " no nome)', !!stepM && !/: /.test(stepM[1]), stepM && stepM[1]);
  const stepS = /- name: (Testes do servidor \(Ranking de títulos[^\n]*)\n\s+working-directory: functions\n\s+run: node test\/champion-titles-test\.js/.exec(ci);
  check('CI: o teste do servidor (gatilho do Ranking de títulos) roda logo depois, sem ": " no nome', !!stepS && !/: /.test(stepS[1]) && ci.indexOf('node test/client-champion-register-test.js') < ci.indexOf('node test/champion-titles-test.js'), stepS && stepS[1]);
  check('CI: o rótulo do passo do sorteio diz "os 2 modos do botão Sortear" (sobraram 2 botões; o "3 modos" era resto do item 52)', /os 2 modos do botão Sortear/.test(ci) && !/os 3 modos do botão Sortear/.test(ci));

  console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
  finished = true;
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FALHOU com erro:', e && e.stack || e); process.exit(1); });
