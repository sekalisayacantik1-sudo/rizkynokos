const express = require('express');
const path = require('path');
const app = express();
const WEB = 'https://zevaldigital.com';
const API = 'https://api.zevaldigital.com';
const NOMERIN_URL = 'https://api.nomerin.id';
const NOMERIN_KEY = process.env.NOKOS_API_KEY;
const ambil = (...n) => {
  for (const x of n)
    if (process.env[x]) return process.env[x];
  return '';
};
const ZEVAL_EMAIL = ambil(
  'ZEVAL_EMAIL', 'ZEVAL_ID',
  'EMAIL', 'USERNAME'
);
const ZEVAL_PASS = ambil(
  'ZEVAL_PASSWORD', 'ZEVAL_PASS',
  'PASSWORD'
);
app.use(express.json());
app.use(express.static(
  path.join(__dirname, 'public')
));
const orders = new Map();
let offerCache = null;
let offerCacheTime = 0;
let browser = null;
let zevalToken = '';
let zevalCookie = '';

async function getBrowser() {
  if (browser && browser.isConnected())
    return browser;
  const puppeteer = require('puppeteer-core');
  const exe = process.env.CHROMIUM_PATH
    || '/usr/bin/chromium';
  browser = await puppeteer.launch({
    executablePath: exe,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--single-process'
    ]
  });
  console.log('BROWSER JALAN');
  return browser;
}

async function tungguEmail(page) {
  for (let i = 0; i < 25; i++) {
    const sel = 'input[name="email"],'
      + 'input[type="email"],'
      + 'input[placeholder*="mail" i]';
    const ada = await page.evaluate(
      (s) => !!document.querySelector(s),
      sel
    ).catch(() => false);
    if (ada) return true;
    await new Promise(r =>
      setTimeout(r, 1500));
  }
  return false;
}

async function loginDiPage(page) {
  await page.goto(WEB + '/auth/login', {
    waitUntil: 'domcontentloaded',
    timeout: 60000
  });
  await tungguEmail(page);
  const eSel = 'input[name="email"],'
    + 'input[type="email"],'
    + 'input[placeholder*="mail" i]';
  await page.waitForSelector(eSel, {
    timeout: 30000
  });
  await page.click(eSel);
  await page.type(eSel, ZEVAL_EMAIL || '', {
    delay: 40
  });
  const pSel = 'input[name="password"],'
    + 'input[type="password"]';
  await page.click(pSel);
  await page.type(pSel, ZEVAL_PASS || '', {
    delay: 40
  });
  await page.evaluate(() => {
    let b = document.querySelector(
      'button[type="submit"]'
    );
    if (!b) {
      const btns = document.querySelectorAll(
        'button'
      );
      for (const x of btns) {
        if (/masuk|login/i.test(x.innerText)) {
          b = x;
          break;
        }
      }
    }
    if (b) b.click();
  });
  await new Promise(r =>
    setTimeout(r, 4000));
  console.log('ZEVWEB abis login',
    page.url());
}

async function pastikanLogin(page) {
  await page.goto(WEB + '/dashboard', {
    waitUntil: 'domcontentloaded',
    timeout: 60000
  });
  if (/login|auth/.test(page.url()))
    await loginDiPage(page);
}

