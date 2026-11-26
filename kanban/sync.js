// Sincronização Onmotor → Kanban de OS (só leitura do Onmotor; nunca escreve lá).
//
// A aba Serviços → Novidades é uma FOTO das OS abertas (3 seções: em execução,
// finalizados recentes, aguardando entrada), não uma lista de eventos. "OS criada",
// "OS alterada" e "OS finalizada" saem da comparação com o que o kanban já sabe:
//   - OS que o kanban não conhece                → card novo (fase 1)
//   - OS conhecida com dados diferentes (hash)   → atualiza veículo/cliente/etapas
//   - OS conhecida que passou a finalizada       → marca "OS finalizada no Onmotor"
//   - card na fase 9 + OS finalizada             → arquiva sozinho
//   - card ativo que sumiu da Novidades          → confere na página da OS: finalizada → marca;
//     não finalizada há 10 min → OS inativada no Onmotor → arquiva sozinho (volta se a OS reaparecer)
// Na PRIMEIRA leitura de cada empresa (carga inicial) todas as OS abertas viram card e a fase
// sai da etapa do Onmotor; depois disso a fase só muda pela mão do operador.
//
// Cavallaria e AWDYNA são lidas uma de cada vez, no mesmo quadro. Um veículo com OS nas duas fica
// com um card em cada empresa (UNIQUE empresa + os_numero). Empresa que falha não afeta a outra.
//
// Leitura que falha não altera nenhum card: só grava o erro no log, e a tela mostra
// "Sincronização com Onmotor parada desde hh:mm".
const crypto = require('crypto');
// Data mais antiga entre a entrada e as etapas da Novidades (UTC ISO), ou null.
function inicioDaOS(l) {
  const datas = [l.entrada, ...Object.values(l.datas || {})].map(spParaUtc).filter(Boolean).sort();
  return datas[0] || null;
}
const { registrar: registrarAuditoria } = require('../acesso/auditoria');
const { parseNovidades } = require('../patio/parser');
const { formatarPlaca } = require('../patio/placa');
const { dentroDaJanela } = require('../patio/tz');
const { buscarDetalhesOS, extrairDadosOS, anoVeiculo, normalizarChassi } = require('./onmotor-os');
const { spParaUtc, formatarBR } = require('./datas');
const { dadosEmpresa } = require('./empresa');

const EMPRESA_PADRAO = 'cavallaria';

// Duas fontes com a mesma cara: o Onmotor novo (API JSON, patio/onmotor-api.js) já entrega tudo
// pronto; o antigo (HTML, patio/onmotor.js — AWDYNA até migrar) e o mock passam pelos parsers.
async function lerNovidades(client) {
  return client.lerNovidades ? client.lerNovidades() : parseNovidades(await client.novidadesHtml());
}
async function situacaoDaOS(client, osId) {
  return client.situacaoOS ? client.situacaoOS(osId) : extrairDadosOS(await client.osHtml(osId));
}
async function veiculoDaOS(client, osId) {
  if (!client.veiculoDaOS) return buscarDetalhesOS(client, osId);
  const { km, ...v } = await client.veiculoDaOS(osId);
  return { veiculo: { ...v, chassi: normalizarChassi(v.chassiInformado) } };
}
const LIMITE_DETALHES = 15;        // cada detalhe = página da OS (~0,4–1 MB) + modal do veículo
const LIMITE_SUMIDAS = 5;          // OS sumidas conferidas por rodada
const REVERIFICAR_SUMIDA_MIN = 60; // uma OS sumida e não finalizada é conferida de novo a cada 1 h
const CONFIRMAR_INATIVA_MIN = 10;  // fora da Novidades e sem finalização há 10 min = OS inativada
const MAX_TENTATIVAS_DETALHE = 10;

// Diagnóstico das OS que saíram da Novidades: cada situação de cada card vai uma vez para o log do
// servidor (por processo), para dar para ver por que um card fica ou sai do quadro. Só número da OS.
const relatadas = new Map();
function relatar(relato, empresa, card, situacao, texto) {
  if (!relato) return;
  const chave = `${empresa}:${card.id}`;
  if (relatadas.get(chave) === situacao) return;
  relatadas.set(chave, situacao);
  relato.push(`OS ${card.os_numero}: ${texto}`);
}

