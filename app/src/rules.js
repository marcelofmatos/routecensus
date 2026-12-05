// Extração de hostnames das regras de roteamento do Traefik (v1 e v2/v3).

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

function cleanHosts(list) {
  return [...new Set(list.map((h) => h.trim().toLowerCase()).filter((h) => HOSTNAME.test(h)))];
}

// v1: "Host:a.com,b.com;PathPrefix:/x"  (HostRegexp é ignorado: não é um endereço concreto)
export function hostsFromV1Rule(rule = '') {
  const hosts = [];
  for (const part of rule.split(';')) {
    const m = part.match(/^\s*Host\s*:\s*(.+)$/i);
    if (m) hosts.push(...m[1].split(','));
  }
  return cleanHosts(hosts);
}

// v2/v3: "Host(`a.com`) || (Host(`b.com`, `c.com`) && PathPrefix(`/x`))", também HostSNI (TCP)
export function hostsFromV2Rule(rule = '') {
  const hosts = [];
  for (const m of rule.matchAll(/\bHost(?:SNI)?\s*\(([^)]*)\)/g)) {
    for (const a of m[1].matchAll(/[`"']([^`"']+)[`"']/g)) hosts.push(a[1]);
  }
  return cleanHosts(hosts);
}

// /api/providers do v1 -> lista normalizada de routers
export function routersFromV1Providers(providers) {
  const routers = [];
  for (const [provider, data] of Object.entries(providers || {})) {
    for (const [name, fe] of Object.entries(data?.frontends || {})) {
      const rules = Object.values(fe.routes || {}).map((r) => r.rule);
      routers.push({
        name,
        provider,
        rule: rules.join(' | '),
        hosts: cleanHosts(rules.flatMap(hostsFromV1Rule)),
        entryPoints: fe.entryPoints || [],
        service: fe.backend || '',
        certResolver: '',
        tls: (fe.entryPoints || []).some((e) => /https|websecure|443/i.test(e)),
        status: 'enabled',
      });
    }
  }
  return routers;
}

// /api/http/routers (e /api/tcp/routers) do v2/v3 -> lista normalizada
export function routersFromV2(list, kind = 'http') {
  return (list || []).map((r) => ({
    name: r.name,
    provider: r.provider || '',
    rule: r.rule || '',
    hosts: cleanHosts([
      ...hostsFromV2Rule(r.rule),
      ...(r.tls?.domains || []).flatMap((d) => [d.main, ...(d.sans || [])].filter(Boolean)),
    ]),
    entryPoints: r.entryPoints || [],
    service: r.service || '',
    certResolver: r.tls?.certResolver || '',
    tls: Boolean(r.tls),
    status: r.status || 'enabled',
    kind,
  }));
}
