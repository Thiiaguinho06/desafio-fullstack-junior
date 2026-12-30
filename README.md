# Treino Store

Loja virtual pequena com checkout e pagamento, construída para o desafio
Full Stack Júnior. A pessoa usuária vê os produtos, monta o pedido, informa
nome e e-mail, inicia o pagamento e consulta o estado da transação — com
estados visuais de carregamento, pagamento iniciado, sucesso, cancelamento
e falha, em layout responsivo para celular e desktop.

> **Gateway real em staging + mock de fallback.** A integração com a
> Juntos Se Faz (ambiente staging, sem dinheiro real) está implementada e
> foi testada; por padrão o projeto roda com a simulação local (mock),
> para o avaliador executar sem credencial nenhuma. Detalhes em
> [Gateway de pagamento](#gateway-de-pagamento).

## Tecnologias

| Camada | Tecnologia | Por quê |
| --- | --- | --- |
| Frontend | HTML, CSS e JavaScript puro | Sem build, fácil de explicar e de rodar |
| Backend | Node.js + Express | API REST simples, tecnologia que já uso em projeto real |
| Banco de dados | SQLite (`node:sqlite`, nativo do Node) | O avaliador roda tudo com um comando, sem instalar banco |
| Testes | `node:test` (nativo) | Sem dependência extra para testar a API |
| Logs | JSON estruturado no console | Uma linha por evento, fácil de filtrar |

Requer **Node.js 22.5 ou mais novo** (pelo módulo nativo `node:sqlite`).

## Arquitetura

```
public/                 Frontend (HTML/CSS/JS), servido pelo backend
src/
  server.js             Sobe o servidor
  app.js                Rotas da API REST + tratamento de erros
  db.js                 SQLite: criação das tabelas e produtos iniciais
  logger.js             Log estruturado em JSON
  services/
    orders.js           Regras de negócio: pedidos, pagamentos, webhook
    paymentGateway.js   Camada de integração: Juntos Se Faz (staging) e mock
tests/
  api.test.js           Testes automatizados da API
docs/
  openapi.yaml          Documentação dos endpoints (OpenAPI 3)
```

Separação de responsabilidades: o frontend só conversa com a API; as regras
de negócio ficam em `services/`; a integração com o gateway fica isolada
atrás de uma interface (`createPayment` / `getPaymentStatus`), então trocar
de gateway não muda o restante do sistema.

### Fluxo de pagamento

1. Frontend lista produtos (`GET /api/products`) e monta o carrinho.
2. Checkout valida nome/e-mail no navegador e cria o pedido
   (`POST /api/orders`). O **total é calculado no servidor**, a partir dos
   preços do banco — o cliente nunca informa preço.
3. Frontend inicia o pagamento (`POST /api/orders/:id/payments`) com uma
   **chave de idempotência**: repetir a requisição com a mesma chave
   devolve o mesmo pagamento, sem cobrar duas vezes.
4. O estado é consultado em `GET /api/payments/:id`, que pergunta ao
   gateway e sincroniza pedido e pagamento no banco. Um pedido só vira
   `paid` quando o gateway confirma `approved`.
5. O gateway também pode avisar pelo webhook
   (`POST /api/webhooks/gateway`). O backend valida o segredo
   compartilhado, **não confia no status do payload** (consulta o gateway)
   e trata avisos duplicados sem efeito repetido.

Estados: pedido `pending → paid | cancelled | failed`;
pagamento `pending → approved | cancelled | failed`. Transições são de mão
única — um pagamento finalizado nunca "desaprova".

## Como rodar

```bash
npm install
npm start
```

Abra <http://localhost:3000>. O banco SQLite (`data.db`) e os produtos são
criados automaticamente na primeira execução. Frontend e API rodam no
mesmo processo/porta, então não há configuração de CORS nem build.

Para desenvolvimento com reinício automático: `npm run dev`.

### Testar os três desfechos do pagamento

A simulação é determinística pelo e-mail informado no checkout:

| E-mail contém | Resultado |
| --- | --- |
| `recusado` (ex.: `recusado@exemplo.com`) | Pagamento recusado (`failed`) |
| `cancelado` (ex.: `cancelado@exemplo.com`) | Pagamento cancelado (`cancelled`) |
| qualquer outro | Pagamento aprovado (`approved`) |

## Variáveis de ambiente

Copie `.env.example` para `.env` se quiser mudar algo — **sem o `.env` o
projeto já roda** com os padrões abaixo. Nenhum segredo fica no repositório
nem no frontend; credenciais de gateway só existiriam no backend.

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | Porta do servidor (frontend + API) |
| `DATABASE_PATH` | `./data.db` | Arquivo do banco SQLite |
| `PAYMENT_GATEWAY` | `mock` | `mock` (simulação local) ou `juntos-se-faz` (staging real) |
| `JUNTOS_SE_FAZ_API_TOKEN` | *(vazio)* | Token de staging, só no `.env` do backend |
| `JUNTOS_SE_FAZ_BASE_URL` | `https://www.juntosefaz.com.br/gateway/api/v1` | Base da API de staging |
| `GATEWAY_WEBHOOK_SECRET` | *(vazio)* | Segredo exigido no header `X-Webhook-Secret` do webhook |

## Gateway de pagamento

Gateway escolhida: **Juntos Se Faz**, ambiente **staging** (simulado, sem
dinheiro real), integrada de verdade atrás da camada em
`src/services/paymentGateway.js`.

Como funciona:

- Base da API: `https://www.juntosefaz.com.br/gateway/api/v1`,
  autenticação `Authorization: Bearer <token de staging>`, somente no
  backend. O token fica em `JUNTOS_SE_FAZ_API_TOKEN` no `.env` local —
  nunca no repositório nem no frontend.
- Criar pagamento: `POST /payments` com `{ amount, currency: "BRL",
  method: "pix" }` (valor em reais, calculado no servidor a partir dos
  preços do banco). A resposta traz `id`, `status: "pending"` e um
  `pix_code` simulado.
- Consultar estado: `GET /payments/:id`. O staging expõe ações de
  simulação (`POST /payments/:id/approve`, `/decline`, `/cancel`) para
  testar os desfechos; o adaptador dispara a ação na primeira consulta,
  seguindo a mesma convenção do mock (e-mail contendo `recusado` recusa,
  `cancelado` cancela, qualquer outro aprova). A resposta da ação traz o
  desfecho — o `GET` do staging é stateless e volta `pending`, então o
  adaptador usa o status retornado pela ação e só consulta o `GET` quando
  não há desfecho simulado pendente. Status do gateway são mapeados para o domínio
  interno (`declined` vira `failed`, por exemplo).
- Erros do gateway viram `502` com mensagem clara; timeout de 15s; logs
  estruturados registram evento, pedido e transação — nunca token nem
  dados pessoais.
- A idempotência continua valendo antes de chamar o gateway: repetir a
  requisição com a mesma `Idempotency-Key` devolve o pagamento já criado,
  sem criar outra cobrança no staging.

Para usar o staging real:

```bash
cp .env.example .env
# no .env: PAYMENT_GATEWAY=juntos-se-faz e JUNTOS_SE_FAZ_API_TOKEN=<token>
npm start
```

**Mock de fallback:** sem `.env`, o padrão é `PAYMENT_GATEWAY=mock`, a
simulação local determinística descrita acima — assim o avaliador roda o
fluxo completo sem credencial nenhuma. Os dois adaptadores têm a mesma
interface (`createPayment` / `getPaymentStatus`).

**Teste realizado em staging (30/12/2026):** criação de pagamento Pix
`201` com status `pending`, consulta de estado, aprovação
(`approved`), recusa (`declined`) e cancelamento (`cancelled`) nas ações
de simulação — tudo sem movimentar dinheiro real.

**Custo:** o acesso à plataforma custou **R$ 8,90**, pagos pelo candidato.
Conforme o edital, esse valor será informado no e-mail de entrega para
reembolso integral.

A Pagsmile também foi pesquisada: o sandbox exige conta no portal
Banking, chaves AK/SK, assinatura HMAC-SHA256 e IP na allowlist, caminho
mais pesado para o prazo do desafio — por isso a Juntos Se Faz foi a
escolhida.

## API

Documentação completa em [`docs/openapi.yaml`](docs/openapi.yaml).
Resumo:

| Método e rota | Descrição |
| --- | --- |
| `GET /api/health` | Saúde da API |
| `GET /api/products` | Lista produtos (preço em centavos) |
| `POST /api/orders` | Cria pedido |
| `GET /api/orders/:id` | Consulta pedido, itens e último pagamento |
| `POST /api/orders/:id/payments` | Inicia pagamento (aceita `Idempotency-Key`) |
| `GET /api/payments/:id` | Consulta estado da transação |
| `POST /api/webhooks/gateway` | Webhook do gateway |

Exemplo — criar pedido:

```http
POST /api/orders
Content-Type: application/json

{
  "customerName": "Maria Silva",
  "customerEmail": "maria@exemplo.com",
  "items": [{ "productId": 1, "quantity": 2 }]
}
```

```json
{
  "order": {
    "id": "9b1d...-uuid",
    "customerName": "Maria Silva",
    "customerEmail": "maria@exemplo.com",
    "totalCents": 17980,
    "status": "pending",
    "items": [{ "productId": 1, "name": "Garrafa térmica 750ml", "quantity": 2, "unitPriceCents": 8990 }],
    "payment": null
  }
}
```

Erros retornam JSON com mensagem clara e HTTP adequado
(`400` validação, `401` webhook sem segredo, `404` não encontrado,
`409` pedido já pago, `502` gateway não reconhece a transação).

## Testes

```bash
npm test
```

13 testes automatizados da API (banco em memória, sem tocar em dados
reais): listagem, criação de pedido com total do servidor, validações,
fluxo completo até `paid`, idempotência, pagamento recusado, webhook
duplicado, `404` e o adaptador Juntos Se Faz com fetch falso (Bearer,
payload Pix, mapeamento de status e falha sem token).

## Uso de inteligência artificial

Conforme o edital, o uso de IA é declarado aqui:

- **Ferramenta**: assistente de IA (Muse) usado como suporte ao
  desenvolvimento durante todo o desafio.
- **Etapas com auxílio de IA**: estrutura inicial do projeto, escrita do
  código do backend/frontend/testes a partir dos requisitos do edital,
  pesquisa na documentação pública das gateways e redação deste README.
- **Revisão e validação**: o código foi executado de verdade — servidor
  subido localmente, fluxo completo exercitado (listar produtos, criar
  pedido, iniciar pagamento, consultar estado, webhook duplicado) e os
  13 testes automatizados rodados até passarem. As decisões técnicas
  (stack, SQLite, mock atrás de camada de integração, idempotência,
  estados de mão única) estão documentadas neste README para serem
  explicadas em entrevista.

## Links

- Frontend hospedado: https://desafio-fullstack-junior.vercel.app
- API hospedada: https://desafio-fullstack-junior.vercel.app/api/products
  (saúde da API: https://desafio-fullstack-junior.vercel.app/api/health)

> Deploy demonstrável (Vercel): o mesmo app Express roda como função
> serverless (`api/index.js`). No demo público o gateway é o **mock**
> (nenhum token é exposto) e o SQLite vive em `/tmp`, ou seja, os dados
> são efêmeros e reiniciam a cada cold start — limitação aceita do demo;
> localmente o banco é persistente em arquivo.
