// Quais Onmotor o kanban lê: Cavallaria e AWDYNA (mesmo login), reais (padrão) ou simulados
// (KANBAN_FONTE=mock), como o prompt pede para o desenvolvimento. O real usa o mesmo cliente HTTP
// e o mesmo cookie de sessão do pátio (conta de automação em ONMOTOR_USER/ONMOTOR_PASS; a AWDYNA pode ter
// a sua em ONMOTOR_AWDYNA_USER/ONMOTOR_AWDYNA_PASS — patio/fontes-onmotor.js → credenciaisDaFonte).
// KANBAN_AWDYNA_ENABLED=false tira a AWDYNA da leitura sem mexer nos cards que já existem.
const { OnmotorClient } = require('../patio/onmotor');
const { OnmotorApiClient } = require('../patio/onmotor-api');
const { tipoDaFonte, baseDaFonte, credenciaisDaFonte } = require('../patio/fontes-onmotor');
const { OnmotorMock } = require('./onmotor-mock');

function modoFonte(env = process.env) {
  return env.KANBAN_FONTE === 'mock' ? 'mock' : 'real';
}

function fonteConfigurada(env = process.env) {
  return modoFonte(env) === 'mock' || Boolean(env.ONMOTOR_USER && env.ONMOTOR_PASS);
}

// Empresas lidas. No modo simulado, a AWDYNA só entra se houver um arquivo próprio da Novidades.
function empresasAtivas(env = process.env) {
  const lista = ['cavallaria'];
  if (env.KANBAN_AWDYNA_ENABLED === 'false') return lista;
  if (modoFonte(env) === 'real' || env.KANBAN_MOCK_NOVIDADES_AWDYNA) lista.push('awdyna');
  return lista;
}

function criarClienteDe(empresa, { log = () => {}, env = process.env } = {}) {
  if (modoFonte(env) === 'mock') {
    return new OnmotorMock({ log, ...(empresa === 'awdyna' ? { arquivo: env.KANBAN_MOCK_NOVIDADES_AWDYNA } : {}) });
  }
  if (!fonteConfigurada(env)) return null;
  const baseUrl = baseDaFonte(empresa, env);
  const cred = credenciaisDaFonte(empresa, env);
  return tipoDaFonte(empresa, env) === 'api'
    ? new OnmotorApiClient({ nome: empresa, baseUrl, log, ...cred })
    : new OnmotorClient({ nome: empresa, baseUrl, log, ...cred });
}

// Clientes novos por rodada: eles recarregam o cookie salvo, que o pátio também atualiza.
function criarClientes({ log = () => {}, env = process.env } = {}) {
  return empresasAtivas(env)
    .map((empresa) => ({ empresa, client: criarClienteDe(empresa, { log, env }) }))
    .filter((c) => c.client);
}

module.exports = { criarClientes, empresasAtivas, modoFonte, fonteConfigurada };
