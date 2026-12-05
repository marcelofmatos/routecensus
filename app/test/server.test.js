import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';

const PORT = 39123;

function request(path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path, method }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

test('URL malformada não derruba o servidor', async (t) => {
  const proc = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), TRAEFIK_INSTANCES: '', REFRESH_MINUTES: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => proc.kill());
  await new Promise((resolve) => proc.stdout.on('data', (d) => String(d).includes('ouvindo') && resolve()));

  assert.equal(await request('//'), 404);
  assert.equal(await request('http://[::1'), 404);
  assert.equal(await request('/healthz'), 200);
  assert.equal(proc.exitCode, null);
});
