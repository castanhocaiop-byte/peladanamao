"use strict";
// Ranking de títulos pelo SERVIDOR (item 53, 09/12/2026: "o título de alguns jogadores não está sendo somado corretamente").
//
// O problema: QUALQUER jogador da liga registra os campeões de um campeonato em andamento (o app grava o campeonato como "finalizado" com a lista champion_players),
// mas o Ranking de títulos (leagues/{liga}/player_titles/{chave}) as regras do Firestore só deixam o ADMIN gravar. Antes, o app finalizava o campeonato e só depois
// tentava gravar o Ranking, jogador por jogador: quando quem registrava não era admin, o campeonato ficava ENCERRADO e o Ranking SEM os títulos (caso real de 08/12/2026:
// 4 dos 5 campeões ficaram sem o título), e nenhum botão consertava. Agora o servidor (gatilho syncChampionTitles, em index.js; Admin SDK, que não passa pelas regras)
// completa o Ranking quando a lista de campeões acaba de ser registrada, seja quem for que registrou.
//
// A conta é a MESMA do titlesFixDoc do index.html (o botão "🧮 Conferir os títulos" do Painel Admin e o registrar do admin usam ela): o título é identificado pelo champId
// (rodar de novo, ou depois do app do admin, que grava o Ranking na mesma transação, NÃO soma em dobro) e o total guardado muda SÓ pelo que foi acertado (nunca é refeito
// do zero, para não perder um total antigo que as entradas não explicam). O teste (champion-titles-test.js) compara as duas contas em centenas de casos.
// Parte PURA (expectedFor, fixDoc, shouldSync) e uma transação (syncChampionTitles) que só precisa de db.doc() e db.runTransaction(), como o Admin SDK.

const MAX_PLAYERS = 200; // um campeonato real tem dezenas de campeões; o teto só protege o limite de 500 operações de uma transação

// peso de um campeão: título inteiro (1) ou meio título (0,5); registro antigo sem peso vale 1 (a mesma regra do champW do index.html)
const champW = w => (Number(w) === 0.5 ? 0.5 : 1);
// a chave do jogador (a mesma conta do playerKey do index.html e do index.js)
const playerKey = name => String(name).trim().toLowerCase().normalize("NFD")
  .replace(/[̀-ͯ]/g, "").replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 80);

// o campeonato está finalizado e tem a lista de campeões registrada
const hasChampions = c => !!c && c.status === "completed" && Array.isArray(c.champion_players) && c.champion_players.length > 0;
// ... e conta no Ranking: fora do plano gratuito e com o time campeão e a data (cada entrada do Ranking leva os dois)
const countsForRanking = c => hasChampions(c) && !c.freeMode && typeof c.champion === "string" && c.champion !== "" && typeof c.date === "string" && c.date !== "";

// Quem o Ranking deve ter por este campeonato: [{ key, name, entry: { date, weight, team, champId } }], sem repetir jogador (o mesmo jogador 2 vezes na lista conta 1)
// e sem nome vazio. Campeonato que não conta no Ranking (em andamento, plano gratuito, sem lista) devolve lista vazia.
function expectedFor(champId, champ) {
  if (!countsForRanking(champ)) return [];
  const out = new Map();
  for (const p of champ.champion_players) {
    const name = String(p?.name || "").trim(), key = playerKey(name);
    if (!key || out.has(key)) continue;
    out.set(key, { key, name, entry: { date: champ.date, weight: champW(p.weight), team: champ.champion, champId } });
  }
  return [...out.values()];
}

// O documento de títulos de um jogador acertado: { changed, notes, doc } (doc = { name, titles, last_date, entries }). `expected` = { name, entries: [{ date, weight, team, champId }] }
// com o que o Ranking DEVERIA ter; `doc` = o documento de hoje (ou null se não existe). É cópia fiel do titlesFixDoc do index.html (mesma conta, mesmas notas).
function fixDoc(expected, doc) {
  const sum = l => l.reduce((s, e) => s + champW(e.weight), 0);
  const entries = (doc?.entries || []).map(e => ({ ...e }));
  const before = sum(entries);
  const notes = [];
  for (const ex of expected.entries) {
    const same = [];
    entries.forEach((e, i) => { if (e.champId === ex.champId) same.push(i); });
    if (same.length) {
      if (champW(entries[same[0]].weight) !== ex.weight) { entries[same[0]].weight = ex.weight; notes.push({ kind: "weight", ex }); }
      for (const i of same.slice(1).reverse()) { entries.splice(i, 1); notes.push({ kind: "dup", ex }); }
      continue;
    }
    if (entries.some(e => !e.champId && e.date === ex.date && e.team === ex.team && champW(e.weight) === ex.weight)) continue;   // registro antigo, sem champId: o título já está lá
    entries.push({ ...ex });
    notes.push({ kind: "add", ex });
  }
  const stored = Number.isFinite(doc?.titles) ? doc.titles : before;                                      // sem total válido guardado (ausente, texto, NaN), vale a soma das entradas
  const titles = stored - before + sum(entries);                                                          // o total guardado muda só pela diferença acertada
  const last_date = entries.reduce((d, e) => (e.date > d ? e.date : d), doc?.last_date || "");            // a última data nunca anda para trás
  const changed = notes.length > 0 || stored !== doc?.titles;
  return { changed, notes, doc: { name: doc?.name || expected.name, titles, last_date, entries } };
}

// Quando o gatilho age: a lista de campeões ACABOU de ser registrada (o campeonato passou a ter lista de um campeonato que não tinha) e o campeonato conta no Ranking.
// Edição do admin sobre um campeonato que já tinha lista NÃO dispara: o histórico só o admin muda, e o app dele acerta o Ranking na própria transação.
const shouldSync = (before, after) => countsForRanking(after) && !hasChampions(before);

// Põe no Ranking o título de cada campeão deste campeonato que ainda não está lá, numa TRANSAÇÃO (todas as leituras antes das gravações; tudo ou nada). O campeonato é lido
// de novo dentro da transação: se a lista mudou enquanto o gatilho esperava, vale a lista de agora. Devolve { skipped, players, written, truncated } (truncated: a lista passava do teto e só os
// primeiros MAX_PLAYERS foram tratados).
async function syncChampionTitles(db, { leagueId, champId }) {
  const champRef = db.doc(`leagues/${leagueId}/championships/${champId}`);
  return db.runTransaction(async tx => {
    const champ = (await tx.get(champRef)).data();
    const all = expectedFor(champId, champ);
    const wanted = all.slice(0, MAX_PLAYERS);
    if (!wanted.length) return { skipped: true, players: 0, written: 0, truncated: false };
    const reads = [];
    for (const w of wanted) {
      const ref = db.doc(`leagues/${leagueId}/player_titles/${w.key}`);
      reads.push([w, ref, await tx.get(ref)]);
    }
    let written = 0;
    for (const [w, ref, snap] of reads) {
      const fix = fixDoc({ name: w.name, entries: [w.entry] }, snap.exists ? snap.data() : null);
      if (!fix.changed) continue;
      if (snap.exists) tx.update(ref, fix.doc); else tx.set(ref, fix.doc);
      written++;
    }
    return { skipped: false, players: wanted.length, written, truncated: all.length > wanted.length };
  });
}

module.exports = { MAX_PLAYERS, champW, playerKey, hasChampions, countsForRanking, expectedFor, fixDoc, shouldSync, syncChampionTitles };
