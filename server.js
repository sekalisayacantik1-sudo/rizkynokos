const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();

const NOMERIN_URL = 'https://api.nomerin.id';
const NOMERIN_KEY = process.env.NOKOS_API_KEY || '';
const ADMIN_KEY = process.env.ADMIN_KEY || 'admin123';
const ZEV_URL = 'https://zevaldigital.com/topup';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const FILE = path.join(__dirname, 'orders.json');
const orders = new Map();
try {
  const arr = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (Array.isArray(arr)) arr.forEach(o => orders.set(o.id, o));
} catch (e) {}
function save() {
  try { fs.writeFileSync(FILE, JSON.stringify([...orders.values()])); } catch (e) {}
}
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function pick(o, keys) {
  if (!o) return null;
  for (const k of keys) if (o[k] != null) return o[k];
  return null;
}

async function nomerin(method, p, body, extra) {
  const headers = {
    'Authorization': 'Bearer ' + NOMERIN_KEY,
    'Content-Type': 'application/json',
    ...(extra || {})
  };
  const opt = { method, headers, signal: AbortSignal.timeout(30000) };
  if (body) opt.body = JSON.stringify(body);
  const res = await fetch(NOMERIN_URL + p, opt);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  if (res.status >= 400) {
    throw new Error('Nomerin ' + res.status + ': ' + text.slice(0, 200));
  }
  return json || {};
}
function listOf(r) {
  if (Array.isArray(r)) return r;
  return r.data || r.services || r.countries || r.offers || r.items || [];
}
let offerCache = null, offerCacheTime = 0;
async function getWAOffer() {
  if (offerCache && Date.now() - offerCacheTime < 300000) return offerCache;
  const svs = listOf(await nomerin('GET', '/v1/services'));
  const sv = svs.find(x => /whatsapp/i.test(String(pick(x, ['name', 'code']) || ''))) || svs[0];
  if (!sv) throw new Error('Layanan WhatsApp tidak ditemukan di Nomerin');
  const cs = listOf(await nomerin('GET', '/v1/countries?service_id=' + sv.id));
  const co = cs.find(x => /indonesia/i.test(String(x.name || ''))) || cs[0];
  if (!co) throw new Error('Negara Indonesia tidak ditemukan');
  const offs = listOf(await nomerin('GET', '/v1/offers?service_id=' + sv.id + '&country_id=' + co.id));
  const ready = offs.filter(x => x.stock == null || x.stock > 0);
  ready.sort((a, b) => (a.price || 0) - (b.price || 0));
  if (!ready.length) throw new Error('Stok WA Indonesia habis');
  offerCache = { service_id: sv.id, country_id: co.id, price: ready[0].price };
  offerCacheTime = Date.now();
  return offerCache;
}
async function ensureNomerin(order) {
  if (order.nomerinId) return;
  const o = await getWAOffer();
  const r = await nomerin('POST', '/v1/orders', {
    service_id: o.service_id,
    country_id: o.country_id,
    price: o.price,
    external_id: order.id
  }, { 'Idempotency-Key': order.id });
  const d = r.data || r;
  order.nomerinId = pick(d, ['id', 'order_id']);
  order.number = pick(d, ['number', 'phone_number', 'phone']);
  order.otp_code = pick(d, ['otp_code', 'otp', 'code']);
  order.nomerin_status = pick(d, ['status']);
  if (!order.nomerinId) throw new Error('Nomerin tidak mengembalikan ID order: ' + JSON.stringify(d).slice(0, 200));
}
async function refreshNomerin(order) {
  if (!order.nomerinId) return;
  const r = await nomerin('GET', '/v1/orders/' + order.nomerinId);
  const d = r.data || r;
  order.number = pick(d, ['number', 'phone_number', 'phone']) || order.number;
  order.otp_code = pick(d, ['otp_code', 'otp', 'code']) || order.otp_code;
  order.nomerin_status = pick(d, ['status']) || order.nomerin_status;
}

app.get('/debug', (req, res) => {
  res.json({
    nomerinAda: !!NOMERIN_KEY,
    adminKeyCustom: !!process.env.ADMIN_KEY,
    jumlahOrder: orders.size
  });
});

app.post('/api/create', (req, res) => {
  const b = req.body || {};
  const amount = Number(b.harga);
  if (!b.produk || !amount || !b.wa) {
    return res.status(400).json({ error: 'Isi produk, harga, nomor WA dulu' });
  }
  const id = 'RIZKY-' + Date.now();
  const order = {
    id, produk: b.produk, harga: amount, wa: String(b.wa),
    status: 'menunggu_bayar', total_bayar: amount,
    number: null, otp_code: null, nomerinId: null,
    nomerin_status: null, error: null, createdAt: Date.now()
  };
  orders.set(id, order); save();
  res.json({
    orderId: id, status: order.status, total_bayar: amount,
    pay_url: ZEV_URL, qr_url: '', qr_string: '',
    cek_url: '/cek/' + id,
    pesan: 'Pesanan diterima. Admin akan konfirmasi pembayaran, lalu nomor dikirim di halaman cek.'
  });
});

