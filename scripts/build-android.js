'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const GITHUB_SLUG = 'OmidZJ/Ut_Dining';

function readInputs() {
  return {
    manifest: JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')),
    css: fs.readFileSync(path.join(ROOT, 'src/content.css'), 'utf8'),
    parserJs: fs.readFileSync(path.join(ROOT, 'src/parser.js'), 'utf8'),
    apiJs: fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8'),
    contentJs: fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8'),
    fontB64: fs.readFileSync(path.join(ROOT, 'fonts/Vazirmatn.woff2')).toString('base64')
  };
}

function buildRuntimeBundle({ css, parserJs, apiJs, contentJs }, { fontDataUrlExpr = '' } = {}) {
  const fontAssign = fontDataUrlExpr ? `window.__UTD_FONT_DATA_URL__ = ${fontDataUrlExpr};` : '';
  return `(function () {
  'use strict';
  if (window.__UTD_INITIALIZED__) {
    if (typeof window.__UTD_REFRESH__ === 'function') {
      window.__UTD_REFRESH__();
    }
    return;
  }
  window.__UTD_INITIALIZED__ = true;
  ${fontAssign}
  if (!document.getElementById('utd-injected-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'utd-injected-styles';
    styleEl.textContent = ${JSON.stringify(css)};
    (document.head || document.documentElement).appendChild(styleEl);
  }
${parserJs}
${apiJs}
${contentJs}
})();`;
}

function buildUserscript(inputs) {
  const banner = `// ==UserScript==
// @name         UT Dining - نمای یکپارچه رزروهای تغذیه
// @namespace    https://dining2.ut.ac.ir/
// @version      ${inputs.manifest.version}
// @description  ${inputs.manifest.description}
// @match        https://dining2.ut.ac.ir/Reserves*
// @match        https://dining2.ut.ac.ir/reserves*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

`;
  const bundle = buildRuntimeBundle(inputs, {
    fontDataUrlExpr: JSON.stringify(`data:font/woff2;base64,${inputs.fontB64}`)
  });
  const outPath = path.join(DIST, 'ut-dining-unified.user.js');
  fs.writeFileSync(outPath, `${banner}${bundle}\n`, 'utf8');
  return outPath;
}

