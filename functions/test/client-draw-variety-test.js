// Sorteio "equilibrado e variado" (pedido do dono em 30/11/2026: "os times estão ficando pouco variados"; index.html + manual.html + ci.yml). Este teste extrai o código real do index.html e o
// executa sem navegador: a memória das últimas peladas (drawHistory, drawPairWeights), o equilíbrio (drawBalance), o sorteio novo (varietyDraw: tamanhos, goleiros, folga de equilíbrio,
// variedade, peso das peladas mais recentes), as estatísticas do resultado (varietyStats), o botão Sortear (runBalancedDraw nos 2 modos), a tela (renderDrawCard, drawVarietyLine), uma
// simulação curta de peladas seguidas (hoje x novo, com sementes fixas), o manual e o CI.
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const html = read('index.html'), manual = read('manual.html'), ci = read('.github', 'workflows', 'ci.yml');
let fails = 0;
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

const CODE = [
  slice('/* ── Estrelas: o que vale', 'async function setPlayerStars('),          // drawWeight e as notas
  slice('const playerKey = name =>', '\n\n'),
  slice('const esc = s =>', 'function toast('),
  slice('function balancedDraw(', 'function setDrawTeamColor('),                   // balancedDraw + o sorteio novo (drawHistory, varietyDraw, varietyStats, drawVarietyLine...)
  slice('function randomDraw(', 'function addDrawExtra('),
  slice('function runBalancedDraw()', 'async function importPlayersFromRanking('),
  slice('function renderDrawCard()', 'function vPlayers() {'),
].join('\n');
const EXPORTS = 'DRAW_FOLGA_NOTA, DRAW_PELADAS, DRAW_PESO_ANTIGA, DRAW_PESO_EQUILIBRIO, DRAW_TROCAS, DRAW_MODES, DRAW_MODE_HELP, drawModeOf, drawPair, drawTeamPairs, drawHistory, drawPairWeights, drawBalance, varietyDraw, varietyStats, drawVarietyLine, drawWeight, playerKey, balancedDraw, randomDraw, runBalancedDraw, renderDrawCard';

// ── o aplicativo falso ───────────────────────────────────────────────────────────────────────────
function makeEnv({ players = [], champs = [], drawMode = 'balanced', drawNumTeams = 3, absent = [], extras = [] } = {}) {
  const calls = { toasts: [], renders: 0 };
  const st = { ready: true, players, champs, appCfg: {}, ranks: [], drawNumTeams, drawMode, drawResult: null, drawTeamColors: [], drawExtras: extras, drawAbsent: absent };
  const cor = (l, c) => ({ l, c });
  const T = { azul: cor('Azul', '#00f'), verde: cor('Verde', '#0a0'), preto: cor('Preto', '#999'), amarelo: cor('Amarelo', '#fc0'), vermelho: cor('Vermelho', '#f33'), laranja: cor('Laranja', '#f80') };
  const env = {
    st, toast: m => calls.toasts.push(m), render: () => { calls.renders++; },
    drawAbsentSet: () => new Set(st.drawAbsent), presetChamp: () => null, enabledColors: () => Object.entries(T), T,
    computeGoalsRanking: () => ({ tally: {} }), getPlayerRarestBadge: () => null, getPlayerDrawStats: () => ({ titles: 0, goals: 0, last_date: null }),
  };
  const names = Object.keys(env);
  const api = new Function(...names, CODE + '\nreturn { ' + EXPORTS + ' };')(...names.map(n => env[n]));
  return { api, st, calls };
}
const mulberry32 = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const withSeed = (seed, fn) => { const real = Math.random; Math.random = mulberry32(seed); try { return fn(); } finally { Math.random = real; } };
const plain = s => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const avg = a => a.reduce((s, x) => s + x, 0) / a.length;

// um elenco de `size` jogadores com notas (em estrelas) todas DIFERENTES, de 1,5 a 4,5, e 3 goleiros (os 3 primeiros)
const pool = size => Array.from({ length: size }, (_, i) => ({ id: 'j' + i, name: 'Jog ' + i, stars: Math.round((1.5 + ((i * 29) % 31) / 10) * 100) / 100, goleiro: i < 3 }));
const P = (name, stars, goleiro = false) => ({ id: name.toLowerCase(), name, stars, goleiro });
const E0 = makeEnv().api;
const keysOf = teams => teams.map(t => t.map(p => E0.playerKey(p.name)));
const pairsOf = teams => teams.flatMap(t => { const o = []; for (let x = 0; x < t.length; x++) for (let y = x + 1; y < t.length; y++) o.push([t[x], t[y]].sort().join('|')); return o; });
const sigOf = teams => teams.map(t => t.map(p => p.name).sort().join(',')).sort().join(' | ');
const ch = (date, rosters, status = 'completed') => ({ id: 'c' + date, date, status, ...(rosters ? { teamRosters: rosters } : {}) });
// peladas anteriores (do código) a partir de times de jogadores: lista de times de chaves
const peladaDe = teams => keysOf(teams);

