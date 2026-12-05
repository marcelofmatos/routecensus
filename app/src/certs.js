import tls from 'node:tls';

const SOON_DAYS = Number(process.env.CERT_WARN_DAYS || 15);

// Classifica o certificado servido para `host`.
export function classifyCert(cert, { host, authorized, authorizationError, now = Date.now() }) {
  if (!cert || !cert.subject) return { status: 'sem-cert', detail: 'nenhum certificado apresentado' };
  const cn = cert.subject.CN || '';
  const validTo = new Date(cert.valid_to);
  const daysLeft = Math.floor((validTo.getTime() - now) / 86_400_000);
  const base = {
    issuer: cert.issuer?.O || cert.issuer?.CN || '',
    subject: cn,
    san: (cert.subjectaltname || '').replace(/DNS:/g, '').split(', ').filter(Boolean),
    validFrom: new Date(cert.valid_from).toISOString(),
    validTo: validTo.toISOString(),
    daysLeft,
  };
  if (/TRAEFIK DEFAULT CERT/i.test(cn)) return { ...base, status: 'default', detail: 'certificado padrão do Traefik (não emitido)' };
  const nameErr = tls.checkServerIdentity(host, cert);
  if (nameErr) return { ...base, status: 'invalido', detail: `não cobre ${host}` };
  if (daysLeft < 0) return { ...base, status: 'expirado', detail: `expirou há ${-daysLeft} dia(s)` };
  if (!authorized) return { ...base, status: 'invalido', detail: authorizationError || 'cadeia não confiável' };
  if (daysLeft <= SOON_DAYS) return { ...base, status: 'expirando', detail: `expira em ${daysLeft} dia(s)` };
  return { ...base, status: 'ok', detail: `válido por ${daysLeft} dia(s)` };
}

// Conecta no IP da instância com SNI = host: mostra o cert que AQUELE Traefik serve, independente do DNS.
export function checkCert(host, { connectTo = host, port = 443, timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: connectTo, port, servername: host, rejectUnauthorized: false, timeout });
    const done = (r) => {
      socket.destroy();
      resolve(r);
    };
    socket.once('secureConnect', () =>
      done(classifyCert(socket.getPeerCertificate(), {
        host,
        authorized: socket.authorized,
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : '',
      })),
    );
    socket.once('timeout', () => done({ status: 'erro', detail: 'timeout na conexão TLS' }));
    socket.once('error', (e) => done({ status: 'erro', detail: e.code || e.message }));
  });
}
