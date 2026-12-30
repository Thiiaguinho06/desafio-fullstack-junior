# Treino Store

Loja virtual pequena com checkout e pagamento, construída para o desafio
Full Stack Júnior. A pessoa usuária vê os produtos, monta o pedido, informa
nome e e-mail, inicia o pagamento e consulta o estado da transação — com
estados visuais de carregamento, pagamento iniciado, sucesso, cancelamento
e falha, em layout responsivo para celular e desktop.

> **Pagamento simulado (mock), claramente identificado.** Nenhum valor real
> é cobrado. O motivo está na seção [Gateway de pagamento](#gateway-de-pagamento).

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
    paymentGateway.js   Camada de integração com o gateway (mock)
tests/
  api.test.js           Testes automatizados da API
docs/
  openapi.yaml          Documentação dos endpoints (OpenAPI 3)
```

Separação de responsabilidades: o frontend só conversa com a API; as regras
de negócio ficam em `services/`; a integração com o gateway fica isolada
atrás de uma interface (`createPayment` / `getPaymentStatus`), então trocar
o mock por um gateway real não muda o restante do sistema.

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
| `PAYMENT_GATEWAY` | `mock` | Gateway ativo. Hoje só `mock` está implementado |
| `GATEWAY_API_KEY` | *(vazio)* | Credencial do gateway real, quando houver sandbox |
| `GATEWAY_WEBHOOK_SECRET` | *(vazio)* | Segredo exigido no header `X-Webhook-Secret` do webhook |

## Gateway de pagamento

O edital pede Pagsmile ou Juntos Se Faz em sandbox, e permite simulação
documentada quando não há acesso às credenciais. Pesquisei a documentação
pública das duas:

- **Pagsmile** (https://www.pagsmile.com/pt/ e docs oficiais): o sandbox
  exige conta no portal Banking, chaves AK/SK geradas no Developer Center
  (Test credentials), requisições assinadas com HMAC-SHA256 e IP do
  servidor na allowlist da credencial — allowlist vazia nega tudo. Não há
  chaves de teste públicas.
- **Juntos Se Faz** (https://www.juntosefaz.com.br/gateway): o ambiente
  staging existe (API REST simulada, sem dinheiro real), mas o acesso é
  por conta criada na plataforma + ativação + token de staging próprio
  (Bearer). Não há token público de teste.

Como nenhuma das duas libera credencial de teste de forma imediata e
autônoma, implementei a **simulação (mock)** permitida pelo edital, atrás
da camada de integração em `src/services/paymentGateway.js`, com a mesma
interface que um adaptador real usaria. Com credenciais de sandbox em mãos,
basta criar a classe do adaptador lendo `GATEWAY_API_KEY` do ambiente e
selecioná-la em `createGateway()` — pedidos, webhook, idempotência e
frontend não mudam. Nenhuma cobrança foi feita neste projeto.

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

9 testes automatizados da API (banco em memória, sem tocar em dados
reais): listagem, criação de pedido com total do servidor, validações,
fluxo completo até `paid`, idempotência, pagamento recusado, webhook
duplicado e `404`.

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
  9 testes automatizados rodados até passarem. As decisões técnicas
  (stack, SQLite, mock atrás de camada de integração, idempotência,
  estados de mão única) estão documentadas neste README para serem
  explicadas em entrevista.

## Links

- Frontend hospedado: *(ainda não publicado)*
- API hospedada: *(ainda não publicada — roda local com `npm start`)*