(async () => {
  // ══ 1. A MEMÓRIA: AS ÚLTIMAS PELADAS COM TIMES GRAVADOS ═════════════════════════════════════════
  {
    const E = makeEnv().api;
    const champs = [
      ch('2026-11-03', { azul: ['A', 'B'], verde: ['C', 'D'] }),
      ch('2026-11-24', { azul: ['A', 'C'], verde: ['B', 'D'] }, 'active'),
      ch('2026-11-10', { azul: ['A', 'D'], verde: ['B', 'C'] }),
      ch('2026-11-17', { azul: ['A', 'B'], verde: ['C', 'D'] }, 'abandoned'),
      ch('2026-10-27', { azul: ['A', 'B'], verde: ['C'], preto: [] }),
      ch('2026-10-20', { azul: ['A', 'B', 'C', 'D'] }),
      ch('2026-10-13', null),
      ch('2026-10-06', { azul: ['A', 'B'], verde: ['C', 'D'] }, 'preset'),
      ch('2026-09-29', { azul: ['A', 'B'], verde: ['C', 'D'] }),
    ];
    const h = E.drawHistory(champs);
    check('drawHistory: as 4 peladas mais recentes, da mais nova para trás, mesmo com a lista fora de ordem (24/11 em andamento, 10/11, 03/11 e 27/10)', h.length === 4 && JSON.stringify(h) === JSON.stringify([[['a', 'c'], ['b', 'd']], [['a', 'd'], ['b', 'c']], [['a', 'b'], ['c', 'd']], [['a', 'b'], ['c']]]), h);
    check('...não entram: campeonato abandonado, convocação (preset), sem elenco gravado, com um time só; time vazio é descartado (27/10 ficou com 2 times)', h.every(t => t.length >= 2) && !h.some(t => t.flat().length === 4 && t.length === 1));
    check('o limite é de 4 por padrão (DRAW_PELADAS) e dá para pedir menos ou mais', E.DRAW_PELADAS === 4 && E.drawHistory(champs, 2).length === 2 && E.drawHistory(champs, 10).length === 5 && E.drawHistory(champs, 1)[0].length === 2);
    check('sem campeonatos (nulo, indefinido, lista vazia) devolve lista vazia', E.drawHistory([]).length === 0 && E.drawHistory(null).length === 0 && E.drawHistory(undefined).length === 0);
    const k = E.drawHistory([ch('2026-11-30', { azul: [' João ', 'JOÃO', 'joão', 'Maria  Silva'], verde: ['Zé', 'Zé'], preto: [1, null, {}, 'X'], amarelo: 'texto', laranja: null })]);
    check('os nomes viram CHAVES (maiúscula, acento e espaço não atrapalham): " João ", "JOÃO" e "joão" são o mesmo jogador, repetido no mesmo time conta uma vez; lista que não é lista e nome que não é texto são ignorados', JSON.stringify(k) === JSON.stringify([[['joao', 'maria_silva'], ['ze'], ['x']]]), k);
    const D = makeEnv({ champs: [ch('2026-11-24', { azul: ['A', 'B'], verde: ['C'] })] });
    check('sem a lista na chamada, usa os campeonatos do app (st.champs)', D.api.drawHistory().length === 1 && JSON.stringify(D.api.drawHistory()[0]) === JSON.stringify([['a', 'b'], ['c']]));
    check('campeonato sem data não derruba a conta (vai para o fim)', E.drawHistory([ch(undefined, { azul: ['A'], verde: ['B'] }), ch('2026-11-24', { azul: ['A'], verde: ['B'] })]).length === 2 && E.drawHistory([ch(undefined, { azul: ['A'], verde: ['B'] }), ch('2026-11-24', { azul: ['C'], verde: ['D'] })])[0][0][0] === 'c');
    check('nome que não vira chave (só símbolos, ou em branco) é descartado, e o time que fica vazio some', JSON.stringify(E.drawHistory([ch('2026-11-30', { azul: ['***', 'A', '   '], verde: ['B'], preto: ['!!!'] })])) === JSON.stringify([[['a'], ['b']]]));
  }

  // ══ 2. O PESO DE CADA DUPLA E A DIFERENÇA DE NÍVEL ══════════════════════════════════════════════
  {
    const E = makeEnv().api;
    check('os pesos das peladas: 1 na mais recente, 0,7 na anterior, 0,49 e 0,343 (DRAW_PESO_ANTIGA = 0,7)', E.DRAW_PESO_ANTIGA === 0.7);
    const w = E.drawPairWeights([[['a', 'b', 'c'], ['d', 'e']], [['a', 'b'], ['c', 'd', 'e']], [], [['a', 'e'], ['b', 'c']]]);
    const near = (x, y) => Math.abs(x - y) < 1e-9;
    check('drawPairWeights: dupla que jogou junta só na mais recente vale 1 (a|c); a que repetiu soma (a|b = 1 + 0,7); a de 2 peladas atrás vale 0,7 (c|d); a de 4 atrás, 0,343 (a|e)', near(w['a|c'], 1) && near(w['a|b'], 1.7) && near(w['c|d'], 0.7) && near(w['a|e'], 0.343) && near(w['b|c'], 1 + 0.343) && near(w['d|e'], 1.7), w);
    check('dupla que nunca jogou junta não aparece; histórico vazio dá objeto vazio; a chave não depende da ordem (b|a = a|b)', w['a|d'] === undefined && Object.keys(E.drawPairWeights([])).length === 0 && E.drawPair('b', 'a') === 'a|b' && E.drawPair('a', 'b') === 'a|b');
    check('drawTeamPairs: todas as duplas de um time, uma vez cada (3 jogadores = 3 duplas; 1 jogador = nenhuma)', E.drawTeamPairs(['c', 'a', 'b']).sort().join() === 'a|b,a|c,b|c' && E.drawTeamPairs(['a']).length === 0 && E.drawTeamPairs([]).length === 0);
    const par = (a, b) => [[P('x', a), P('y', a)], [P('z', b), P('w', b)]];
    check('drawBalance: diferença entre a média do melhor e a do pior time em NOTAS (4★ x 3★ = 1 estrela = 2 notas); iguais = 0; times de tamanhos diferentes usam a MÉDIA', E.drawBalance(par(4, 3)) === 2 && E.drawBalance(par(3, 3)) === 0 && E.drawBalance([[P('a', 4), P('b', 4), P('c', 4)], [P('d', 3)]]) === 2 && Math.abs(E.drawBalance([[P('a', 3.5), P('b', 3.5)], [P('c', 3.4)]]) - 0.2) < 1e-9);
    check('drawBalance: time vazio (menos jogadores que times) não conta como média zero; um time só ou nenhum dá 0', E.drawBalance([[P('a', 4)], [P('b', 3)], []]) === 2 && E.drawBalance([[P('a', 4)], []]) === 0 && E.drawBalance([[P('a', 4)]]) === 0 && E.drawBalance([]) === 0 && E.drawBalance([[], []]) === 0);
  }

  // ══ 3. O SORTEIO NOVO: VALIDADE, TAMANHOS, GOLEIROS E FOLGA DE EQUILÍBRIO ═══════════════════════
  {
    const E = makeEnv().api;
    check('as constantes: folga de 0,25 nota, 4 peladas, peso do equilíbrio 8 e 12 mil trocas', E.DRAW_FOLGA_NOTA === 0.25 && E.DRAW_PELADAS === 4 && E.DRAW_PESO_EQUILIBRIO === 8 && E.DRAW_TROCAS === 12000);
    const combos = [[7, 2], [8, 2], [12, 3], [13, 3], [16, 4], [22, 5], [23, 5], [25, 6]];
    const ruins = [];
    for (const [size, n] of combos) {
      const players = pool(size), snap = JSON.stringify(players);
      const base = withSeed(1, () => E.balancedDraw(players, n));
      const hist = [peladaDe(base.teams)];
      for (const seed of [1, 2, 3]) {
        const r = withSeed(seed, () => E.varietyDraw(players, n, hist));
        const ids = r.teams.flat().map(p => p.id).sort().join();
        const sizes = r.teams.map(t => t.length).sort().join(), baseSizes = base.teams.map(t => t.length).sort().join();
        const gol = r.teams.map(t => t.filter(p => p.goleiro).length).sort().join(), baseGol = base.teams.map(t => t.filter(p => p.goleiro).length).sort().join();
        const folga = E.drawBalance(r.teams) <= E.drawBalance(base.teams) + E.DRAW_FOLGA_NOTA + 1e-9;
        const somas = r.sums.every((s, i) => Math.abs(s - r.teams[i].reduce((x, p) => x + E.drawWeight(p), 0) / 100) < 1e-9);
        if (r.teams.length !== n || ids !== players.map(p => p.id).sort().join() || sizes !== baseSizes || gol !== baseGol || !folga || !somas || JSON.stringify(players) !== snap || Math.max(...r.teams.map(t => t.length)) - Math.min(...r.teams.map(t => t.length)) > 1) ruins.push({ size, n, seed, ids: ids === players.map(p => p.id).sort().join(), sizes, baseSizes, gol, baseGol, folga, somas });
      }
    }
    check('8 combinações de elenco x times (7 a 25 jogadores, 2 a 6 times) x 3 sorteios: todos os jogadores aparecem uma vez só, os tamanhos dos times são os mesmos do sorteio de sempre (diferença máxima de 1), os goleiros ficam distribuídos igual, a diferença de nível NUNCA passa da folga e a lista de jogadores recebida não é alterada', ruins.length === 0, ruins.slice(0, 3));
    check('as somas devolvidas (sums) são em estrelas e batem com os times, como no sorteio de sempre', (() => { const r = withSeed(5, () => E.varietyDraw(pool(12), 3, [])); return r.sums.length === 3 && r.sums.every((s, i) => Math.abs(s - r.teams[i].reduce((x, p) => x + p.stars, 0)) < 1e-9); })());
    // goleiro só troca com goleiro
    const gk = [P('G1', 4, true), P('G2', 2, true), P('G3', 3, true), ...Array.from({ length: 9 }, (_, i) => P('L' + i, 1.5 + i * 0.3))];
    const baseGk = withSeed(1, () => E.balancedDraw(gk, 2)), golBase = baseGk.teams.map(t => t.filter(p => p.goleiro).length).sort().join();
    const outs = Array.from({ length: 12 }, (_, s) => withSeed(s + 1, () => E.varietyDraw(gk, 2, [peladaDe(baseGk.teams)])));
    check('3 goleiros para 2 times (o 3º entra como linha, mas continua sendo goleiro): cada time mantém a quantidade de goleiros do sorteio de sempre (2 e 1) e a lista de quem é goleiro nunca vira linha de campo', outs.every(r => r.teams.map(t => t.filter(p => p.goleiro).length).sort().join() === golBase && r.teams.flat().filter(p => p.goleiro).length === 3), golBase);
    const gk2 = [P('G1', 4, true), P('G2', 2, true), ...Array.from({ length: 10 }, (_, i) => P('L' + i, 1.5 + i * 0.3))];
    const outs2 = Array.from({ length: 12 }, (_, s) => withSeed(s + 1, () => E.varietyDraw(gk2, 2, [])));
    check('2 goleiros para 2 times: um em cada time, em todos os sorteios', outs2.every(r => r.teams.every(t => t.filter(p => p.goleiro).length === 1)));
    // só times com 2 ou mais, tempo
    const t0 = Date.now(); withSeed(9, () => E.varietyDraw(pool(25), 6, [peladaDe(E.balancedDraw(pool(25), 6).teams)])); const ms = Date.now() - t0;
    check('25 jogadores em 6 times sortearam em menos de 1,5 segundo (é instantâneo para quem usa o app)', ms < 1500, ms);
    check('com um time só (dado estranho) devolve o sorteio de sempre, sem trocar ninguém', (() => { const r = withSeed(2, () => E.varietyDraw(pool(5), 1, [])); return r.teams.length === 1 && r.teams[0].length === 5; })());
    check('com menos jogadores que times (2 jogadores, 3 times: um time fica vazio) devolve EXATAMENTE o sorteio de sempre (mesmos jogadores nos mesmos times, com a mesma sorte), sem erro e sem números inválidos', (() => {
      const porTime = teams => teams.map(t => t.map(p => p.name).join(',')).join('|');
      const H = [[['jog_0'], ['jog_1']]];
      return Array.from({ length: 12 }, (_, s) => { const r = withSeed(s + 1, () => E.varietyDraw(pool(2), 3, H)), b = withSeed(s + 1, () => E.balancedDraw(pool(2), 3)); return r.teams.length === 3 && porTime(r.teams) === porTime(b.teams) && r.sums.every(Number.isFinite) && Number.isFinite(E.drawBalance(r.teams)); }).every(Boolean);
    })());
  }

  // ══ 4. A VARIEDADE: O QUE O SORTEIO NOVO FAZ COM A MEMÓRIA ═════════════════════════════════════
  {
    const E = makeEnv().api;
    // 4 jogadores de nota igual, 2 times de 2: as 3 divisões possíveis são igualmente equilibradas
    const four = ['A', 'B', 'C', 'D'].map(n => P(n, 3));
    const AB_CD = [['a', 'b'], ['c', 'd']], AC_BD = [['a', 'c'], ['b', 'd']], AD_BC = [['a', 'd'], ['b', 'c']];
    const veja = hist => { const set = new Set(); for (let s = 1; s <= 20; s++) set.add(sigOf(withSeed(s, () => E.varietyDraw(four, 2, hist)).teams)); return [...set]; };
    check('as 3 divisões já usadas (a mais recente pesa 1, a anterior 0,7, a mais velha 0,49): sai a MAIS ANTIGA (A com D e B com C), em todos os 20 sorteios', JSON.stringify(veja([AB_CD, AC_BD, AD_BC])) === JSON.stringify(['A,D | B,C']), veja([AB_CD, AC_BD, AD_BC]));
    check('trocando a ordem (agora a de A com D é a mais recente), sai a de A com B e C com D', JSON.stringify(veja([AD_BC, AC_BD, AB_CD])) === JSON.stringify(['A,B | C,D']), veja([AD_BC, AC_BD, AB_CD]));
    check('só uma pelada anterior (A com B): nunca repete a dupla A+B nem C+D (só as outras 2 divisões saem)', veja([AB_CD]).every(s => s === 'A,C | B,D' || s === 'A,D | B,C') && veja([AB_CD]).length >= 1);
    check('sem pelada anterior, qualquer das 3 divisões vale (e com sorte sai mais de uma)', veja([]).length >= 2);
    // a folga de equilíbrio manda: o mais variado possível seria desequilibrado, e isso NÃO pode
    const ana = P('Ana', 5), bia = P('Bia', 5), cid = P('Cid', 1), dan = P('Dan', 1);
    const quatro = [ana, bia, cid, dan];
    const H = [[['ana', 'cid'], ['bia', 'dan']], [['ana', 'dan'], ['bia', 'cid']]];
    const sigs = new Set(), bals = new Set();
    for (let s = 1; s <= 20; s++) { const r = withSeed(s, () => E.varietyDraw(quatro, 2, H)); sigs.add(sigOf(r.teams)); bals.add(E.drawBalance(r.teams)); }
    check('quando a divisão mais variada (Ana e Bia juntas, notas 5 e 5, contra Cid e Dan, notas 1 e 1) está FORA da folga de equilíbrio, ela nunca sai: sai a equilibrada que repete menos (Ana com Dan e Bia com Cid, a da pelada mais antiga)', JSON.stringify([...sigs]) === JSON.stringify(['Ana,Dan | Bia,Cid']) && [...bals].every(b => b === 0), { sigs: [...sigs], bals: [...bals] });
    // em escala real: a divisão de sempre se repete 100% e a nova quase nada
    const resultados = [];
    for (const [size, n] of [[22, 5], [23, 5], [16, 4]]) {
      const players = pool(size);
      const base = withSeed(1, () => E.balancedDraw(players, n));
      const baseKeys = peladaDe(base.teams), prev = new Set(pairsOf(baseKeys));
      const compartilhadas = teams => { const ps = pairsOf(keysOf(teams)); return ps.filter(pr => prev.has(pr)).length / ps.length; };
      const igual = compartilhadas(withSeed(2, () => E.balancedDraw(players, n)).teams);
      const novos = Array.from({ length: 10 }, (_, s) => compartilhadas(withSeed(s + 1, () => E.varietyDraw(players, n, [baseKeys])).teams));
      resultados.push({ size, n, igual, media: avg(novos), pior: Math.max(...novos) });
    }
    check('em escala real (22 e 23 jogadores em 5 times, 16 em 4) com o time de sempre como pelada anterior: o sorteio equilibrado de hoje repete 100% das duplas; o novo repete em média no máximo 10% e no pior caso 20%', resultados.every(r => r.igual === 1 && r.media <= 0.10 && r.pior <= 0.2), resultados);
    // sem memória ainda sai divisão diferente a cada vez (escala real)
    const semMem = new Set(); for (let s = 1; s <= 12; s++) semMem.add(sigOf(withSeed(s, () => E.varietyDraw(pool(22), 5, [])).teams));
    check('sem nenhuma pelada gravada, 12 sorteios com 22 jogadores dão pelo menos 8 divisões diferentes (a variedade vem da sorte dentro da folga)', semMem.size >= 8, semMem.size);
    const comMem = new Set(); const b22 = peladaDe(withSeed(1, () => E.balancedDraw(pool(22), 5)).teams); for (let s = 1; s <= 12; s++) comMem.add(sigOf(withSeed(s, () => E.varietyDraw(pool(22), 5, [b22])).teams));
    check('com memória, 12 sorteios seguidos dão pelo menos 8 divisões diferentes (tocar em Sortear de novo costuma dar outra)', comMem.size >= 8, comMem.size);
    // o equilíbrio fica DENTRO da folga e, na média, bem perto do de hoje
    const dif = [];
    for (const [size, n] of [[22, 5], [23, 5], [16, 4], [12, 3]]) { const players = pool(size), base = withSeed(1, () => E.balancedDraw(players, n)); for (let s = 1; s <= 6; s++) dif.push(E.drawBalance(withSeed(s, () => E.varietyDraw(players, n, [peladaDe(base.teams)])).teams) - E.drawBalance(base.teams)); }
    check('a diferença de nível do sorteio novo passa da do sorteio de hoje em no máximo 0,25 nota (a folga) e, na média, em menos de 0,2', Math.max(...dif) <= 0.25 + 1e-9 && avg(dif) < 0.2, { max: Math.max(...dif), media: avg(dif) });
  }

  // ══ 5. QUANTAS DUPLAS JÁ JOGARAM JUNTAS (a linha do resultado) ═════════════════════════════════
  {
    const E = makeEnv().api;
    const times = [[P('Ana', 3), P('Bia', 3), P('Cid', 3)], [P('Dan', 3), P('Eva', 3)]];  // 3 + 1 = 4 duplas: ana|bia, ana|cid, bia|cid, dan|eva
    const h1 = [[['ana', 'bia'], ['cid', 'dan']]];
    const s1 = E.varietyStats(times, h1);
    check('varietyStats: 4 duplas, 1 já jogou junta (ana|bia) na pelada anterior, que é a única', s1 && s1.pares === 4 && s1.juntas === 1 && s1.naUltima === 1 && s1.peladas === 1, s1);
    const h2 = [[['x', 'y'], ['cid', 'dan']], [['ana', 'cid'], ['bia', 'eva']], [['ana', 'bia', 'cid'], ['dan', 'eva']]];
    const s2 = E.varietyStats(times, h2);
    check('com 3 peladas: ana|cid (2 atrás) e ana|bia, bia|cid e dan|eva (3 atrás) contam em "juntas" (4), e a da última pelada, nenhuma (naUltima 0)', s2.pares === 4 && s2.juntas === 4 && s2.naUltima === 0 && s2.peladas === 3, s2);
    check('sem peladas gravadas devolve nulo (a tela mostra o aviso)', E.varietyStats(times, []) === null);
    check('o nome é comparado pela CHAVE: "Ana " e "ANA" são a mesma jogadora do histórico', E.varietyStats([[P(' ANA ', 3), P('bia', 3)]], [[['ana', 'bia'], ['x']]]).juntas === 1);
    check('varietyStats usa os campeonatos do app quando não recebe a memória', (() => { const D = makeEnv({ champs: [ch('2026-11-24', { azul: ['Ana', 'Bia'], verde: ['Cid'] })] }); const r = D.api.varietyStats([[P('Ana', 3), P('Bia', 3)], [P('Cid', 3)]]); return r && r.peladas === 1 && r.juntas === 1 && r.pares === 1; })());
  }

  // ══ 6. O BOTÃO SORTEAR NOS 2 MODOS (runBalancedDraw) ═════════════════════════════════════════════
  {
    const jogadores = pool(12).map(p => ({ ...p }));
    const champs = [ch('2026-11-24', { azul: jogadores.slice(0, 4).map(p => p.name), verde: jogadores.slice(4, 8).map(p => p.name), preto: jogadores.slice(8).map(p => p.name) }), ch('2026-11-17', { azul: jogadores.slice(0, 6).map(p => p.name), verde: jogadores.slice(6).map(p => p.name) })];
    const run = (mode, over = {}, seed = 3) => { const e = makeEnv({ players: jogadores.map(p => ({ ...p })), champs, drawMode: mode, drawNumTeams: 3, ...over }); withSeed(seed, () => e.api.runBalancedDraw()); return e; };
    const v = run('balanced');
    check('modo ⚖️ (o padrão): sorteia 3 times com todos os jogadores, e o resultado leva o modo, as estatísticas (2 peladas) e a diferença de nível', v.st.drawResult.mode === 'balanced' && v.st.drawResult.teams.length === 3 && v.st.drawResult.teams.flat().length === 12 && v.st.drawResult.variety.peladas === 2 && v.st.drawResult.variety.pares === 18 && typeof v.st.drawResult.balance === 'number' && v.st.drawResult.sums.length === 3, v.st.drawResult && { mode: v.st.drawResult.mode, variety: v.st.drawResult.variety });
    check('...as cores dos times são zeradas (uma vazia por time) e a tela é redesenhada', JSON.stringify(v.st.drawTeamColors) === JSON.stringify(['', '', '']) && v.calls.renders === 1);
    const eb = makeEnv({ players: jogadores.map(p => ({ ...p })), champs });
    const variadoDireto = withSeed(3, () => eb.api.varietyDraw(jogadores.map(p => ({ ...p })), 3, eb.api.drawHistory(champs)));
    check('modo ⚖️: é o sorteio equilibrado E variado (os mesmos times que varietyDraw com a memória das peladas gravadas e a mesma sorte), com as duas informações embaixo calculadas sobre o resultado', v.st.drawResult.mode === 'balanced' && sigOf(v.st.drawResult.teams) === sigOf(variadoDireto.teams) && v.st.drawResult.variety.peladas === 2 && Math.abs(v.st.drawResult.balance - eb.api.drawBalance(variadoDireto.teams)) < 1e-9 && JSON.stringify(v.st.drawResult.variety) === JSON.stringify(eb.api.varietyStats(variadoDireto.teams, eb.api.drawHistory(champs))));
    const r = run('random'), er = makeEnv({ players: jogadores.map(p => ({ ...p })) });
    const rndDireto = withSeed(3, () => er.api.randomDraw(jogadores.map(p => ({ ...p })), 3));
    check('modo 🎲: é o sorteio aleatório de sempre (mesmos times que randomDraw com a mesma sorte), com o modo "random"', r.st.drawResult.mode === 'random' && sigOf(r.st.drawResult.teams) === sigOf(rndDireto.teams));
    check('um modo desconhecido, vazio ou o antigo "variety" vale como ⚖️ (o padrão): não existe mais um modo variado separado', ['xyz', undefined, '', 'variety'].every(m => run(m).st.drawResult.mode === 'balanced'));
    check('o modo padrão do estado do app é "balanced" (⚖️ já vem marcado) e a lista de modos não tem mais o "variety"', /drawMode: 'balanced',/.test(html) && !/drawMode: 'variety'/.test(html) && !/\['variety',/.test(html) && E0.DRAW_MODES.map(m => m[0]).join() === 'balanced,random');
    const poucos = makeEnv({ players: jogadores.slice(0, 2).map(p => ({ ...p })), drawNumTeams: 3 }); poucos.api.runBalancedDraw();
    check('menos jogadores que times: avisa "Jogadores insuficientes" e não sorteia', poucos.calls.toasts.join() === 'Jogadores insuficientes' && poucos.st.drawResult === null && poucos.calls.renders === 0);
    const tres = makeEnv({ players: [P('G1', 3, true), P('G2', 3, true), P('G3', 3, true), P('L1', 3), P('L2', 3), P('L3', 3)], drawNumTeams: 2 }); withSeed(1, () => tres.api.runBalancedDraw());
    check('3 goleiros para 2 times: o aviso de sempre ("3 goleiros para 2 times — 1 goleiro(s) sorteado(s) normalmente") continua saindo', tres.calls.toasts.length === 1 && /3 goleiros para 2 times — 1 goleiro\(s\) sorteado\(s\) normalmente/.test(tres.calls.toasts[0]), tres.calls.toasts);
    const aus = makeEnv({ players: jogadores.map(p => ({ ...p })), absent: ['j5', 'j6'], champs }); withSeed(4, () => aus.api.runBalancedDraw());
    check('quem está marcado como ausente não entra no sorteio (2 ausentes: 10 jogadores)', aus.st.drawResult.teams.flat().length === 10 && !aus.st.drawResult.teams.flat().some(p => ['j5', 'j6'].includes(p.id)));
    const av = makeEnv({ players: jogadores.map(p => ({ ...p })), extras: ['Zé Avulso', '  ', 'Jog 3'], champs }); withSeed(4, () => av.api.runBalancedDraw());
    check('avulsos digitados entram com nota 2 (e o que repete o nome de um cadastrado ou está em branco é ignorado): 13 jogadores', av.st.drawResult.teams.flat().length === 13 && av.st.drawResult.teams.flat().filter(p => p.name === 'Zé Avulso').length === 1 && av.st.drawResult.teams.flat().find(p => p.name === 'Zé Avulso').stars === 2);
    // a memória faz efeito no botão: com a pelada anterior igual ao sorteio equilibrado de ANTES (balancedDraw), o ⚖️ de hoje quase não repete
    const base12 = withSeed(1, () => makeEnv().api.balancedDraw(jogadores.map(p => ({ ...p })), 4));
    const champs4 = [ch('2026-11-24', Object.fromEntries(base12.teams.map((t, i) => ['t' + i, t.map(p => p.name)])))];
    const naUltima = Array.from({ length: 8 }, (_, s) => { const e = makeEnv({ players: jogadores.map(p => ({ ...p })), champs: champs4, drawNumTeams: 4 }); withSeed(s + 1, () => e.api.runBalancedDraw()); return e.st.drawResult.variety.naUltima / e.st.drawResult.variety.pares; });
    const sAntes = makeEnv({ champs: champs4 }).api.varietyStats(base12.teams);
    check('pelo botão, com a pelada de sempre gravada (12 jogadores, 4 times): o sorteio equilibrado de ANTES repetiria todas as duplas (naUltima = pares) e o ⚖️ de hoje repete no máximo 1 em cada 4', sAntes.naUltima === sAntes.pares && Math.max(...naUltima) <= 0.25, { naUltima, sAntes });
  }

  // ══ 7. A TELA: OS 2 BOTÕES, A FRASE E A LINHA DO RESULTADO ═════════════════════════════════════
  {
    const players = pool(12).map(p => ({ ...p }));
    const vista = (mode, drawResult) => { const e = makeEnv({ players, drawMode: mode }); e.st.drawResult = drawResult; return e.api.renderDrawCard(); };
    const botoes = h => [...h.matchAll(/<button onclick="st\.drawMode='(\w+)';st\.drawResult=null;render\(\)"\s*style="([^"]*)">([^<]+)<\/button>/g)].map(m => ({ modo: m[1], estilo: m[2].replace(/\s+/g, ''), rotulo: m[3] }));
    const h0 = vista('balanced', null), bs = botoes(h0);
    check('2 botões de modo, nesta ordem: ⚖️ Equilibrado e 🎲 Aleatório (não existe mais um botão separado para o variado)', bs.map(b => b.modo).join() === 'balanced,random' && bs.map(b => b.rotulo).join('|') === '⚖️ Equilibrado|🎲 Aleatório' && !/Equilibrado e variado/.test(h0), bs);
    check('com o ⚖️ marcado (o padrão), só ele fica verde (accent) e o outro transparente', bs[0].estilo.includes('background:var(--accent)') && bs[1].estilo.includes('background:transparent'));
    const hr = vista('random', null), hx = vista('qualquer', null), hv0 = vista('variety', null);
    check('marcando o 🎲 a marca muda de botão; modo desconhecido (ou o antigo "variety") marca o ⚖️', botoes(hr)[1].estilo.includes('background:var(--accent)') && !botoes(hr)[0].estilo.includes('var(--accent)') && botoes(hx)[0].estilo.includes('background:var(--accent)') && botoes(hv0)[0].estilo.includes('background:var(--accent)'));
    const ajuda = h => (h.match(/<p id="draw-mode-help"[^>]*>([^<]*)<\/p>/) || [])[1];
    check('a frase embaixo dos botões explica o que está marcado (uma para cada modo)', ajuda(h0) === E0.DRAW_MODE_HELP.balanced && ajuda(hr) === E0.DRAW_MODE_HELP.random && ajuda(hx) === E0.DRAW_MODE_HELP.balanced && Object.keys(E0.DRAW_MODE_HELP).join() === 'balanced,random' && new Set(Object.values(E0.DRAW_MODE_HELP)).size === 2, ajuda(h0));
    check('as 2 frases: ⚖️ fala dos times equilibrados, das duplas das últimas peladas e de sortear de novo; 🎲 é sorte pura', /Times equilibrados/.test(E0.DRAW_MODE_HELP.balanced) && /duplas que já jogaram juntas nas últimas peladas/.test(E0.DRAW_MODE_HELP.balanced) && /Tocar em Sortear de novo costuma dar outra divisão/.test(E0.DRAW_MODE_HELP.balanced) && /Sorte pura/.test(E0.DRAW_MODE_HELP.random));
    check('os botões e o texto de explicação ficam por cima do número de times e da lista de presença', h0.indexOf('draw-mode-help') < h0.indexOf('setDrawNumTeams(2)') && h0.indexOf('setDrawNumTeams(2)') < h0.indexOf('draw-present-count'));
    check('os botões podem quebrar de linha no celular (flex-wrap) e nunca passam da largura da tela', /flex-wrap:wrap;gap:2px;background:var\(--s2\);border-radius:20px;width:fit-content;max-width:100%/.test(h0));
    // a linha do resultado
    const jog = [P('Ana', 3), P('Bia', 4), P('Cid', 2), P('Dan', 5)];
    const res = ex => ({ teams: [[jog[0], jog[1]], [jog[2], jog[3]]], sums: [3.5, 3.5], mode: 'balanced', ...ex });
    const linha = ex => plain(E0.drawVarietyLine(res(ex)));
    check('a linha mostra a diferença de nível com uma casa e vírgula (0,18 → "0,2")', /Diferença entre a média do melhor e a do pior time: 0,2 \(nota de 1 a 10\)/.test(linha({ balance: 0.18 })) && /: 0,0 \(nota/.test(linha({ balance: 0 })) && /: 1,3 \(nota/.test(linha({ balance: 1.25 })) && /: 0,0 \(nota/.test(linha({ balance: 0.04 })));
    check('com peladas gravadas: "4 de 22 duplas já jogaram juntas nas últimas 4 peladas (1 na última)"', /4 de 22 duplas já jogaram juntas nas últimas 4 peladas \(1 na última\)/.test(linha({ variety: { pares: 22, juntas: 4, naUltima: 1, peladas: 4 }, balance: 0.2 })), linha({ variety: { pares: 22, juntas: 4, naUltima: 1, peladas: 4 }, balance: 0.2 }));
    check('sem nenhuma dupla na última, não aparece o parêntese; com só 1 pelada fala "na última pelada" e também sem parêntese', !/\(/.test(linha({ variety: { pares: 22, juntas: 4, naUltima: 0, peladas: 4 } }).replace(/\(nota de 1 a 10\)/, '')) && /2 de 10 duplas já jogaram juntas na última pelada/.test(linha({ variety: { pares: 10, juntas: 2, naUltima: 2, peladas: 1 } })) && !/\(2 na última\)/.test(linha({ variety: { pares: 10, juntas: 2, naUltima: 2, peladas: 1 } })));
    check('sem pelada gravada, no ⚖️: o aviso "Ainda não há times de peladas anteriores gravados: aqui a variedade vem só da sorte."; no 🎲, só a linha do equilíbrio', /Ainda não há times de peladas anteriores gravados: aqui a variedade vem só da sorte\./.test(linha({ variety: null, balance: 0.1 })) && /Ainda não há/.test(linha({ variety: null, balance: 0.1, mode: 'balanced' })) && !/Ainda não há/.test(linha({ variety: null, balance: 0.1, mode: 'random' })) && /Diferença entre/.test(linha({ variety: null, balance: 0.1, mode: 'random' })));
    check('times de 1 jogador cada (nenhuma dupla) não mostram "0 de 0 duplas"; sem as informações (resultado antigo) a linha some inteira; sem resultado também', !/de 0 duplas/.test(linha({ variety: { pares: 0, juntas: 0, naUltima: 0, peladas: 2 } })) && E0.drawVarietyLine(res({ mode: undefined })) === '' && E0.drawVarietyLine(null) === '' && E0.drawVarietyLine(undefined) === '');
    const hv = vista('balanced', { teams: [[players[3], players[4]], [players[5], players[6]]], sums: [3, 3], mode: 'balanced', balance: 0.3, variety: { pares: 2, juntas: 0, naUltima: 0, peladas: 3 } });
    check('o resultado na tela traz a linha logo abaixo do título "Resultado do Sorteio" e antes do primeiro time; um jogador novo na lista não a repete', hv.indexOf('Resultado do Sorteio') < hv.indexOf('Diferença entre a média') && hv.indexOf('Diferença entre a média') < hv.indexOf('draw-team-card') && /0 de 2 duplas já jogaram juntas nas últimas 3 peladas/.test(plain(hv)) && (hv.match(/Diferença entre a média/g) || []).length === 1);
    check('um resultado do formato antigo (só times e somas) continua aparecendo, sem as linhas novas', (() => { const h = vista('balanced', { teams: [[players[3]], [players[4]]], sums: [3, 3] }); return /Resultado do Sorteio/.test(h) && !/Diferença entre a média/.test(h) && !/\d+ de \d+ duplas já jogaram juntas/.test(h) && !/Ainda não há times/.test(h); })());
  }

  // ══ 8. PELADAS SEGUIDAS (simulação curta, sementes fixas): O SORTEIO DE HOJE x O NOVO ═══════════
  {
    const E = makeEnv().api;
    const semanas = (size, n, ausentes, modo) => {
      const rows = [];
      for (const seed of [1, 2, 3, 4]) {
        const all = pool(size), att = mulberry32(seed * 11), hist = [];
        for (let w = 0; w < 6; w++) {
          const fora = new Set(); while (fora.size < ausentes) fora.add(all[3 + Math.floor(att() * (all.length - 3))].name);
          const presentes = all.filter(p => !fora.has(p.name));
          const r = withSeed(seed * 100 + w, () => (modo === 'novo' ? E.varietyDraw(presentes, n, hist.slice(0, 4)) : E.balancedDraw(presentes, n)));
          const chaves = keysOf(r.teams);
          if (w >= 1) { const ult = new Set(pairsOf(hist[0])), nomes = new Set(hist[0].flat()); const ps = pairsOf(chaves).filter(pr => pr.split('|').every(k => nomes.has(k))); rows.push({ rep: ps.length ? ps.filter(pr => ult.has(pr)).length / ps.length : 0, bal: E.drawBalance(r.teams) }); }
          hist.unshift(chaves);
        }
      }
      return rows;
    };
    const cenarios = [[23, 5, 1, 0.3, 0.1, 0.22], [22, 5, 2, 0.15, 0.1, 0.22], [16, 4, 1, 0.3, 0.15, 0.22], [13, 3, 1, 0.35, 0.35, 0.3]];
    const out = cenarios.map(([size, n, aus, minHoje, maxNovo, maxBal]) => { const h = semanas(size, n, aus, 'hoje'), v = semanas(size, n, aus, 'novo'); return { size, n, aus, hoje: avg(h.map(r => r.rep)), novo: avg(v.map(r => r.rep)), balNovo: avg(v.map(r => r.bal)), pior: Math.max(...v.map(r => r.bal)), minHoje, maxNovo, maxBal }; });
    check('6 peladas seguidas com os mesmos jogadores (faltando 1 ou 2): o sorteio de hoje repete bastante a dupla da pelada anterior e o novo muito menos (23 jogadores/5 times, 22/5, 16/4 e 13/3), sempre menos que o de hoje', out.every(o => o.hoje >= o.minHoje && o.novo <= o.maxNovo && o.novo < o.hoje), out);
    check('...e o equilíbrio do novo continua bom: média da diferença de nível abaixo de 0,22 nota (0,3 com 3 times) e, no pior sorteio, abaixo de 0,6 (o desempate pelo equilíbrio segura a média perto de 0,15)', out.every(o => o.balNovo < o.maxBal && o.pior < 0.6), out);
    const n5 = out[0];
    check('com 5 times e quase todos presentes, a repetição cai de bem mais de 30% para menos de 10%', n5.hoje > 0.3 && n5.novo < 0.1, n5);
  }

  // ══ 9. O CÓDIGO, O MANUAL E O CI ════════════════════════════════════════════════════════════════
  check('a explicação no código diz o porquê (só tem sorte entre notas iguais) e a conta (folga, 4 peladas, goleiro só com goleiro, têmpera)', /só tem sorte entre jogadores de nota IGUAL/.test(html) && /DRAW_FOLGA_NOTA = 0,25 nota/.test(html) && /Goleiro só troca com goleiro/.test(html) && /têmpera/.test(html));
  check('o botão Sortear escolhe o sorteio pelo modo: aleatório, ou o equilibrado e variado (varietyDraw com a memória das peladas)', /const mode = drawModeOf\(st\.drawMode\);/.test(html) && /const r = mode === 'random' \? randomDraw\(allPresent, st\.drawNumTeams\) : varietyDraw\(allPresent, st\.drawNumTeams, history\);/.test(html));
  {
    const ps = s => s.replace(/<\/(?:td|th|tr|p|li|div|h3|h2|ul|table)>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    const i1 = manual.indexOf('id="sorteio-variado"');
    const sec = i1 < 0 ? '' : ps(manual.slice(i1, manual.indexOf('<h3', i1 + 30)));
    check('manual: subseção "Sorteio equilibrado e variado" (id sorteio-variado) na seção 11, depois do quadro "Do resultado do sorteio até criar o campeonato" e antes de "Gerenciar elenco do campeonato"', i1 > manual.indexOf('id="convocacao"') && i1 > manual.indexOf('Do resultado do sorteio até criar o campeonato') && i1 < manual.indexOf('<h3>Gerenciar elenco do campeonato</h3>'), i1);
    check('manual: explica os 2 jeitos (⚖️ Equilibrado já vem marcado e também varia os times; 🎲 sorte pura) e que a frase embaixo dos botões diz o que está marcado; não fala mais de um modo "equilibrado e variado" separado nem de 3 jeitos', /2 jeitos/.test(sec) && /⚖️ Equilibrado já vem marcado/.test(sec) && /⚖️ Equilibrado não só equilibra os times: ele também varia/.test(sec) && /🎲 Aleatório/.test(sec) && /Sorte pura/.test(sec) && /a frase embaixo dos botões/.test(sec) && !/🔀 Equilibrado e variado/.test(sec) && !/3 jeitos/.test(sec), sec.slice(0, 600));
    check('manual: explica a folga de 0,25 nota, as 4 últimas peladas (a mais recente pesa mais), a escolha da mais equilibrada entre as igualmente variadas e que sortear de novo costuma dar outra divisão', /folga de 0,25 nota/.test(sec) && /não jogou junto nas últimas 4 peladas/.test(sec) && /a mais recente pesa mais/.test(sec) && /a mais equilibrada/.test(sec) && /Tocar em Sortear de novo costuma dar outra divisão/.test(sec), sec.slice(0, 900));
    check('manual: explica as duas linhas do resultado (diferença de nível e duplas que já jogaram juntas, com o exemplo) e que aparecem nos 3 jeitos', /Diferença entre a média do melhor e a do pior time: 0,2 \(nota de 1 a 10\)/.test(sec) && /4 de 22 duplas já jogaram juntas nas últimas 4 peladas \(1 na última\)/.test(sec) && /aparecem nos 2 jeitos/.test(sec), sec.slice(600, 1500));
    check('manual: diz de onde vem a memória (elencos gravados, campeonato abandonado não conta, sem pelada gravada vem só da sorte), que goleiro só troca com goleiro, que com 3 times sobra repetição inevitável e que cores e criação não mudam', /elencos dos últimos 4 campeonatos concluídos ou em andamento/.test(sec) && /campeonato abandonado não conta/.test(sec) && /vem só da sorte/.test(sec) && /Goleiro só troca com goleiro/.test(sec) && /Com 3 times sobra uma repetição que não tem como evitar/.test(sec) && /Cores e criação do campeonato continuam iguais/.test(sec), sec.slice(900, 2200));
    check('manual: nota técnica com a têmpera (12 mil trocas), a folga que nunca é ultrapassada e a simulação (47% para 4%; 0,09 para 0,18 nota)', /têmpera/.test(sec) && /12 mil trocas/.test(sec) && /nunca é aceita/.test(sec) && /47% para 4%/.test(sec) && /0,09 para 0,18 nota/.test(sec), sec.slice(-700));
    check('manual: o parágrafo do sorteio avisa que aquele é o ponto de partida do ⚖️ Equilibrado, que depois ainda troca jogadores para não repetir os times, com o link para a subseção nova', /Esse é o ponto de partida do ⚖️ Equilibrado, que depois ainda troca jogadores para não repetir os times das últimas peladas, sem sair de uma folga de equilíbrio/.test(ps(manual)) && /href="#sorteio-variado"/.test(manual));
    check('os números do manual batem com as constantes do código (folga 0,25, 4 peladas, 12 mil trocas)', E0.DRAW_FOLGA_NOTA === 0.25 && E0.DRAW_PELADAS === 4 && E0.DRAW_TROCAS === 12000 && /folga de 0,25 nota/.test(sec) && /últimas 4 peladas/.test(sec) && /12 mil trocas/.test(sec));
    check('CI: o teste do sorteio variado roda (passo "Testes do app (sorteio equilibrado e variado …)" executando test/client-draw-variety-test.js, sem ": " no nome)', /- name: Testes do app \(sorteio equilibrado e variado[^\n]*\)\n\s+working-directory: functions\n\s+run: node test\/client-draw-variety-test\.js/.test(ci) && !/name: Testes do app \(sorteio equilibrado e variado[^\n]*: /.test(ci));
  }

  console.log(fails ? `\n${fails} FALHA(S)` : '\nTodos os testes passaram');
  process.exit(fails ? 1 : 0);
})();
