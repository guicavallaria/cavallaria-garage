// Limpeza do perfil do Chrome do WhatsApp (09/12/2026): o volume /data encheu com cópias antigas da
// lista de certificados revogados e com o cache do Chrome. A sessão (login) não pode ser apagada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { limparCacheDoPerfil } = require('../whatsapp');

test('apaga as listas de certificados antigas e o cache; mantém a mais nova e a sessão', () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
  const perfil = path.join(raiz, 'session');
  const arq = (...p) => { const f = path.join(perfil, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };
  for (const v of ['10935', '10965', '10968', '10949']) arq('CertificateRevocation', v, 'crl-set');
  arq('Default', 'Cache', 'Cache_Data', 'sqldb0');
  arq('Default', 'Code Cache', 'pc', 'a.db');
  arq('Default', 'IndexedDB', 'https_web.whatsapp.com_0.indexeddb.leveldb', 'CURRENT');
  arq('Default', 'Local Storage', 'leveldb', 'CURRENT');

  assert.equal(limparCacheDoPerfil(raiz), 5, '3 listas antigas + Cache + Code Cache');
  assert.deepEqual(fs.readdirSync(path.join(perfil, 'CertificateRevocation')), ['10968'], 'fica só a mais nova');
  assert.equal(fs.existsSync(path.join(perfil, 'Default', 'Cache')), false);
  assert.equal(fs.existsSync(path.join(perfil, 'Default', 'Code Cache')), false);
  assert.ok(fs.existsSync(path.join(perfil, 'Default', 'IndexedDB', 'https_web.whatsapp.com_0.indexeddb.leveldb', 'CURRENT')), 'sessão intacta');
  assert.ok(fs.existsSync(path.join(perfil, 'Default', 'Local Storage', 'leveldb', 'CURRENT')), 'sessão intacta');
  assert.equal(limparCacheDoPerfil(raiz), 0, 'a segunda vez não tem o que apagar');
  assert.equal(limparCacheDoPerfil(path.join(raiz, 'nao-existe')), 0, 'sem a pasta não quebra');
  fs.rmSync(raiz, { recursive: true, force: true });
});
