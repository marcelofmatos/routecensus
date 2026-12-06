import https from 'node:https';
import { routersFromV1Providers, routersFromV2 } from './rules.js';

// TRAEFIK_INSTANCES="prod=https://traefik.example.com,edge=https://traefik.edge.example.com"
// Credenciais: TRAEFIK_<NOME>_USER / TRAEFIK_<NOME>_PASSWORD, com fallback em TRAEFIK_USER / TRAEFIK_PASSWORD.
// URL interna (ex.: balancer_traefik:8080 no próprio cluster, onde o IP público não responde):
//   TRAEFIK_<NOME>_PUBLIC_URL: endereço público exibido no card; o IP público sai do DNS dele.
//   TRAEFIK_<NOME>_PUBLIC_IP: IP(s) público(s) explícitos (têm precedência sobre o DNS da URL pública).
// TRAEFIK_<NOME>_INSECURE=true: aceita certificado inválido na API daquela instância (ex.: painel
//   *.internal com o TRAEFIK DEFAULT CERT). As demais continuam verificando o TLS.
// TRAEFIK_<NOME>_TLS_HOST: host/IP onde o teste de certificado conecta (ex.: IP interno quando o público,
//   visto daqui, cai em outro equipamento por hairpin NAT). Não muda a API nem o IP comparado com o DNS.
export function parseInstances(env) {
  return (env.TRAEFIK_INSTANCES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const i = entry.indexOf('=');
      const name = entry.slice(0, i).trim();
      const url = entry.slice(i + 1).trim().replace(/\/+$/, '');
      const key = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
      return {
        name,
        url,
        user: env[`TRAEFIK_${key}_USER`] ?? env.TRAEFIK_USER ?? '',
        password: env[`TRAEFIK_${key}_PASSWORD`] ?? env.TRAEFIK_PASSWORD ?? '',
        publicIps: (env[`TRAEFIK_${key}_PUBLIC_IP`] || '').split(',').map((ip) => ip.trim()).filter(Boolean),
        publicUrl: (env[`TRAEFIK_${key}_PUBLIC_URL`] || '').trim().replace(/\/+$/, ''),
        insecure: /^(true|1|yes)$/i.test((env[`TRAEFIK_${key}_INSECURE`] || '').trim()),
        tlsHost: (env[`TRAEFIK_${key}_TLS_HOST`] || '').trim(),
      };
    });
}

async function getJson(inst, path) {
  const headers = {};
  if (inst.user) headers.Authorization = `Basic ${Buffer.from(`${inst.user}:${inst.password}`).toString('base64')}`;
  const res = inst.insecure
    ? await insecureGet(inst.url + path, headers)
    : await fetch(inst.url + path, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Object.assign(new Error(`${path} -> HTTP ${res.status}`), { status: res.status });
  return { body: await res.json(), headers: res.headers };
}

// GET sem verificar o certificado, com a mesma interface usada do Response do fetch
function insecureGet(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, rejectUnauthorized: false, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          json: async () => JSON.parse(text),
          headers: { get: (name) => res.headers[name.toLowerCase()] ?? null },
        });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    req.on('error', reject);
  });
}

async function paginate(inst, path) {
  const all = [];
  let page = 1;
  while (page) {
    const { body, headers } = await getJson(inst, `${path}?per_page=100&page=${page}`);
    all.push(...body);
    page = Number(headers.get('x-next-page')) > page ? Number(headers.get('x-next-page')) : 0;
  }
  return all;
}

export async function fetchRouters(inst) {
  const { body: ver } = await getJson(inst, '/api/version');
  const version = String(ver.Version || '').replace(/^v/, '');
  if (version.startsWith('1.')) {
    const { body } = await getJson(inst, '/api/providers');
    return { version, routers: routersFromV1Providers(body) };
  }
  const [http, tcp] = await Promise.all([
    paginate(inst, '/api/http/routers'),
    paginate(inst, '/api/tcp/routers').catch(() => []),
  ]);
  return { version, routers: [...routersFromV2(http, 'http'), ...routersFromV2(tcp, 'tcp')] };
}