function buildBookmarklets(inputs) {
  // 1. Short loader bookmarklet (loads latest bundle from GitHub via jsDelivr).
  const cdnUrl = `https://cdn.jsdelivr.net/gh/${GITHUB_SLUG}@main/dist/ut-dining-unified.user.js`;
  const shortBookmarklet =
    `javascript:(()=>{if(window.__UTD_REFRESH__){window.__UTD_REFRESH__();return;}const s=document.createElement('script');s.src='${cdnUrl}?t='+Date.now();document.head.appendChild(s);})();`;

  // 2. Self-contained gzip+base64 offline bookmarklet (works even if repo is private or CDN blocked).
  const runtimeCode = buildRuntimeBundle(inputs);
  const gzB64 = zlib.gzipSync(Buffer.from(runtimeCode, 'utf8'), { level: 9 }).toString('base64');
  const standaloneBookmarklet =
    `javascript:(async()=>{if(window.__UTD_REFRESH__){window.__UTD_REFRESH__();return;}const b=Uint8Array.from(atob('${gzB64}'),c=>c.charCodeAt(0));const code=await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text();(0,eval)(code);})();`;

  const txtPath = path.join(DIST, 'ut-dining-bookmarklet.txt');
  fs.writeFileSync(txtPath, standaloneBookmarklet, 'utf8');

  const escapeAttr = (s) =>
    s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const html = `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>نصب Bookmarklet سامانه تغذیه دانشگاه تهران</title>
  <style>
    body { font-family: Tahoma, sans-serif; max-width: 720px; margin: 28px auto; padding: 0 16px; line-height: 1.8; background: #f8fafc; color: #0f172a; }
    .card { background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 16px 20px; margin-bottom: 16px; }
    h1 { font-size: 18px; color: #0f766e; margin-top: 0; }
    h2 { font-size: 15px; color: #0e7490; margin-top: 0; }
    .bm-link { display: inline-block; background: #0f766e; color: #fff; text-decoration: none; padding: 8px 14px; border-radius: 7px; font-weight: bold; font-size: 13px; margin: 6px 0; }
    button { background: #2563eb; color: #fff; border: none; border-radius: 6px; padding: 7px 12px; cursor: pointer; font-family: inherit; font-size: 12px; margin-right: 8px; }
    textarea { width: 100%; height: 74px; font-family: monospace; font-size: 11px; direction: ltr; margin-top: 8px; padding: 8px; border-radius: 6px; border: 1px solid #cbd5e1; box-sizing: border-box; }
    ol { padding-right: 20px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>نصب Bookmarklet برای Chrome عادی موبایل (بدون اکستنشن)</h1>
    <p>می‌توانید این صفحه را در Chrome دسکتاپ باز کنید و دکمه زیر را به نوار بوکمارک بکشید (در صورت فعال بودن Chrome Sync خودکار به گوشی هم منتقل می‌شود)، یا کد را مستقیم در بوکمارک کروم گوشی ذخیره کنید.</p>
  </div>

  <div class="card">
    <h2>روش الف: بوکمارکلت کوتاه (پیشنهادی برای کپی در موبایل — نیازمند عمومی بودن مخزن گیتهاب)</h2>
    <a class="bm-link" href="${escapeAttr(shortBookmarklet)}">UT Dining</a>
    <button type="button" onclick="copyText('short-code')">کپی کد کوتاه</button>
    <textarea id="short-code" readonly>${escapeAttr(shortBookmarklet)}</textarea>
  </div>

  <div class="card">
    <h2>روش ب: بوکمارکلت مستقل (بدون نیاز به گیتهاب عمومی)</h2>
    <a class="bm-link" href="${escapeAttr(standaloneBookmarklet)}">UT Dining (Offline)</a>
    <button type="button" onclick="copyText('full-code')">کپی کد کامل</button>
    <textarea id="full-code" readonly>${escapeAttr(standaloneBookmarklet)}</textarea>
  </div>

  <div class="card">
    <h2>نحوه ساخت و اجرا روی کروم اندروید</h2>
    <ol>
      <li>در کروم گوشی وارد <code>https://dining2.ut.ac.ir/Reserves</code> شوید و صفحه را با آیکون ★ بوکمارک کنید.</li>
      <li>وارد بخش <b>Bookmarks</b> شوید، روی منوی ⋮ کنار همین بوکمارک بزنید و <b>Edit</b> را انتخاب کنید.</li>
      <li>نامش را مثلاً بگذارید <b>UT Dining</b> و در فیلد <b>URL</b> آدرس قبلی را پاک کنید و کد کپی‌شده بالا را Paste کنید.</li>
      <li><b>نحوه اجرا:</b> هر وقت وارد صفحه <code>Reserves</code> شدید، روی نوار آدرس بالای مرورگر بزنید، کلمه <code>UT Dining</code> را تایپ کنید و روی نتیجه دارای آیکون ★ ضربه بزنید (Enter نزنید!).</li>
    </ol>
  </div>

  <script>
    function copyText(id) {
      const el = document.getElementById(id);
      el.select();
      navigator.clipboard.writeText(el.value);
    }
  </script>
</body>
</html>
`;

  const htmlPath = path.join(DIST, 'install-bookmarklet.html');
  fs.writeFileSync(htmlPath, html, 'utf8');
  return { txtPath, htmlPath, shortBookmarklet };
}

function buildZipExtension() {
  const outZip = path.join(DIST, 'ut-dining-extension.zip');
  if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

  if (process.platform === 'win32') {
    const stage = path.join(DIST, '_stage_ext');
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });

    for (const rel of ['manifest.json', 'README.md', 'icons', 'fonts', 'src']) {
      fs.cpSync(path.join(ROOT, rel), path.join(stage, rel), { recursive: true });
    }

    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${stage}\\*' -DestinationPath '${outZip}' -Force`
      ],
      { stdio: 'inherit' }
    );
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return outZip;
}

function main() {
  fs.mkdirSync(DIST, { recursive: true });
  const inputs = readInputs();
  const userJs = buildUserscript(inputs);
  const { txtPath, htmlPath } = buildBookmarklets(inputs);
  const zipPath = buildZipExtension();
  console.log('Built:', path.relative(ROOT, userJs));
  console.log('Built:', path.relative(ROOT, txtPath));
  console.log('Built:', path.relative(ROOT, htmlPath));
  if (fs.existsSync(zipPath)) {
    console.log('Built:', path.relative(ROOT, zipPath));
  }
}

main();