app.get('/api/status/:id', async (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) return res.json({ status: 'not_found' });
  if (o.status === 'diproses') {
    try { await refreshNomerin(o); save(); }
    catch (e) { console.log('NOMERIN REFRESH ERR', e.message); o.error = e.message; }
  }
  res.json({ status: o.status, order: o });
});

app.post('/api/confirm/:id', async (req, res) => {
  const key = (req.body || {}).key || req.query.key || '';
  if (key !== ADMIN_KEY) return res.status(401).json({ error: 'Kunci admin salah' });
  const o = orders.get(req.params.id);
  if (!o) return res.status(404).json({ error: 'Order tidak ditemukan' });
  if (o.status === 'diproses') return res.json({ status: o.status, order: o });
  o.status = 'diproses'; o.error = null; save();
  try {
    await ensureNomerin(o);
    await refreshNomerin(o);
  } catch (e) {
    console.log('NOMERIN ORDER ERR', e.message);
    o.status = 'gagal'; o.error = e.message;
  }
  save();
  res.json({ status: o.status, order: o });
});

app.get('/admin', (req, res) => {
  const key = req.query.key || '';
  if (key !== ADMIN_KEY) return res.status(401).send('Kunci salah. Contoh: /admin?key=admin123');
  const list = [...orders.values()].sort((a, b) => b.createdAt - a.createdAt);
  let rows = '';
  for (const o of list) {
    const waLink = 'https://wa.me/' + esc(String(o.wa).replace(/[^0-9]/g, ''));
    rows += '<div style="border:1px solid #ddd;padding:12px;margin:8px 0;border-radius:8px">'
      + '<b>' + esc(o.id) + '</b> - ' + esc(o.produk)
      + '<br>Harga: Rp' + esc(o.total_bayar)
      + '<br>WA: <a href="' + waLink + '">' + esc(o.wa) + '</a>'
      + '<br>Status: <b>' + esc(o.status) + '</b>'
      + (o.number ? '<br>Nomor: <b>' + esc(o.number) + '</b>' : '')
      + (o.otp_code ? '<br>OTP: <b>' + esc(o.otp_code) + '</b>' : '')
      + (o.error ? '<br>Error: ' + esc(o.error) : '')
      + (o.status === 'menunggu_bayar'
        ? '<br><button onclick="cf(\'' + o.id + '\')" style="padding:10px 16px;margin-top:8px">Sudah Bayar - Lanjutkan</button>'
        : '')
      + '</div>';
  }
  res.send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Admin</title><body style="font-family:sans-serif;padding:16px">'
    + '<h2>Order Masuk</h2>' + (rows || '<p>Belum ada order</p>')
    + '<script>async function cf(id){if(!confirm("Udah dibayar? Lanjut beli nomor?"))return;'
    + 'const r=await fetch("/api/confirm/"+id+"?key=' + esc(key) + '",{method:"POST"});'
    + 'const j=await r.json();alert(JSON.stringify(j));location.reload();}</script></body>');
});

app.get('/cek/:id', (req, res) => {
  const id = req.params.id;
  res.send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Cek Order</title><body style="font-family:sans-serif;padding:16px">'
    + '<h2>Pesanan ' + esc(id) + '</h2><div id="box">Memuat...</div>'
    + '<script>async function load(){try{const r=await fetch("/api/status/' + esc(id) + '");const j=await r.json();const o=j.order||{};'
    + 'let h="Status: <b>"+j.status+"</b>";'
    + 'if(o.number)h+="<br><br>Nomor kamu:<br><b style=\\"font-size:28px\\">"+o.number+"</b>";'
    + 'if(o.otp_code)h+="<br><br>Kode OTP:<br><b style=\\"font-size:28px\\">"+o.otp_code+"</b>";'
    + 'if(o.error)h+="<br>Error: "+o.error;'
    + 'if(j.status==="menunggu_bayar")h+="<br><br>Menunggu konfirmasi pembayaran dari admin...";'
    + 'document.getElementById("box").innerHTML=h;}catch(e){document.getElementById("box").innerHTML="Gagal memuat, coba lagi";}}'
    + 'load();setInterval(load,5000);</script></body>');
});

app.post('/webhook/nomerin', (req, res) => {
  const o = (req.body || {}).order || req.body || {};
  const target = [...orders.values()].find(x => x.id === o.external_id || x.nomerinId === o.id);
  if (target) {
    target.number = pick(o, ['number', 'phone_number']) || target.number;
    target.otp_code = pick(o, ['otp_code', 'otp', 'code']) || target.otp_code;
    target.nomerin_status = pick(o, ['status']) || target.nomerin_status;
    save();
  }
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Jalan', PORT));
