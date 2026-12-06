import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostsFromV1Rule, hostsFromV2Rule, routersFromV1Providers, routersFromV2 } from '../src/rules.js';
import { providerFromNameservers, isCloudflareIp } from '../src/dns.js';
import { classifyCert } from '../src/certs.js';
import { parseInstances } from '../src/traefik.js';
import { groupByHost, instanceIps, instanceState, instanceTarget } from '../src/scan.js';

test('v1: Host com vários domínios e path', () => {
  assert.deepEqual(hostsFromV1Rule('Host:a.example.com,pac.interop.com.br;PathPrefixStrip:/grafana'), ['a.example.com', 'pac.interop.com.br']);
});

test('v1: HostRegexp é ignorado', () => {
  assert.deepEqual(hostsFromV1Rule('HostRegexp:{catchall:.*.complemento.net.br}'), []);
});

test('v2/v3: Host com OR, AND, vários args e HostSNI', () => {
  assert.deepEqual(
    hostsFromV2Rule('Host(`A.example.com`) || (Host(`b.example.com`, "c.example.com") && PathPrefix(`/x`))'),
    ['a.example.com', 'b.example.com', 'c.example.com'],
  );
  assert.deepEqual(hostsFromV2Rule('HostSNI(`db.example.com`)'), ['db.example.com']);
  assert.deepEqual(hostsFromV2Rule('HostSNI(`*`)'), []);
  assert.deepEqual(hostsFromV2Rule('PathPrefix(`/api`)'), []);
});

test('v1: providers -> routers normalizados', () => {
  const r = routersFromV1Providers({
    ACME: {},
    docker: { frontends: { fe1: { entryPoints: ['https', 'http'], backend: 'be1', routes: { r: { rule: 'Host:x.example.com' } } } } },
  });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].hosts, ['x.example.com']);
  assert.equal(r[0].tls, true);
  assert.equal(r[0].service, 'be1');
});

test('v3: routers com tls.domains e certResolver', () => {
  const [r] = routersFromV2([{ name: 'a@docker', rule: 'Host(`a.example.com`)', tls: { certResolver: 'le', domains: [{ main: 'b.example.com', sans: ['*.example.com'] }] }, status: 'enabled' }]);
  assert.deepEqual(r.hosts, ['a.example.com', 'b.example.com']);
  assert.equal(r.certResolver, 'le');
});

test('groupByHost junta routers do mesmo endereço', () => {
  const g = groupByHost('c1', [
    { name: 'r1', hosts: ['a.example.com'], rule: '', service: 's', entryPoints: [], status: 'enabled', tls: true, certResolver: 'le' },
    { name: 'r2', hosts: ['a.example.com', 'b.example.com'], rule: '', service: 's', entryPoints: [], status: 'disabled', tls: false, certResolver: '' },
  ]);
  assert.equal(g.length, 2);
  const a = g.find((x) => x.host === 'a.example.com');
  assert.equal(a.routers.length, 2);
  assert.deepEqual(a.certResolvers, ['le']);
  assert.equal(a.enabled, true);
  assert.equal(g.find((x) => x.host === 'b.example.com').enabled, false);
});

test('provedor DNS pelos nameservers', () => {
  assert.equal(providerFromNameservers(['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com']), 'Cloudflare');
  assert.equal(providerFromNameservers(['ns-123.awsdns-15.com']), 'AWS Route 53');
  assert.equal(providerFromNameservers(['a.dns.br', 'b.dns.br']), 'Registro.br');
  assert.equal(providerFromNameservers(['ns13.domaincontrol.com']), 'GoDaddy');
  assert.equal(providerFromNameservers(['dns11.ovh.net', 'ns11.ovh.net']), 'OVH');
  assert.equal(providerFromNameservers(['ns1.dreamhost.com', 'ns2.dreamhost.com']), 'DreamHost');
  assert.equal(providerFromNameservers(['ns1.vercel-dns.com', 'ns2.vercel-dns.com']), 'Vercel');
  assert.equal(providerFromNameservers(['ns1.vercel-dns-3.com', 'ns2.vercel-dns-3.com']), 'Vercel');
  assert.equal(providerFromNameservers(['ns1.the.net']), 'the.net'); // não confunde com he.net
  assert.equal(providerFromNameservers(['ns1.empresa.com.br', 'ns2.empresa.com.br']), 'empresa.com.br');
  assert.equal(providerFromNameservers([]), '');
});

