// Blindar o Ranking de títulos (acompanhamento do item 53, 10/12/2026): 3 riscos que ficaram no código das funções do app que mexem em player_titles SEM transação.
//   1. renamePlayer: renomear um jogador para um nome que já é de outro (no elenco, ou só com títulos no Ranking) gravava POR CIMA do documento do outro: os títulos (e o cadastro) dele sumiam.
//   2. cleanOrphanTitles ("🧹 Limpar títulos órfãos", Painel Admin): tratava como órfã QUALQUER entrada sem champId (registro antigo, que o resto do app entende pela data e pelo time) e apagava o
//      documento de quem só tinha registro antigo ou só o total; e, com a lista de campeonatos ainda não carregada, TODO título parecia órfão.
//   3. deleteChampionship: ao excluir um campeonato, somava o peso CRU de cada entrada (sem a regra 1 ou ½ do resto do app) e casava o registro antigo pelo peso cru: com um peso ausente ou em texto o
//      total virava NaN/texto e o registro antigo não saía; e reescrevia o documento de quem nem tinha entrada daquele campeonato.
// O código do app é o REAL do index.html (fatiado e executado com um banco de mentira simples, em memória, que registra cada leitura e cada gravação).
const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8').replace(/\r\n/g, '\n');
const html = read('index.html'), manual = read('manual.html'), ci = read('.github/workflows/ci.yml');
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
const keyCode = slice('const playerKey =', '\n\n');
const champWCode = slice('const champW =', '\n');
const cleanCode = slice('async function cleanOrphanTitles() {', 'async function loadAdminUsers() {');
const deleteCode = slice('async function deleteChampionship(id) {', 'function defPlayers() {');
const renameCode = slice('async function renamePlayer() {', 'async function migrateRenameInChamps(');
// o ajudante compartilhado que tira entradas de um documento de títulos (fica logo antes de deleteChampionship)
const helperCode = slice('function titleDocWithout(', 'async function deleteChampionship(id) {');

const J = JSON.stringify;
const clone = x => JSON.parse(J(x));
const L = 'leagues/L1/';
const CH = id => L + 'championships/' + id;
const TT = key => L + 'player_titles/' + key;
const RG = key => L + 'player_registry/' + key;
const E = (champId, date, team, weight = 1) => ({ date, weight, team, champId });
const sumW = es => es.reduce((s, e) => s + (e.weight === 0.5 ? 0.5 : 1), 0);
const TD = (name, entries, extra = {}) => ({ name, titles: sumW(entries), last_date: entries.reduce((d, e) => (e.date > d ? e.date : d), ''), entries, ...extra });
const CHAMP = (id, date, champion, players, extra = {}) => ({ id, status: 'completed', date, champion, champion_players: players, teams: ['preto', 'azul', 'verde'], ...extra });
const stripId = c => { const { id, ...rest } = c; return rest; };

// Um banco de mentira SEM transação (como o app usa nestas 3 funções): cada get/set/update/delete e cada lote (batch) vira uma linha do registro; falhas podem ser forçadas.
function makeEnv({ store: init = {}, players = [], champs = [], ready = true, admin = true, finMens = {}, noDB = false } = {}) {
  const store = new Map(Object.entries(init));
  const log = { ops: [], reads: [], commits: [], lists: [] };
  const fail = { get: null, update: null, commit: false, list: false };
  const calls = { toasts: [], renders: 0, contacts: [], stars: [], rivals: [], closes: 0, confirms: [] };
  const snapOf = p => ({ exists: store.has(p), id: p.split('/').pop(), data: () => (store.has(p) ? clone(store.get(p)) : undefined) });
  const apply = (op, p, d) => {
    if (op === 'delete') store.delete(p);
    else if (op === 'set') store.set(p, clone(d));
    else { if (!store.has(p)) throw new Error('NOT_FOUND: update de um documento que não existe (como no Firestore de verdade)'); store.set(p, { ...store.get(p), ...clone(d) }); }
  };
  const mkRef = p => {
    if (p.endsWith('/')) throw new Error('Invalid document reference (o id do documento está vazio)'); // o Firestore recusa referência sem id
    return {
    path: p,
    get: async () => { log.reads.push(p); if (fail.get && fail.get(p)) throw new Error('sem conexão'); return snapOf(p); },
    set: async d => { log.ops.push(['set', p, clone(d)]); apply('set', p, d); },
    update: async d => { if (fail.update && fail.update(p)) throw new Error('sem conexão'); log.ops.push(['update', p, clone(d)]); apply('update', p, d); },
    delete: async () => { log.ops.push(['delete', p]); apply('delete', p); },
    };
  };
  const DB = {
    batch() {
      const ops = [];
      return {
        update: (ref, d) => ops.push(['update', ref.path, clone(d)]),
        delete: ref => ops.push(['delete', ref.path]),
        set: (ref, d) => ops.push(['set', ref.path, clone(d)]),
        commit: async () => { if (fail.commit) throw new Error('sem conexão'); for (const [op, p, d] of ops) { log.ops.push([op, p, d]); apply(op, p, d); } log.commits.push(ops); }, // tudo ou nada: só grava no fim
      };
    },
  };
  const st = { players, champs, ready, finMens, leagueId: 'L1', modal: null, histId: 'h', confirmDelete: 'c1', ranks: [] };
  const env = {
    st, DB: noDB ? null : DB, isAdmin: () => admin, ldoc: p => mkRef(L + p),
    col: name => ({
      doc: id => mkRef(L + name + '/' + id),
      get: async () => { log.lists.push(name); if (fail.list) throw new Error('sem conexão'); return { docs: [...store.keys()].filter(k => k.startsWith(L + name + '/') && !k.slice((L + name + '/').length).includes('/')).map(k => ({ id: k.split('/').pop(), ref: mkRef(k), exists: true, data: () => clone(store.get(k)) })) }; },
    }),
    toast: (m, t) => { calls.toasts.push([m, t]); }, render: () => { calls.renders++; }, closeModal: () => { calls.closes++; st.modal = null; },
    confirm: msg => { calls.confirms.push(msg); return true; }, today: () => '2026-12-10',
    saveContact: async (k, n) => { calls.contacts.push([k, n]); }, starSync: r => { calls.stars.push(r || null); }, rivalSync: r => { calls.rivals.push(r || null); },
  };
  const names = Object.keys(env);
  const body = [keyCode, champWCode, helperCode, cleanCode, deleteCode, renameCode].join('\n') + `
return { playerKey, champW, cleanOrphanTitles, deleteChampionship, renamePlayer, titleDocWithout };`;
  const api = new Function(...names, body)(...names.map(n => env[n]));
  return { api, st, store, log, fail, calls };
}
const lastToast = e => (e.calls.toasts.length ? e.calls.toasts[e.calls.toasts.length - 1][0] : null);
const titlesOf = e => [...e.store.entries()].filter(([k]) => k.startsWith(L + 'player_titles/')).map(([k, v]) => [k.split('/').pop(), v.titles]);
const writesOn = (e, part) => e.log.ops.filter(o => o[1].includes(part));
const rename = async (e, id, name, newName, whatsapp = '') => { e.st.modal = { type: 'renamePlayer', id, name, newName, whatsapp }; await e.api.renamePlayer(); };

