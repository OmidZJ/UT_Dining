'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function buildUserscript() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const css = fs.readFileSync(path.join(ROOT, 'src/content.css'), 'utf8');
  const parserJs = fs.readFileSync(path.join(ROOT, 'src/parser.js'), 'utf8');
  const apiJs = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const contentJs = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
  const fontB64 = fs.readFileSync(path.join(ROOT, 'fonts/Vazirmatn.woff2')).toString('base64');

  const banner = `// ==UserScript==
// @name         UT Dining - نمای یکپارچه رزروهای تغذیه
// @namespace    https://dining2.ut.ac.ir/
// @version      ${manifest.version}
// @description  ${manifest.description}
// @match        https://dining2.ut.ac.ir/Reserves*
// @match        https://dining2.ut.ac.ir/reserves*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

`;

  const body = `(function () {
  'use strict';
  if (window.__UTD_INITIALIZED__) return;
  window.__UTD_INITIALIZED__ = true;

  window.__UTD_FONT_DATA_URL__ = 'data:font/woff2;base64,${fontB64}';

  if (!document.getElementById('utd-injected-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'utd-injected-styles';
    styleEl.textContent = ${JSON.stringify(css)};
    (document.head || document.documentElement).appendChild(styleEl);
  }

${parserJs}

${apiJs}

${contentJs}
})();
`;

  const outPath = path.join(DIST, 'ut-dining-unified.user.js');
  fs.writeFileSync(outPath, banner + body, 'utf8');
  return outPath;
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
  const userJs = buildUserscript();
  const zipPath = buildZipExtension();
  console.log('Built:', path.relative(ROOT, userJs));
  if (fs.existsSync(zipPath)) {
    console.log('Built:', path.relative(ROOT, zipPath));
  }
}

main();
