# routecensus

Censo das rotas de várias instâncias **Traefik** (v1.x, v2.x e v3.x) numa única tela web: lista todos os
endereços com domínio, verifica o **certificado** que cada Traefik serve para eles e identifica o **provedor DNS**
de cada domínio.

Útil para responder rápido: *quais domínios estão em quais balanceadores? algum cert não foi emitido ou vai
expirar? onde está o DNS de cada cliente? o DNS ainda aponta para esta instância?*

Arquitetura e fluxo (diagramas): [docs/ARQUITETURA.md](docs/ARQUITETURA.md)

## O que mostra

- **Instâncias** — cards com versão do Traefik, nº de routers/endereços e erros de API (ex.: credencial ausente).
- **Endereço** — cada hostname concreto de `Host(...)`/`HostSNI(...)` (v2/v3) ou `Host:` (v1), agrupando os routers
  que o usam. `HostRegexp` e wildcards são ignorados.
- **Certificado** — emitido / expirando / não emitido (cert default do Traefik) / inválido / expirado / erro, com
  emissor e dias restantes. O handshake TLS vai ao IP da própria instância com SNI do endereço.
- **Provedor DNS** — pelos NS da zona (Cloudflare, Route 53, Azure, GoDaddy, Registro.br, OVH, DigitalOcean…), com
  badge colorido e ícone da marca; desconhecido mostra o domínio dos NS. Chips no topo contam por provedor e filtram.
- **Resolve para** — se o A do endereço aponta para o IP da instância, para o proxy da Cloudflare, outro destino ou
  não resolve.
- **Routers** — regra e service de cada router do endereço.

Filtros por texto, instância, status do cert, provedor e destino do DNS; colunas ordenáveis; revarredura periódica.

## Início rápido

```bash
cp .env.example .env          # preencha TRAEFIK_INSTANCES e as credenciais
docker compose up -d          # usa ghcr.io/marcelofmatos/routecensus:${IMAGE_TAG}
docker compose logs -f app    # 1ª linha = versão; depois o resultado de cada varredura
```

O `docker-compose.yml` assume um Traefik com rede externa `web` e `defaultRule` gerando o host. Sem Traefik,
descomente `ports: ["3000:3000"]` (e remova a rede `web`) ou rode direto:

```bash
docker run -d --env-file .env -p 3000:3000 ghcr.io/marcelofmatos/routecensus:latest
```

As instâncias monitoradas precisam ter a **API** habilitada (`api.dashboard`/`--api`), normalmente atrás de Basic Auth.

## Segurança

O routecensus **não tem autenticação própria**. A interface expõe o inventário de domínios, regras e services das
instâncias (nunca as credenciais, que ficam só no `.env` do servidor). Fora de uma rede confiável, publique-o atrás
de autenticação no proxy — `basicAuth` ou `forwardAuth` (Authelia, oauth2-proxy…) do Traefik; há um exemplo
comentado no `docker-compose.yml`. Chamadas simultâneas a `POST /api/refresh` reaproveitam a mesma varredura.

A verificação de certificado conecta com `rejectUnauthorized: false` **de propósito**: o objetivo é inspecionar
inclusive certificados inválidos; nenhum dado é enviado nessa conexão e a validade é avaliada pelo próprio app.

## Configuração (`.env`)

| Variável | Uso |
|---|---|
| `TRAEFIK_INSTANCES` | `nome=url_base,...` (URL do dashboard/API, sem `/dashboard`) |
| `TRAEFIK_USER` / `TRAEFIK_PASSWORD` | Basic Auth padrão |
| `TRAEFIK_<NOME>_USER` / `TRAEFIK_<NOME>_PASSWORD` | sobrescreve por instância (ex.: `TRAEFIK_EDGE_USER`) |
| `DNS_SERVERS` | resolvers para NS/A/CNAME (default `1.1.1.1,8.8.8.8`) |
| `REFRESH_MINUTES` | revarredura automática (default 30, `0` = só manual) |
| `CERT_WARN_DAYS` | limiar de "expirando" (default 15) |
| `IMAGE_TAG` | versão da imagem usada pelo compose |

## Provedores DNS e ícones

Os ícones e cores vêm do [simple-icons](https://simpleicons.org) (versão fixada em `app/package.json`); marcas
ausentes lá usam sigla + cor definidas em `app/src/brands.js`. O `providers.json` é gerado no **estágio de build** da
imagem (`npm run icons`), então a imagem final não leva `node_modules`.

Para um provedor novo: adicionar o sufixo dos NS em `PROVIDERS` (`app/src/dns.js`) **e** o visual em `BRANDS`
(`app/src/brands.js`) — um teste falha se faltar o visual.

## Desenvolvimento

```bash
docker run --rm -v "$PWD/app":/app -w /app node:22-alpine npm test
```

Sem dependências em runtime (só `node:` built-ins). `simple-icons` é devDependency do build.

## Versionamento

SemVer, com `latest` sempre na última versão. Releases saem pelo workflow
**🚀 Release and build** (Actions → *Run workflow* → patch / minor / major): roda os testes, cria a tag e o
release no GitHub e publica a imagem no GHCR com as tags `X.Y.Z`, `X.Y`, `X` e `latest`.

```bash
gh workflow run release-and-build.yml -f version_type=minor
```

Rollback: `IMAGE_TAG=<anterior>` no `.env` e `docker compose up -d` (sem `--build`).

## Estrutura

```
app/                 Dockerfile, src/, public/, scripts/, test/
docs/ARQUITETURA.md  diagramas de arquitetura e fluxo
docker-compose.yml   .env.example
```

## Licença

[MIT](LICENSE)