const now = Date.parse('2026-12-01T00:00:00Z');
const cert = (o = {}) => ({
  subject: { CN: 'a.example.com' }, issuer: { O: "Let's Encrypt" }, subjectaltname: 'DNS:a.example.com',
  valid_from: 'Nov  1 00:00:00 2026 GMT', valid_to: 'Jan 30 00:00:00 2027 GMT', ...o,
});

test('cert válido', () => {
  const c = classifyCert(cert(), { host: 'a.example.com', authorized: true, now });
  assert.equal(c.status, 'ok');
  assert.equal(c.issuer, "Let's Encrypt");
});

test('cert default do Traefik = não emitido', () => {
  const c = classifyCert(cert({ subject: { CN: 'TRAEFIK DEFAULT CERT' }, subjectaltname: '' }), { host: 'a.example.com', authorized: false, now });
  assert.equal(c.status, 'default');
});

test('cert de outro nome / expirando / expirado / não confiável', () => {
  assert.equal(classifyCert(cert(), { host: 'b.example.com', authorized: true, now }).status, 'invalido');
  assert.equal(classifyCert(cert({ valid_to: 'Dec 10 00:00:00 2026 GMT' }), { host: 'a.example.com', authorized: true, now }).status, 'expirando');
  assert.equal(classifyCert(cert({ valid_to: 'Nov 10 00:00:00 2026 GMT' }), { host: 'a.example.com', authorized: false, now }).status, 'expirado');
  assert.equal(classifyCert(cert(), { host: 'a.example.com', authorized: false, authorizationError: 'SELF_SIGNED', now }).status, 'invalido');
});

test('parseInstances com credencial padrão e por instância', () => {
  const list = parseInstances({
    TRAEFIK_INSTANCES: 'c11=https://b.c11.example.com/, c14=https://t.c14.example.com',
    TRAEFIK_USER: 'admin', TRAEFIK_PASSWORD: 'p', TRAEFIK_C14_USER: 'other', TRAEFIK_C14_PASSWORD: 'q',
  });
  assert.deepEqual(list, [
    { name: 'c11', url: 'https://b.c11.example.com', user: 'admin', password: 'p', publicIps: [], publicUrl: '', insecure: false, tlsHost: '' },
    { name: 'c14', url: 'https://t.c14.example.com', user: 'other', password: 'q', publicIps: [], publicUrl: '', insecure: false, tlsHost: '' },
  ]);
});

test('parseInstances lê IP público por instância (TRAEFIK_<NOME>_PUBLIC_IP)', () => {
  const [inst] = parseInstances({ TRAEFIK_INSTANCES: 'c14=http://balancer_traefik:8080', TRAEFIK_C14_PUBLIC_IP: ' 1.2.3.4, 1.2.3.5 ' });
  assert.deepEqual(inst.publicIps, ['1.2.3.4', '1.2.3.5']);
});

test('parseInstances lê URL pública por instância (TRAEFIK_<NOME>_PUBLIC_URL)', () => {
  const [inst] = parseInstances({ TRAEFIK_INSTANCES: 'c14=http://balancer_traefik:8080', TRAEFIK_C14_PUBLIC_URL: 'https://traefik.c14.example.com/' });
  assert.equal(inst.publicUrl, 'https://traefik.c14.example.com');
});

test('alvo da instância com URL pública: IP vem do DNS do nome público e TLS pelo endereço interno', async () => {
  const asked = [];
  const dns = { addresses: async (h) => { asked.push(h); return { a: ['5.6.7.8'] }; } };
  assert.deepEqual(
    await instanceTarget({ url: 'http://balancer_traefik:8080', publicIps: [], publicUrl: 'https://traefik.c14.example.com' }, dns),
    { ip: ['5.6.7.8'], tlsHost: 'balancer_traefik' },
  );
  assert.deepEqual(asked, ['traefik.c14.example.com']);
});