(async () => {
  // ══ 1. RENOMEAR UM JOGADOR PARA UM NOME QUE JÁ É DE OUTRO ═════════════════════════════════════════════════════════════════════
  const REG = (name, extra = {}) => ({ name, added: '2026-01-01', active: true, ...extra });
  const base1 = () => ({
    [RG('beto')]: REG('Beto', { stars: 3 }), [RG('diego')]: REG('Diego', { stars: 4, goleiro: true }), [RG('ana')]: REG('Ana'),
    [TT('beto')]: TD('Beto', [E('c1', '2026-10-01', 'azul')]),
    [TT('diego')]: TD('Diego', [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'verde', 0.5)]),
  });
  const PL1 = [{ id: 'ana', name: 'Ana', active: true }, { id: 'beto', name: 'Beto', stars: 3, added: '2026-01-01', active: true }, { id: 'diego', name: 'Diego', stars: 4, goleiro: true, active: true }];
  const antes1 = base1();
  const r1 = makeEnv({ store: base1(), players: PL1.map(p => ({ ...p })) });
  await rename(r1, 'beto', 'Beto', 'Diego');
  check('Beto renomeado para "Diego" (já existe no elenco e no Ranking): RECUSADO, sem gravar NADA (o cadastro, os títulos e o contato do Diego não são tocados)', r1.log.ops.length === 0 && r1.calls.contacts.length === 0 && r1.calls.stars.length === 0 && r1.calls.rivals.length === 0, { ops: r1.log.ops, contacts: r1.calls.contacts });
  check('...o Diego continua com os 1½ título (2 entradas), o cadastro dele (nota 4, goleiro) e o Beto continua com o dele', J(r1.store.get(TT('diego'))) === J(antes1[TT('diego')]) && J(r1.store.get(RG('diego'))) === J(antes1[RG('diego')]) && J(r1.store.get(TT('beto'))) === J(antes1[TT('beto')]) && r1.store.has(RG('beto')), { diego: r1.store.get(TT('diego')), reg: r1.store.get(RG('diego')) });
  check('...a mensagem diz que o nome já existe NO ELENCO (com o nome do outro) e a janela continua aberta para escolher outro nome', lastToast(r1) === 'Já existe "Diego" no elenco. Use outro nome.' && r1.st.modal && r1.st.modal.type === 'renamePlayer' && r1.calls.closes === 0, { toast: lastToast(r1), modal: r1.st.modal });

  const r2 = makeEnv({ store: base1(), players: PL1.map(p => ({ ...p })) });
  await rename(r2, 'beto', 'Beto', 'DIEGO');
  check('o mesmo nome com outras letras ("DIEGO") também é o Diego (a chave ignora maiúsculas): recusado, sem gravar nada, e a mensagem chama o outro pelo nome do cadastro ("Diego", não "DIEGO")', r2.log.ops.length === 0 && lastToast(r2) === 'Já existe "Diego" no elenco. Use outro nome.', { ops: r2.log.ops, toast: lastToast(r2) });
  const r2b = makeEnv({ store: base1(), players: PL1.map(p => ({ ...p })) });
  await rename(r2b, 'beto', 'Beto', 'Díego');
  check('...e com acento ("Díego"), que a chave também ignora: recusado', r2b.log.ops.length === 0 && /Já existe/.test(lastToast(r2b) || ''), r2b.log.ops);

  // alguém que SAIU do elenco mas guarda os títulos no Ranking: o nome ainda é dele
  const base3 = () => { const b = base1(); delete b[RG('diego')]; return b; };
  const r3 = makeEnv({ store: base3(), players: PL1.filter(p => p.id !== 'diego').map(p => ({ ...p })) });
  await rename(r3, 'beto', 'Beto', 'diego');
  check('o nome é de alguém que saiu do elenco mas ainda tem títulos no Ranking: recusado também (senão os títulos dele sumiriam), sem gravar nada, e a mensagem diz que é do Ranking e chama o outro pelo nome gravado ("Diego")', r3.log.ops.length === 0 && J(r3.store.get(TT('diego'))) === J(base1()[TT('diego')]) && lastToast(r3) === 'Já existe "Diego" no Ranking de títulos. Use outro nome.', { ops: r3.log.ops, toast: lastToast(r3) });
  // só o cadastro (sem títulos)
  const base4 = () => { const b = base1(); delete b[TT('diego')]; return b; };
  const r4 = makeEnv({ store: base4(), players: PL1.map(p => ({ ...p })) });
  await rename(r4, 'beto', 'Beto', 'Diego');
  check('o nome é de alguém do elenco que ainda não tem títulos: recusado (o cadastro dele, com nota e goleiro, seria gravado por cima)', r4.log.ops.length === 0 && J(r4.store.get(RG('diego'))) === J(base1()[RG('diego')]), { ops: r4.log.ops });
  // cadastro antigo: o documento não tem a chave do nome como id
  const PLX = [{ id: 'ana', name: 'Ana', active: true }, { id: 'beto', name: 'Beto', active: true }, { id: 'x9', name: 'Diego', active: true }];
  const base5 = () => ({ [RG('beto')]: REG('Beto'), [RG('x9')]: REG('Diego'), [TT('beto')]: TD('Beto', [E('c1', '2026-10-01', 'azul')]) });
  const r5 = makeEnv({ store: base5(), players: PLX.map(p => ({ ...p })) });
  await rename(r5, 'beto', 'Beto', 'Diego');
  check('cadastro antigo (id "x9", o nome é "Diego"): o nome já é de outro jogador do elenco mesmo com o id diferente: recusado, sem gravar nada', r5.log.ops.length === 0 && /Já existe "Diego"/.test(lastToast(r5) || ''), { ops: r5.log.ops, toast: lastToast(r5) });

  // cadastro cujo id é a chave do nome novo mas cujo nome é outro (restou de uma troca de nome antiga): gravar "Diego" sobrescreveria o documento dele
  const PLY = [{ id: 'ana', name: 'Ana', active: true }, { id: 'beto', name: 'Beto', active: true }, { id: 'diego', name: 'Diego Souza', active: true }];
  const r5b = makeEnv({ store: { [RG('beto')]: REG('Beto'), [RG('diego')]: REG('Diego Souza'), [TT('beto')]: TD('Beto', [E('c1', '2026-10-01', 'azul')]) }, players: PLY.map(p => ({ ...p })) });
  await rename(r5b, 'beto', 'Beto', 'Diego');
  check('o id de outro cadastro é a chave do nome novo ('+'"diego") mesmo com o nome dele sendo outro ("Diego Souza"): recusado, sem gravar nada (o documento dele seria sobrescrito)', r5b.log.ops.length === 0 && /Já existe "Diego Souza" no elenco/.test(lastToast(r5b) || ''), { ops: r5b.log.ops, toast: lastToast(r5b) });
  // o próprio jogador de cadastro antigo (id "x1") renomeado só nas letras: o nome novo tem a chave do nome antigo, mas ele NÃO é outra pessoa
  const base5c = () => ({ [RG('x1')]: REG('Ana'), [TT('ana')]: TD('Ana', [E('c1', '2026-10-01', 'azul')]) });
  const r5c = makeEnv({ store: base5c(), players: [{ id: 'x1', name: 'Ana', active: true }] });
  await rename(r5c, 'x1', 'Ana', 'ANA');
  check('o próprio jogador de cadastro antigo (id "x1", nome "Ana") renomeado só nas letras ("ANA") não é recusado: ele não é outra pessoa (o cadastro vai para a chave nova, e o título dele junto)', /Nome atualizado/.test(lastToast(r5c) || '') && r5c.store.get(RG('ana')).name === 'ANA' && !r5c.store.has(RG('x1')) && r5c.store.get(TT('ana')).titles === 1, { toast: lastToast(r5c), keys: [...r5c.store.keys()] });

  // o id do cadastro ("diego") JÁ é a chave do nome novo ("Diego") mas o nome de hoje é outro ("Diego Souza"): é o próprio documento dele, não outra pessoa
  const r5d = makeEnv({ store: { [RG('diego')]: REG('Diego Souza'), [TT('diego')]: TD('Diego Souza', [E('c1', '2026-10-01', 'azul')]) }, players: [{ id: 'diego', name: 'Diego Souza', active: true }] });
  await rename(r5d, 'diego', 'Diego Souza', 'Diego');
  check('cadastro cujo id já é a chave do nome novo ("diego" para o nome "Diego Souza" virar "Diego") não é recusado: o documento é o dele; o nome é corrigido no cadastro e no Ranking, e o título continua um só', /Nome atualizado/.test(lastToast(r5d) || '') && r5d.store.get(RG('diego')).name === 'Diego' && r5d.store.get(TT('diego')).name === 'Diego' && r5d.store.get(TT('diego')).titles === 1, { toast: lastToast(r5d), reg: r5d.store.get(RG('diego')) });

  // a conferência do nome novo é feita ANTES de gravar, e uma falha ao conferir não deixa gravação pela metade
  const r6 = makeEnv({ store: base1(), players: PL1.filter(p => p.id !== 'diego').map(p => ({ ...p })) });
  r6.fail.get = p => p === TT('diego');
  await rename(r6, 'beto', 'Beto', 'Diego');
  check('sem conseguir conferir se o nome novo já tem títulos (sem conexão): avisa o erro e NÃO grava nada (nem o cadastro novo nem a troca de contato)', r6.log.ops.length === 0 && r6.calls.contacts.length === 0 && /Erro/.test(lastToast(r6) || ''), { ops: r6.log.ops, toast: lastToast(r6) });

  // o que continua funcionando igual: nome livre
  const base7 = () => ({
    [RG('beto')]: REG('Beto', { stars: 3, goleiro: true }), [RG('ana')]: REG('Ana'),
    [TT('beto')]: TD('Beto', [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'verde', 0.5)]),
    [L + 'player_photos/beto']: { url: 'foto-beto' },
    [CH('c1')]: CHAMP('c1', '2026-10-01', 'azul', [{ name: 'Beto', weight: 1 }, { name: 'Ana', weight: 1 }], { teamRosters: { azul: ['Beto', 'Ana'] } }),
    [CH('c2')]: CHAMP('c2', '2026-11-01', 'verde', [{ name: 'Beto', weight: 0.5 }]),
  });
  const PL7 = [{ id: 'ana', name: 'Ana', active: true }, { id: 'beto', name: 'Beto', stars: 3, goleiro: true, added: '2026-01-01', active: true }];
  const CH7 = [{ id: 'c1', ...stripId(base7()[CH('c1')]) }, { id: 'c2', ...stripId(base7()[CH('c2')]) }].map(c => ({ ...c }));
  const r7 = makeEnv({ store: base7(), players: PL7.map(p => ({ ...p })), champs: CH7 });
  await rename(r7, 'beto', 'Beto', 'Beto Silva', '11999998888');
  check('nome livre ("Beto Silva"): o cadastro vai para a chave nova (com nota e goleiro) e o antigo sai; o WhatsApp acompanha', !r7.store.has(RG('beto')) && r7.store.get(RG('beto_silva')).name === 'Beto Silva' && r7.store.get(RG('beto_silva')).stars === 3 && r7.store.get(RG('beto_silva')).goleiro === true && J(r7.calls.contacts) === J([['beto', ''], ['beto_silva', '11999998888']]), { reg: r7.store.get(RG('beto_silva')), contacts: r7.calls.contacts });
  check('...os títulos vão inteiros para a chave nova (mesmas 2 entradas, 1½ título), com o nome novo, e o documento antigo sai', !r7.store.has(TT('beto')) && J(r7.store.get(TT('beto_silva'))) === J({ ...TD('Beto Silva', [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'verde', 0.5)]) }), r7.store.get(TT('beto_silva')));
  check('...a foto vai junto, o nome é trocado nas listas de campeões e nos elencos dos campeonatos, e a janela fecha com "Nome atualizado!"', !r7.store.has(L + 'player_photos/beto') && r7.store.get(L + 'player_photos/beto_silva').url === 'foto-beto' && J(r7.store.get(CH('c1')).champion_players.map(p => p.name)) === J(['Beto Silva', 'Ana']) && J(r7.store.get(CH('c1')).teamRosters.azul) === J(['Beto Silva', 'Ana']) && r7.store.get(CH('c2')).champion_players[0].name === 'Beto Silva' && r7.st.modal === null && /Nome atualizado/.test(lastToast(r7) || ''), { c1: r7.store.get(CH('c1')), toast: lastToast(r7) });
  check('...e avisa estrelas e rival da troca de chave (from beto, to beto_silva)', J(r7.calls.stars) === J([{ from: 'beto', to: 'beto_silva' }]) && J(r7.calls.rivals) === J([{ from: 'beto', to: 'beto_silva' }]), r7.calls);
  const r8 = makeEnv({ store: { [RG('joao')]: REG('Joao'), [TT('joao')]: TD('Joao', [E('c1', '2026-10-01', 'azul')]) }, players: [{ id: 'joao', name: 'Joao', active: true }] });
  await rename(r8, 'joao', 'Joao', 'João');
  check('só o acento ("Joao" → "João", mesma chave): nada de recusa; o nome é corrigido no cadastro e no Ranking, e o título continua um só', r8.store.get(RG('joao')).name === 'João' && r8.store.get(TT('joao')).name === 'João' && r8.store.get(TT('joao')).titles === 1 && r8.store.get(TT('joao')).entries.length === 1 && /Nome atualizado/.test(lastToast(r8) || ''), { toast: lastToast(r8), titles: r8.store.get(TT('joao')) });
  const r9 = makeEnv({ store: { [RG('beto')]: REG('Beto') }, players: [{ id: 'beto', name: 'Beto', active: true }] });
  await rename(r9, 'beto', 'Beto', 'Roberto');
  check('quem não tem títulos no Ranking renomeia normalmente, e nenhum documento de títulos é criado do nada', r9.store.has(RG('roberto')) && !r9.store.has(RG('beto')) && ![...r9.store.keys()].some(k => k.includes('player_titles')) && /Nome atualizado/.test(lastToast(r9) || ''), { keys: [...r9.store.keys()], toast: lastToast(r9) });
  const r10 = makeEnv({ store: base1(), players: PL1.map(p => ({ ...p })) });
  await rename(r10, 'beto', 'Beto', 'Beto', '11999990000');
  check('só o WhatsApp (o nome é o mesmo): salva o contato e fecha, sem nenhuma conferência de nome (nem leitura do Ranking)', J(r10.calls.contacts) === J([['beto', '11999990000']]) && r10.log.reads.length === 0 && r10.log.ops.length === 0 && r10.calls.closes === 1, { contacts: r10.calls.contacts, reads: r10.log.reads });

  // ══ 2. "🧹 LIMPAR TÍTULOS ÓRFÃOS" ═════════════════════════════════════════════════════════════════════════════════════════════
  const VALID = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  const clean = async (store, opts = {}) => { const e = makeEnv({ store, champs: VALID.map(c => ({ ...c })), ...opts }); await e.api.cleanOrphanTitles(); return e; };
  // registro antigo: entrada SEM champId (o resto do app entende pela data e pelo time)
  const legacy = (date, team, weight = 1) => ({ date, weight, team });
  const o1 = await clean({ [TT('velho')]: TD('Velho', [legacy('2025-05-01', 'azul'), legacy('2025-06-01', 'verde', 0.5)]) });
  check('quem só tem registro ANTIGO (entradas sem champId) NÃO perde o documento nem os títulos (antes o botão apagava o documento inteiro)', J(o1.store.get(TT('velho'))) === J(TD('Velho', [legacy('2025-05-01', 'azul'), legacy('2025-06-01', 'verde', 0.5)])) && o1.log.ops.length === 0 && lastToast(o1) === 'Nenhum título órfão encontrado.', { doc: o1.store.get(TT('velho')), ops: o1.log.ops, toast: lastToast(o1) });
  const o2 = await clean({ [TT('so_total')]: { name: 'SoTotal', titles: 2, last_date: '2024-01-01' } });
  check('documento só com o total (sem a lista de entradas, formato antigo) também NÃO é apagado', J(o2.store.get(TT('so_total'))) === J({ name: 'SoTotal', titles: 2, last_date: '2024-01-01' }) && o2.log.ops.length === 0, { doc: o2.store.get(TT('so_total')), ops: o2.log.ops });
  const o3 = await clean({ [TT('misto')]: TD('Misto', [legacy('2025-05-01', 'azul'), E('c1', '2026-10-01', 'azul'), E('gone', '2026-11-01', 'verde', 0.5), E('c2', '2026-09-01', 'verde')]) });
  const m3 = o3.store.get(TT('misto'));
  check('órfã de verdade (champId de um campeonato que não existe mais) sai; o registro antigo e as entradas de campeonatos que existem ficam', m3 && J(m3.entries) === J([legacy('2025-05-01', 'azul'), E('c1', '2026-10-01', 'azul'), E('c2', '2026-09-01', 'verde')]), m3);
  check('...o total diminui SÓ do que saiu (3½ → 3, o peso ½ da órfã) e a última data volta para a mais recente que sobrou', m3 && m3.titles === 3 && m3.last_date === '2026-10-01' && m3.name === 'Misto', m3);
  check('...e o botão avisa quantos documentos corrigiu', lastToast(o3) === '✅ 1 registro(s) de títulos corrigido(s).', lastToast(o3));
  const o4 = await clean({ [TT('so_orfa')]: TD('SoOrfa', [E('gone1', '2026-10-01', 'azul'), E('gone2', '2026-11-01', 'verde', 0.5)]), [TT('certo')]: TD('Certo', [E('c1', '2026-10-01', 'azul')]) });
  check('quem só tem entradas órfãs de verdade perde o documento (é para isso que o botão existe); quem está certo não é tocado', !o4.store.has(TT('so_orfa')) && J(o4.store.get(TT('certo'))) === J(TD('Certo', [E('c1', '2026-10-01', 'azul')])) && writesOn(o4, 'certo').length === 0 && /1 registro\(s\)/.test(lastToast(o4) || ''), { ops: o4.log.ops, toast: lastToast(o4) });
  const o5 = await clean({ [TT('ana')]: TD('Ana', [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'verde', 0.5)]), [TT('beto')]: TD('Beto', [E('c3', '2026-12-01', 'preto')]) });
  check('sem nada órfão: avisa "Nenhum título órfão encontrado." e não grava nada (nem abre um lote)', /Nenhum título órfão encontrado/.test(lastToast(o5) || '') && o5.log.ops.length === 0 && o5.log.commits.length === 0, { ops: o5.log.ops, commits: o5.log.commits.length });
  const o6 = await clean({ [TT('off')]: { name: 'Off', titles: 3, last_date: '2026-10-01', entries: [E('c1', '2026-10-01', 'azul'), E('c2', '2026-09-01', 'verde'), E('gone', '2026-08-01', 'azul')] } });
  check('documento certo (o total é a soma das entradas, 3): sai a órfã e o total vai para 2', o6.store.get(TT('off')).titles === 2 && o6.store.get(TT('off')).entries.length === 2, o6.store.get(TT('off')));
  const o7 = await clean({ [TT('extra')]: { name: 'Extra', titles: 5, last_date: '2026-10-01', entries: [E('c1', '2026-10-01', 'azul'), E('gone', '2026-08-01', 'azul', 0.5)] } });
  check('total antigo que as entradas não explicam (5 guardados, 1½ nas entradas) NÃO é refeito pela soma: só sai o ½ da órfã (5 → 4½)', o7.store.get(TT('extra')).titles === 4.5 && o7.store.get(TT('extra')).entries.length === 1, o7.store.get(TT('extra')));
  const o8 = await clean({ [TT('peso')]: { name: 'Peso', titles: 3.5, last_date: '2026-10-01', entries: [{ date: '2026-10-01', team: 'azul', champId: 'c1' }, { date: '2026-09-01', team: 'azul', champId: 'c2', weight: '0.5' }, { date: '2026-08-01', team: 'verde', champId: 'gone', weight: 1.7 }, { date: '2026-07-01', team: 'verde', champId: 'c3', weight: 1 }] } });
  check('o peso da órfã vale 1 ou ½ (a regra do resto do app): "1,7" conta 1, o peso em texto ("0.5") conta ½ e a entrada sem peso conta 1: o total nunca vira texto nem NaN (3½ → 2½)', o8.store.get(TT('peso')).titles === 2.5 && Number.isFinite(o8.store.get(TT('peso')).titles) && o8.store.get(TT('peso')).entries.length === 3, o8.store.get(TT('peso')));
  const o9 = await clean({ [TT('so_off')]: { name: 'SoOff', titles: 2, last_date: '2026-10-01', entries: [E('gone', '2026-08-01', 'azul')] } });
  check('sobrou total que as entradas não explicam e nenhuma entrada (2 guardados, 1 órfã): o documento FICA com o total que sobra (1) e a lista vazia, em vez de apagar o que ninguém provou órfão', o9.store.has(TT('so_off')) && o9.store.get(TT('so_off')).titles === 1 && o9.store.get(TT('so_off')).entries.length === 0 && o9.store.get(TT('so_off')).last_date === '2026-10-01', o9.store.get(TT('so_off')));
  const o10 = await clean({ [TT('entradas_torta')]: { name: 'Torta', titles: 1, last_date: '2026-10-01', entries: 'x' }, [TT('nulo')]: { name: 'Nulo', titles: 1, last_date: '2026-10-01', entries: [null, E('c1', '2026-10-01', 'azul'), E('gone', '2026-08-01', 'azul')] } });
  check('documento com a lista torta (texto no lugar da lista) não é tocado, e uma entrada nula no meio da lista não derruba o botão', J(o10.store.get(TT('entradas_torta'))) === J({ name: 'Torta', titles: 1, last_date: '2026-10-01', entries: 'x' }) && o10.store.get(TT('nulo')).entries.length === 2 && Number.isFinite(o10.store.get(TT('nulo')).titles), { torta: o10.store.get(TT('entradas_torta')), nulo: o10.store.get(TT('nulo')) });
  const oLote = await clean({ [TT('a')]: TD('A', [E('gone', '2026-08-01', 'azul')]), [TT('b')]: TD('B', [E('c1', '2026-10-01', 'azul'), E('gone', '2026-08-01', 'azul')]), [TT('c')]: TD('C', [E('c2', '2026-10-01', 'azul')]) });
  check('várias correções vão num lote só (tudo ou nada) e o aviso diz 2 registros', oLote.log.commits.length === 1 && oLote.log.commits[0].length === 2 && lastToast(oLote) === '✅ 2 registro(s) de títulos corrigido(s).', { commits: oLote.log.commits, toast: lastToast(oLote) });

  // segurança: sem a lista de campeonatos, tudo pareceria órfão
  const store11 = () => ({ [TT('ana')]: TD('Ana', [E('c1', '2026-10-01', 'azul')]), [TT('beto')]: TD('Beto', [E('c2', '2026-11-01', 'verde')]) });
  const n1 = makeEnv({ store: store11(), champs: [], ready: false });
  await n1.api.cleanOrphanTitles();
  check('com os campeonatos AINDA CARREGANDO (a lista está vazia só porque não chegou) o botão não faz nada: nem lê o Ranking, nem grava, e pede para tentar de novo', n1.log.ops.length === 0 && n1.log.lists.length === 0 && lastToast(n1) === 'Os campeonatos ainda estão carregando. Tente de novo em instantes.' && J(n1.store.get(TT('ana'))) === J(store11()[TT('ana')]), { ops: n1.log.ops, lists: n1.log.lists, toast: lastToast(n1) });
  const n2 = makeEnv({ store: store11(), champs: [], ready: true });
  await n2.api.cleanOrphanTitles();
  check('sem NENHUM campeonato na liga mas com títulos no Ranking (a lista pode ter falhado): por segurança não apaga nada e explica', n2.log.ops.length === 0 && lastToast(n2) === 'Nenhum campeonato carregado: por segurança não limpei os títulos.' && n2.store.has(TT('ana')) && n2.store.has(TT('beto')), { ops: n2.log.ops, toast: lastToast(n2) });
  const n3 = makeEnv({ store: {}, champs: [], ready: true });
  await n3.api.cleanOrphanTitles();
  check('liga sem campeonato e sem Ranking: só diz que não há título órfão', lastToast(n3) === 'Nenhum título órfão encontrado.' && n3.log.ops.length === 0, lastToast(n3));
  const n4 = makeEnv({ store: store11(), champs: VALID.map(c => ({ ...c })), admin: false });
  await n4.api.cleanOrphanTitles();
  check('quem não é admin não pode: não lê nem grava nada', n4.log.ops.length === 0 && n4.log.lists.length === 0 && n4.calls.toasts.length === 0, n4.calls.toasts);
  const n5 = makeEnv({ store: { [TT('a')]: TD('A', [E('gone', '2026-08-01', 'azul')]) }, champs: VALID.map(c => ({ ...c })) });
  n5.fail.commit = true;
  let threw5 = null; try { await n5.api.cleanOrphanTitles(); } catch (e) { threw5 = e; }
  check('se a gravação do lote falhar (sem conexão): nada é gravado, o botão não estoura e avisa o erro', !threw5 && n5.store.has(TT('a')) && lastToast(n5) === 'Erro ao limpar os títulos: sem conexão', { threw: threw5 && threw5.message, toast: lastToast(n5) });
  const n7 = makeEnv({ store: store11(), champs: VALID.map(c => ({ ...c })), noDB: true });
  await n7.api.cleanOrphanTitles();
  check('sem conexão com o banco (DB nulo): o botão não faz nada', n7.log.ops.length === 0 && n7.log.lists.length === 0 && n7.calls.toasts.length === 0, n7.calls.toasts);
  const n6 = makeEnv({ store: store11(), champs: VALID.map(c => ({ ...c })) });
  n6.fail.list = true;
  let threw6 = null; try { await n6.api.cleanOrphanTitles(); } catch (e) { threw6 = e; }
  check('se a leitura do Ranking falhar: o botão não estoura e avisa o erro', !threw6 && lastToast(n6) === 'Erro ao limpar os títulos: sem conexão', { threw: threw6 && threw6.message, toast: lastToast(n6) });

  // ══ 3. EXCLUIR UM CAMPEONATO ══════════════════════════════════════════════════════════════════════════════════════════════════
  const del = async (store, champ, champs, opts = {}) => { const e = makeEnv({ store: { [CH(champ.id)]: stripId(champ), ...store }, champs: champs || [champ], ...opts }); await e.api.deleteChampionship(champ.id); return e; };
  const C1 = CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }, { name: 'Beto', weight: 0.5 }]);
  const d1 = await del({
    [TT('ana')]: TD('Ana', [E('c0', '2026-10-01', 'azul'), E('c1', '2026-12-08', 'preto'), E('c9', '2026-11-01', 'verde', 0.5)]),
    [TT('beto')]: TD('Beto', [E('c1', '2026-12-08', 'preto', 0.5), E('c0', '2026-10-01', 'azul')]),
    [TT('outro')]: TD('Outro', [E('c0', '2026-10-01', 'azul')]),
  }, C1);
  check('excluir um campeonato finalizado: tira a entrada DELE de cada campeão (Ana 2½ → 1½, Beto 1½ → 1), com a última data recalculada, e apaga o campeonato', d1.store.get(TT('ana')).titles === 1.5 && J(d1.store.get(TT('ana')).entries.map(e => e.champId)) === J(['c0', 'c9']) && d1.store.get(TT('ana')).last_date === '2026-11-01' && d1.store.get(TT('beto')).titles === 1 && d1.store.get(TT('beto')).last_date === '2026-10-01' && !d1.store.has(CH('c1')), { ana: d1.store.get(TT('ana')), beto: d1.store.get(TT('beto')) });
  check('...quem não era campeão (Outro) não é tocado, a tela sai do campeonato aberto e o aviso é "Campeonato excluído."', writesOn(d1, 'outro').length === 0 && d1.st.histId === null && d1.st.confirmDelete === null && /Campeonato excluído/.test(lastToast(d1) || ''), { ops: d1.log.ops, toast: lastToast(d1) });
  const d2 = await del({ [TT('ana')]: TD('Ana', [E('c1', '2026-12-08', 'preto')]), [TT('beto')]: TD('Beto', [E('c1', '2026-12-08', 'preto', 0.5)]) }, C1);
  check('quem só tinha o título deste campeonato perde o documento (sem entrada sobrando, sem total sobrando)', !d2.store.has(TT('ana')) && !d2.store.has(TT('beto')) && !d2.store.has(CH('c1')), [...d2.store.keys()]);
  const d3 = await del({ [TT('ana')]: { name: 'Ana', titles: 2, last_date: '2026-12-08', entries: [{ date: '2026-10-01', team: 'azul', champId: 'c0' }, E('c1', '2026-12-08', 'preto')] }, [TT('beto')]: { name: 'Beto', titles: 1, last_date: '2026-12-08', entries: [{ date: '2026-10-01', team: 'azul', champId: 'c0', weight: '0.5' }, E('c1', '2026-12-08', 'preto', 0.5)] } }, C1);
  check('entrada de OUTRO campeonato sem peso (registro antigo: vale 1) ou com o peso em texto ("0.5") não estraga o total de quem fica: Ana 2 → 1 e Beto 1 → ½ (antes ficava NaN / "00.5")', d3.store.get(TT('ana')).titles === 1 && d3.store.get(TT('beto')).titles === 0.5 && Number.isFinite(d3.store.get(TT('ana')).titles) && typeof d3.store.get(TT('beto')).titles === 'number', { ana: d3.store.get(TT('ana')), beto: d3.store.get(TT('beto')) });
  // registro antigo (sem champId) do campeonato excluído: casa por data, time e peso (1 ou ½)
  const d4 = await del({ [TT('ana')]: { name: 'Ana', titles: 2, last_date: '2026-12-08', entries: [E('c0', '2026-10-01', 'azul'), { date: '2026-12-08', team: 'preto' }] }, [TT('beto')]: { name: 'Beto', titles: 1.5, last_date: '2026-12-08', entries: [E('c0', '2026-10-01', 'azul'), { date: '2026-12-08', team: 'preto', weight: 0.5 }] } }, C1);
  check('registro antigo (sem champId) do campeonato excluído sai por data, time e peso: o de Ana (sem peso gravado, vale 1) e o de Beto (½) saem; os totais ficam 1 e 1', J(d4.store.get(TT('ana')).entries.map(e => e.champId)) === J(['c0']) && d4.store.get(TT('ana')).titles === 1 && J(d4.store.get(TT('beto')).entries.map(e => e.champId)) === J(['c0']) && d4.store.get(TT('beto')).titles === 1, { ana: d4.store.get(TT('ana')), beto: d4.store.get(TT('beto')) });
  const d4b = await del({ [TT('ana')]: { name: 'Ana', titles: 4, last_date: '2026-12-08', entries: [E('c0', '2026-10-01', 'azul'), { date: '2026-11-01', team: 'preto', weight: 1 }, { date: '2026-12-08', team: 'azul', weight: 1 }, { date: '2026-12-08', team: 'preto', weight: 1 }] } }, C1);
  check('registro antigo só sai se a data E o time forem os do campeonato excluído: o de outra data (mesmo time) e o de outro time (mesma data) ficam (4 → 3)', d4b.store.get(TT('ana')).entries.length === 3 && d4b.store.get(TT('ana')).titles === 3 && !d4b.store.get(TT('ana')).entries.some(e => !e.champId && e.date === '2026-12-08' && e.team === 'preto'), d4b.store.get(TT('ana')));
  const d5 = await del({ [TT('ana')]: TD('Ana', [E('c0', '2026-10-01', 'azul'), { date: '2026-12-08', team: 'preto', weight: 1 }]) }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 0.5 }]));
  check('registro antigo com o peso DIFERENTE do que a lista de campeões diz (1 contra ½) é de outra coisa: fica', d5.store.get(TT('ana')).entries.length === 2 && d5.store.get(TT('ana')).titles === 2 && writesOn(d5, 'player_titles').length === 0, d5.store.get(TT('ana')));
  const d6 = await del({ [TT('ana')]: TD('Ana', [E('c0', '2026-10-01', 'azul')]) }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }], { freeMode: true }));
  check('excluir um campeonato do plano gratuito (que nunca entrou no Ranking): os títulos de quem foi campeão NÃO são tocados (nenhuma gravação neles)', writesOn(d6, 'player_titles').length === 0 && J(d6.store.get(TT('ana'))) === J(TD('Ana', [E('c0', '2026-10-01', 'azul')])) && !d6.store.has(CH('c1')), { ops: d6.log.ops });
  const d6b = await del({ [TT('ana')]: { name: 'Ana', titles: 2, last_date: '2026-10-01', entries: [{ date: '2026-10-01', team: 'azul', champId: 'c0' }] } }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }]));
  check('...nem de quem é campeão do campeonato excluído mas não tem a entrada dele no documento (nada saiu: nada é gravado, e o total antigo de 2 fica como está)', writesOn(d6b, 'player_titles').length === 0 && d6b.store.get(TT('ana')).titles === 2 && !d6b.store.has(CH('c1')), { ops: d6b.log.ops });
  const d7 = await del({ [TT('ana')]: { name: 'Ana', titles: 3, last_date: '2026-12-08', entries: [E('c0', '2026-10-01', 'azul'), E('c1', '2026-12-08', 'preto')] } }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }]));
  check('total antigo que as entradas não explicam (3 guardados, as entradas somam 2): só sai o 1 deste campeonato (3 → 2), não é refeito pela soma das entradas', d7.store.get(TT('ana')).titles === 2 && d7.store.get(TT('ana')).entries.length === 1, d7.store.get(TT('ana')));
  const d8 = await del({ [TT('ana')]: TD('Ana', [E('c1', '2026-12-08', 'preto'), E('c1', '2026-12-08', 'preto')]) }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }]));
  check('entrada repetida do mesmo campeonato (as duas saem) e o título deixa de existir', !d8.store.has(TT('ana')) && !d8.store.has(CH('c1')), [...d8.store.keys()]);
  const d9 = await del({ [TT('ana')]: TD('Ana', [E('c1', '2026-12-08', 'preto')]) }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }, { name: 'Sem Documento', weight: 1 }, { name: '   ', weight: 1 }, { name: 'ANA', weight: 1 }]));
  check('campeão sem documento de títulos, nome em branco e o mesmo jogador escrito duas vezes ("Ana" e "ANA") não dão erro: o campeonato é excluído e o título dela sai uma vez só', !d9.store.has(TT('ana')) && !d9.store.has(CH('c1')) && /Campeonato excluído/.test(lastToast(d9) || ''), { toast: lastToast(d9), keys: [...d9.store.keys()] });
  const d9c = await del({}, CHAMP('c1', '2026-12-08', 'preto', null, { champion_players: undefined }));
  check('campeonato finalizado sem lista de campeões (registro antigo): é excluído sem erro e sem mexer no Ranking', !d9c.store.has(CH('c1')) && /Campeonato excluído/.test(lastToast(d9c) || '') && d9c.log.reads.length === 0, { toast: lastToast(d9c), reads: d9c.log.reads });
  const d9d = await del({ [TT('ana')]: { name: 'Ana', titles: 2, last_date: '2026-12-08', entries: [null, E('c1', '2026-12-08', 'preto')] } }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }]));
  check('uma entrada nula no meio da lista de quem foi campeão não derruba a exclusão: o título deste campeonato sai e o campeonato é excluído', !d9d.store.has(CH('c1')) && d9d.store.get(TT('ana')).entries.length === 1 && Number.isFinite(d9d.store.get(TT('ana')).titles), { toast: lastToast(d9d), ana: d9d.store.get(TT('ana')) });
  const d9b = await del({ [TT('ana')]: TD('Ana', [E('c1', '2026-12-08', 'preto')]) }, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }], { status: 'abandoned' }));
  check('campeonato que não está finalizado (abandonado) não mexe no Ranking: só ele é excluído', d9b.log.reads.every(r => !r.includes('player_titles')) && writesOn(d9b, 'player_titles').length === 0 && d9b.store.has(TT('ana')) && !d9b.store.has(CH('c1')), { reads: d9b.log.reads, ops: d9b.log.ops });
  const d10 = await del({}, CHAMP('c1', '2026-12-08', 'preto', [{ name: 'Ana', weight: 1 }], { status: 'active', champion: null, champion_players: null }));
  check('campeonato em andamento (sem campeões): é excluído e nenhum documento de títulos é lido ou gravado', !d10.store.has(CH('c1')) && d10.log.reads.every(r => !r.includes('player_titles')) && writesOn(d10, 'player_titles').length === 0, d10.log.reads);
  const d11 = makeEnv({ store: { [CH('c1')]: stripId(C1), [TT('ana')]: TD('Ana', [E('c1', '2026-12-08', 'preto')]) }, champs: [C1], admin: false });
  await d11.api.deleteChampionship('c1');
  check('quem não é admin não exclui: recusado, sem ler nem gravar nada', d11.log.ops.length === 0 && d11.log.reads.length === 0 && d11.store.has(CH('c1')) && /Apenas administradores/.test(lastToast(d11) || ''), d11.calls.toasts);
  const d12 = makeEnv({ store: { [CH('c1')]: stripId(C1), [TT('ana')]: TD('Ana', [E('c0', '2026-10-01', 'azul'), E('c1', '2026-12-08', 'preto')]), [TT('beto')]: TD('Beto', [E('c1', '2026-12-08', 'preto', 0.5)]) }, champs: [C1] });
  d12.fail.update = p => p === TT('ana');
  await d12.api.deleteChampionship('c1');
  check('se a gravação de um título falha (sem conexão), o campeonato NÃO é excluído (ele sai por último) e o erro aparece', d12.store.has(CH('c1')) && /Erro ao excluir/.test(lastToast(d12) || '') && d12.st.histId === 'h', { toast: lastToast(d12), keys: [...d12.store.keys()] });
  const d14 = makeEnv({ store: { [CH('c1')]: stripId(C1) }, champs: [C1], noDB: true });
  await d14.api.deleteChampionship('c1');
  check('sem conexão com o banco (DB nulo): avisa e não faz nada', d14.log.ops.length === 0 && lastToast(d14) === 'Banco de dados não conectado.', d14.calls.toasts);
  const d13 = makeEnv({ store: { [TT('ana')]: TD('Ana', [E('c1', '2026-12-08', 'preto')]) }, champs: [C1] });
  await d13.api.deleteChampionship('nao_existe');
  check('campeonato que não está na lista: não faz nada', d13.log.ops.length === 0 && d13.log.reads.length === 0 && d13.calls.toasts.length === 0, d13.calls.toasts);

  // ══ 4. O AJUDANTE QUE TIRA ENTRADAS (titleDocWithout) ═════════════════════════════════════════════════════════════════════════
  check('existe um ajudante único (titleDocWithout) que as duas funções usam para tirar entradas de um documento de títulos', helperCode !== '' && /titleDocWithout\(/.test(cleanCode) && /titleDocWithout\(/.test(deleteCode), { helper: helperCode !== '' });
  if (helperCode) {
    const f = makeEnv().api.titleDocWithout;
    check('o ajudante: nada para tirar → { op: "none" }; sem documento ou sem lista → também', J(f(TD('A', [E('c1', '2026-10-01', 'azul')]), () => false)) === '{"op":"none"}' && J(f(null, () => true)) === '{"op":"none"}' && J(f({ name: 'A', titles: 1 }, () => true)) === '{"op":"none"}' && J(f({ name: 'A', titles: 1, entries: 'x' }, () => true)) === '{"op":"none"}');
    check('o ajudante: o documento é apagado só quando não sobra entrada nem total (e a lista vazia com total sobrando é mantida)', f(TD('A', [E('c1', '2026-10-01', 'azul')]), () => true).op === 'delete' && f({ name: 'A', titles: 2, last_date: '2026-10-01', entries: [E('c1', '2026-10-01', 'azul')] }, () => true).op === 'update' && f({ name: 'A', titles: 1, last_date: '2026-10-01', entries: [E('c1', '2026-10-01', 'azul')] }, () => true).op === 'delete');
    check('o ajudante: total guardado inválido (texto, NaN, ausente) vale a soma das entradas; o resultado é sempre número', [undefined, 'x', NaN, null].every(t => { const r = f({ name: 'A', titles: t, last_date: '', entries: [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'azul', 0.5)] }, e => e.champId === 'c2'); return r.op === 'update' && r.data.titles === 1 && r.data.entries.length === 1; }));
    check('o ajudante: o total nunca fica abaixo do que as entradas que sobraram somam (total guardado 1 para 3 entradas; sai uma: vai para 2, não para 0; e total negativo também vira 2)', f({ name: 'A', titles: 1, last_date: '2026-11-01', entries: [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'azul'), E('c3', '2026-09-01', 'azul')] }, e => e.champId === 'c3').data.titles === 2 && f({ name: 'A', titles: -4, last_date: '2026-11-01', entries: [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'azul'), E('c3', '2026-09-01', 'azul')] }, e => e.champId === 'c3').data.titles === 2);
    check('o ajudante devolve só entries, titles e last_date (o nome do jogador não é regravado) e não muda o documento recebido', (() => { const d = TD('A', [E('c1', '2026-10-01', 'azul'), E('c2', '2026-11-01', 'azul', 0.5)]); const antes = J(d); const r = f(d, e => e.champId === 'c2'); return J(Object.keys(r.data).sort()) === J(['entries', 'last_date', 'titles']) && J(d) === antes; })());
  }

  // ══ 5. MANUAL E CI ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
  const stepM = /- name: (Testes do app \(blindar o Ranking de títulos[^\n]*)\n\s+working-directory: functions\n\s+run: node test\/client-titles-blindagem-test\.js/.exec(ci);
  check('CI: o teste da blindagem do Ranking de títulos roda (passo "Testes do app (blindar o Ranking de títulos …)" executando test/client-titles-blindagem-test.js, sem ": " no nome)', !!stepM && !/: /.test(stepM[1]), stepM && stepM[1]);
  const plainManual = manual.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  check('manual (Elenco → Editar jogador): o nome novo tem de ser de outra pessoa (no elenco ou só com títulos no Ranking); o app avisa "Já existe" e não grava nada; só as letras ou os acentos do mesmo nome continuam valendo', /O nome novo tem de ser de outra pessoa: se já existir um jogador com esse nome no elenco, ou alguém que saiu do elenco mas ainda tem títulos no Ranking, o app avisa \(Já existe "…"\) e não grava nada.*Trocar só as letras ou os acentos do mesmo nome/.test(plainManual));
  check('manual (Painel Admin): "🧹 Limpar títulos órfãos" só tira o título de campeonato que não existe mais, deixa os registros e totais antigos, só age com os campeonatos carregados; e excluir um campeonato tira o título dele sem tocar em quem não foi campeão', /🧹 Limpar títulos órfãos \(também em Painel Admin → Ações\) tira do Ranking só os títulos de campeonatos que não existem mais.*registros antigos \(sem a marca do campeonato\) e os totais antigos ficam como estão.*só age depois que os campeonatos carregaram e não limpa nada se a liga não tiver nenhum campeonato na tela.*excluir um campeonato \(🗑 Excluir, no Histórico\), o app já tira do Ranking o título dele; quem não foi campeão daquele campeonato não é tocado/.test(plainManual));
  check('manual: não conta nada de uma liga específica nesta parte (sem nomes de jogadores nem datas reais)', !/Xande|Marcelo|mxfc8gijsg7ap/.test(manual));

  console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
  finished = true;
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FALHOU com erro:', e && e.stack || e); process.exit(1); });
