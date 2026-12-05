import { Resolver } from 'node:dns/promises';

// Sufixo do nameserver -> provedor DNS. Ordem importa só quando sufixos se sobrepõem.
const PROVIDERS = [
  ['ns.cloudflare.com', 'Cloudflare'],
  ['awsdns-', 'AWS Route 53'],
  ['googledomains.com', 'Google Domains'],
  ['ns-cloud-', 'Google Cloud DNS'],
  ['azure-dns.', 'Azure DNS'],
  ['domaincontrol.com', 'GoDaddy'],
  ['registrar-servers.com', 'Namecheap'],
  ['dns.br', 'Registro.br'],
  ['registro.br', 'Registro.br'],
  ['ovh.net', 'OVH'],
  ['ovh.ca', 'OVH'],
  ['anycast.me', 'OVH'],
  ['digitalocean.com', 'DigitalOcean'],
  ['linode.com', 'Linode/Akamai'],
  ['hetzner.com', 'Hetzner'],
  ['hetzner.de', 'Hetzner'],
  ['vultr.com', 'Vultr'],
  ['nsone.net', 'NS1'],
  ['dnsimple.com', 'DNSimple'],
  ['dnsmadeeasy.com', 'DNS Made Easy'],
  ['ultradns.', 'UltraDNS'],
  ['akam.net', 'Akamai'],
  ['vercel-dns.com', 'Vercel'],
  ['vercel-dns-', 'Vercel'], // vercel-dns-3.com e afins
  ['netlify.com', 'Netlify'],
  ['name-services.com', 'eNom'],
  ['hostgator.com', 'HostGator'],
  ['hostgator.com.br', 'HostGator'],
  ['locaweb.com.br', 'Locaweb'],
  ['umbler.com', 'Umbler'],
  ['dns-parking.com', 'Hostinger'],
  ['hostinger.', 'Hostinger'],
  ['kinghost.net', 'KingHost'],
  ['uolhost.com.br', 'UOL Host'],
  ['wixdns.net', 'Wix'],
  ['squarespacedns.com', 'Squarespace'],
  ['gandi.net', 'Gandi'],
  ['porkbun.com', 'Porkbun'],
  ['he.net', 'Hurricane Electric'],
  ['zoneedit.com', 'ZoneEdit'],
  ['dreamhost.com', 'DreamHost'],
];
export const PROVIDER_NAMES = [...new Set(PROVIDERS.map(([, name]) => name))];

// https://www.cloudflare.com/ips-v4
const CLOUDFLARE_V4 = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];
const ipToInt = (ip) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;

export function isCloudflareIp(ip) {
  return CLOUDFLARE_V4.some((cidr) => {
    const [net, bits] = cidr.split('/');
    const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return ((ipToInt(ip) & mask) >>> 0) === ((ipToInt(net) & mask) >>> 0);
  });
}

export function providerFromNameservers(ns = []) {
  const names = new Set();
  for (const n of ns) {
    const host = n.toLowerCase().replace(/\.$/, '');
    const hit = PROVIDERS.find(([key]) => (/[-.]$/.test(key) ? host.includes(key) : host === key || host.endsWith(`.${key}`)));
    if (hit) names.add(hit[1]);
  }
  if (names.size) return [...names].join(' + ');
  if (!ns.length) return '';
  // desconhecido: mostra o domínio dos NS (ex.: ns1.empresa.com.br -> empresa.com.br)
  return [...new Set(ns.map((n) => n.toLowerCase().replace(/\.$/, '').split('.').slice(1).join('.')))].join(', ');
}

export function createDns({ servers = [], timeout = 4000 } = {}) {
  const resolver = new Resolver({ timeout, tries: 2 });
  if (servers.length) resolver.setServers(servers);
  const zoneCache = new Map();

  async function nsOf(name) {
    try {
      return await resolver.resolveNs(name);
    } catch {
      return null;
    }
  }

  // Sobe pelos rótulos até achar a zona com NS (a.b.example.com.br -> ... -> example.com.br)
  async function zoneFor(host) {
    const labels = host.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
      const name = labels.slice(i).join('.');
      if (!zoneCache.has(name)) zoneCache.set(name, nsOf(name));
      const ns = await zoneCache.get(name);
      if (ns?.length) return { zone: name, nameservers: ns.sort() };
    }
    return { zone: '', nameservers: [] };
  }

  async function addresses(host) {
    const [v4, v6, cname] = await Promise.all([
      resolver.resolve4(host).catch(() => []),
      resolver.resolve6(host).catch(() => []),
      resolver.resolveCname(host).catch(() => []),
    ]);
    return { a: v4, aaaa: v6, cname: cname[0] || '', cloudflareProxy: v4.length > 0 && v4.every(isCloudflareIp) };
  }

  async function lookup(host) {
    const [{ zone, nameservers }, addrs] = await Promise.all([zoneFor(host), addresses(host)]);
    return { zone, nameservers, provider: providerFromNameservers(nameservers), ...addrs };
  }

  return { lookup, addresses };
}
