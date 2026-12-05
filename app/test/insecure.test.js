import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { parseInstances, fetchRouters } from '../src/traefik.js';

// Traefik falso com certificado autoassinado (como o TRAEFIK DEFAULT CERT de um painel *.internal)
const fixtures = new URL('./fixtures/', import.meta.url);
let server;
let url;
let lastAuth;

before(async () => {
  server = https.createServer(
    { key: readFileSync(new URL('selfsigned.key', fixtures)), cert: readFileSync(new URL('selfsigned.crt', fixtures)) },
    (req, res) => {
      lastAuth = req.headers.authorization;
      const path = req.url.split('?')[0];
      const body = path === '/api/version' ? { Version: '3.7.0' }
        : path === '/api/http/routers' ? [{ name: 'a@docker', rule: 'Host(`a.example.com`)', tls: {}, status: 'enabled' }]
        : [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    },
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `https://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('parseInstances lê TRAEFIK_<NOME>_INSECURE (true/1/yes) e o padrão é verificar o TLS', () => {
  const env = { TRAEFIK_INSTANCES: 'a=https://a,b=https://b,c=https://c,d=https://d' };
  const insecure = (vals) => parseInstances({ ...env, ...vals }).map((i) => i.insecure);
  assert.deepEqual(insecure({}), [false, false, false, false]);
  assert.deepEqual(
    insecure({ TRAEFIK_A_INSECURE: 'true', TRAEFIK_B_INSECURE: '1', TRAEFIK_C_INSECURE: 'YES', TRAEFIK_D_INSECURE: 'false' }),
    [true, true, true, false],
  );
});

test('instância sem INSECURE recusa certificado autoassinado', async () => {
  const [inst] = parseInstances({ TRAEFIK_INSTANCES: `x=${url}` });
  await assert.rejects(fetchRouters(inst));
});

test('instância com INSECURE aceita certificado autoassinado e manda a credencial', async () => {
  const [inst] = parseInstances({
    TRAEFIK_INSTANCES: `x=${url}`, TRAEFIK_X_INSECURE: 'true', TRAEFIK_X_USER: 'u', TRAEFIK_X_PASSWORD: 'p',
  });
  const { version, routers } = await fetchRouters(inst);
  assert.equal(version, '3.7.0');
  assert.deepEqual(routers.map((r) => r.hosts), [['a.example.com']]);
  assert.equal(lastAuth, `Basic ${Buffer.from('u:p').toString('base64')}`);
});
