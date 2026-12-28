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
      + ' Win64; x64) AppleWebKit/537.
