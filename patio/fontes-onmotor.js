// Qual Onmotor cada empresa usa, e em qual endereço.
//
// Em 18/11/2026 o Onmotor da Cavallaria virou um sistema novo (API JSON em https://cavallaria.onmotor.com,
// sem ".br"). O da AWDYNA continuou no antigo (HTML em https://awdyna.onmotor.com.br). Quando a AWDYNA
// migrar, basta ONMOTOR_AWDYNA_TIPO=api (ou trocar o padrão aqui).
//
//   ONMOTOR_CAVALLARIA_TIPO / ONMOTOR_AWDYNA_TIPO = api | html
//   api:  ONMOTOR_API_BASE_URL (Cavallaria) / ONMOTOR_AWDYNA_API_BASE_URL
//   html: ONMOTOR_BASE_URL     (Cavallaria) / ONMOTOR_AWDYNA_BASE_URL
// As variáveis antigas (ONMOTOR_BASE_URL…) só valem para o sistema antigo: um endereço ".com.br"
// salvo no Railway não atrapalha a leitura da API nova.
//
// Credenciais (24/11/2026): cada empresa pode ter a sua conta. ONMOTOR_AWDYNA_USER + ONMOTOR_AWDYNA_PASS
// (as duas) valem só para a AWDYNA; sem elas, vale a conta comum ONMOTOR_USER/ONMOTOR_PASS. A Cavallaria
// usa sempre a comum. Motivo: em 20/11/2026 o Onmotor antigo da AWDYNA passou a recusar a senha comum.
const PADRAO_TIPO = { cavallaria: 'api', awdyna: 'html' };

function tipoDaFonte(empresa, env = process.env) {
  const v = String(env[`ONMOTOR_${String(empresa).toUpperCase()}_TIPO`] || '').toLowerCase();
  if (v === 'api' || v === 'html') return v;
  return PADRAO_TIPO[empresa] || 'html';
}

function baseDaFonte(empresa, env = process.env) {
  const cav = empresa === 'cavallaria';
  if (tipoDaFonte(empresa, env) === 'api') {
    return (cav ? env.ONMOTOR_API_BASE_URL : env[`ONMOTOR_${String(empresa).toUpperCase()}_API_BASE_URL`]) || `https://${empresa}.onmotor.com`;
  }
  return (cav ? env.ONMOTOR_BASE_URL : env[`ONMOTOR_${String(empresa).toUpperCase()}_BASE_URL`]) || `https://${empresa}.onmotor.com.br`;
}

// { user, pass, vars }: `vars` diz quais variáveis estão valendo, para a mensagem de erro (nunca os valores).
function credenciaisDaFonte(empresa, env = process.env) {
  const E = String(empresa).toUpperCase();
  if (empresa !== 'cavallaria' && env[`ONMOTOR_${E}_USER`] && env[`ONMOTOR_${E}_PASS`]) {
    return { user: env[`ONMOTOR_${E}_USER`], pass: env[`ONMOTOR_${E}_PASS`], vars: `ONMOTOR_${E}_USER/ONMOTOR_${E}_PASS` };
  }
  return { user: env.ONMOTOR_USER, pass: env.ONMOTOR_PASS, vars: 'ONMOTOR_USER/ONMOTOR_PASS' };
}

module.exports = { tipoDaFonte, baseDaFonte, credenciaisDaFonte, PADRAO_TIPO };