async function bikinTopupZev(order) {
  const br = await getBrowser();
  const page = await br.newPage();
  const ua = 'Mozilla/5.0 (Windows NT 10.0;'
    + ' Win64; x64) AppleWebKit/537.36'
    + ' Chrome/131.0.0.0 Safari/537.36';
  await page.setUserAgent(ua);
  try {
    await pastikanLogin(page);
    await page.goto(WEB + '/topup', {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    });
    await new Promise(r =>
      setTimeout(r, 2500));
    const selNom = 'input[name="amount"],'
      + 'input[name="nominal"],'
      + 'input[type="number"]';
    let inp = await page.$(selNom);
    if (!inp) {
      inp = await page.$(
        'input:not([type="hidden"])'
      );
    }
    if (inp) {
      await inp.click({ clickCount: 3 });
      await page.keyboard.type(
        String(order.harga)
      );
    }
    await new Promise(r =>
      setTimeout(r, 1000));
    await page.evaluate(() => {
      const all = document.querySelectorAll(
        '*'
      );
      let el = null;
      for (const x of all) {
        const t = x.innerText || '';
        if (/QRIS/i.test(t)
          && !/khusus/i.test(t)) {
          el = x;
        }
      }
      if (el) {
        const row = el.closest('label')
          || el.closest('div') || el;
        row.click();
        el.click();
      }
    });
    await new Promise(r =>
      setTimeout(r, 1000));
    await page.evaluate(() => {
      const btns = document.querySelectorAll(
        'button'
      );
      for (const b of btns) {
        if (/topup|bayar|lanjut|buat/
          .test(b.innerText || '')) {
          b.click();
          break;
        }
      }
    });
    const fn = () =>
      /\/topup\/TOP/i.test(location.href);
    await page.waitForFunction(fn, {
      timeout: 30000
    }).catch(() => {});
    console.log('ZEVWEB url bayar',
      page.url());
    await new Promise(r =>
      setTimeout(r, 2500));
    const data = await page.evaluate(() => {
      const imgs = [...document
        .querySelectorAll('img')]
        .map(i => i.src);
      const qr = imgs.find(s =>
        /qr|qris/i.test(s))
        || imgs[imgs.length - 1] || '';
      const html = document
        .documentElement.innerHTML;
      const m = html.match(
        /000201[0-9A-Za-z.\-]+/
      );
      return {
        qr_url: qr,
        qr_string: m ? m[0] : ''
      };
    });
    const tp = new URL(page.url())
      .pathname;
    if (!/\/topup\/TOP/i.test(tp)) {
      throw new Error(
        'Gagal ke halaman bayar, '
        + 'nyangkut di ' + page.url()
      );
    }
    return {
      topupPath: tp,
      qr_url: data.qr_url,
      qr_string: data.qr_string
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function cekTopupPaid(order) {
  try {
    const br = await getBrowser();
    const page = await br.newPage();
    const ua = 'Mozilla/5.0 (Windows NT 10.0;'
      + ' Win64; x64) AppleWebKit/537.36'
      + ' Chrome/131.0.0.0 Safari/537.36';
  await page.setUserAgent(ua);
    await pastikanLogin(page);
    await page.goto(
      WEB + order.topupPath, {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      });
    await new Promise(r =>
      setTimeout(r, 1500));
    const t = await page.evaluate(
      () => document.body.innerText || ''
    );
    await page.close().catch(() => {});
    const low = t.toLowerCase();
    const tunggu = /menunggu pembayaran/
      .test(low)
      || /belum dibayar/.test(low);
    const ok = /berhasil|lunas|paid/
      .test(low)
      || /success|selesai/.test(low);
    if (tunggu && !ok) return false;
    return ok;
  } catch (e) {
    return false;
  }
}

async function nomerinApi(
  method, p, body, extra = {}
) {
  const url = NOMERIN_URL + p;
  const headers = {
    'Authorization':
      'Bearer ' + NOMERIN_KEY,
    'Content-Type': 'application/json',
    ...extra
  };
  const opt = {
    method: method,
    headers: headers,
    signal: AbortSignal.timeout(30000)
  };
  if (body) opt.body = JSON.stringify(body);
  const res = await fetch(url, opt);
  return res.json().catch(() => ({
    success: false
  }));
}

async function getWAOffer() {
  const baru = Date.now();
  if (offerCache
    && baru - offerCacheTime < 300000) {
    return offerCache;
  }
  const s = await nomerinApi(
    'GET', '/v1/services'
  );
  const list = s.data || [];
  const sv = list.find(x => {
    const n = (x.name || x.code || '')
      .toLowerCase();
    return n.includes('whatsapp');
  }) || list[0];
  const c = await nomerinApi(
    'GET',
    '/v1/countries?service_id='
      + sv.id
  );
  const clist = c.data || [];
  const co = clist.find(x => {
    const n = (x.name || '')
      .toLowerCase();
    return n.includes('indonesia');
  }) || clist[0];
  const pathOffer = '/v1/offers'
    + '?service_id=' + sv.id
    + '&country_id=' + co.id;
  const o = await nomerinApi(
    'GET', pathOffer
  );
  const off = o.data || [];
  off.sort((a, b) =>
    (a.price || 0) - (b.price || 0));
  offerCache = {
    service_id: sv.id,
    country_id: co.id,
    price: off[0].price
  };
  offerCacheTime = Date.now();
  return offerCache;
}

async function ensureNomerin(order) {
  if (!NOMERIN_KEY || order.nomerinId)
    return;
  try {
    const o = await getWAOffer();
    const body = {
      service_id: o.service_id,
      country_id: o.country_id,
      price: o.price,
      external_id: order.id
    };
    const extra = {
      'Idempotency-Key': order.id
    };
    const r = await nomerinApi(
      'POST', '/v1/orders',
      body, extra
    );
    const d = r.data || r;
    if (d && d.id) {
      order.nomerinId = d.id;
      order.number = d.number || null;
      order.otp_code = d.otp_code || null;
      order.nomerin_status = d.status;
    }
  } catch (e) {}
}

async function refreshNomerin(order) {
  if (!order.nomerinId) {
    return ensureNomerin(order);
  }
  try {
    const pathOrder = '/v1/orders/'
      + order.nomerinId;
    const r = await nomerinApi(
      'GET', pathOrder
    );
    const d = r.data || r;
    if (d) {
      order.number = d.number
        || order.number;
      order.otp_code = d.otp_code
        || order.otp_code;
      order.nomerin_status = d.status;
    }
  } catch (e) {}
}

async function zevalFetch(
  method, pathUrl, body
) {
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json'
  };
  if (zevalToken) {
    headers['Authorization'] =
      'Bearer ' + zevalToken;
  }
  if (zevalCookie) {
    headers['Cookie'] = zevalCookie;
  }
  const opt = {
    method: method,
    headers: headers,
    signal: AbortSignal.timeout(30000)
  };
  if (body) {
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(
    API + pathUrl, opt
  );
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); }
  catch (e) {}
  const sc = res.headers.get(
    'set-cookie'
  );
  if (sc) zevalCookie = sc;
  if (json) {
    const t = json.token
      || json.access_token
      || (json.data || {}).token
      || (json.data || {}).access_token;
    if (t) zevalToken = t;
  }
  return {
    status: res.status,
    json: json,
    text: text.slice(0, 800)
  };
}

app.get('/debug', async (req, res) => {
  let status = 'belum dicoba';
  try {
    const br = await getBrowser();
    status = 'OK ' + await br.version();
  } catch (e) {
    status = 'GAGAL: ' + e.message;
  }
  res.json({
    emailAda: !!ZEVAL_EMAIL,
    passwordAda: !!ZEVAL_PASS,
    nomerinAda: !!NOMERIN_KEY,
    browser: status,
    tokenAda: !!zevalToken,
    cookieAda: !!zevalCookie
  });
});

app.get('/debug-api',
  async (req, res) => {
  const hasil = [];
  const coba = [
    ['POST', '/auth/login', {
      email: ZEVAL_EMAIL,
      password: ZEVAL_PASS
    }],
    ['GET', '/', null],
    ['GET', '/openapi.json', null],
    ['GET', '/docs', null]
  ];
  for (const [m, p, b] of coba) {
    try {
      const r = await zevalFetch(m, p, b);
      hasil.push({
        cara: m + ' ' + p,
        status: r.status,
        body: r.json || r.text
      });
    } catch (e) {
      hasil.push({
        cara: m + ' ' + p,
        error: e.message
      });
    }
  }
  res.json({
    tokenAda: !!zevalToken,
    cookieAda: !!zevalCookie,
    hasil: hasil
  });
});

app.post('/api/create',
  async (req, res) => {
  try {
    const body = req.body || {};
    const produk = body.produk;
    const wa = body.wa;
    const amount = Number(body.harga);
    if (!produk || !amount || !wa) {
      return res.status(400).json({
        error: 'Isi produk, harga, '
          + 'nomor WA dulu'
      });
    }
    if (!ZEVAL_EMAIL || !ZEVAL_PASS) {
      return res.status(500).json({
        error: 'ZEVAL_EMAIL / '
          + 'ZEVAL_PASSWORD belum diisi'
      });
    }
    const id = 'RIZKY-' + Date.now();
    const order = {
      id: id,
      produk: produk,
      harga: amount,
      wa: wa,
      status: 'pending',
      topupPath: null,
      qr_url: '',
      qr_string: '',
      total_bayar: amount,
      number: null,
      otp_code: null,
      nomerinId: null,
      nomerin_status: null
    };
    const h = await bikinTopupZev(order);
    order.topupPath = h.topupPath;
    order.qr_url = h.qr_url;
    order.qr_string = h.qr_string;
    if (order.qr_string
      && !order.qr_url) {
      const enc = encodeURIComponent(
        order.qr_string
      );
      order.qr_url = 'https://api.'
        + 'qrserver.com/v1/'
        + 'create-qr-code/'
        + '?size=400x400&data=' + enc;
    }
    orders.set(id, order);
    res.json({
      orderId: id,
      qr_url: order.qr_url,
      pay_url: order.qr_url,
      qr_string: order.qr_string,
      total_bayar: amount,
      topupPath: order.topupPath
    });
  } catch (e) {
    console.log('CREATE ERR',
      e.message);
    res.status(500).json({
      error: e.message
    });
  }
});

app.get('/api/status/:id',
  async (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) {
    return res.json({
      status: 'not_found'
    });
  }
  if (o.status !== 'paid') {
    const paid = await cekTopupPaid(o);
    if (paid) o.status = 'paid';
  }
  if (o.status === 'paid') {
    await ensureNomerin(o);
    await refreshNomerin(o);
  }
  res.json({
    status: o.status,
    order: o
  });
});