test('IP público informado tem precedência sobre o DNS da URL pública', async () => {
  const dns = { addresses: async () => { throw new Error('não deve consultar o DNS'); } };
  assert.deepEqual(
    (await instanceTarget({ url: 'http://balancer_traefik:8080', publicIps: ['1.2.3.4'], publicUrl: 'https://traefik.c14.example.com' }, dns)).ip,
    ['1.2.3.4'],
  );
});

test('alvo da instância sem IP público: IP do DNS e TLS nesse IP', async () => {
  const dns = { addresses: async () => ({ a: ['9.9.9.9'] }) };
  assert.deepEqual(await instanceTarget({ url: 'https://balancer.example.com', publicIps: [] }, dns), { ip: ['9.9.9.9'], tlsHost: '9.9.9.9' });
  assert.deepEqual(await instanceTarget({ url: 'https://none.example.com', publicIps: [] }, { addresses: async () => ({ a: [] }) }), { ip: [], tlsHost: '' });
});

test('alvo da instância com IP público: compara pelo IP público e testa TLS pelo endereço interno', async () => {
  const dns = { addresses: async () => { throw new Error('não deve consultar o DNS'); } };
  assert.deepEqual(
    await instanceTarget({ url: 'http://balancer_traefik:8080', publicIps: ['1.2.3.4'] }, dns),
    { ip: ['1.2.3.4'], tlsHost: 'balancer_traefik' },
  );
});

test('detecta IP do proxy Cloudflare', () => {
  assert.equal(isCloudflareIp('104.21.14.170'), true);
  assert.equal(isCloudflareIp('172.67.160.21'), true);
  assert.equal(isCloudflareIp('5.161.199.134'), false);
});

test('IP da instância: IP literal na URL não passa pelo DNS', async () => {
  const dns = { addresses: async () => ({ a: ['9.9.9.9'] }) };
  assert.deepEqual(await instanceIps('http://127.0.0.1:8080', dns), ['127.0.0.1']);
  assert.deepEqual(await instanceIps('https://balancer.example.com', dns), ['9.9.9.9']);
});

test('todo provedor detectado tem visual (ícone ou sigla + cor)', async () => {
  const { PROVIDER_NAMES } = await import('../src/dns.js');
  const { BRANDS } = await import('../src/brands.js');
  for (const name of PROVIDER_NAMES) {
    const b = BRANDS[name];
    assert.ok(b, `sem visual para ${name}`);
    assert.ok(b.slug || (/^[0-9A-F]{6}$/i.test(b.hex) && b.abbr), `visual incompleto para ${name}`);
  }
});

test('estado da instância: online, sem acesso (erro HTTP) ou offline (sem resposta)', () => {
  assert.equal(instanceState(null), 'online');
  assert.equal(instanceState(Object.assign(new Error('/api/version -> HTTP 401'), { status: 401 })), 'sem-acesso');
  assert.equal(instanceState(new TypeError('fetch failed')), 'offline');
  assert.equal(instanceState(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), 'offline');
});

test('parseInstances lê o alvo do teste de certificado (TRAEFIK_<NOME>_TLS_HOST)', () => {
  const [inst] = parseInstances({ TRAEFIK_INSTANCES: 'c15=https://t.c15.example.com', TRAEFIK_C15_TLS_HOST: ' 10.0.0.19 ' });
  assert.equal(inst.tlsHost, '10.0.0.19');
});

test('TLS_HOST define onde o certificado é testado, sem mudar o IP comparado com o DNS', async () => {
  const dns = { addresses: async () => ({ a: ['9.9.9.9'] }) };
  assert.deepEqual(
    await instanceTarget({ url: 'https://t.c15.example.com', publicIps: [], tlsHost: '10.0.0.19' }, dns),
    { ip: ['9.9.9.9'], tlsHost: '10.0.0.19' },
  );
  assert.deepEqual(
    await instanceTarget({ url: 'http://balancer_traefik:8080', publicIps: ['1.2.3.4'], tlsHost: '10.0.0.19' }, dns),
    { ip: ['1.2.3.4'], tlsHost: '10.0.0.19' },
  );
});
