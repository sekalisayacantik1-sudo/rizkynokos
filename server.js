const express = require('express');
const app = express();
app.use(express.json());
app.use(express.static('public'));
const API_URL = 'https://api-pg.autogopay.site';
const API_KEY = process.env.QRIS_API_KEY;
const orders = new Map();
async function qrisApi(method, path, body) {
  const res = await fetch(API_URL + path, {
    method,
    headers: { 'X-API-Key': API_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return res.json();
}
app.post('/api/create', async (req, res) => {
  const { produk, harga, wa } = req.body;
  const id = 'RIZKY-' + Date.now();
  const tx = await qrisApi('POST', '/qris', { amount: harga, merchant_ref: id });
  orders.set(id, { id, produk, harga, wa, status: 'pending', txId: tx.id });
  res.json({ orderId: id, qr_url: tx.qr_url, pay_url: tx.pay_url, expires_at: tx.expires_at });
});
app.get('/api/status/:id', async (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) return res.json({ status: 'notfound' });
  if (o.status === 'paid') return res.json({ status: 'paid', produk: o.produk });
  const tx = await qrisApi('GET', '/qris/' + o.txId).catch(() => ({}));
  if (tx.status === 'paid' || tx.status === 'success') o.status = 'paid';
  res.json({ status: o.status, produk: o.produk });
});
app.post('/webhook', (req, res) => {
  orders.forEach(o => { if (o.txId === req.body.id) o.status = 'paid'; });
  res.send('ok');
});
app.listen(process.env.PORT || 3000, () => console.log('RIZKYNOKOS jalan'));