app.post('/webhook/nomerin',
  (req, res) => {
  const o = (req.body || {}).order || {};
  if (o.external_id
    && orders.has(o.external_id)) {
    const or = orders.get(o.external_id);
    or.number = o.number || or.number;
    or.otp_code = o.otp_code
      || or.otp_code;
    or.nomerin_status = o.status;
  }
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Jalan', PORT);
});: [...document
        .querySelectorAll('input')]
        .map(i => ({
          type: i.type,
          name: i.name,
          id: i.id,
          ph: i.placeholder
        })),
      tombol: [...document
        .querySelectorAll('button')]
        .map(b => b.innerText.trim())
    }));
  } catch (e) {
    hasil = { error: e.message };
  }
  await page.close().catch(() => {});
  res.json(hasil);
});

app.post('/api/create',
  async (req, res) => {
  try {
    const body = req.body || {};
    const produk = body.produk;
    const wa = body.wa;
    const amount = Number(body.harga);
    if (!produk || !amount || !wa) {
      return res.status(400).json({
        error: 'Isi produk, harga, '
          + 'nomor WA dulu'
      });
    }
    if (!ZEVAL_EMAIL || !ZEVAL_PASS) {
      return res.status(500).json({
        error: 'ZEVAL_EMAIL / '
          + 'ZEVAL_PASSWORD belum diisi'
      });
    }
    const id = 'RIZKY-' + Date.now();
    const order = {
      id: id,
      produk: produk,
      harga: amount,
      wa: wa,
      status: 'pending',
      topupPath: null,
      qr_url: '',
      qr_string: '',
      total_bayar: amount,
      number: null,
      otp_code: null,
      nomerinId: null,
      nomerin_status: null
    };
    const h = await bikinTopupZev(order);
    order.topupPath = h.topupPath;
    order.qr_url = h.qr_url;
    order.qr_string = h.qr_string;
    if (order.qr_string
      && !order.qr_url) {
      const enc = encodeURIComponent(
        order.qr_string
      );
      order.qr_url = 'https://api.'
        + 'qrserver.com/v1/'
        + 'create-qr-code/'
        + '?size=400x400&data=' + enc;
    }
    orders.set(id, order);
    res.json({
      orderId: id,
      qr_url: order.qr_url,
      pay_url: order.qr_url,
      qr_string: order.qr_string,
      total_bayar: amount,
      topupPath: order.topupPath
    });
  } catch (e) {
    console.log('CREATE ERR',
      e.message);
    res.status(500).json({
      error: e.message
    });
  }
});

app.get('/api/status/:id',
  async (req, res) => {
  const o = orders.get(req.params.id);
  if (!o) {
    return res.json({
      status: 'not_found'
    });
  }
  if (o.status !== 'paid') {
    const paid = await cekTopupPaid(o);
    if (paid) o.status = 'paid';
  }
  if (o.status === 'paid') {
    await ensureNomerin(o);
    await refreshNomerin(o);
  }
  res.json({
    status: o.status,
    order: o
  });
});

app.post('/webhook/nomerin',
  (req, res) => {
  const o = (req.body || {}).order || {};
  if (o.external_id
    && orders.has(o.external_id)) {
    const or = orders.get(o.external_id);
    or.number = o.number || or.number;
    or.otp_code = o.otp_code
      || or.otp_code;
    or.nomerin_status = o.status;
  }
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Jalan', PORT);
});
