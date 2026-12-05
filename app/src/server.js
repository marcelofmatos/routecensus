const VERSION = process.env.APP_VERSION || 'dev';
console.log(`routecensus ${VERSION} iniciando`);

const { createServer } = await import('node:http');
const { readFile, readdir } = await import('node:fs/promises');
const { parseInstances } = await import('./traefik.js');
const { createDns } = await import('./dns.js');
const { scan } = await import('./scan.js');

const PORT = Number(process.env.PORT || 3000);
const REFRESH_MINUTES = Number(process.env.REFRESH_MINUTES || 30);
const AUTH_LOGOUT_URL = process.env.AUTH_LOGOUT_URL || '';
const instances = parseInstances(process.env);
const dnsServers = (process.env.DNS_SERVERS || '1.1.1.1,8.8.8.8').split(',').map((s) => s.trim()).filter(Boolean);

console.log(`instâncias: ${instances.map((i) => `${i.name}=${i.url}${i.user ? '' : ' (sem credencial)'}${i.insecure ? ' (TLS sem verificação)' : ''}`).join(', ') || 'nenhuma'}`);

let data = null;
let running = null;

function refresh() {
  running ??= scan(instances, createDns({ servers: dnsServers }))
    .then((d) => {
      data = d;
      console.log(`varredura ok: ${d.rows.length} endereços (${d.instances.map((i) => `${i.name}:${i.ok ? i.hosts : 'ERRO ' + i.error}`).join(', ')})`);
    })
    .catch((e) => console.error('varredura falhou:', e))
    .finally(() => (running = null));
  return running;
}

const indexHtml = await readFile(new URL('../public/index.html', import.meta.url));
// gerado no build da imagem (npm run icons); fora dela, sem ícones
const providersJson = await readFile(new URL('../public/providers.json', import.meta.url)).catch(() => '{}');
const faviconSvg = await readFile(new URL('../public/favicon.svg', import.meta.url));
// fontes copiadas no build da imagem; só os arquivos listados aqui são servidos
const fontsDir = new URL('../public/fonts/', import.meta.url);
const fonts = new Map();
for (const f of await readdir(fontsDir).catch(() => [])) if (f.endsWith('.woff2')) fonts.set(`/fonts/${f}`, await readFile(new URL(f, fontsDir)));

// Identidade repassada pelo forward-auth (Authelia: Remote-*). Só para exibição — a autorização é do proxy.
function remoteUser(req) {
  const h = req.headers;
  if (!h['remote-user']) return null;
  return {
    user: h['remote-user'],
    name: h['remote-name'] || h['remote-user'],
    email: h['remote-email'] || '',
    groups: (h['remote-groups'] || '').split(',').map((g) => g.trim()).filter(Boolean),
    logoutUrl: AUTH_LOGOUT_URL,
  };
}

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

createServer(async (req, res) => {
  // sem `new URL`: ele lança em paths como "//" e derrubaria o processo
  const pathname = req.url.split('?')[0];
  if (req.method === 'GET' && pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end(indexHtml);
  }
  if (req.method === 'GET' && pathname === '/providers.json') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end(providersJson);
  }
  if (req.method === 'GET' && (pathname === '/favicon.svg' || pathname === '/favicon.ico')) {
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=86400' });
    return res.end(faviconSvg);
  }
  if (req.method === 'GET' && fonts.has(pathname)) {
    res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=31536000, immutable' });
    return res.end(fonts.get(pathname));
  }
  if (req.method === 'GET' && pathname === '/api/data') return json(res, 200, { version: VERSION, scanning: Boolean(running), user: remoteUser(req), data });
  if (req.method === 'POST' && pathname === '/api/refresh') {
    await refresh();
    return json(res, 200, { version: VERSION, scanning: false, user: remoteUser(req), data });
  }
  if (pathname === '/healthz') return json(res, 200, { ok: true, version: VERSION });
  json(res, 404, { error: 'not found' });
}).listen(PORT, () => console.log(`ouvindo em :${PORT}`));

refresh();
if (REFRESH_MINUTES > 0) setInterval(refresh, REFRESH_MINUTES * 60_000);
