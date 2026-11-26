// Kanban de OS — Etapa 2: mover (arrastar no PC, "Mover para…" no card), arquivar,
// desarquivar, mecânico responsável, busca (ativos/arquivados) e filtros.
(() => {
  const $ = (id) => document.getElementById(id);
  const TZ = 'America/Sao_Paulo';
  const DIA_MS = 86_400_000;
  const VELHO_DIAS = 5;

  // ---------- armazenamento local (pode não existir em aba anônima) ----------
  const guardar = (area, k, v) => { try { (area === 's' ? sessionStorage : localStorage).setItem(k, v); } catch (_) { /* sem storage */ } };
  const ler = (area, k) => { try { return (area === 's' ? sessionStorage : localStorage).getItem(k); } catch (_) { return null; } };
  const apagar = (area, k) => { try { (area === 's' ? sessionStorage : localStorage).removeItem(k); } catch (_) { /* sem storage */ } };

  let estado = null;
  let faseEscolhida = Number(ler('s', 'kb.fase')) || null; // celular: aba escolhida
  let faseAtiva = faseEscolhida || 1;
  let filtroMecanico = ler('s', 'kb.filtroMecanico') || '';
  let filtroFase = ler('s', 'kb.filtroFase') || '';
  let filtroEmpresa = ler('s', 'kb.filtroEmpresa') || '';
  let modoBusca = 'ativos';
  // Tela: 'geral' (quadro completo), 'pecas' (setor de orçamento e peças) ou 'aprovacao'.
  // O padrão vem do papel do login (Cauã → peças, Luan → aprovação); a escolha vale na aba.
  const KF = window.KanbanFluxo;
  let visao = ler('s', 'kb.visao') || null;
  let cardAberto = null; // { id, card } do painel
  let operador = ler('l', 'kb.operador') || '';
  // Login de mecânico: o operador é sempre ele (o servidor também força). Contas de setor
  // (Recepção, Pátio...) são usadas por várias pessoas e continuam escolhendo quem é.
  let operadorFixo = false;
  if (window.KanbanSessao) {
    window.KanbanSessao.pronto.then((s) => {
      if (!s || !s.usuario || s.usuario.perfil !== 'mecanico') return;
      operadorFixo = true;
      operador = s.usuario.nome;
      mostrarOperador();
    });
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtData = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const fmtHora = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const dataBR = (iso) => (iso ? fmtData.format(new Date(iso)).replace(',', '') : '—');
  const horaBR = (iso) => (iso ? fmtHora.format(new Date(iso)) : '');
  const primeiro = (s) => String(s || '').trim().split(/\s+/)[0] || '';

  function tempoNaFase(iso, agora) {
    const ms = Math.max(0, agora - Date.parse(iso));
    const dias = Math.floor(ms / DIA_MS);
    if (dias >= 1) return { texto: `${dias} d`, dias };
    const horas = Math.floor(ms / 3_600_000);
    return { texto: horas >= 1 ? `${horas} h` : 'agora', dias: 0 };
  }

  async function api(caminho, opts = {}) {
    const init = { credentials: 'same-origin', ...opts };
    if (opts.json !== undefined) {
      init.method = init.method || 'POST';
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(opts.json);
      delete init.json;
    }
    const r = await fetch(caminho, init);
    if (r.status === 401) { location.href = '/login'; throw new Error('sessão expirada'); }
    const corpo = await r.json().catch(() => ({}));
    if (r.status === 403 && corpo.trocar_senha) { location.href = '/conta.html?primeiro=1'; throw new Error(corpo.erro); }
    if (!r.ok) throw Object.assign(new Error(corpo.erro || `erro ${r.status}`), { status: r.status, corpo });
    return corpo;
  }

  // ---------- aviso rápido ----------
  let avisoTimer = null;
  function avisar(texto, erro = false) {
    const el = $('kbAviso');
    el.textContent = texto;
    el.classList.toggle('kb-aviso-erro', erro);
    el.hidden = false;
    clearTimeout(avisoTimer);
    avisoTimer = setTimeout(() => { el.hidden = true; }, erro ? 6000 : 3500);
  }

  // ---------- operador do aparelho ----------
  function mostrarOperador() {
    $('kbOperadorNome').textContent = operador || 'Quem é você?';
  }

  let resolverOperador = null;
  async function abrirModalOperador() {
    let nomes = [];
    try { nomes = await api('/api/kanban/operadores'); } catch (_) { /* segue com o campo livre */ }
    $('kbListaOperadores').innerHTML = nomes.map((n) =>
      `<button type="button" data-nome="${esc(n)}" aria-pressed="${n === operador}">${esc(primeiro(n))}</button>`).join('');
    $('kbOperadorLivre').value = nomes.includes(operador) ? '' : operador;
    $('kbModalOperador').hidden = false;
    return new Promise((res) => { resolverOperador = res; });
  }
  function fecharModalOperador(nome) {
    $('kbModalOperador').hidden = true;
    if (resolverOperador) resolverOperador(nome || null);
    resolverOperador = null;
  }
  // Antes de qualquer registro: se o aparelho ainda não tem operador, pergunta.
  async function garantirOperador() {
    if (operador || operadorFixo) return operador;
    const nome = await abrirModalOperador();
    return nome || null;
  }

  $('kbListaOperadores').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-nome]');
    if (!b) return;
    definirOperador(b.dataset.nome);
    fecharModalOperador(operador);
  });
  $('kbFormOperador').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const nome = $('kbOperadorLivre').value.replace(/\s+/g, ' ').trim();
    if (!nome) { $('kbOperadorLivre').focus(); return; }
    definirOperador(nome);
    fecharModalOperador(operador);
  });
  $('kbOperadorCancelar').addEventListener('click', () => fecharModalOperador(null));
  $('kbOperador').addEventListener('click', () => { if (!operadorFixo) abrirModalOperador(); });

  function definirOperador(nome) {
    operador = nome;
    if (nome) guardar('l', 'kb.operador', nome); else apagar('l', 'kb.operador');
    mostrarOperador();
  }

  // ---------- quadro ----------
  const numFase = (id) => (estado ? estado.fases.findIndex((f) => f.id === id) + 1 : id);
  const nomeNum = (f) => `${numFase(f.id)}. ${esc(f.nome)}`;
  const papel = () => (estado && estado.eu ? estado.eu.papel : 'total');
  const visaoDoPapel = () => ({ orcamento: 'pecas', aprovacao: 'aprovacao' }[papel()] || 'geral');

  // Colunas do quadro geral: Orçamento, Aquisição e Aguardando Peças viram um grupo só (clicar
  // nele abre a tela do setor de peças); as outras fases ficam como estão.
  function colunasGeral() {
    const setor = estado.fluxo ? estado.fluxo.setor_pecas : [];
    const cols = [];
    for (const f of estado.fases) {
      if (!setor.includes(f.id)) { cols.push({ id: f.id, nome: nomeNum(f), fases: [f.id] }); continue; }
      if (!cols.some((c) => c.grupo)) cols.push({ id: setor[0], grupo: true, nome: 'Orçamento e Peças', fases: setor.slice() });
    }
    return cols;
  }
  const colunaDaFase = (faseId) => (colunasGeral().find((c) => c.fases.includes(faseId)) || {}).id || faseId;

  function passaFiltros(c) {
    if (filtroEmpresa && c.empresa !== filtroEmpresa) return false;
    if (filtroMecanico === 'sem') { if (c.mecanico_id) return false; } else if (filtroMecanico && String(c.mecanico_id) !== filtroMecanico) return false;
    return true;
  }

  function cardHtml(c, agora, rotuloFase) {
    const t = tempoNaFase(c.fase_desde, agora);
    const velho = t.dias > VELHO_DIAS;
    const veiculo = [c.marca, c.modelo].filter(Boolean).join(' ');
    const piscar = KF.motivoPiscar(c, agora);
    return `<div class="kb-card${velho ? ' kb-velho' : ''}${piscar && !c.urgente_em ? ' kb-piscar' : ''}${c.urgente_em ? ' kb-urgente' : ''}" ${piscar ? `title="${esc(piscar)}"` : ''} role="button" tabindex="0" draggable="true" data-id="${c.id}" data-fase="${c.fase_id}"
        aria-label="${c.urgente_em ? 'Serviço urgente, ' : ''}${c.empresa === 'awdyna' ? 'AWDYNA, ' : ''}OS ${esc(c.os_numero)}, ${esc(c.placa || '')}, ${t.texto} nesta fase">
      <div class="kb-card-l1">
        <span class="kb-os">OS ${esc(c.os_numero)}</span>
        ${c.placa ? `<span class="kb-placa">${esc(c.placa)}</span>` : ''}
        <span class="kb-tempo" title="Tempo nesta fase">${t.texto}</span>
      </div>
      ${c.urgente_em ? `<div class="kb-urgente-selo">🚨 SERVIÇO URGENTE${rotuloFase ? ` <small>· ${esc(rotuloFase)}</small>` : ''}</div>` : ''}
      <div class="kb-card-l2">${c.empresa === 'awdyna' ? '<span class="kb-selo-empresa">AWDYNA</span> ' : ''}${esc(veiculo || 'Veículo sem modelo')}${c.ano ? ` · ${esc(c.ano)}` : ''}</div>
      <div class="kb-card-l3">
        <span>${esc(c.primeiro_nome || 'Cliente')}</span>
        ${c.mecanico_nome ? `<span>🔧 ${esc(primeiro(c.mecanico_nome))}</span>` : ''}
        ${KF.kmTexto(c.km) ? `<span title="Quilometragem registrada no check-in de entrada">🛣️ ${KF.kmTexto(c.km)}</span>` : ''}
        ${KF.temOpcoes(c) ? `<span class="kb-pc kb-pc-opcoes" title="Orçamento com opções de escolha pelo cliente">⚠ ${c.orcamento.opcoes.length} opções</span>` : ''}
        ${c.qtd_midias ? `<span title="Fotos, vídeos e áudios">📎 ${c.qtd_midias}</span>` : ''}
        ${c.vistoria_status === 'finalizado' ? '<span title="Vistoria de entrada feita">📋✓</span>' : ''}
        ${c.qtd_launch ? '<span title="Relatório Launch anexado">🔬</span>' : ''}
        ${KF.mostraSeparacao(c) && KF.contarPecas(c).pedir ? `<span class="kb-pc kb-pc-pedir" title="Peças pendentes de pedido">🛒 ${KF.contarPecas(c).pedir} p/ pedir</span>` : ''}
        ${KF.contarPecas(c).pedido ? `<span class="kb-pc kb-pc-pedido" title="Peças com pedido feito, ainda não chegaram">📦 ${KF.contarPecas(c).pedido} a chegar</span>` : ''}
        ${KF.mostraSeparacao(c) && KF.contarPecas(c).a_definir ? `<span class="kb-pc kb-pc-a_definir" title="Peças do orçamento aprovado ainda não separadas">🧩 ${KF.contarPecas(c).a_definir} a separar</span>` : ''}
        ${c.vistoria_status === 'em_andamento' ? '<span title="Vistoria de entrada em andamento">📋…</span>' : ''}
      </div>
      ${c.os_finalizada_em ? '<span class="kb-selo kb-selo-fin">OS finalizada no Onmotor</span>' : ''}
      ${!c.os_finalizada_em && c.os_sumiu_em ? '<span class="kb-selo kb-selo-sumiu">Saiu da lista de OS do Onmotor (Pátio)</span>' : ''}
      ${KF.botaoAprovado(c, 'kb-card-aprovado')}
    </div>`;
  }

  // Mostra o quadro geral ou a tela do setor; a busca esconde os dois.
  function aplicarVisao() {
    const lista = buscando();
    const setor = visao !== 'geral';
    $('kbQuadro').hidden = lista || setor;
    $('kbAbas').hidden = lista || setor;
    $('kbSetor').hidden = lista || !setor;
    document.body.classList.toggle('kb-em-setor', setor && !lista);
    renderBarraVisao();
  }

  function renderBarraVisao() {
    const b = $('kbBarraVisao');
    if (!estado || buscando()) { b.hidden = true; return; }
    const minha = visaoDoPapel();
    const atrasados = KF.atrasadosAprovacao(estado.cards.filter(passaFiltros), Date.now());
    let html = '';
    if (visao !== 'geral') {
      html = `<strong>${esc(KF.VISOES[visao].titulo)}</strong>
        <button type="button" class="kb-botao kb-botao-sec" data-visao="geral">${minha === visao ? '⤢ Ver kanban completo' : '← Voltar ao quadro geral'}</button>`;
    } else if (minha !== 'geral') {
      html = `<button type="button" class="kb-botao" data-visao="${minha}">↩ Minha tela: ${esc(KF.VISOES[minha].titulo)}</button>`;
      if (minha === 'aprovacao' && atrasados.length) html += ` <span class="kb-alerta-mini">🔴 ${atrasados.length} card(s) há mais de 1 h na aprovação</span>`;
    }
    b.innerHTML = html;
    b.hidden = !html;
    // título da aba avisa a aprovação atrasada para quem cuida dela
    const avisa = atrasados.length && (visao === 'aprovacao' || papel() === 'aprovacao');
    document.title = `${avisa ? `(${atrasados.length}) 🔴 ` : ''}Kanban de OS — Cavallaria Garage`;
  }

  function trocarVisao(v) {
    visao = v;
    guardar('s', 'kb.visao', v);
    render();
    window.scrollTo(0, 0);
  }

  const ctxFluxo = { estado: () => estado, api };

  function render() {
    if (!visao || !(visao === 'geral' || KF.VISOES[visao])) visao = visaoDoPapel();
    aplicarVisao();
    if (visao !== 'geral') {
      KF.renderSetor(ctxFluxo, $('kbSetor'), visao, estado.cards.filter(passaFiltros));
      renderSync();
      return;
    }
    const agora = Date.now();
    const visiveis = estado.cards.filter(passaFiltros);
    const porFase = new Map(estado.fases.map((f) => [f.id, []]));
    for (const c of visiveis) (porFase.get(c.fase_id) || []).push(c);
    const colunas = colunasGeral();
    faseAtiva = colunaDaFase(faseAtiva);
    // Filtro de fase só no PC; no celular as abas já mostram uma fase por vez.
    const noPC = window.matchMedia('(min-width: 900px)').matches;
    const mostrar = colunas.filter((col) => !noPC || !filtroFase || col.fases.includes(Number(filtroFase)));
    const qtd = (col) => col.fases.reduce((n, f) => n + porFase.get(f).length, 0);

    $('kbAbas').innerHTML = colunas.map((col) =>
      `<button type="button" class="kb-aba" role="tab" data-fase="${col.id}" aria-selected="${col.id === faseAtiva}">
        ${col.nome}<span class="kb-n">${qtd(col)}</span></button>`).join('');

    const nomeFase = (id) => (estado.fases.find((f) => f.id === id) || {}).nome || '';
    $('kbQuadro').innerHTML = mostrar.map((col) => {
      let corpo;
      let botao = '';
      if (col.grupo) {
        const a = KF.alertasSetor(visiveis, agora);
        const nAlertas = new Set([...a.vencidos, ...a.parados, ...a.semEvolucao].map((c) => c.id)).size;
        botao = '<button type="button" class="kb-abrir-visao" data-visao="pecas" title="Abrir a tela do setor de orçamento e peças">⤢</button>';
        corpo = `<button type="button" class="kb-grupo-resumo" data-visao="pecas">
            ${col.fases.map((f) => `<span><strong>${porFase.get(f).length}</strong> ${esc(nomeFase(f))}</span>`).join('')}
            ${nAlertas ? `<span class="kb-grupo-alerta">⚠ ${nAlertas} com alerta</span>` : ''}
            <em>Abrir painel do setor →</em></button>`
          // urgentes do grupo no topo da coluna, acima das subfases (com a subfase escrita no card)
          + (() => {
            const urg = visiveis.filter((c) => c.urgente_em && col.fases.includes(c.fase_id));
            return urg.length ? `<div class="kb-sub-fase kb-sub-urgente">🚨 Urgentes</div>${urg.map((c) => cardHtml(c, agora, KF.nomeNoSetor(c.fase_id, nomeFase(c.fase_id)))).join('')}` : '';
          })()
          + col.fases.map((f) => {
            const lista = porFase.get(f).filter((c) => !c.urgente_em);
            return lista.length ? `<div class="kb-sub-fase">${esc(KF.nomeNoSetor(f, nomeFase(f)))}</div>${lista.map((c) => cardHtml(c, agora)).join('')}` : '';
          }).join('');
      } else {
        const lista = porFase.get(col.id);
        if (estado.fluxo && col.id === estado.fluxo.aprovacao) botao = '<button type="button" class="kb-abrir-visao" data-visao="aprovacao" title="Abrir a tela da aprovação de orçamento">⤢</button>';
        corpo = lista.length ? lista.map((c) => cardHtml(c, agora)).join('') : '<p class="kb-vazio">Nenhum card nesta fase.</p>';
      }
      return `<section class="kb-coluna${col.grupo ? ' kb-coluna-grupo' : ''}${col.id === faseAtiva ? ' kb-ativa' : ''}" data-fase="${col.id}" aria-label="${esc(col.nome)}">
        <div class="kb-coluna-topo"><span>${col.nome}</span>${botao}<span class="kb-n">${qtd(col)}</span></div>
        <div class="kb-lista">${corpo}</div>
      </section>`;
    }).join('');

    const ativa = $('kbAbas').querySelector('[aria-selected="true"]');
    if (ativa && getComputedStyle($('kbAbas')).display !== 'none') ativa.scrollIntoView({ block: 'nearest', inline: 'center' });
    renderSync();
  }

  function preencherFiltros() {
    const selM = $('kbFiltroMecanico');
    selM.innerHTML = '<option value="">Todos os mecânicos</option><option value="sem">Sem mecânico</option>' +
      estado.mecanicos.map((m) => `<option value="${m.id}">${esc(primeiro(m.nome))}</option>`).join('');
    selM.value = filtroMecanico;
    if (selM.value !== filtroMecanico) { filtroMecanico = ''; selM.value = ''; }
    const selF = $('kbFiltroFase');
    selF.innerHTML = '<option value="">Todas</option>' + estado.fases.map((f) => `<option value="${f.id}">${nomeNum(f)}</option>`).join('');
    selF.value = filtroFase;
    // Filtro de empresa só aparece quando o kanban lê mais de uma
    $('kbFiltroEmpresaRot').hidden = !(estado.empresas && estado.empresas.length > 1);
    $('kbFiltroEmpresa').value = filtroEmpresa;
  }

  function renderSync() {
    const s = estado.sync;
    $('kbFonte').hidden = estado.fonte !== 'mock';
    const nv = estado.launch ? estado.launch.nao_vinculados : 0;
    $('kbLinkLaunch').innerHTML = `🔬 Launch${nv ? ` <span class="kb-badge">${nv}</span>` : ''}`;
    $('kbLinkLaunch').title = nv ? `${nv} relatório(s) Launch sem card` : 'Relatórios Launch';
    $('kbUltimaSync').textContent = s.ultima_ok_em ? `Lido às ${horaBR(s.ultima_ok_em)}` : '';
    $('kbUltimaSync').title = 'Última leitura do Onmotor';
    const b = $('kbBanner');
    b.classList.remove('kb-banner-info');
    if (s.parada) {
      const desde = s.parada_desde ? horaBR(s.parada_desde) : '—';
      const dia = s.parada_desde && dataBR(s.parada_desde).slice(0, 10) !== dataBR(new Date().toISOString()).slice(0, 10)
        ? ` de ${dataBR(s.parada_desde).slice(0, 10)}` : '';
      // Só uma das empresas parou: diz qual, e que a outra segue normal.
      const parcial = (s.empresas_normais || []).length && (s.empresas_paradas || []).length;
      const quem = parcial ? ` da ${s.empresas_paradas.join(' e ')}` : '';
      const normais = parcial ? ` · ${s.empresas_normais.join(' e ')} ${s.empresas_normais.length > 1 ? 'normais' : 'normal'}` : '';
      b.innerHTML = esc(`Sincronização com Onmotor${quem} parada desde ${desde}${dia}${normais}`) + (s.ultimo_erro ? `<small>${esc(s.ultimo_erro)}</small>` : '');
      b.hidden = false;
    } else if (!estado.fonte_configurada) {
      b.classList.add('kb-banner-info');
      b.textContent = 'Leitura automática do Onmotor desligada: faltam as credenciais da conta de automação no servidor.';
      b.hidden = false;
    } else if (s.nunca_sincronizou) {
      b.classList.add('kb-banner-info');
      b.textContent = 'O Onmotor ainda não foi lido. Clique em "Sincronizar agora" para importar as OS abertas.';
      b.hidden = false;
    } else {
      b.hidden = true;
    }
  }

  async function carregar() {
    try {
      estado = await api('/api/kanban/estado');
      if (!faseEscolhida) {
        const comCard = estado.fases.find((f) => estado.cards.some((c) => c.fase_id === f.id));
        faseAtiva = comCard ? comCard.id : 1;
      }
      if (!estado.fases.some((f) => f.id === faseAtiva)) faseAtiva = 1;
      if (!visao || !(visao === 'geral' || KF.VISOES[visao])) visao = visaoDoPapel();
      preencherFiltros();
      render();
      if (buscando()) buscarAgora();
    } catch (e) {
      $('kbQuadro').innerHTML = `<p class="kb-vazio">Não consegui carregar o kanban: ${esc(e.message)}</p>`;
    }
  }

  // ---------- ações ----------
  async function mover(id, faseId, faseAtual, opcoes = {}) {
    const permitidos = (estado.fluxo && estado.fluxo.destinos[faseAtual]) || [];
    if (!permitidos.includes(faseId)) {
      avisar(papel() === 'registro' ? 'Seu usuário não move cards: só registra (texto, fotos, checklists)' : 'Seu usuário não pode mover este card para essa fase', true);
      return null;
    }
    const op = await garantirOperador();
    if (!op) return null;
    const card = estado.cards.find((x) => x.id === id) || (cardAberto && cardAberto.id === id ? cardAberto.card : null) || { id, fase_id: faseAtual, os_numero: '' };
    // Peças (Orçamento), PDF (Aprovação), decisão (Aquisição), prazo (Aguardando Peças): cancelou = card fica onde está
    const extras = await KF.coletar(ctxFluxo, { ...card, fase_id: faseAtual }, faseId, { operador: op, decisao: opcoes.decisao });
    if (!extras) return null;
    try {
      const r = await api(`/api/kanban/cards/${id}/mover`, { json: { fase_id: faseId, fase_atual: faseAtual, operador: op, ...extras } });
      if (r.arquivado) avisar(`OS ${r.card.os_numero} arquivada: a OS já estava finalizada no Onmotor`);
      else if (r.movido) avisar(`OS ${r.card.os_numero} → ${r.card.fase_nome}`);
      await carregar();
      return r;
    } catch (e) {
      avisar(e.message, true);
      await carregar();
      return null;
    }
  }

  async function arquivar(id) {
    const op = await garantirOperador();
    if (!op) return;
    try {
      const r = await api(`/api/kanban/cards/${id}/arquivar`, { json: { operador: op } });
      avisar(`OS ${r.card.os_numero} arquivada`);
      fecharCard();
      await carregar();
    } catch (e) { avisar(e.message, true); }
  }

  async function desarquivar(id) {
    const op = await garantirOperador();
    if (!op) return;
    try {
      const r = await api(`/api/kanban/cards/${id}/desarquivar`, { json: { operador: op } });
      avisar(`OS ${r.card.os_numero} voltou para ${r.card.fase_nome}`);
      await carregar();
      abrirCard(id);
    } catch (e) { avisar(e.message, true); }
  }

  async function trocarMecanico(id, valor) {
    const op = await garantirOperador();
    if (!op) { abrirCard(id); return; }
    try {
      await api(`/api/kanban/cards/${id}/mecanico`, { method: 'PUT', json: { mecanico_id: valor === '' ? null : Number(valor), operador: op } });
      avisar('Mecânico atualizado');
      await carregar();
      abrirCard(id);
    } catch (e) { avisar(e.message, true); }
  }

  // ---------- arrastar e soltar (PC) ----------
  let arrastado = null;
  $('kbQuadro').addEventListener('dragstart', (ev) => {
    const card = ev.target.closest('.kb-card');
    if (!card) return;
    arrastado = { id: Number(card.dataset.id), fase: Number(card.dataset.fase) };
    card.classList.add('kb-arrastando');
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', card.dataset.id);
  });
  $('kbQuadro').addEventListener('dragend', (ev) => {
    const card = ev.target.closest('.kb-card');
    if (card) card.classList.remove('kb-arrastando');
    document.querySelectorAll('.kb-alvo').forEach((el) => el.classList.remove('kb-alvo'));
  });
  $('kbQuadro').addEventListener('dragover', (ev) => {
    const col = ev.target.closest('.kb-coluna');
    if (!col || !arrastado) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.kb-alvo').forEach((el) => { if (el !== col) el.classList.remove('kb-alvo'); });
    col.classList.add('kb-alvo');
  });
  $('kbQuadro').addEventListener('drop', async (ev) => {
    const col = ev.target.closest('.kb-coluna');
    if (!col || !arrastado) return;
    ev.preventDefault();
    col.classList.remove('kb-alvo');
    const destino = Number(col.dataset.fase); // o grupo do setor de peças recebe como Orçamento
    const { id, fase } = arrastado;
    arrastado = null;
    if (col.classList.contains('kb-coluna-grupo') && estado.fluxo.setor_pecas.includes(fase)) return; // dentro do grupo: use a tela do setor
    if (destino !== fase) await mover(id, destino, fase);
  });

  // ---------- painel do card ----------
  // Estado do painel: modo (mover/arquivar), compositor (texto/mídia/gravação), edição e
  // confirmação de remoção na linha do tempo. A linha do tempo, os envios pendentes e o
  // compositor têm contêineres próprios: recarregar um não apaga o que está sendo digitado no outro.
  const M = window.KanbanMidia;
  let refrescoUrls = null;

  async function abrirCard(id) {
    const mesmo = cardAberto && cardAberto.id === Number(id);
    if (!mesmo) cardAberto = { id: Number(id), card: null, modo: null, compositor: null, editando: null, removendo: null, versoes: {} };
    if ($('kbPainel').hidden) history.pushState({ kb: 'card' }, '');
    if (!mesmo) {
      $('kbPainelTitulo').textContent = 'Carregando…';
      $('kbPainelCorpo').innerHTML = '';
    }
    $('kbPainel').hidden = false;
    $('kbVeu').hidden = false;
    document.body.style.overflow = 'hidden';
    try {
      const dados = await api(`/api/kanban/cards/${id}`);
      if (!cardAberto || cardAberto.id !== Number(id)) return;
      cardAberto.card = dados.card;
      cardAberto.eventos = dados.eventos;
      cardAberto.orcamentos = dados.orcamentos || [];
      cardAberto.separacoes = dados.separacoes || [];
      if (mesmo && $('kbLinhaTempo')) {
        renderCabecalho();
        renderOrcamentos();
        renderLinhaTempo();
        if (!cardAberto.compositor) renderCompositor(); // não redesenha o que está sendo digitado/gravado
      } else renderPainel();
      carregarChecklists();
    } catch (e) {
      $('kbPainelCorpo').innerHTML = `<p class="kb-vazio">${esc(e.message)}</p>`;
    }
    // As URLs das mídias valem 15 min: com o painel aberto, renova a cada 10 min.
    clearInterval(refrescoUrls);
    refrescoUrls = setInterval(() => { if (cardAberto && !cardAberto.editando && !cardAberto.pecaOrc && !cardAberto.novaPecaOrc) abrirCard(cardAberto.id); }, 10 * 60_000);
  }

  function renderPainel() {
    $('kbPainelCorpo').innerHTML = `
      <div id="kbCabecalho"></div>
      <div id="kbOrcamentos"></div>
      <div id="kbChecklists"></div>
      <div id="kbLaunch"></div>
      <div id="kbCompositor"></div>
      <h3 class="kb-sec">Linha do tempo</h3>
      <ul id="kbPendentes" class="kb-pendentes"></ul>
      <ul id="kbLinhaTempo" class="kb-tempo-linha"></ul>
      <div id="kbDadosOnmotor"></div>`;
    renderCabecalho();
    renderOrcamentos();
    renderCompositor();
    renderLinhaTempo();
    M.listarItens().then(renderPendentes);
  }

  // Peças pedidas para orçamento: editar / excluir uma por vez na solicitação em aberto (sem decisão);
  // o servidor registra cada mudança na linha do tempo.
  const podeAlterarOrc = (o) => !o.decisao && papel() !== 'registro' && cardAberto && cardAberto.card && !cardAberto.card.arquivado_em;
  // mais uma opção (Orçamento N) no orçamento já enviado e sem decisão: só compras / movimentação total
  const podeOpcaoOrc = (o) => podeAlterarOrc(o) && o.pdf_url && ['total', 'orcamento'].includes(papel()) && Math.max((o.opcoes || []).length, 1) < KF.MAX_OPCOES;
  const escolherPdf = () => new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = 'application/pdf,.pdf';
    i.onchange = () => resolve(i.files[0] || null);
    i.click();
  });
  async function adicionarOpcaoOrc(b) {
    const ca = cardAberto;
    const o = (ca.orcamentos || []).find((x) => x.id === Number(b.dataset.orc));
    if (!o) return;
    const n = Math.max((o.opcoes || []).length, 1) + 1;
    const arq = await escolherPdf();
    if (!arq) return;
    if (!/\.pdf$/i.test(arq.name) && arq.type !== 'application/pdf') { avisar('Escolha um arquivo PDF', true); return; }
    const op = await garantirOperador();
    if (!op) return;
    b.disabled = true;
    try {
      const midiaId = await KF.enviarPdf(ca.id, 'orcamento', arq, op, n);
      await api(`/api/kanban/cards/${ca.id}/orcamentos/${o.id}/opcoes`, { json: { pdf_midia_id: midiaId, operador: op } });
      avisar(`Orçamento ${n} anexado: opção de escolha pelo cliente`);
      await abrirCard(ca.id);
      carregar();
    } catch (e) { avisar(e.message, true); b.disabled = false; }
  }
  function pecaOrcHtml(o, p, j) {
    const ed = cardAberto.pecaOrc && cardAberto.pecaOrc.orc === o.id && cardAberto.pecaOrc.indice === j ? cardAberto.pecaOrc : null;
    const dados = `data-id="${j}" data-orc="${o.id}"`;
    if (ed && ed.modo === 'editar') {
      return `<li class="kb-orc-peca kb-orc-peca-ed"><input type="text" class="kb-orc-peca-in" maxlength="300" value="${esc(ed.texto)}" aria-label="Descrição da peça">
        <button type="button" class="kb-botao" data-acao="orc-peca-salvar" ${dados}>Salvar</button>
        <button type="button" class="kb-botao kb-botao-sec" data-acao="orc-peca-cancelar" ${dados}>Cancelar</button></li>`;
    }
    if (ed && ed.modo === 'excluir') {
      return `<li class="kb-orc-peca kb-orc-peca-ex"><span>Excluir <strong>${esc(p.descricao)}</strong> do orçamento?</span>
        <button type="button" class="kb-botao kb-botao-perigo" data-acao="orc-peca-confirmar-excluir" ${dados}>Excluir</button>
        <button type="button" class="kb-botao kb-botao-sec" data-acao="orc-peca-cancelar" ${dados}>Cancelar</button></li>`;
    }
    return `<li class="kb-orc-peca"><span>${esc(p.descricao)}</span>
      <button type="button" class="kb-link-pequeno" data-acao="orc-peca-editar" ${dados}>editar</button>
      <button type="button" class="kb-link-pequeno" data-acao="orc-peca-excluir" ${dados}>excluir</button></li>`;
  }
  async function incluirPecaOrc(b) {
    const ca = cardAberto;
    const inp = b.closest('.kb-orc-incluir').querySelector('input');
    const texto = String(inp.value || '').trim();
    if (!texto) { avisar('Escreva a descrição da peça', true); inp.focus(); return; }
    const op = await garantirOperador();
    if (!op) return;
    b.disabled = true;
    try {
      await api(`/api/kanban/cards/${ca.id}/orcamentos/${b.dataset.orc}/pecas`, { json: { descricao: texto, operador: op } });
      ca.novaPecaOrc = '';
      avisar('Peça incluída no orçamento');
      await abrirCard(ca.id);
      const novo = $('kbOrcamentos') && $('kbOrcamentos').querySelector('.kb-orc-incluir-in');
      if (novo) novo.focus(); // segue incluindo a próxima
      carregar();
    } catch (e) { avisar(e.message, true); b.disabled = false; }
  }
  async function gravarPecaOrc(b, remover) {
    const ca = cardAberto;
    const o = (ca.orcamentos || []).find((x) => x.id === Number(b.dataset.orc));
    const j = Number(b.dataset.id);
    if (!o || !o.pecas[j]) return;
    const texto = remover ? null : String((b.closest('li').querySelector('input') || {}).value || '').trim();
    if (!remover && !texto) { avisar('Escreva a descrição da peça', true); return; }
    const op = await garantirOperador();
    if (!op) return;
    b.disabled = true;
    try {
      const base = `/api/kanban/cards/${ca.id}/orcamentos/${o.id}/pecas/${j}`;
      const r = remover
        ? await api(`${base}/remover`, { json: { atual: o.pecas[j].descricao, operador: op } })
        : await api(base, { method: 'PUT', json: { descricao: texto, atual: o.pecas[j].descricao, operador: op } });
      ca.pecaOrc = null;
      avisar(remover ? 'Peça excluída do orçamento' : (r.alterada ? 'Peça alterada' : 'Nada mudou'));
      abrirCard(ca.id);
      carregar();
    } catch (e) { avisar(e.message, true); b.disabled = false; }
  }

  // Solicitações de orçamento do card: peças pedidas, PDF, decisão da aprovação.
  function renderOrcamentos() {
    const el = $('kbOrcamentos');
    if (!el || !cardAberto) return;
    const lista = cardAberto.orcamentos || [];
    const pecasHtml = cardAberto.card ? KF.pecasPainelHtml(ctxFluxo, cardAberto.card, cardAberto.separacoes || []) : '';
    if (!lista.length) { el.innerHTML = pecasHtml; return; }
    const DEC = { integral: 'Aprovado integralmente', parcial: 'Aprovado parcialmente', devolvido: 'Devolvido ao Orçamento' };
    el.innerHTML = `<h3 class="kb-sec">Orçamento${lista.length > 1 ? `s (${lista.length})` : ''}</h3>` + lista.map((o, i) => `
      <div class="kb-orc${i ? ' kb-orc-antigo' : ''}">
        <div class="kb-orc-topo">${o.solicitado_por ? `Pedido por ${esc(o.solicitado_por)} em ${dataBR(o.solicitado_em)}` : `Desde ${dataBR(o.solicitado_em)}`}
          ${o.decisao ? `<span class="kb-orc-dec kb-orc-${o.decisao}">${DEC[o.decisao]}</span>` : (o.pdf_url ? '<span class="kb-orc-dec">Aguardando aprovação</span>' : '<span class="kb-orc-dec">Em orçamento</span>')}</div>
        ${o.pecas.length ? `<ul class="kb-g-pecas${i === 0 && podeAlterarOrc(o) ? ' kb-orc-pecas' : ''}">${o.pecas.map((p, j) => (i === 0 && podeAlterarOrc(o) ? pecaOrcHtml(o, p, j) : `<li>${esc(p.descricao)}</li>`)).join('')}</ul>` : ''}
        ${i === 0 && podeAlterarOrc(o) ? `<div class="kb-orc-incluir"><input type="text" class="kb-orc-incluir-in" maxlength="300" placeholder="Nova peça para o orçamento" aria-label="Nova peça para o orçamento" value="${esc(cardAberto.novaPecaOrc || '')}">
          <button type="button" class="kb-botao kb-botao-sec" data-acao="orc-peca-incluir" data-orc="${o.id}">+ Incluir peça</button></div>` : ''}
        ${KF.opcoesHtml(o)}
        <div class="kb-orc-links">${o.pdf_url && !(o.opcoes || []).length ? `<a href="${esc(o.pdf_url)}" target="_blank" rel="noopener">📄 Orçamento (PDF)</a>` : ''}
          ${i === 0 && podeOpcaoOrc(o) ? `<button type="button" class="kb-botao kb-botao-sec kb-orc-opcao" data-acao="orc-opcao-add" data-orc="${o.id}" title="Outra opção para o cliente (ex.: peça nova ou recondicionada)">+ Adicionar Orçamento ${Math.max((o.opcoes || []).length, 1) + 1}</button>` : ''}
          ${o.aprovado_url ? `<a class="kb-aprovado" href="${esc(o.aprovado_url)}" target="_blank" rel="noopener">✅ Abrir orçamento aprovado pelo cliente</a>` : ''}</div>
        ${o.decisao_obs ? `<p class="kb-orc-obs">${esc(o.decisao_obs)}${o.decidido_por ? ` — ${esc(o.decidido_por)}` : ''}</p>` : ''}
      </div>`).join('') + pecasHtml;
  }

  // ---------- checklists do card (Etapa 4: vistoria de entrada) ----------
  // ---------- relatórios Launch do card (Etapa 6) ----------
  async function carregarLaunch() {
    if (!cardAberto) return;
    const id = cardAberto.id;
    try {
      const lista = await api(`/api/kanban/cards/${id}/launch`);
      if (!cardAberto || cardAberto.id !== id) return;
      cardAberto.launch = lista;
      renderLaunch();
    } catch (_) { /* o painel funciona sem a lista */ }
  }

  function renderLaunch() {
    const el = $('kbLaunch');
    if (!el || !cardAberto || !cardAberto.launch) return;
    const c = cardAberto.card;
    const lista = cardAberto.launch;
    el.innerHTML = `<div class="kb-launch">
        <div class="kb-chk-linha"><span>🔬 <strong>Relatórios Launch</strong> <small>${lista.length ? `${lista.length} relatório(s)` : 'nenhum ainda'}${c.chassi ? ` · chassi ${esc(c.chassi)}` : ' · card ainda sem chassi'}</small></span>
          ${c.arquivado_em ? '' : '<button type="button" class="kb-botao kb-botao-sec" data-acao="launch-anexar">Anexar PDF</button>'}</div>
        ${lista.length ? `<ul class="kb-launch-lista">${lista.map((r) => `<li>
            <a href="${esc(r.url)}" target="_blank" rel="noopener">📄 ${r.principal ? '<strong>Principal</strong>' : 'Adicional'} · ${dataBR(r.relatorio_em)}</a>
            <small>${esc(r.marca || '')} ${r.origem === 'manual' ? `· enviado por ${esc(r.vinculado_por || '')}` : (r.vinculado_por && r.vinculado_por !== 'automático' ? `· vinculado por ${esc(r.vinculado_por)}` : '· do e-mail')}</small>
            ${c.arquivado_em ? '' : `<button type="button" class="kb-link-pequeno kb-so-gestor" data-acao="launch-desvincular" data-id="${r.id}">desvincular</button>`}
          </li>`).join('')}</ul>` : ''}
      </div>
      <details class="kb-links kb-so-gestor" data-links="${c.id}"><summary>🔗 Links enviados ao cliente</summary><div class="kb-links-corpo">Carregando…</div></details>`;
  }

  // Links públicos do card (PDF para o cliente, vídeos do QR): o gestor confere e cancela.
  async function carregarLinks(det) {
    const corpo = det.querySelector('.kb-links-corpo');
    try {
      const lista = await api(`/api/kanban/cards/${det.dataset.links}/links`);
      const nome = (l) => (l.finalidade === 'pdf_cliente'
        ? `PDF ${esc(String(l.pdf_tipo || '').replace(/_/g, ' '))}${l.via && l.via !== 'unica' ? ` (via ${esc(l.via)})` : ''}${l.versao ? ` v${l.versao}` : ''}`
        : `${l.midia_tipo === 'audio' ? 'Áudio' : 'Vídeo'} do QR no PDF`);
      corpo.innerHTML = lista.length ? `<ul class="kb-links-lista">${lista.map((l) => `<li>
          <span>${nome(l)} · criado ${dataBR(l.criado_em)} por ${esc(l.criado_por)} · ${l.acessos} acesso(s)</span>
          <small>${l.revogado_em ? `cancelado por ${esc(l.revogado_por)} em ${dataBR(l.revogado_em)}` : (l.ativo ? `vale até ${dataBR(l.expira_em)}` : 'expirado')}</small>
          ${l.ativo ? `<button type="button" class="kb-link-pequeno" data-acao="link-revogar" data-id="${l.id}">cancelar link</button>` : ''}
        </li>`).join('')}</ul>` : '<p class="kb-dica">Nenhum link criado para este card.</p>';
    } catch (e) {
      corpo.textContent = e.message;
    }
  }
  document.addEventListener('toggle', (ev) => {
    if (ev.target.matches && ev.target.matches('details[data-links]') && ev.target.open) carregarLinks(ev.target);
  }, true);

  async function enviarLaunch(arquivo) {
    if (!arquivo || !cardAberto) return;
    if (!/\.pdf$/i.test(arquivo.name) && arquivo.type !== 'application/pdf') { avisar('Escolha um arquivo PDF', true); return; }
    const op = await garantirOperador();
    if (!op) return;
    const id = cardAberto.id;
    avisar('Enviando relatório…');
    try {
      const r = await fetch(`/api/kanban/cards/${id}/launch?operador=${encodeURIComponent(op)}&nome=${encodeURIComponent(arquivo.name)}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/pdf' }, body: arquivo,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || `erro ${r.status}`);
      avisar('Relatório Launch anexado');
      abrirCard(id);
      carregar();
    } catch (e) { avisar(e.message, true); }
  }

  async function carregarChecklists() {
    if (!cardAberto) return;
    const id = cardAberto.id;
    try {
      const lista = await api(`/api/kanban/cards/${id}/checklists`);
      if (!cardAberto || cardAberto.id !== id) return;
      cardAberto.checklists = lista;
      renderChecklists();
    } catch (_) { /* o painel funciona sem a lista */ }
    carregarLaunch();
  }

  function renderChecklists() {
    const el = $('kbChecklists');
    if (!el || !cardAberto || !cardAberto.checklists) return;
    const c = cardAberto.card;
    const lista = cardAberto.checklists;
    const linhaExec = (x, rotulo) => {
      const ultima = x.pdfs.length ? x.pdfs[0].versao : null;
      const atuais = x.pdfs.filter((p) => p.versao === ultima && p.url);
      const nomeVia = { unica: '📄 PDF', cliente: '📄 Cliente', orcamento: '📄 Orçamento' };
      const linksPdf = atuais.map((p) => `<a class="kb-link-pequeno" href="${esc(p.url)}" target="_blank" rel="noopener">${nomeVia[p.via] || '📄 PDF'}${ultima > 1 ? ` v${p.versao}` : ''}</a>`).join(' ');
      const situacao = x.status === 'em_andamento'
        ? `em andamento (${esc(primeiro(x.feito_por))})`
        : `${x.codigo === 'entrada' ? 'feita' : 'feito'} por ${esc(primeiro(x.feito_por))} em ${dataBR(x.finalizado_em)}`;
      const podeAbrir = !c.arquivado_em || x.status === 'finalizado';
      return `<div class="kb-chk-linha">
          <span>${rotulo} <small>${situacao}${linksPdf ? ` · ${linksPdf}` : (x.status === 'finalizado' ? ' · PDF sendo gerado…' : '')}</small></span>
          ${podeAbrir ? `<button type="button" class="kb-botao ${x.status === 'finalizado' ? 'kb-botao-sec' : ''}" data-acao="abrir-checklist" data-codigo="${x.codigo}" data-exec="${x.id}">${x.status === 'finalizado' ? 'Ver' : 'Continuar'}</button>` : ''}
        </div>`;
    };
    const vistoria = lista.find((x) => x.codigo === 'entrada');
    const revisoes = lista.filter((x) => x.codigo !== 'entrada');
    const nomeRev = { revisao_basica: '🔧 <strong>Revisão básica</strong>', revisao_completa: '🛠️ <strong>Revisão completa</strong>' };
    const emAndamento = (cod) => revisoes.some((x) => x.codigo === cod && x.status === 'em_andamento');
    el.innerHTML = `<div class="kb-checklists">
        ${vistoria ? linhaExec(vistoria, '📋 <strong>Vistoria de entrada</strong>') : `<div class="kb-chk-linha"><span>📋 <strong>Vistoria de entrada</strong> <small>não feita</small></span>
          ${c.arquivado_em ? '' : '<button type="button" class="kb-botao" data-acao="abrir-checklist" data-codigo="entrada">Fazer vistoria</button>'}</div>`}
        ${revisoes.map((x) => linhaExec(x, nomeRev[x.codigo] || esc(x.nome))).join('')}
        ${c.arquivado_em ? '' : `<div class="kb-acoes-card kb-chk-novas">
          ${emAndamento('revisao_basica') ? '' : '<button type="button" class="kb-botao kb-botao-sec" data-acao="abrir-checklist" data-codigo="revisao_basica">+ Revisão básica</button>'}
          ${emAndamento('revisao_completa') ? '' : '<button type="button" class="kb-botao kb-botao-sec" data-acao="abrir-checklist" data-codigo="revisao_completa">+ Revisão completa</button>'}
        </div>`}
      </div>`;
  }

  function renderCabecalho() {
    const { card: c, modo } = cardAberto;
    const fase = estado.fases.find((f) => f.id === c.fase_id);
    const d = c.veiculo_detalhes || {};
    const linha = (rotulo, valor) => (valor ? `<dt>${rotulo}</dt><dd>${esc(valor)}</dd>` : '');
    $('kbPainelTitulo').textContent = `${c.empresa === 'awdyna' ? 'AWDYNA · ' : ''}OS ${c.os_numero}${c.placa ? ' · ' + c.placa : ''}`;

    let acoes;
    if (c.arquivado_em) {
      acoes = `<p class="kb-arquivado-info">Arquivado em ${dataBR(c.arquivado_em)} por ${esc(c.arquivado_por || '—')}. Ao desarquivar, volta para "${esc(fase ? fase.nome : '')}".</p>
        <div class="kb-acoes-card kb-so-gestor"><button type="button" class="kb-botao" data-acao="desarquivar">Desarquivar</button></div>`;
    } else if (modo === 'mover') {
      // só as fases para onde este login pode mandar o card
      const pode = (estado.fluxo && estado.fluxo.destinos[c.fase_id]) || [];
      acoes = `<h3 class="kb-sec">Mover para…</h3>
        <div class="kb-lista-fases">${estado.fases.filter((f) => f.id === c.fase_id || pode.includes(f.id)).map((f) =>
          `<button type="button" data-acao="mover-para" data-fase="${f.id}" ${f.id === c.fase_id ? 'disabled aria-current="true"' : ''}>${nomeNum(f)}${f.id === c.fase_id ? ' (atual)' : ''}</button>`).join('')}</div>
        <div class="kb-acoes-card"><button type="button" class="kb-botao kb-botao-sec" data-acao="voltar">Cancelar</button></div>`;
    } else if (modo === 'arquivar') {
      acoes = `<div class="kb-confirmar"><p>Arquivar a OS ${esc(c.os_numero)}? O card some do kanban, mas pode ser desarquivado depois pela busca de arquivados.</p>
        <div class="kb-acoes-card"><button type="button" class="kb-botao kb-botao-perigo" data-acao="confirmar-arquivar">Sim, arquivar</button>
        <button type="button" class="kb-botao kb-botao-sec" data-acao="voltar">Cancelar</button></div></div>`;
    } else {
      const podeMover = ((estado.fluxo && estado.fluxo.destinos[c.fase_id]) || []).length > 0;
      acoes = `<div class="kb-acoes-card">
          ${podeMover ? '<button type="button" class="kb-botao" data-acao="mover">Mover para…</button>'
            : `<span class="kb-dica-mover">${papel() === 'registro' ? 'Seu usuário registra no card, mas não move entre fases.' : 'Seu usuário não move cards desta fase.'}</span>`}
          <button type="button" class="kb-botao kb-botao-sec kb-so-gestor" data-acao="arquivar">Arquivar</button>
          <button type="button" class="kb-botao kb-botao-urgente${c.urgente_em ? ' kb-ativo' : ''}" data-acao="urgente" aria-pressed="${c.urgente_em ? 'true' : 'false'}"
            title="${c.urgente_em ? 'Desativar: o card volta à ordem normal' : 'O card vai para o topo da coluna, com fundo vermelho'}">🚨 ${c.urgente_em ? 'URGENTE — desativar' : 'SERVIÇO URGENTE'}</button>
        </div>
        ${c.urgente_em ? `<p class="kb-urgente-info">🚨 Serviço urgente desde ${dataBR(c.urgente_em)}${c.urgente_por ? ` · marcado por ${esc(c.urgente_por)}` : ''}</p>` : ''}
        <label class="kb-campo-mecanico">🔧 Mecânico
          <select data-acao="mecanico">
            <option value="">${c.mecanico_do_card ? 'Usar o do painel de pátio' : (c.mecanico_nome ? `Do pátio: ${esc(primeiro(c.mecanico_nome))}` : 'Nenhum')}</option>
            ${estado.mecanicos.map((m) => `<option value="${m.id}" ${c.mecanico_do_card && c.mecanico_id === m.id ? 'selected' : ''}>${esc(primeiro(m.nome))}</option>`).join('')}
          </select>
          ${c.mecanico_do_card ? '' : '<small>definido pelo painel de pátio</small>'}
        </label>`;
    }

    $('kbCabecalho').innerHTML = `
      <span class="kb-fase-atual">${fase ? nomeNum(fase) : ''}</span> <span class="kb-km-topo" title="Quilometragem registrada no check-in de entrada">🛣️ ${KF.kmTexto(c.km) || 'km: aguardando o check-in de entrada'}</span>
      ${c.fase_id === 10 && c.pecas_prazo_em ? `<p class="kb-selo ${Date.parse(c.pecas_prazo_em) < Date.now() ? 'kb-selo-vencido' : 'kb-selo-prazo'}">⏳ Peças até ${dataBR(c.pecas_prazo_em)} (${c.pecas_prazo_dias} d)${Date.parse(c.pecas_prazo_em) < Date.now() ? ' — prazo vencido' : ''}</p>` : ''}
      ${c.os_finalizada_em ? `<p class="kb-selo kb-selo-fin">OS finalizada no Onmotor em ${dataBR(c.os_finalizada_em)}</p>` : ''}
      ${acoes}`;

    $('kbDadosOnmotor').innerHTML = `
      <h3 class="kb-sec">Veículo (Onmotor)</h3>
      <dl class="kb-dados">
        ${linha('Placa', c.placa)}${linha('Marca', c.marca)}${linha('Modelo', c.modelo)}${linha('Ano', c.ano_completo)}
        ${linha('Chassi', c.chassi || 'ainda não lido')}${linha('KM na OS', KF.kmTexto(c.km_onmotor) || (c.km_onmotor ? 'não informada na OS' : ''))}
        ${linha('Motor', d.motor)}${linha('Combustível', d.combustivel)}${linha('Câmbio', d.cambio)}${linha('Cor', d.cor)}
      </dl>
      <h3 class="kb-sec">Cliente (Onmotor)</h3>
      <dl class="kb-dados">
        ${linha('Nome', c.cliente_nome)}${linha('Telefone', c.cliente_telefone)}
        ${linha('Entrada', c.os_entrada_em ? dataBR(c.os_entrada_em) : '')}
      </dl>`;
  }

  // ---------- compositor: registrar texto, foto, vídeo, áudio ----------
  function renderCompositor() {
    const el = $('kbCompositor');
    if (!el || !cardAberto) return;
    const { card: c, compositor: comp } = cardAberto;
    if (c.arquivado_em || cardAberto.modo) { el.innerHTML = ''; return; }
    const semStorage = !estado.storage_configurado;

    if (!comp) {
      el.innerHTML = `<div class="kb-registrar" role="group" aria-label="Registrar">
          <button type="button" class="kb-reg" data-acao="reg-texto">✍️<span>Texto</span></button>
          <button type="button" class="kb-reg" data-acao="reg-foto" ${semStorage ? 'disabled' : ''}>📷<span>Foto</span></button>
          <button type="button" class="kb-reg" data-acao="reg-video" ${semStorage ? 'disabled' : ''}>🎥<span>Vídeo</span></button>
          <button type="button" class="kb-reg" data-acao="reg-audio" ${semStorage ? 'disabled' : ''}>🎙️<span>Áudio</span></button>
          <button type="button" class="kb-reg" data-acao="reg-galeria" ${semStorage ? 'disabled' : ''}>🖼️<span>Galeria</span></button>
          <button type="button" class="kb-reg" data-acao="reg-arquivo" ${semStorage ? 'disabled' : ''} title="PDF, XML, planilha ou qualquer outro arquivo">📎<span>Arquivo</span></button>
        </div>
        ${semStorage ? '<p class="kb-dica">Foto, vídeo, áudio e arquivos estão desligados: o armazenamento de mídia não foi configurado no servidor.</p>' : ''}`;
      return;
    }
    if (comp.tipo === 'texto') {
      el.innerHTML = `<div class="kb-comp">
          <textarea id="kbTexto" rows="4" maxlength="${estado.limites.texto_max}" placeholder="O que aconteceu com o veículo?">${esc(comp.texto || '')}</textarea>
          <div class="kb-acoes-card">
            <button type="button" class="kb-botao" data-acao="salvar-texto">Salvar</button>
            <button type="button" class="kb-botao kb-botao-sec" data-acao="cancelar-comp">Cancelar</button>
          </div></div>`;
      setTimeout(() => { const t = $('kbTexto'); if (t) t.focus(); }, 0);
      return;
    }
    if (comp.tipo === 'gravando') {
      el.innerHTML = `<div class="kb-comp kb-gravando">
          <p><span class="kb-rec">●</span> Gravando… <strong id="kbRecTempo">0:00</strong></p>
          <div class="kb-acoes-card">
            <button type="button" class="kb-botao" data-acao="parar-gravacao">■ Parar</button>
            <button type="button" class="kb-botao kb-botao-sec" data-acao="cancelar-comp">Descartar</button>
          </div></div>`;
      return;
    }
    if (comp.tipo === 'midia') {
      if (comp.preparando) { el.innerHTML = '<div class="kb-comp"><p class="kb-dica">Preparando o arquivo…</p></div>'; return; }
      const prontos = comp.preparados;
      const primeiroItem = prontos[0];
      let previa = '';
      if (primeiroItem) {
        if (primeiroItem.tipo === 'foto') previa = `<img class="kb-previa" src="${comp.urls[0]}" alt="Prévia da foto">`;
        else if (primeiroItem.tipo === 'video') previa = `<video class="kb-previa" src="${comp.urls[0]}" controls playsinline preload="metadata"></video>`;
        else if (primeiroItem.tipo === 'arquivo') previa = `<p class="kb-anexo-previa">📎 <strong>${esc(primeiroItem.nome)}</strong></p>`;
        else previa = `<audio src="${comp.urls[0]}" controls preload="metadata"></audio>`;
      }
      const resumo = prontos.map((p) => `${p.tipo === 'arquivo' ? esc(p.nome) : p.tipo === 'foto' ? 'Foto' : p.tipo === 'video' ? `Vídeo de ${Math.round(p.duracao)} s` : `Áudio${p.duracao ? ` de ${Math.round(p.duracao)} s` : ''}`} · ${M.tamanhoTexto(p.blob.size)}`);
      el.innerHTML = `<div class="kb-comp">
          ${previa}
          ${prontos.length > 1 ? `<p class="kb-dica">${prontos.length} arquivos: ${resumo.join(' · ')}</p>` : (prontos.length ? `<p class="kb-dica">${resumo[0]}</p>` : '')}
          ${comp.avisos.map((a) => `<p class="kb-aviso-inline">${esc(a)}</p>`).join('')}
          ${comp.erros.map((a) => `<p class="kb-erro-inline">${esc(a)}</p>`).join('')}
          ${prontos.length ? `<label class="kb-campo">Legenda (opcional)
            <input id="kbLegenda" type="text" maxlength="500" value="${esc(comp.legenda || '')}" placeholder="Ex.: pastilha dianteira gasta"></label>` : ''}
          <div class="kb-acoes-card">
            ${prontos.length ? `<button type="button" class="kb-botao" data-acao="enviar-midia">Enviar${prontos.length > 1 ? ` ${prontos.length}` : ''}</button>` : ''}
            <button type="button" class="kb-botao kb-botao-sec" data-acao="cancelar-comp">${prontos.length ? 'Cancelar' : 'Fechar'}</button>
          </div></div>`;
    }
  }

  function fecharCompositor() {
    const comp = cardAberto && cardAberto.compositor;
    if (comp && comp.urls) comp.urls.forEach((u) => URL.revokeObjectURL(u));
    if (comp && comp.gravacao) comp.gravacao.cancelar();
    if (comp && comp.relogio) clearInterval(comp.relogio);
    if (cardAberto) cardAberto.compositor = null;
    renderCompositor();
  }

  async function arquivosEscolhidos(lista, tipoForcado) {
    if (!lista.length || !cardAberto) return;
    const comp = { tipo: 'midia', preparando: true, preparados: [], urls: [], avisos: [], erros: [], legenda: '' };
    cardAberto.compositor = comp;
    renderCompositor();
    for (const arq of lista) {
      const tipo = tipoForcado || (arq.type.startsWith('video/') ? 'video' : arq.type.startsWith('audio/') ? 'audio' : 'foto');
      try {
        const p = tipo === 'arquivo' ? M.prepararArquivo(arq, (estado.limites && estado.limites.arquivo_max_mb) || 50) : tipo === 'video' ? await M.prepararVideo(arq) : tipo === 'audio' ? await M.prepararAudio(arq) : await M.prepararFoto(arq);
        comp.preparados.push(p);
        comp.urls.push(URL.createObjectURL(p.blob));
        if (p.aviso) comp.avisos.push(p.aviso);
      } catch (e) {
        comp.erros.push(`${arq.name || 'Arquivo'}: ${e.message}`);
      }
    }
    comp.preparando = false;
    if (cardAberto && cardAberto.compositor === comp) renderCompositor();
  }

  async function enviarMidias() {
    const comp = cardAberto.compositor;
    const op = await garantirOperador();
    if (!op) return;
    const legenda = ($('kbLegenda') && $('kbLegenda').value.trim()) || '';
    for (const p of comp.preparados) await M.enfileirar({ cardId: cardAberto.id, preparado: p, legenda, operador: op });
    avisar(comp.preparados.length > 1 ? `${comp.preparados.length} arquivos na fila de envio` : 'Enviando…');
    fecharCompositor();
  }

  async function comecarGravacao() {
    if (!M.podeGravarAudio()) { $('kbInAudio').click(); return; }
    try {
      const gravacao = await M.iniciarGravacao();
      const comp = { tipo: 'gravando', gravacao };
      cardAberto.compositor = comp;
      renderCompositor();
      comp.relogio = setInterval(() => {
        const s = Math.floor((Date.now() - gravacao.inicio) / 1000);
        const el = $('kbRecTempo');
        if (el) el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      }, 500);
    } catch (e) {
      avisar('Sem acesso ao microfone: escolha um arquivo de áudio', true);
      $('kbInAudio').click();
    }
  }

  async function pararGravacao() {
    const comp = cardAberto.compositor;
    clearInterval(comp.relogio);
    const { blob, duracao } = await comp.gravacao.parar();
    comp.gravacao = null;
    const p = await M.prepararAudio(blob, duracao);
    cardAberto.compositor = { tipo: 'midia', preparando: false, preparados: [p], urls: [URL.createObjectURL(blob)], avisos: [], erros: [], legenda: '' };
    renderCompositor();
  }

  // ---------- linha do tempo ----------
  const ICONE = {
    criado: '🆕', fase: '➡️', launch: '🔬', checklist_iniciado: '📋', checklist_finalizado: '✅', checklist_editado: '✏️', pdf: '📄', arquivado: '🗄️', desarquivado: '📤', os_finalizada_onmotor: '🏁', os_alterada_onmotor: '🔄',
    texto: '✍️', foto: '📷', video: '🎥', audio: '🎙️', arquivo: '📎',
  };

  // Download direto (rota do app → URL assinada como anexo): sem abrir a foto e "salvar como".
  const baixarHtml = (m) => `<a class="kb-baixar" href="/api/kanban/midias/${Number(m.id)}/baixar" download>⬇ Baixar</a>`;

  function midiaHtml(e) {
    const m = e.midia;
    if (!m) return '';
    if (!m.url) return '<p class="kb-dica">Mídia indisponível (armazenamento não configurado).</p>';
    return midiaVisualHtml(e, m) + baixarHtml(m);
  }

  function midiaVisualHtml(e, m) {
    if (m.tipo === 'foto') {
      return `<button type="button" class="kb-miniatura" data-acao="ver-foto" data-url="${esc(m.url)}" aria-label="Ampliar foto">
        <img src="${esc(m.miniatura_url || m.url)}" alt="${esc(e.texto || 'Foto')}" loading="lazy"></button>`;
    }
    if (m.tipo === 'video') {
      return `<video class="kb-player" src="${esc(m.url)}" ${m.miniatura_url ? `poster="${esc(m.miniatura_url)}"` : ''} controls playsinline preload="none"></video>
        <a class="kb-link-pequeno" href="${esc(m.url)}" target="_blank" rel="noopener">Abrir vídeo em outra aba</a>`;
    }
    if (m.tipo === 'audio') return `<audio class="kb-player-audio" src="${esc(m.url)}" controls preload="none"></audio>`;
    if (m.tipo === 'pdf') return `<a class="kb-botao kb-botao-sec kb-botao-pdf" href="${esc(m.url)}" target="_blank" rel="noopener">📄 Abrir PDF</a>`;
    if (m.tipo === 'arquivo') return `<span class="kb-anexo">📎 <strong>${esc(m.nome || 'arquivo')}</strong>${m.tamanho ? ` <small>${M.tamanhoTexto(m.tamanho)}</small>` : ''}</span>`;
    return `<a href="${esc(m.url)}" target="_blank" rel="noopener">Abrir arquivo</a>`;
  }

  function eventoHtml(e) {
    const ca = cardAberto;
    const ativo = !ca.card.arquivado_em;
    let corpo;
    if (ca.editando === e.id) {
      corpo = `<textarea class="kb-editar" rows="4" maxlength="${estado.limites.texto_max}">${esc(e.texto || '')}</textarea>
        <div class="kb-acoes-card">
          <button type="button" class="kb-botao" data-acao="salvar-edicao" data-id="${e.id}">Salvar</button>
          <button type="button" class="kb-botao kb-botao-sec" data-acao="cancelar-edicao">Cancelar</button></div>`;
    } else {
      corpo = `${midiaHtml(e)}${e.texto ? `<div class="kb-tempo-texto">${esc(e.texto)}</div>` : ''}`;
    }
    const versoes = ca.versoes[e.id];
    const historico = versoes ? `<div class="kb-versoes"><strong>Versões anteriores</strong>${versoes.length ? versoes.map((v) =>
      `<div><span class="kb-tempo-meta">até ${dataBR(v.editado_em)} (editado por ${esc(v.editado_por)})</span><div>${esc(v.texto)}</div></div>`).join('') : '<div>Nenhuma.</div>'}</div>` : '';
    const confirmar = ca.removendo === e.id
      ? `<div class="kb-confirmar"><p>Remover este registro? Ele some da linha do tempo, mas fica guardado para auditoria.</p>
          <div class="kb-acoes-card"><button type="button" class="kb-botao kb-botao-perigo" data-acao="confirmar-remover" data-id="${e.id}">Sim, remover</button>
          <button type="button" class="kb-botao kb-botao-sec" data-acao="cancelar-remover">Cancelar</button></div></div>` : '';
    const menu = ativo && ca.editando !== e.id && ca.removendo !== e.id && (e.editavel || e.removivel)
      ? `<span class="kb-tempo-menu">${e.editavel ? `<button type="button" data-acao="editar" data-id="${e.id}">Editar</button>` : ''}${e.removivel ? `<button type="button" data-acao="remover" data-id="${e.id}">Remover</button>` : ''}</span>` : '';
    return `<li class="kb-ev kb-ev-${e.tipo}" data-id="${e.id}">
      <div class="kb-tempo-meta">${ICONE[e.tipo] || '•'} ${dataBR(e.criado_em)} · ${esc(e.operador_nome)}
        ${e.editado_em ? `· <button type="button" class="kb-link-pequeno" data-acao="versoes" data-id="${e.id}">editado</button>` : ''}${menu}</div>
      ${corpo}${historico}${confirmar}</li>`;
  }

  function renderLinhaTempo() {
    const el = $('kbLinhaTempo');
    if (!el || !cardAberto) return;
    el.innerHTML = cardAberto.eventos.map(eventoHtml).join('');
  }

  function renderPendentes(itens, progresso = new Map()) {
    const el = $('kbPendentes');
    if (!el || !cardAberto) return;
    const meus = itens.filter((i) => i.card_id === cardAberto.id);
    const nome = { foto: 'Foto', video: 'Vídeo', audio: 'Áudio', arquivo: 'Arquivo' };
    el.innerHTML = meus.map((i) => {
      const pct = progresso.has(i.cliente_id) ? Math.round(progresso.get(i.cliente_id) * 100) : null;
      let situacao;
      if (i.estado === 'enviando') situacao = `Enviando${pct !== null ? ` ${pct}%` : '…'}`;
      else if (i.estado === 'falhou') situacao = `Não enviado: ${esc(i.erro || 'erro')}`;
      else if (i.erro) situacao = `Nova tentativa em instantes (${esc(i.erro)})`;
      else situacao = 'Na fila';
      return `<li class="kb-pendente${i.estado === 'falhou' ? ' kb-pendente-erro' : ''}">
        <div><strong>${ICONE[i.tipo] || '📎'} ${i.tipo === 'arquivo' && i.meta.nome ? esc(i.meta.nome) : nome[i.tipo]}${i.vinculo ? ' da vistoria' : ''}</strong> · ${M.tamanhoTexto(i.meta.tamanho)} · ${situacao}</div>
        ${pct !== null ? `<div class="kb-barra"><span style="width:${pct}%"></span></div>` : ''}
        ${i.estado === 'falhou' ? `<div class="kb-acoes-card"><button type="button" class="kb-botao" data-acao="fila-tentar" data-id="${i.cliente_id}">Tentar de novo</button>
          <button type="button" class="kb-botao kb-botao-sec" data-acao="fila-descartar" data-id="${i.cliente_id}">Descartar</button></div>` : ''}
      </li>`;
    }).join('');
  }

  // Barra global: envios em andamento em qualquer card.
  function renderFilaGlobal(itens) {
    const el = $('kbFila');
    const ativos = itens.filter((i) => i.estado !== 'falhou');
    const falhas = itens.length - ativos.length;
    if (!itens.length) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = [
      ativos.length ? `⬆️ Enviando ${ativos.length} arquivo(s)${navigator.onLine ? '' : ' — sem internet, continua quando a conexão voltar'}` : '',
      falhas ? `⚠️ ${falhas} envio(s) com erro: abra o card para tentar de novo` : '',
    ].filter(Boolean).join(' · ');
  }

  M.aoMudar((itens, progresso) => { renderPendentes(itens, progresso); renderFilaGlobal(itens); });
  M.aoConcluir((item) => {
    if (cardAberto && cardAberto.id === item.card_id) abrirCard(item.card_id);
    carregar();
  });

  // ---------- cliques no painel ----------
  $('kbPainelCorpo').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-acao]');
    if (!b || b.tagName === 'SELECT' || !cardAberto || !cardAberto.card) return;
    const c = cardAberto.card;
    const id = Number(b.dataset.id);
    switch (b.dataset.acao) {
      case 'mover': cardAberto.modo = 'mover'; renderCabecalho(); renderCompositor(); break;
      case 'urgente': {
        const op = await garantirOperador();
        if (!op) break;
        b.disabled = true;
        try {
          const r = await api(`/api/kanban/cards/${c.id}/urgente`, { method: 'PUT', json: { urgente: !c.urgente_em, operador: op } });
          avisar(r.card.urgente_em ? `OS ${r.card.os_numero}: SERVIÇO URGENTE — vai para o topo da coluna` : `OS ${r.card.os_numero}: urgência desativada`);
          abrirCard(c.id);
          carregar();
        } catch (e) { avisar(e.message, true); b.disabled = false; }
        break;
      }
      case 'arquivar': cardAberto.modo = 'arquivar'; renderCabecalho(); renderCompositor(); break;
      case 'voltar': cardAberto.modo = null; renderCabecalho(); renderCompositor(); break;
      case 'mover-para': {
        b.disabled = true;
        const r = await mover(c.id, Number(b.dataset.fase), c.fase_id);
        cardAberto && (cardAberto.modo = null);
        if (r && r.arquivado) fecharCard(); else abrirCard(c.id);
        break;
      }
      case 'confirmar-arquivar': b.disabled = true; await arquivar(c.id); break;
      case 'desarquivar': b.disabled = true; await desarquivar(c.id); break;

      case 'launch-anexar': $('kbInLaunch').click(); break;
      case 'link-revogar': {
        if (!b.dataset.confirmar) { b.dataset.confirmar = '1'; b.textContent = 'confirmar cancelamento?'; break; }
        const op = await garantirOperador();
        if (!op) break;
        try {
          await api(`/api/kanban/links/${b.dataset.id}/revogar`, { json: { operador: op } });
          avisar('Link cancelado: o cliente não consegue mais abrir');
          const det = b.closest('details[data-links]');
          if (det) carregarLinks(det);
        } catch (e) { avisar(e.message, true); }
        break;
      }
      case 'launch-desvincular': {
        if (!b.dataset.confirmar) { b.dataset.confirmar = '1'; b.textContent = 'confirmar desvínculo?'; break; }
        const op = await garantirOperador();
        if (!op) break;
        try { await api(`/api/kanban/launch/${b.dataset.id}/desvincular`, { json: { operador: op } }); avisar('Relatório desvinculado'); abrirCard(c.id); carregar(); } catch (e) { avisar(e.message, true); }
        break;
      }
      case 'abrir-checklist': window.KanbanChecklist.abrir(c.id, b.dataset.codigo, { execId: b.dataset.exec ? Number(b.dataset.exec) : null }); break;
      case 'reg-texto': cardAberto.compositor = { tipo: 'texto', texto: '' }; renderCompositor(); break;
      case 'reg-foto': $('kbInFoto').click(); break;
      case 'reg-video': $('kbInVideo').click(); break;
      case 'reg-galeria': $('kbInGaleria').click(); break;
      case 'reg-arquivo': $('kbInArquivo').click(); break;
      case 'reg-audio': comecarGravacao(); break;
      case 'parar-gravacao': b.disabled = true; await pararGravacao(); break;
      case 'cancelar-comp': fecharCompositor(); break;
      case 'enviar-midia': b.disabled = true; await enviarMidias(); break;
      case 'salvar-texto': {
        const texto = $('kbTexto').value.trim();
        if (!texto) { $('kbTexto').focus(); break; }
        const op = await garantirOperador();
        if (!op) break;
        b.disabled = true;
        try {
          await api(`/api/kanban/cards/${c.id}/textos`, { json: { texto, operador: op } });
          fecharCompositor();
          abrirCard(c.id);
        } catch (e) { avisar(e.message, true); b.disabled = false; }
        break;
      }

      case 'ver-foto': abrirFoto(b.dataset.url); break;
      case 'editar': cardAberto.editando = id; cardAberto.removendo = null; renderLinhaTempo(); break;
      case 'cancelar-edicao': cardAberto.editando = null; renderLinhaTempo(); break;
      case 'salvar-edicao': {
        const t = b.closest('li').querySelector('textarea').value.trim();
        if (!t) break;
        const op = await garantirOperador();
        if (!op) break;
        b.disabled = true;
        try {
          await api(`/api/kanban/eventos/${id}`, { method: 'PUT', json: { texto: t, operador: op } });
          cardAberto.editando = null;
          delete cardAberto.versoes[id];
          abrirCard(c.id);
        } catch (e) { avisar(e.message, true); b.disabled = false; }
        break;
      }
      case 'versoes':
        if (cardAberto.versoes[id]) delete cardAberto.versoes[id];
        else {
          try { cardAberto.versoes[id] = (await api(`/api/kanban/eventos/${id}/versoes`)).versoes.slice().reverse(); } catch (e) { avisar(e.message, true); }
        }
        renderLinhaTempo();
        break;
      case 'remover': cardAberto.removendo = id; cardAberto.editando = null; renderLinhaTempo(); break;
      case 'cancelar-remover': cardAberto.removendo = null; renderLinhaTempo(); break;
      case 'confirmar-remover': {
        const op = await garantirOperador();
        if (!op) break;
        b.disabled = true;
        try {
          await api(`/api/kanban/eventos/${id}/remover`, { json: { operador: op } });
          cardAberto.removendo = null;
          avisar('Registro removido');
          abrirCard(c.id);
          carregar();
        } catch (e) { avisar(e.message, true); b.disabled = false; }
        break;
      }
      case 'orc-peca-editar':
      case 'orc-peca-excluir': {
        const o = (cardAberto.orcamentos || []).find((x) => x.id === Number(b.dataset.orc));
        if (!o || !o.pecas[id]) break;
        cardAberto.pecaOrc = { orc: o.id, indice: id, modo: b.dataset.acao === 'orc-peca-editar' ? 'editar' : 'excluir', texto: o.pecas[id].descricao };
        renderOrcamentos();
        if (cardAberto.pecaOrc.modo === 'editar') { const inp = $('kbOrcamentos').querySelector('.kb-orc-peca-in'); if (inp) { inp.focus(); inp.select(); } }
        break;
      }
      case 'orc-peca-cancelar': cardAberto.pecaOrc = null; renderOrcamentos(); break;
      case 'orc-peca-salvar': await gravarPecaOrc(b, false); break;
      case 'orc-peca-incluir': await incluirPecaOrc(b); break;
      case 'orc-opcao-add': await adicionarOpcaoOrc(b); break;
      case 'orc-peca-confirmar-excluir': await gravarPecaOrc(b, true); break;
      case 'fila-tentar': M.tentarDeNovo(b.dataset.id); break;
      case 'fila-descartar': M.descartar(b.dataset.id); break;
      default: break;
    }
  });
  $('kbPainelCorpo').addEventListener('keydown', (ev) => {
    if (ev.target.classList && ev.target.classList.contains('kb-orc-incluir-in') && ev.key === 'Enter') {
      ev.preventDefault();
      const s = ev.target.closest('.kb-orc-incluir').querySelector('[data-acao="orc-peca-incluir"]');
      if (s && !s.disabled) s.click();
      return;
    }
    if (!ev.target.classList || !ev.target.classList.contains('kb-orc-peca-in')) return;
    if (ev.key === 'Enter') { ev.preventDefault(); const s = ev.target.closest('li').querySelector('[data-acao="orc-peca-salvar"]'); if (s) s.click(); }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cardAberto.pecaOrc = null; renderOrcamentos(); }
  });
  $('kbPainelCorpo').addEventListener('change', (ev) => {
    const sel = ev.target.closest('select[data-acao="mecanico"]');
    if (sel && cardAberto) trocarMecanico(cardAberto.id, sel.value);
  });
  $('kbPainelCorpo').addEventListener('input', (ev) => {
    if (ev.target.id === 'kbTexto' && cardAberto && cardAberto.compositor) cardAberto.compositor.texto = ev.target.value;
    if (ev.target.id === 'kbLegenda' && cardAberto && cardAberto.compositor) cardAberto.compositor.legenda = ev.target.value;
    if (ev.target.classList.contains('kb-orc-peca-in') && cardAberto && cardAberto.pecaOrc) cardAberto.pecaOrc.texto = ev.target.value;
    if (ev.target.classList.contains('kb-orc-incluir-in') && cardAberto) cardAberto.novaPecaOrc = ev.target.value;
  });

  // Entradas de arquivo (câmera, galeria, áudio). Zeradas depois de ler para permitir escolher o mesmo arquivo de novo.
  for (const [id, tipo] of [['kbInFoto', 'foto'], ['kbInVideo', 'video'], ['kbInAudio', 'audio'], ['kbInGaleria', null], ['kbInArquivo', 'arquivo']]) {
    $(id).addEventListener('change', (ev) => {
      const arquivos = [...ev.target.files];
      ev.target.value = '';
      arquivosEscolhidos(arquivos, tipo);
    });
  }

  // PDF de escaneamento Launch enviado à mão pelo card
  $('kbInLaunch').addEventListener('change', (ev) => {
    const arq = ev.target.files[0];
    ev.target.value = '';
    enviarLaunch(arq);
  });

  // ---------- foto ampliada ----------
  function abrirFoto(url) {
    $('kbFotoGrande').src = url;
    $('kbVisor').hidden = false;
  }
  $('kbVisor').addEventListener('click', () => { $('kbVisor').hidden = true; $('kbFotoGrande').src = ''; });

  // O painel do card ocupa uma entrada no histórico: o "voltar" do Android / gesto do iPhone
  // fecha o card em vez de sair do kanban. `historico: true` = chamado pelo próprio voltar.
  function fecharCard({ historico = false } = {}) {
    if (!historico && history.state && history.state.kb === 'card') { history.back(); return; }
    if (cardAberto && cardAberto.compositor) fecharCompositor();
    clearInterval(refrescoUrls);
    cardAberto = null;
    $('kbPainel').hidden = true;
    $('kbVeu').hidden = true;
    document.body.style.overflow = '';
  }

  // ---------- busca ----------
  const buscando = () => modoBusca === 'arquivados' || $('kbBusca').value.trim() !== '';
  let buscaTimer = null;
  let buscaSeq = 0;

  function mostrarModo() {
    const lista = buscando();
    aplicarVisao();
    $('kbResultados').hidden = !lista;
    document.querySelector('.kb-filtros').hidden = lista; // filtros valem para o quadro, não para a busca
    document.querySelectorAll('.kb-modo-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.modo === modoBusca)));
  }

  async function buscarAgora() {
    mostrarModo();
    if (!buscando()) return;
    const seq = ++buscaSeq;
    const q = $('kbBusca').value.trim();
    try {
      const r = await api(`/api/kanban/busca?modo=${modoBusca}&q=${encodeURIComponent(q)}`);
      if (seq !== buscaSeq) return;
      const titulo = modoBusca === 'arquivados'
        ? (q ? `${r.total} arquivado(s) para "${esc(q)}"` : `Arquivados mais recentes (${r.total})`)
        : `${r.total} card(s) ativo(s) para "${esc(q)}"`;
      $('kbResultados').innerHTML = `<p class="kb-res-topo">${titulo}</p>
        <div class="kb-res-lista">${r.cards.map((c) => `
          <button type="button" class="kb-res-item" data-id="${c.id}">
            <span><strong>OS ${esc(c.os_numero)}</strong> ${c.placa ? `<span class="kb-placa">${esc(c.placa)}</span>` : ''}</span>
            <span class="kb-res-fase">${c.arquivado_em ? `Arquivado em ${dataBR(c.arquivado_em)}` : `${numFase(c.fase_id)}. ${esc(c.fase_nome)}`}</span>
            <span class="kb-res-sub">${esc([c.marca, c.modelo].filter(Boolean).join(' ') || 'Veículo')}${c.ano ? ' · ' + esc(c.ano) : ''} · ${esc(c.primeiro_nome || 'Cliente')}</span>
          </button>`).join('') || '<p class="kb-vazio">Nada encontrado.</p>'}</div>`;
    } catch (e) {
      $('kbResultados').innerHTML = `<p class="kb-vazio">${esc(e.message)}</p>`;
    }
  }

  $('kbBusca').addEventListener('input', () => {
    clearTimeout(buscaTimer);
    buscaTimer = setTimeout(buscarAgora, 250);
  });
  document.querySelector('.kb-modo').addEventListener('click', (ev) => {
    const b = ev.target.closest('.kb-modo-btn');
    if (!b) return;
    modoBusca = b.dataset.modo;
    buscarAgora();
  });
  $('kbResultados').addEventListener('click', (ev) => {
    const item = ev.target.closest('.kb-res-item');
    if (item) abrirCard(item.dataset.id);
  });

  // ---------- filtros e abas ----------
  $('kbFiltroEmpresa').addEventListener('change', (ev) => {
    filtroEmpresa = ev.target.value;
    guardar('s', 'kb.filtroEmpresa', filtroEmpresa);
    render();
  });
  $('kbFiltroMecanico').addEventListener('change', (ev) => {
    filtroMecanico = ev.target.value;
    guardar('s', 'kb.filtroMecanico', filtroMecanico);
    render();
  });
  $('kbFiltroFase').addEventListener('change', (ev) => {
    filtroFase = ev.target.value;
    guardar('s', 'kb.filtroFase', filtroFase);
    render();
  });
  $('kbAbas').addEventListener('click', (ev) => {
    const b = ev.target.closest('.kb-aba');
    if (!b) return;
    faseAtiva = Number(b.dataset.fase);
    faseEscolhida = faseAtiva;
    guardar('s', 'kb.fase', faseAtiva);
    render();
  });

  // ---------- celular: deslizar o dedo para o lado troca de fase ----------
  // O quadro mostra uma fase por vez. A coluna acompanha o dedo; soltando depois de ¼ da tela (ou
  // num deslize rápido) vai para a próxima fase (arrastando para a esquerda) ou a anterior (para a
  // direita). Rolar para cima/baixo continua normal (touch-action: pan-y no CSS).
  (() => {
    const q = $('kbQuadro');
    const ehCelular = () => !window.matchMedia('(min-width: 900px)').matches;
    const ids = () => (estado ? colunasGeral().map((c) => c.id) : []);
    let ini = null; // { x, y, t }
    let modo = null; // 'h' = deslizando para o lado, 'v' = rolando
    let col = null;
    let suprimirClique = false;

    const soltar = (c, transform, opacidade, depois) => {
      c.style.transition = 'transform .16s ease-out, opacity .16s ease-out';
      c.style.transform = transform;
      c.style.opacity = opacidade;
      setTimeout(depois, 160);
    };

    q.addEventListener('touchstart', (ev) => {
      if (!estado || !ehCelular() || ev.touches.length !== 1) { ini = null; return; }
      const t = ev.touches[0];
      ini = { x: t.clientX, y: t.clientY, t: Date.now() };
      modo = null;
      col = q.querySelector('.kb-coluna.kb-ativa');
    }, { passive: true });

    q.addEventListener('touchmove', (ev) => {
      if (!ini || !col || ev.touches.length !== 1) return;
      const t = ev.touches[0];
      const dx = t.clientX - ini.x;
      const dy = t.clientY - ini.y;
      if (!modo && Math.hypot(dx, dy) > 10) modo = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : 'v';
      if (modo !== 'h') return;
      const i = ids().indexOf(faseAtiva);
      const naBorda = (dx > 0 && i <= 0) || (dx < 0 && i >= ids().length - 1);
      col.style.transition = 'none';
      col.style.transform = `translateX(${naBorda ? dx / 4 : dx}px)`; // na primeira/última fase, só "elástico"
      col.style.opacity = String(1 - Math.min(Math.abs(dx) / (q.clientWidth * 1.6), 0.35));
    }, { passive: true });

    const fim = (ev) => {
      if (!ini || !col) { ini = null; col = null; return; }
      const t = ev.changedTouches[0];
      const dx = t.clientX - ini.x;
      const rapido = Date.now() - ini.t < 300 && Math.abs(dx) > 50;
      const c = col;
      const lista = ids();
      const destino = lista.indexOf(faseAtiva) + (dx < 0 ? 1 : -1);
      const vai = modo === 'h' && (Math.abs(dx) > q.clientWidth * 0.25 || rapido) && destino >= 0 && destino < lista.length;
      if (modo === 'h') { suprimirClique = true; setTimeout(() => { suprimirClique = false; }, 400); }
      ini = null; col = null; modo = null;
      if (!vai) { soltar(c, 'translateX(0)', '1', () => { c.style.transition = ''; c.style.transform = ''; c.style.opacity = ''; }); return; }
      const lado = dx < 0 ? -1 : 1;
      soltar(c, `translateX(${lado * q.clientWidth}px)`, '0', () => {
        faseAtiva = lista[destino];
        faseEscolhida = faseAtiva;
        guardar('s', 'kb.fase', faseAtiva);
        render();
        // a nova coluna entra pelo lado oposto
        const nova = q.querySelector('.kb-coluna.kb-ativa');
        if (!nova) return;
        nova.style.transition = 'none';
        nova.style.transform = `translateX(${-lado * q.clientWidth * 0.35}px)`;
        nova.style.opacity = '0';
        void nova.offsetWidth;
        soltar(nova, 'translateX(0)', '1', () => { nova.style.transition = ''; nova.style.transform = ''; nova.style.opacity = ''; });
      });
    };
    q.addEventListener('touchend', fim);
    q.addEventListener('touchcancel', fim);
    // deslizar não pode abrir o card que estava embaixo do dedo
    q.addEventListener('click', (ev) => {
      if (!suprimirClique) return;
      suprimirClique = false;
      ev.stopPropagation();
      ev.preventDefault();
    }, true);
  })();

  // ---------- telas do setor de peças e da aprovação ----------
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-visao]');
    if (!b || !estado) return;
    ev.stopPropagation();
    trocarVisao(b.dataset.visao);
  }, true);
  async function separar(id) {
    const c = (cardAberto && cardAberto.id === id && cardAberto.card) || estado.cards.find((x) => x.id === id);
    if (!c) return;
    const op = await garantirOperador();
    if (!op) return;
    const r = await KF.separarPecas(ctxFluxo, c, { operador: op });
    if (!r) return;
    avisar(r.alteradas ? `OS ${c.os_numero}: separação de peças gravada` : 'Nada mudou');
    await carregar();
    if (cardAberto && cardAberto.id === id) abrirCard(id);
  }
  async function marcarPedidas(btn) {
    const ids = [...KF.selecionadosPedido];
    if (!ids.length) return;
    const op = await garantirOperador();
    if (!op) return;
    btn.disabled = true;
    try {
      const r = await api('/api/kanban/pecas/pedidas', { json: { operador: op, ids } });
      KF.selecionadosPedido.clear();
      avisar(`${r.marcadas} peça(s) marcada(s) como pedida(s)`);
    } catch (e) {
      avisar(e.message, true);
    }
    await carregar();
  }
  async function marcarChegadas(btn) {
    const ids = [...KF.selecionadosChegou];
    if (!ids.length) return;
    const op = await garantirOperador();
    if (!op) return;
    btn.disabled = true;
    try {
      const r = await api('/api/kanban/pecas/chegaram', { json: { operador: op, ids } });
      KF.selecionadosChegou.clear();
      avisar(`${r.marcadas} peça(s) marcada(s) como chegou`);
    } catch (e) {
      avisar(e.message, true);
    }
    await carregar();
  }
  $('kbPainelCorpo').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-fluxo-separar]');
    if (b) separar(Number(b.dataset.fluxoSeparar));
  });
  $('kbSetor').addEventListener('change', (ev) => {
    const ch = ev.target.closest('input[data-chegou-id]');
    if (ch) {
      const id = Number(ch.dataset.chegouId);
      if (ch.checked) KF.selecionadosChegou.add(id); else KF.selecionadosChegou.delete(id);
      const bc = $('kbSetor').querySelector('[data-fluxo-chegaram]');
      if (bc) { bc.disabled = !KF.selecionadosChegou.size; bc.textContent = `✅ Marcar ${KF.selecionadosChegou.size || ''} selecionada(s): peça chegou`; }
      return;
    }
    const cb = ev.target.closest('input[data-pedido-id]');
    if (!cb) return;
    const id = Number(cb.dataset.pedidoId);
    if (cb.checked) KF.selecionadosPedido.add(id); else KF.selecionadosPedido.delete(id);
    const b = $('kbSetor').querySelector('[data-fluxo-pedidas]');
    if (b) { b.disabled = !KF.selecionadosPedido.size; b.textContent = `✔ Marcar ${KF.selecionadosPedido.size || ''} selecionada(s) como pedida(s)`; }
  });
  $('kbSetor').addEventListener('click', async (ev) => {
    const sep = ev.target.closest('[data-fluxo-separar]');
    if (sep) { ev.stopPropagation(); separar(Number(sep.dataset.fluxoSeparar)); return; }
    const ped = ev.target.closest('[data-fluxo-pedidas]');
    if (ped) { marcarPedidas(ped); return; }
    const cheg = ev.target.closest('[data-fluxo-chegaram]');
    if (cheg) { marcarChegadas(cheg); return; }
    if (ev.target.closest('.kb-ped-itens label')) return; // marcar a peça não abre o card
    const mv = ev.target.closest('[data-fluxo-mover]');
    if (mv) {
      const c = estado.cards.find((x) => x.id === Number(mv.dataset.id));
      if (!c) return;
      mv.disabled = true;
      await mover(c.id, Number(mv.dataset.fluxoMover), c.fase_id, { decisao: mv.dataset.decisao });
      mv.disabled = false;
      return;
    }
    if (ev.target.closest('[data-fluxo-notif]')) {
      try { await Notification.requestPermission(); } catch (_) { /* navegador sem notificação */ }
      render();
      return;
    }
    if (ev.target.closest('a')) return; // link do PDF
    const card = ev.target.closest('[data-abrir-card]');
    if (card) abrirCard(card.dataset.abrirCard);
  });
  $('kbSetor').addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !ev.target.matches('[data-abrir-card]')) return;
    ev.preventDefault();
    abrirCard(ev.target.dataset.abrirCard);
  });

  // ---------- abrir card: clique ou Enter ----------
  $('kbQuadro').addEventListener('click', (ev) => {
    if (ev.target.closest('a')) return; // link do PDF dentro do card
    const card = ev.target.closest('.kb-card');
    if (card) abrirCard(card.dataset.id);
  });
  $('kbQuadro').addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    if (ev.target.closest('a')) return; // Enter no link do PDF abre o PDF
    const card = ev.target.closest('.kb-card');
    if (!card) return;
    ev.preventDefault();
    abrirCard(card.dataset.id);
  });
  $('kbFechar').addEventListener('click', fecharCard);
  $('kbVeu').addEventListener('click', fecharCard);
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (!$('kbModalOperador').hidden) fecharModalOperador(null);
    else if (!$('kbPainel').hidden) fecharCard();
  });

  $('kbSync').addEventListener('click', async () => {
    const btn = $('kbSync');
    btn.disabled = true;
    btn.textContent = '⟳ Lendo o Onmotor…';
    try {
      await api('/api/kanban/sync', { method: 'POST' });
    } catch (_) {
      // o banner mostra o motivo depois do recarregamento
    } finally {
      btn.disabled = false;
      btn.textContent = '⟳ Sincronizar';
      carregar();
    }
  });

  // Atualização em tempo real (mesmo canal SSE da agenda e do pátio)
  try {
    const es = new EventSource('/api/eventos');
    es.addEventListener('kanban', () => carregar());
  } catch (_) { /* sem SSE: o intervalo abaixo cobre */ }
  setInterval(carregar, 60_000);

  // Voltar do navegador/celular: fecha primeiro o checklist, depois o card.
  window.addEventListener('popstate', () => {
    if (!$('kbChk').hidden && window.KanbanChecklist) { window.KanbanChecklist.fechar({ historico: true }); return; }
    if (!$('kbPainel').hidden) fecharCard({ historico: true });
  });
  // Recarregou com um card "aberto" no histórico: limpa, senão o próximo fechar voltaria uma página.
  if (history.state && history.state.kb) history.replaceState(null, '');

  // Funções compartilhadas com a tela de checklist (checklist.js).
  window.KanbanApp = {
    api, avisar, esc, dataBR, garantirOperador, abrirModalOperador,
    operadorAtual: () => operador,
    // Ao fechar o checklist: atualiza o card aberto e o quadro.
    checklistFechado: (cardId) => {
      if (cardAberto && cardAberto.id === Number(cardId)) abrirCard(cardId);
      carregar();
    },
  };

  mostrarOperador();
  carregar();
})();
