# Arquitetura e fluxo — routecensus

## Arquitetura

```mermaid
flowchart LR
  U["Navegador"] -->|"HTTPS"| T["Traefik local<br/>(reverse proxy do routecensus)"]
  T -.->|"forwardAuth (opcional)"| AU["Authelia<br/>login + grupo"]
  T -->|"rede web, HTTP :3000<br/>+ headers Remote-*"| A["routecensus<br/>Node 22, sem dependências em runtime"]
  subgraph REMOTO["Instâncias Traefik monitoradas"]
    V1["Traefik v1.x<br/>/api/providers"]
    V3["Traefik v2.x / v3.x<br/>/api/http/routers, /api/tcp/routers"]
  end
  A -->|"HTTPS + Basic Auth"| V1
  A -->|"HTTPS + Basic Auth"| V3
  A -->|"TLS :443 no IP da instância, SNI = endereço"| REMOTO
  A -->|"DNS NS / A / AAAA / CNAME"| R["Resolvers<br/>DNS_SERVERS"]
```

- **Sem estado em disco**: o resultado da última varredura fica em memória; reinício = nova varredura.
- **Config** só por env (`.env`): instâncias, credenciais, resolvers, intervalo, limiar de expiração.
- **Autenticação**: delegada ao proxy (Authelia via `forwardAuth`, opcional); o app só exibe o usuário dos headers `Remote-*`.
- **Ícones dos provedores**: gerados no estágio de build da imagem a partir do simple-icons (`providers.json`).

## Fluxo de uma varredura

```mermaid
sequenceDiagram
  participant S as Agendador ou botão Atualizar
  participant A as App
  participant T as Traefik monitorado
  participant D as DNS
  S->>A: refresh
  loop cada instância em paralelo
    A->>T: GET /api/version
    alt versão 1.x
      A->>T: GET /api/providers
    else versão 2.x ou 3.x
      A->>T: GET /api/http/routers e /api/tcp/routers paginados
    end
    A->>A: extrai Host e HostSNI das regras e agrupa routers por endereço
  end
  loop cada endereço, 16 em paralelo
    A->>D: NS subindo pelos rótulos até achar a zona
    A->>D: A, AAAA, CNAME
    A->>T: handshake TLS no IP da instância com SNI do endereço
    A->>A: classifica cert e mapeia NS para provedor
  end
  A-->>S: tabela com instância, endereço, cert, provedor DNS e destino do DNS
```

## Classificação do certificado

| Status | Significado |
|---|---|
| `emitido` (ok) | cobre o nome, cadeia confiável, mais de `CERT_WARN_DAYS` dias |
| `expirando` | válido, mas vence em até `CERT_WARN_DAYS` dias |
| `não emitido` (default) | Traefik serviu o `TRAEFIK DEFAULT CERT` — ACME não emitiu |
| `inválido` | não cobre o nome, ou cadeia não confiável (autoassinado etc.) |
| `expirado` | data de validade passou |
| `erro` | sem conexão TLS (timeout, recusa) |

O handshake vai ao **IP da instância** (não ao DNS do endereço), então mostra o cert que aquele Traefik
tem para o nome — mesmo que o DNS aponte para outro lugar (coluna "Resolve para").

Quando a instância é acessada por uma URL interna (mesmo cluster, sem *hairpin NAT*), `TRAEFIK_<NOME>_PUBLIC_URL`
informa o endereço público (exibido no card; o IP público sai do DNS dele) e `TRAEFIK_<NOME>_PUBLIC_IP` pode fixar
o IP. O IP público é usado na comparação com o DNS, e o handshake vai ao host da URL interna.

`TRAEFIK_<NOME>_TLS_HOST` sobrescreve o destino do handshake (nos dois casos acima), para quando o IP público
da instância, visto de onde o routecensus roda, cai em outro equipamento (*hairpin NAT* no roteador
compartilhado). A API e a comparação com o DNS não mudam.

A chamada à API valida o certificado da instância. `TRAEFIK_<NOME>_INSECURE=true` desliga essa validação só
para aquela instância (painel interno com o `TRAEFIK DEFAULT CERT`), usando `node:https` com
`rejectUnauthorized: false` no lugar do `fetch`.
