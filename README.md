# routecensus

Censo das rotas de várias instâncias **Traefik** (v1.x, v2.x e v3.x) numa única tela web: lista todos os
endereços com domínio, verifica o **certificado** que cada Traefik serve para eles e identifica o **provedor DNS**
de cada domínio.

Útil para responder rápido: *quais domínios estão em quais balanceadores? algum cert não foi emitido ou vai
expirar? onde está o DNS de cada cliente? o DNS ainda aponta para esta instância?*

Arquitetura e fluxo (diagramas): [docs/ARQUITETURA.md](docs/ARQUITETURA.md)

## O que mostra

- **Instâncias** — cards com indicador **online** (API respondeu), **sem acesso** (erro HTTP, ex.: credencial
  ausente) ou **offline** (sem resposta), versão do Traefik, nº de endereços/routers e IP. Clicar filtra pela instância.
- **Endereço** — cada hostname concreto de `Host(...)`/`HostSNI(...)` (v2/v3) ou `Host:` (v1), agrupando os routers
  que o usam. `HostRegexp` e wildcards são ignorados.
- **Certificado** — emitido / expirando / não emitido (cert default do Traefik) / inválido / expirado / erro, com
  emissor e dias restantes. Certificado válido aparece discreto, com uma régua de validade (escala de 90 dias); só
  os problemas ganham destaque. O handshake TLS vai ao IP da própria instância com SNI do endereço.
- **Provedor DNS** — pelos NS da zona (Cloudflare, Route 53, Azure, GoDaddy, Registro.br, OVH, DigitalOcean…), com
  badge colorido e ícone da marca; desconhecido mostra o domínio dos NS. Chips no topo contam por provedor e filtram.
- **Resolve para** — se o A do endereço aponta para o IP da instância, para o proxy da Cloudflare, outro destino ou
  não resolve. IPs aparecem sempre em fonte monoespaçada, no mesmo formato em toda a tela.
- **Routers** — regra e service de cada router do endereço.

Uma faixa de resumo conta certificados por status, destinos do DNS e provedores; cada item aplica o filtro
correspondente. Filtros por texto, instância, status do cert, provedor e destino do DNS; colunas ordenáveis;
revarredura periódica. Interface em IBM Plex (Sans, Condensed e Mono), embutida na imagem — sem CDN.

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
de autenticação no proxy — `basicAuth` ou `forwardAuth` do Traefik. Chamadas simultâneas a `POST /api/refresh`
reaproveitam a mesma varredura.

### Com Authelia

O `docker-compose.authelia.yml` liga o middleware `authelia@docker` (forward-auth) ao router do app. Ative no `.env`:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.authelia.yml
AUTH_LOGOUT_URL=https://auth.example.com/logout
```

No Authelia: uma regra em `access_control` para o host do app (ex.: `policy: one_factor` com
`subject: ['group:admins']`) e um `session.cookies` cujo domínio cubra o app e o portal. O middleware precisa repassar
`Remote-User`, `Remote-Name`, `Remote-Email` e `Remote-Groups` (`authResponseHeaders`): o cabeçalho mostra
"Logado como" e o link **Sair**. Esses headers servem só para exibição; quem autoriza é o proxy. Com a sessão expirada,
a API responde 401 (o front pede JSON) e a página recarrega, abrindo o login.

A chamada à API do Traefik verifica o certificado, a não ser na instância marcada com `TRAEFIK_<NOME>_INSECURE=true`;
use só em rede confiável, porque a credencial Basic Auth segue sem validar quem responde.

A verificação de certificado conecta com `rejectUnauthorized: false` **de propósito**: o objetivo é inspecionar
inclusive certificados inválidos; nenhum dado é enviado nessa conexão e a validade é avaliada pelo próprio app.

## Configuração (`.env`)

| Variável | Uso |
|---|---|
| `TRAEFIK_INSTANCES` | `nome=url_base,...` (URL do dashboard/API, sem `/dashboard`) |
| `TRAEFIK_USER` / `TRAEFIK_PASSWORD` | Basic Auth padrão |
| `TRAEFIK_<NOME>_USER` / `TRAEFIK_<NOME>_PASSWORD` | sobrescreve por instância (ex.: `TRAEFIK_EDGE_USER`) |
| `TRAEFIK_<NOME>_PUBLIC_URL` | opcional: endereço público da instância, exibido no card, quando a URL é interna (ver abaixo). O IP público sai do DNS dele |
| `TRAEFIK_<NOME>_PUBLIC_IP` | opcional: IP(s) público(s) explícitos, separados por vírgula (têm precedência sobre o DNS da URL pública) |
| `TRAEFIK_<NOME>_INSECURE` | opcional: `true` aceita certificado inválido/autoassinado **na API dessa instância** (ex.: painel `*.internal` com o `TRAEFIK DEFAULT CERT`). As demais continuam verificando o TLS |
| `TRAEFIK_<NOME>_TLS_HOST` | opcional: host/IP onde o **teste de certificado** dessa instância conecta (porta 443, SNI = endereço). Precedência sobre o padrão; não muda a API nem o IP comparado com o DNS (ver abaixo) |
| `DNS_SERVERS` | resolvers para NS/A/CNAME (default `1.1.1.1,8.8.8.8`) |
| `REFRESH_MINUTES` | revarredura automática (default 30, `0` = só manual) |
| `CERT_WARN_DAYS` | limiar de "expirando" (default 15) |
| `IMAGE_TAG` | versão da imagem usada pelo compose |

### Instância no mesmo cluster (URL interna)

Se o routecensus roda no mesmo cluster de uma das instâncias, o IP público dela costuma não responder
de dentro (falta de *hairpin NAT*). Nesse caso aponte a instância para o endereço interno da API e informe
o endereço público à parte:

```env
TRAEFIK_INSTANCES=...,edge=http://balancer_traefik:8080
TRAEFIK_EDGE_PUBLIC_URL=https://traefik.edge.example.com
# opcional, se o DNS do endereço público não servir:
# TRAEFIK_EDGE_PUBLIC_IP=203.0.113.10
```

O card mostra (e linka) o endereço público. O IP público — do DNS da URL pública, ou o informado em
`_PUBLIC_IP` — aparece no card e é comparado com o DNS de cada endereço ("esta instância").
O teste de certificado conecta no host da URL interna (`balancer_traefik:443`), com SNI = endereço.
Em Swarm, a variável precisa constar no `environment:` do serviço.

### Instância vizinha atrás do mesmo roteador (`_TLS_HOST`)

Se o routecensus roda numa rede que compartilha o roteador com outra instância, o IP público dela, visto de
dentro, pode cair no próprio roteador (*hairpin NAT*): a API até responde, mas o teste de certificado recebe o
certificado do roteador e todos os endereços aparecem como `invalido`. Aponte só o teste para um endereço
alcançável direto (ex.: IP interno do nó onde o Traefik publica a 443):

```env
TRAEFIK_EDGE_TLS_HOST=10.0.0.19
```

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
