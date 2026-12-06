import { fetchRouters } from './traefik.js';
import { isIP } from 'node:net';
import { checkCert } from './certs.js';

export async function instanceIps(url, dns) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  return isIP(host) ? [host] : (await dns.addresses(host)).a;
}

// ip: IPs públicos da instância (comparados com o DNS de cada endereço).
// tlsHost: onde o teste de certificado conecta — o próprio IP, ou o host da URL interna quando a
// instância tem IP/URL pública (TRAEFIK_<NOME>_PUBLIC_IP/_URL), porque o público não é alcançável daqui.
// TRAEFIK_<NOME>_TLS_HOST (inst.tlsHost) tem precedência sobre os dois casos.
export async function instanceTarget(inst, dns) {
  if (inst.publicIps?.length || inst.publicUrl) {
    const ip = inst.publicIps?.length ? inst.publicIps : await instanceIps(inst.publicUrl, dns);
    return { ip, tlsHost: inst.tlsHost || new URL(inst.url).hostname.replace(/^\[|\]$/g, '') };
  }
  const ip = await instanceIps(inst.url, dns);
  return { ip, tlsHost: inst.tlsHost || ip[0] || '' };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Agrupa routers por hostname (um endereço pode ter vários routers: path, customer, redirect...)
export function groupByHost(instanceName, routers) {
  const byHost = new Map();
  for (const r of routers) {
    for (const host of r.hosts) {
      if (!byHost.has(host)) {
        byHost.set(host, { instance: instanceName, host, routers: [], certResolvers: new Set(), tls: false, enabled: false });
      }
      const e = byHost.get(host);
      e.routers.push({ name: r.name, rule: r.rule, service: r.service, entryPoints: r.entryPoints, status: r.status });
      if (r.certResolver) e.certResolvers.add(r.certResolver);
      e.tls ||= r.tls;
      e.enabled ||= r.status === 'enabled';
    }
  }
  return [...byHost.values()].map((e) => ({ ...e, certResolvers: [...e.certResolvers] }));
}

// online = API respondeu; sem-acesso = respondeu com erro HTTP (ex.: 401); offline = sem resposta
export function instanceState(err) {
  if (!err) return 'online';
  return err.status ? 'sem-acesso' : 'offline';
}

export async function scan(instances, dns, { concurrency = 16 } = {}) {
  const startedAt = new Date().toISOString();
  const instanceResults = await Promise.all(
    instances.map(async (inst) => {
      const { ip, tlsHost } = await instanceTarget(inst, dns);
      try {
        const { version, routers } = await fetchRouters(inst);
        return { name: inst.name, url: inst.url, publicUrl: inst.publicUrl || '', ip, tlsHost, version, ok: true, state: instanceState(null), routers: routers.length, hosts: groupByHost(inst.name, routers) };
      } catch (e) {
        return { name: inst.name, url: inst.url, publicUrl: inst.publicUrl || '', ip, tlsHost, ok: false, state: instanceState(e), error: e.message, routers: 0, hosts: [] };
      }
    }),
  );

  const entries = instanceResults.flatMap((i) => i.hosts.map((h) => ({ ...h, instanceIp: i.ip, tlsHost: i.tlsHost })));
  const rows = await mapLimit(entries, concurrency, async (e) => {
    const d = await dns.lookup(e.host);
    const pointsHere = d.a.some((ip) => e.instanceIp.includes(ip));
    const cert = e.tlsHost
      ? await checkCert(e.host, { connectTo: e.tlsHost })
      : { status: 'erro', detail: 'IP da instância não resolvido' };
    const { instanceIp, tlsHost, ...rest } = e;
    return { ...rest, dns: d, pointsHere, cert };
  });

  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    instances: instanceResults.map(({ hosts, tlsHost, ...i }) => ({ ...i, hosts: hosts.length })),
    rows,
  };
}
