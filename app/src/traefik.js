import { routersFromV1Providers, routersFromV2 } from './rules.js';

// TRAEFIK_INSTANCES="prod=https://traefik.example.com,edge=https://traefik.edge.example.com"
// Credenciais: TRAEFIK_<NOME>_USER / TRAEFIK_<NOME>_PASSWORD, com fallback em TRAEFIK_USER / TRAEFIK_PASSWORD.
// URL interna (ex.: balancer_traefik:8080 no próprio cluster, onde o IP público não responde):
//   TRAEFIK_<NOME>_PUBLIC_URL: endereço público exibido no card; o IP público sai do DNS dele.
//   TRAEFIK_<NOME>_PUBLIC_IP: IP(s) público(s) explícitos (têm precedência sobre o DNS da URL pública).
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
      };
    });
}

async function getJson(inst, path) {
  const headers = {};
  if (inst.user) headers.Authorization = `Basic ${Buffer.from(`${inst.user}:${inst.password}`).toString('base64')}`;
  const res = await fetch(inst.url + path, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Object.assign(new Error(`${path} -> HTTP ${res.status}`), { status: res.status });
  return { body: await res.json(), headers: res.headers };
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