// Janela do job: segunda a sexta, 07:00–19:00 (decisão de 23/10/2026).
const JANELA_KANBAN = { diasSemana: [1, 2, 3, 4, 5], inicioMin: 7 * 60, fimMin: 19 * 60 };

const ETAPA_FASE = [
  // da etapa mais avançada para a menos avançada; vale só na carga inicial
  ['emExecucao', 7, 'Em execução'],
  ['aguardandoPeca', 5, 'Aguardando peças'],
  ['orcamento', 6, 'Orçamento aprovado'],
  ['entrada', 2, 'Entrada'],
];

function faseDaCargaInicial(etapas = {}) {
  for (const [campo, fase, nome] of ETAPA_FASE) if (etapas[campo]) return { fase, etapa: nome, campo };
  return { fase: 1, etapa: 'Sem entrada', campo: null };
}

const agoraUtc = () => new Date().toISOString();
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

function hashLinha(l) {
  return sha1(JSON.stringify([l.osId, l.placa || l.placaTexto, l.modelo, l.proprietario, l.telefone, l.entrada, l.etapas]));
}

function placaDaLinha(l) {
  return { placa: l.placa ? formatarPlaca(l.placa) : (l.placaTexto || null), placa_normalizada: l.placa || null };
}

function criarFuncoes(db, empresa = EMPRESA_PADRAO) {
  const st = {
    card: db.prepare('SELECT * FROM kb_cards WHERE empresa = ? AND os_numero = ?'),
    evento: db.prepare(`INSERT INTO kb_eventos (card_id, tipo, texto, dados, operador_nome, criado_em)
                        VALUES (?, ?, ?, ?, 'Sistema', ?)`),
    onmotor: db.prepare(`INSERT INTO onmotor_eventos (empresa, os_numero, os_id_interno, tipo, payload, hash, lido_em, processado, processado_em, erro)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    jaIgnorada: db.prepare("SELECT 1 FROM onmotor_eventos WHERE empresa = ? AND os_numero = ? AND tipo = 'ignorada' LIMIT 1"),
  };
  return {
    card: (osNumero) => st.card.get(empresa, osNumero),
    evento: (cardId, tipo, texto, dados, agora) =>
      st.evento.run(cardId, tipo, texto, dados ? JSON.stringify(dados) : null, agora),
    onmotor: ({ osNumero, osId, tipo, payload, hash, agora, erro = null }) =>
      st.onmotor.run(empresa, osNumero, osId || null, tipo, JSON.stringify(payload), hash, agora, 1, agora, erro),
    jaIgnorada: (osNumero) => Boolean(st.jaIgnorada.get(empresa, osNumero)),
  };
}

// Marca a OS como finalizada no card (uma vez). O arquivamento é feito depois, por regra.
function registrarFinalizacao(db, f, card, finalizadaEm, agora) {
  db.prepare('UPDATE kb_cards SET os_finalizada_em = ?, atualizado_em = ? WHERE id = ?').run(finalizadaEm, agora, card.id);
  const fase = db.prepare('SELECT nome FROM kb_fases WHERE id = ?').get(card.fase_id).nome;
  let texto = `OS finalizada no Onmotor em ${formatarBR(finalizadaEm)}`;
  if (!card.arquivado_em && card.fase_id !== 9) texto += ` — o card continua em "${fase}" até alguém mover ou arquivar`;
  f.evento(card.id, 'os_finalizada_onmotor', texto, { finalizada_em: finalizadaEm }, agora);
}

// Aplica uma leitura da Novidades (síncrono, dentro de uma transação).
function aplicarLeitura(db, linhas, { agora, primeiraCarga, empresa = EMPRESA_PADRAO }) {
  const f = criarFuncoes(db, empresa);
  const r = { criados: 0, atualizados: 0, finalizados: 0, ignoradas: 0, vistos: new Set(), avisos: [] };

  const inserir = db.prepare(`INSERT INTO kb_cards (
      empresa, os_numero, os_id_interno, placa, placa_normalizada, modelo, km,
      cliente_nome, cliente_telefone, os_entrada_em, os_etapas, os_finalizada_em, os_hash, os_visto_em,
      fase_id, fase_desde, origem, criado_em, atualizado_em, os_inicio_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`);

  for (const l of linhas) {
    if (!l.osNumber) { r.avisos.push('linha da Novidades sem número de OS ignorada'); continue; }
    const h = hashLinha(l);
    const finalizada = l.etapas.finalizado === true;
    const finalizadaEm = finalizada ? (spParaUtc(l.datas && l.datas.finalizado) || agora) : null;
    const { placa, placa_normalizada } = placaDaLinha(l);
    const card = f.card(l.osNumber);

    if (!card) {
      // OS que o kanban nunca viu e que já chegou finalizada: não vira card.
      if (finalizada) {
        if (!f.jaIgnorada(l.osNumber)) {
          f.onmotor({ osNumero: l.osNumber, osId: l.osId, tipo: 'ignorada', payload: l, hash: h, agora,
            erro: 'OS já finalizada na primeira leitura — card não criado' });
        }
        r.ignoradas++;
        continue;
      }
      const { fase, etapa, campo } = primeiraCarga ? faseDaCargaInicial(l.etapas) : { fase: 1, etapa: null, campo: null };
      // Na carga inicial, o "tempo na fase" conta da data da etapa no Onmotor, não do momento da importação.
      const faseDesde = (campo && l.datas && spParaUtc(l.datas[campo])) || agora;
      const id = inserir.run(
        empresa, l.osNumber, l.osId || null, placa, placa_normalizada, l.modelo || null, l.km || null,
        l.proprietario || null, l.telefone || null, spParaUtc(l.entrada), JSON.stringify(l.etapas), h, agora,
        fase, faseDesde, primeiraCarga ? 'carga_inicial' : 'sync', agora, agora, inicioDaOS(l),
      ).lastInsertRowid;
      f.evento(id, 'criado', primeiraCarga
        ? `Card importado do Onmotor na carga inicial — OS ${l.osNumber} (etapa no Onmotor: ${etapa})`
        : `Card criado automaticamente — OS ${l.osNumber} aberta no Onmotor`, { fase_id: fase }, agora);
      f.onmotor({ osNumero: l.osNumber, osId: l.osId, tipo: 'criada', payload: l, hash: h, agora });
      registrarAuditoria(db, { operador: 'Sistema', acao: 'card_criado', cardId: id, entidade: 'cards', entidadeId: id, detalhes: { origem: primeiraCarga ? 'carga_inicial' : 'sync', fase_id: fase }, quando: agora });
      r.vistos.add(id);
      r.criados++;
      continue;
    }

    r.vistos.add(card.id);
    db.prepare('UPDATE kb_cards SET os_visto_em = ?, os_sumiu_em = NULL WHERE id = ?').run(agora, card.id);
    // OS inativada que voltou para a Novidades (reativada no Onmotor): o card volta para o quadro.
    if (card.os_inativada_em) {
      const volta = card.arquivado_em && card.arquivado_motivo === 'automatico';
      db.prepare(`UPDATE kb_cards SET os_inativada_em = NULL${volta ? ", arquivado_em = NULL, arquivado_por = NULL, arquivado_motivo = NULL" : ''}, atualizado_em = ? WHERE id = ?`).run(agora, card.id);
      if (volta) {
        f.evento(card.id, 'desarquivado', `OS voltou para a Pátio/Novidades do Onmotor (reativada) — card desarquivado em ${formatarBR(agora)}`, { motivo: 'os_reativada' }, agora);
        r.reativados = (r.reativados || 0) + 1;
      }
    }
    // Início da OS (etapa mais antiga): preenche ou recua; muda o período dos relatórios Launch → revincula.
    const inicio = inicioDaOS(l);
    if (inicio && (!card.os_inicio_em || inicio < card.os_inicio_em)) {
      db.prepare('UPDATE kb_cards SET os_inicio_em = ? WHERE id = ?').run(inicio, card.id);
      if (card.chassi && !card.arquivado_em) {
        try { require('./launch').vincularPendentes(db, card.id, { agora }); } catch (e) { r.avisos.push(`OS ${card.os_numero}: vínculo do Launch falhou (${e.message})`); }
      }
    }

    if (card.os_hash !== h) {
      const mudancas = [];
      const trocouVeiculo = (placa_normalizada || placa) !== (card.placa_normalizada || card.placa);
      if (trocouVeiculo) mudancas.push({ campo: 'Veículo', de: card.placa, para: placa });
      if ((l.proprietario || null) !== card.cliente_nome) mudancas.push({ campo: 'Cliente', de: card.cliente_nome, para: l.proprietario || null });
      if ((l.telefone || null) !== card.cliente_telefone) mudancas.push({ campo: 'Telefone', de: card.cliente_telefone, para: l.telefone || null });

      db.prepare(`UPDATE kb_cards SET
          os_id_interno = COALESCE(?, os_id_interno), placa = ?, placa_normalizada = ?,
          modelo = CASE WHEN ? THEN ? ELSE COALESCE(modelo, ?) END,
          km = COALESCE(?, km), cliente_nome = ?, cliente_telefone = ?,
          os_entrada_em = COALESCE(?, os_entrada_em), os_etapas = ?, os_hash = ?,
          detalhes_ok = CASE WHEN ? THEN 0 ELSE detalhes_ok END,
          detalhes_tentativas = CASE WHEN ? THEN 0 ELSE detalhes_tentativas END,
          atualizado_em = ?
        WHERE id = ?`).run(
        l.osId || null, placa, placa_normalizada,
        trocouVeiculo ? 1 : 0, l.modelo || null, l.modelo || null,
        l.km || null, l.proprietario || null, l.telefone || null,
        spParaUtc(l.entrada), JSON.stringify(l.etapas), h,
        trocouVeiculo ? 1 : 0, trocouVeiculo ? 1 : 0,
        agora, card.id,
      );
      if (mudancas.length) {
        const texto = 'Dados da OS atualizados pelo Onmotor — ' +
          mudancas.map((m) => `${m.campo}: ${m.de || '—'} → ${m.para || '—'}`).join('; ');
        f.evento(card.id, 'os_alterada_onmotor', texto, { mudancas }, agora);
      }
      f.onmotor({ osNumero: l.osNumber, osId: l.osId, tipo: finalizada && !card.os_finalizada_em ? 'finalizada' : 'alterada', payload: l, hash: h, agora });
      r.atualizados++;
    }

    if (finalizada && !card.os_finalizada_em) {
      registrarFinalizacao(db, f, card, finalizadaEm, agora);
      r.finalizados++;
    } else if (!finalizada && card.os_finalizada_em && l.etapas.finalizado === false) {
      db.prepare('UPDATE kb_cards SET os_finalizada_em = NULL, atualizado_em = ? WHERE id = ?').run(agora, card.id);
      f.evento(card.id, 'os_alterada_onmotor', 'OS reaberta no Onmotor (finalização desfeita)', null, agora);
    }
  }
  return r;
}

// Cards ativos que não apareceram nesta leitura: confere na página da OS se foram finalizados.
async function conferirSumidas(db, client, vistos, { agora, limite = LIMITE_SUMIDAS, avisos, empresa = EMPRESA_PADRAO, relato = null }) {
  const f = criarFuncoes(db, empresa);
  // Fora da Novidades mas fora da conferência: já finalizada (fica no quadro até a fase 9) ou sem id da OS.
  for (const c of db.prepare(`SELECT id, os_numero, os_finalizada_em, os_id_interno, fase_id FROM kb_cards
      WHERE empresa = ? AND arquivado_em IS NULL AND (os_finalizada_em IS NOT NULL OR os_id_interno IS NULL)`).all(empresa)) {
    if (vistos.has(c.id)) continue;
    if (c.os_finalizada_em) relatar(relato, empresa, c, 'finalizada', `fora da Novidades, finalizada no Onmotor — fica no quadro (fase ${c.fase_id}) até ir para a fase 9 ou ser arquivada`);
    else relatar(relato, empresa, c, 'sem_id', 'fora da Novidades sem o id interno da OS — não dá para conferir');
  }
  const candidatos = db.prepare(`SELECT * FROM kb_cards
      WHERE empresa = ? AND arquivado_em IS NULL AND os_finalizada_em IS NULL AND os_id_interno IS NOT NULL
      ORDER BY COALESCE(os_verificada_em, '') ASC, id ASC`).all(empresa)
    .filter((c) => !vistos.has(c.id));
  let finalizados = 0;
  let inativados = 0;
  let conferidas = 0;
  const agoraMs = Date.parse(agora);
  const limiteMs = agoraMs - REVERIFICAR_SUMIDA_MIN * 60_000;
  for (const card of candidatos) {
    if (!card.os_sumiu_em) {
      card.os_sumiu_em = agora;
      db.prepare('UPDATE kb_cards SET os_sumiu_em = ? WHERE id = ?').run(agora, card.id);
      f.onmotor({ osNumero: card.os_numero, osId: card.os_id_interno, tipo: 'sumiu', payload: { os_numero: card.os_numero }, hash: 'sumiu', agora });
    }
    if (conferidas >= limite) { relatar(relato, empresa, card, 'fila', 'fora da Novidades, na fila de conferência (limite por rodada)'); continue; }
    // Já passou o prazo de confirmação e a última conferência foi antes dele? Confere de novo agora.
    const confirmaEm = Date.parse(card.os_sumiu_em) + CONFIRMAR_INATIVA_MIN * 60_000;
    const confirmar = agoraMs >= confirmaEm && (!card.os_verificada_em || Date.parse(card.os_verificada_em) < confirmaEm);
    if (!confirmar && card.os_verificada_em && Date.parse(card.os_verificada_em) > limiteMs) {
      relatar(relato, empresa, card, 'espera', `fora da Novidades, conferida em ${formatarBR(card.os_verificada_em)} — confere de novo em até ${REVERIFICAR_SUMIDA_MIN} min`);
      continue;
    }
    conferidas++;
    try {
      const os = await situacaoDaOS(client, card.os_id_interno);
      db.prepare('UPDATE kb_cards SET os_verificada_em = ? WHERE id = ?').run(agora, card.id);
      if (os.etapas.finalizado === true) {
        const atual = db.prepare('SELECT * FROM kb_cards WHERE id = ?').get(card.id);
        registrarFinalizacao(db, f, atual, spParaUtc(os.finalizadaEm) || agora, agora);
        finalizados++;
        relatar(relato, empresa, card, 'finalizada', 'saiu da Novidades e a página da OS diz finalizada — marcada como finalizada, fica no quadro');
      } else if (agoraMs >= confirmaEm && !card.auto_arquivar_bloqueado) {
        // Fora da Novidades sem ser finalizada = OS inativada no Onmotor: o card sai do quadro.
        db.prepare(`UPDATE kb_cards SET os_inativada_em = ?, arquivado_em = ?, arquivado_por = 'Sistema', arquivado_motivo = 'automatico',
            atualizado_em = ? WHERE id = ?`).run(agora, agora, agora, card.id);
        f.evento(card.id, 'arquivado', `OS inativada no Onmotor (saiu da Pátio/Novidades sem ser finalizada) — arquivado automaticamente em ${formatarBR(agora)}`,
          { motivo: 'os_inativada' }, agora);
        registrarAuditoria(db, { operador: 'Sistema', acao: 'card_arquivado', cardId: card.id, entidade: 'cards', entidadeId: card.id, detalhes: { origem: 'os_inativada' }, quando: agora });
        inativados++;
        relatar(relato, empresa, card, 'inativada', 'saiu da Novidades sem finalizar — arquivada (OS inativada)');
      } else if (card.auto_arquivar_bloqueado) {
        relatar(relato, empresa, card, 'bloqueado', 'saiu da Novidades sem finalizar, mas o arquivamento automático está bloqueado neste card');
      } else {
        relatar(relato, empresa, card, 'aguardando', `saiu da Novidades sem finalizar — arquiva se continuar fora até ${formatarBR(new Date(confirmaEm).toISOString())}`);
      }
    } catch (e) {
      avisos.push(`OS ${card.os_numero} saiu da Novidades e não deu para conferir: ${e.message}`);
      relatar(relato, empresa, card, 'erro:' + e.message, `saiu da Novidades e não deu para conferir a página da OS: ${e.message}`);
    }
  }
  return { finalizados, inativados };
}

// Regra do prompt: fase 9 + OS finalizada no Onmotor → arquiva sozinho. Em outra fase, não.
function arquivarFinalizadosNaFase9(db, agora) {
  const f = criarFuncoes(db);
  const cards = db.prepare(`SELECT * FROM kb_cards
      WHERE arquivado_em IS NULL AND fase_id = 9 AND os_finalizada_em IS NOT NULL AND auto_arquivar_bloqueado = 0`).all();
  for (const c of cards) {
    db.prepare(`UPDATE kb_cards SET arquivado_em = ?, arquivado_por = 'Sistema', arquivado_motivo = 'automatico', atualizado_em = ?
                WHERE id = ?`).run(agora, agora, c.id);
    f.evento(c.id, 'arquivado', `Arquivado automaticamente — OS finalizada no Onmotor em ${formatarBR(c.os_finalizada_em)}`,
      { motivo: 'automatico' }, agora);
  }
  return cards.length;
}

// Completa marca, modelo, ano e chassi com a página da OS + cadastro do veículo.
async function enriquecerDetalhes(db, client, { agora, limite = LIMITE_DETALHES, avisos, empresa = EMPRESA_PADRAO }) {
  const pendentes = db.prepare(`SELECT * FROM kb_cards
      WHERE empresa = ? AND arquivado_em IS NULL AND detalhes_ok = 0 AND os_id_interno IS NOT NULL AND detalhes_tentativas < ?
      ORDER BY detalhes_tentativas ASC, id ASC LIMIT ?`).all(empresa, MAX_TENTATIVAS_DETALHE, limite);
  const upsertVeiculo = db.prepare(`INSERT INTO veiculos (chassi, placa_normalizada, marca, modelo, ano, primeiro_visto_em, ultimo_visto_em)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chassi) DO UPDATE SET placa_normalizada = COALESCE(excluded.placa_normalizada, placa_normalizada),
        marca = COALESCE(NULLIF(excluded.marca, ''), marca), modelo = COALESCE(NULLIF(excluded.modelo, ''), modelo),
        ano = COALESCE(NULLIF(excluded.ano, ''), ano), ultimo_visto_em = excluded.ultimo_visto_em
      RETURNING id`);
  let ok = 0;
  for (const card of pendentes) {
    try {
      const { veiculo } = await veiculoDaOS(client, card.os_id_interno);
      const ano = anoVeiculo(veiculo);
      let veiculoId = null;
      if (veiculo.chassi) {
        veiculoId = upsertVeiculo.get(veiculo.chassi, card.placa_normalizada, veiculo.fabricante, veiculo.modelo, ano, agora, agora).id;
      } else {
        avisos.push(`OS ${card.os_numero}: chassi ausente ou inválido no cadastro do veículo`);
      }
      const { chassiInformado, ...detalhes } = veiculo;
      db.prepare(`UPDATE kb_cards SET marca = NULLIF(?, ''), modelo = COALESCE(NULLIF(?, ''), modelo), ano = NULLIF(?, ''),
          chassi = ?, veiculo_id = ?, veiculo_detalhes = ?, detalhes_ok = 1, detalhes_erro = NULL, atualizado_em = ?
        WHERE id = ?`).run(veiculo.fabricante, veiculo.modelo, ano, veiculo.chassi, veiculoId,
        JSON.stringify({ ...detalhes, chassi_informado: veiculo.chassi ? undefined : chassiInformado || null }), agora, card.id);
      ok++;
      // Card ganhou chassi: relatórios Launch que esperavam por ele entram agora (Etapa 6).
      if (veiculo.chassi) {
        try { require('./launch').vincularPendentes(db, card.id, { agora }); } catch (e) { avisos.push(`OS ${card.os_numero}: vínculo do Launch falhou (${e.message})`); }
      }
    } catch (e) {
      db.prepare('UPDATE kb_cards SET detalhes_tentativas = detalhes_tentativas + 1, detalhes_erro = ? WHERE id = ?')
        .run(e.message, card.id);
      avisos.push(`OS ${card.os_numero}: não consegui ler os dados do veículo (${e.message})`);
    }
  }
  return ok;
}

const lerEstado = (db, chave) => (db.prepare('SELECT valor FROM kb_estado WHERE chave = ?').get(chave) || {}).valor || null;
const gravarEstado = (db, chave, valor) =>
  db.prepare('INSERT INTO kb_estado (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor').run(chave, valor);

// A marca de carga inicial é por empresa: a AWDYNA tem a sua, mesmo com a Cavallaria já carregada.
const chaveCarga = (empresa) => (empresa === EMPRESA_PADRAO ? 'carga_inicial_em' : `carga_inicial_em:${empresa}`);

async function sincronizarKanban(db, { client, empresa = EMPRESA_PADRAO, agoraFn = agoraUtc, broadcast = () => {}, log = console.log, origem = 'auto', limiteDetalhes = LIMITE_DETALHES } = {}) {
  const inicio = agoraFn();
  const logId = db.prepare('INSERT INTO kb_sync_log (empresa, origem, iniciado_em) VALUES (?, ?, ?)').run(empresa, origem, inicio).lastInsertRowid;
  const fechar = db.prepare(`UPDATE kb_sync_log SET terminado_em = ?, sucesso = ?, os_lidas = ?, cards_criados = ?, cards_atualizados = ?,
      cards_finalizados = ?, cards_arquivados = ?, detalhes_lidos = ?, avisos = ?, erro = ? WHERE id = ?`);
  try {
    if (!client) throw new Error('fonte do Onmotor não configurada');
    const lido = await lerNovidades(client);
    if (!lido.ok) throw new Error('leitura da Pátio/Novidades inválida: ' + lido.problemas.join('; '));

    const ativos = db.prepare('SELECT COUNT(*) AS n FROM kb_cards WHERE empresa = ? AND arquivado_em IS NULL').get(empresa).n;
    if (lido.linhas.length === 0 && ativos > 0) throw new Error('a Pátio/Novidades veio sem nenhuma OS — leitura descartada');

    const agora = agoraFn();
    const primeiraCarga = !lerEstado(db, chaveCarga(empresa));
    const r = db.transaction(() => {
      const out = aplicarLeitura(db, lido.linhas, { agora, primeiraCarga, empresa });
      if (primeiraCarga) gravarEstado(db, chaveCarga(empresa), agora);
      return out;
    })();
    if (lido.avisos && lido.avisos.length) r.avisos.push(...lido.avisos);

    const relato = [];
    const sumidas = await conferirSumidas(db, client, r.vistos, { agora, avisos: r.avisos, empresa, relato });
    for (const linha of relato) log(`kanban sync ${empresa}: ${linha}`);
    const arquivados = arquivarFinalizadosNaFase9(db, agora) + sumidas.inativados;
    const detalhes = await enriquecerDetalhes(db, client, { agora, limite: limiteDetalhes, avisos: r.avisos, empresa });

    const finalizados = r.finalizados + sumidas.finalizados;
    if (r.ignoradas) r.avisos.unshift(`${r.ignoradas} OS já finalizadas na Novidades sem card (não importadas)`);
    fechar.run(agoraFn(), 1, lido.linhas.length, r.criados, r.atualizados, finalizados, arquivados, detalhes,
      r.avisos.join('\n') || null, null, logId);
    log(`kanban sync ${empresa} (${origem})${primeiraCarga ? ' [carga inicial]' : ''}: ${lido.linhas.length} OS lidas, ${r.criados} cards novos, ` +
      `${r.atualizados} atualizados, ${finalizados} finalizados, ${arquivados} arquivados, ${detalhes} com dados do veículo`);
    broadcast('kanban');
    return { ok: true, carga_inicial: primeiraCarga, os_lidas: lido.linhas.length, criados: r.criados, atualizados: r.atualizados,
      finalizados, arquivados, detalhes, avisos: r.avisos };
  } catch (e) {
    fechar.run(agoraFn(), 0, 0, 0, 0, 0, 0, 0, null, e.message, logId);
    log(`kanban sync ${empresa} (${origem}) FALHOU: ${e.message}`);
    broadcast('kanban');
    return { ok: false, erro: e.message };
  }
}

const rotuloEmpresa = (empresa) => dadosEmpresa(empresa).rotulo;

// Lê as empresas uma de cada vez. Uma que falha fica registrada no log e não afeta os cards nem a
// leitura da outra; a rodada só conta como erro quando todas falham.
async function sincronizarTodas(db, { clientes = [], ...opcoes } = {}) {
  if (!clientes.length) return sincronizarKanban(db, { ...opcoes, client: null });
  const resultados = [];
  for (const { empresa, client } of clientes) resultados.push({ empresa, ...(await sincronizarKanban(db, { ...opcoes, client, empresa })) });
  const soma = (campo) => resultados.reduce((t, r) => t + (r[campo] || 0), 0);
  const falhas = resultados.filter((r) => !r.ok);
  return {
    ok: falhas.length < resultados.length,
    carga_inicial: resultados.some((r) => r.carga_inicial),
    os_lidas: soma('os_lidas'), criados: soma('criados'), atualizados: soma('atualizados'),
    finalizados: soma('finalizados'), arquivados: soma('arquivados'), detalhes: soma('detalhes'),
    avisos: resultados.flatMap((r) => r.avisos || []),
    erro: falhas.map((r) => `${rotuloEmpresa(r.empresa)}: ${r.erro}`).join(' · ') || undefined,
    empresas: resultados,
  };
}

// Estado de UMA empresa: a última leitura dela e se está parada.
function estadoDaEmpresa(db, empresa, { agora, intervaloMin, janela }) {
  const ultimaOk = db.prepare('SELECT * FROM kb_sync_log WHERE empresa = ? AND sucesso = 1 ORDER BY id DESC LIMIT 1').get(empresa);
  const ultima = db.prepare('SELECT * FROM kb_sync_log WHERE empresa = ? ORDER BY id DESC LIMIT 1').get(empresa);
  const minutosDesdeOk = ultimaOk ? (agora.getTime() - Date.parse(ultimaOk.terminado_em)) / 60_000 : null;
  const falhou = Boolean(ultima && ultima.terminado_em && !ultima.sucesso);
  const atrasada = dentroDaJanela(agora, janela) && minutosDesdeOk !== null && minutosDesdeOk > intervaloMin * 3 + 1;
  const primeiraTentativa = db.prepare('SELECT iniciado_em FROM kb_sync_log WHERE empresa = ? ORDER BY id ASC LIMIT 1').get(empresa);
  return { empresa, ultimaOk, ultima, falhou, atrasada, primeiraTentativa, parada: falhou || atrasada };
}

// Estado para o banner do kanban. `empresas` = as lidas hoje (padrão: todas que já têm log). O banner
// aparece se QUALQUER uma parou, e o erro diz qual; "lido às" mostra a leitura mais recente.
// `empresas_paradas` / `empresas_normais` (rótulos) deixam o banner dizer "AWDYNA parada… · Cavallaria normal".
function estadoSyncKanban(db, { agora = new Date(), intervaloMin = 2, janela = JANELA_KANBAN, empresas = null } = {}) {
  const lista = empresas || db.prepare('SELECT DISTINCT empresa FROM kb_sync_log').all().map((r) => r.empresa);
  const estados = lista.map((e) => estadoDaEmpresa(db, e, { agora, intervaloMin, janela }));
  const comOk = estados.filter((e) => e.ultimaOk).map((e) => e.ultimaOk.terminado_em).sort();
  const paradas = estados.filter((e) => e.parada);
  const comErro = estados.filter((e) => e.falhou);
  const desde = paradas.map((e) => (e.ultimaOk ? e.ultimaOk.terminado_em : (e.primeiraTentativa || {}).iniciado_em || null)).filter(Boolean).sort();
  const tentativas = estados.filter((e) => e.ultima).map((e) => e.ultima.terminado_em || e.ultima.iniciado_em).sort();
  const varias = lista.length > 1;
  return {
    nunca_sincronizou: !comOk.length,
    parada: paradas.length > 0,
    parada_desde: paradas.length ? desde[0] || null : null,
    ultima_ok_em: comOk.length ? comOk[comOk.length - 1] : null,
    ultima_tentativa_em: tentativas.length ? tentativas[tentativas.length - 1] : null,
    empresas_paradas: varias ? paradas.map((e) => rotuloEmpresa(e.empresa)) : [],
    empresas_normais: varias ? estados.filter((e) => !e.parada).map((e) => rotuloEmpresa(e.empresa)) : [],
    ultimo_erro: comErro.length ? comErro.map((e) => (varias ? `${rotuloEmpresa(e.empresa)}: ${e.ultima.erro}` : e.ultima.erro)).join(' · ') : null,
    em_andamento: estados.some((e) => e.ultima && !e.ultima.terminado_em),
    carga_inicial_em: lerEstado(db, 'carga_inicial_em'),
  };
}

module.exports = {
  sincronizarKanban, sincronizarTodas, estadoSyncKanban, aplicarLeitura, conferirSumidas, arquivarFinalizadosNaFase9, enriquecerDetalhes,
  faseDaCargaInicial, hashLinha, JANELA_KANBAN, EMPRESA_PADRAO,
};
