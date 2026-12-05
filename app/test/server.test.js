import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';

const PORT = 39123;
let proc;

function request(path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  proc = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), TRAEFIK_INSTANCES: '', REFRESH_MINUTES: '0', AUTH_LOGOUT_URL: 'https://auth.example.com/logout' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve) => proc.stdout.on('data', (d) => String(d).includes('ouvindo') && resolve()));
});
after(() => proc.kill());

test('URL malformada não derruba o servidor', async () => {
  assert.equal((await request('//')).status, 404);
  assert.equal((await request('http://[::1')).status, 404);
  assert.equal((await request('/healthz')).status, 200);
  assert.equal(proc.exitCode, null);
});

test('sem headers do Authelia: nenhum usuário', async () => {
  const { body } = await request('/api/data');
  assert.equal(JSON.parse(body).user, null);
});

test('com headers do Authelia: usuário logado e URL de saída', async () => {
  const { body } = await request('/api/data', {
    headers: { 'Remote-User': 'admin', 'Remote-Name': 'Administrador', 'Remote-Email': 'admin@example.com', 'Remote-Groups': 'admins,devs' },
  });
  assert.deepEqual(JSON.parse(body).user, {
    user: 'admin', name: 'Administrador', email: 'admin@example.com', groups: ['admins', 'devs'], logoutUrl: 'https://auth.example.com/logout',
  });
});
