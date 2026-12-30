// Frontend da Treino Store: lista produtos da API, monta o carrinho,
// valida o formulário, cria o pedido, inicia o pagamento e consulta o
// estado da transação. Nenhuma credencial vive aqui — só a API pública.
const cart = new Map(); // productId -> { product, quantity }
let currentPaymentId = null;
let currentOrderId = null;

const brl = (cents) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Algo deu errado. Tente novamente.');
  return data;
}

function renderTotal() {
  let total = 0;
  for (const { product, quantity } of cart.values()) total += product.priceCents * quantity;
  document.getElementById('cart-total').textContent = brl(total);
}

function renderProducts(products) {
  const container = document.getElementById('products');
  container.innerHTML = '';
  for (const product of products) {
    cart.set(product.id, { product, quantity: product.id === 1 ? 1 : 0 });

    const card = document.createElement('article');
    card.className = 'product';
    card.innerHTML = `
      <h3></h3>
      <p></p>
      <span class="price"></span>
      <div class="quantity">
        <button type="button" aria-label="Diminuir quantidade">−</button>
        <output aria-label="Quantidade"></output>
        <button type="button" aria-label="Aumentar quantidade">+</button>
      </div>`;
    card.querySelector('h3').textContent = product.name;
    card.querySelector('p').textContent = product.description;
    card.querySelector('.price').textContent = brl(product.priceCents);

    const output = card.querySelector('output');
    const [minus, plus] = card.querySelectorAll('.quantity button');
    const update = () => {
      output.textContent = cart.get(product.id).quantity;
      renderTotal();
    };
    minus.addEventListener('click', () => {
      const item = cart.get(product.id);
      item.quantity = Math.max(0, item.quantity - 1);
      update();
    });
    plus.addEventListener('click', () => {
      const item = cart.get(product.id);
      item.quantity = Math.min(10, item.quantity + 1);
      update();
    });
    update();
    container.appendChild(card);
  }
}

async function loadProducts() {
  const status = document.getElementById('products-status');
  try {
    const { products } = await api('/api/products');
    status.textContent = '';
    renderProducts(products);
  } catch (err) {
    status.textContent = `Não foi possível carregar os produtos: ${err.message}`;
  }
}

function validateForm(name, email) {
  let valid = true;
  const nameError = document.getElementById('error-name');
  const emailError = document.getElementById('error-email');
  nameError.textContent = name.trim().length >= 2 ? '' : 'Informe seu nome completo.';
  emailError.textContent = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ? ''
    : 'Informe um e-mail válido.';
  if (nameError.textContent || emailError.textContent) valid = false;

  const items = [...cart.values()].filter((i) => i.quantity > 0);
  if (items.length === 0) {
    alert('Escolha pelo menos um produto.');
    valid = false;
  }
  return valid ? items : null;
}

const RESULT_TEXT = {
  pending: ['Pagamento iniciado', 'Estamos aguardando a confirmação do pagamento.'],
  approved: ['Pagamento aprovado ✅', 'Pedido confirmado. Obrigado pela compra!'],
  cancelled: ['Pagamento cancelado', 'A transação foi cancelada e nenhum valor foi cobrado.'],
  failed: ['Pagamento recusado', 'Não foi possível concluir o pagamento. Tente novamente.'],
};

function showResult(state, meta) {
  const box = document.getElementById('payment-result');
  const [title, message] = RESULT_TEXT[state] || RESULT_TEXT.pending;
  box.hidden = false;
  box.dataset.state = state;
  document.getElementById('result-title').textContent = title;
  document.getElementById('result-message').textContent = message;
  document.getElementById('result-meta').textContent = meta;
}

async function checkStatus() {
  if (!currentPaymentId) return;
  const { payment } = await api(`/api/payments/${currentPaymentId}`);
  showResult(payment.status, `Pedido ${currentOrderId} · Pagamento ${currentPaymentId} · Estado: ${payment.status}`);
}

document.getElementById('check-status').addEventListener('click', () => {
  checkStatus().catch((err) => alert(err.message));
});

document.getElementById('checkout-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.getElementById('customer-name').value;
  const email = document.getElementById('customer-email').value;
  const items = validateForm(name, email);
  if (!items) return;

  const button = document.getElementById('pay-button');
  button.disabled = true;
  button.textContent = 'Processando…';
  try {
    // 1) Cria o pedido (o servidor calcula o total a partir do banco).
    const { order } = await api('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customerName: name,
        customerEmail: email,
        items: items.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
      }),
    });
    currentOrderId = order.id;

    // 2) Inicia o pagamento com chave de idempotência: se a requisição
    //    repetir, o servidor devolve o mesmo pagamento.
    const { payment } = await api(`/api/orders/${order.id}/payments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({}),
    });
    currentPaymentId = payment.paymentId;
    showResult('pending', `Pedido ${currentOrderId} · Pagamento ${currentPaymentId} · Estado: iniciado`);

    // 3) Consulta o estado final da transação.
    await checkStatus();
  } catch (err) {
    showResult('failed', err.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Pagar agora';
  }
});

loadProducts();
