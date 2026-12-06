// Renders the phone screenshots of the Google Play listing from the real UI.
//
// The touch UI runs in headless Chrome against the dev mock backend (demo data,
// no device needed). Play wants phone screenshots with sides of at most a 2:1
// ratio, so the output is exactly 1080 x 1920 and without alpha.
//
//   cd apps/desktop
//   TAURI_ENV_PLATFORM=android npx vite --port 1420        # another terminal
//   node ../../packaging/android/play/graphics/render-screenshots.mjs [outdir] [port]
//
// outdir defaults to the folder of this script, port to 1420. Needs Node 22
// (global WebSocket), google-chrome (CHROME overrides it) and python3 with
// Pillow (crops the last pixel row and drops the alpha channel).
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? here);
const port = process.argv[3] ?? '1420';
const chromePath = process.env.CHROME ?? 'google-chrome';
const base = `http://127.0.0.1:${port}/?mock&demo&insets`;
const debugPort = 9333;
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

// Helpers that run inside the page.
const helpers = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const buttons = () => Array.from(document.querySelectorAll('button'));
  const byLabel = (prefix) => buttons().find((b) => (b.getAttribute('aria-label') || '').startsWith(prefix));
  const nav = (name) => buttons().find((b) => b.closest('.mobile-nav') && (b.innerText || '').trim().startsWith(name));
  const dismissToasts = async () => {
    buttons().filter((b) => /dismiss|close/i.test(b.getAttribute('aria-label') || '')).forEach((b) => b.click());
    await wait(600);
  };
`;

const shots = [
  { name: 'phone-01', url: `${base}#hosts`, run: 'await dismissToasts();' },
  { name: 'phone-02', url: `${base}#sessions`, run: 'await dismissToasts();' },
  {
    name: 'phone-03',
    url: `${base}#sessions`,
    run: "await dismissToasts(); byLabel('Open atlas-prod').click(); await wait(1500);",
  },
  {
    name: 'phone-04',
    url: `${base}&files#sessions`,
    run: "await dismissToasts(); byLabel('Open atlas-prod').click(); await wait(1500); byLabel('Files').click(); await wait(800);",
  },
  { name: 'phone-05', url: `${base}&keys#hosts`, run: "await dismissToasts(); nav('Keys').click(); await wait(800);" },
  { name: 'phone-06', url: `${base}#preferences`, run: 'await dismissToasts();' },
];

async function render({ name, url, run }) {
  const profile = mkdtempSync(join(tmpdir(), 'termru-shot-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--mute-audio',
      `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`,
      '--window-size=412,733', '--force-device-scale-factor=2.6214', 'about:blank',
    ],
    { stdio: 'ignore' },
  );
  try {
    let page;
    for (let attempt = 0; attempt < 60 && !page; attempt++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
        page = targets.find((target) => target.type === 'page');
      } catch {
        // Chrome is still starting.
      }
      if (!page) await sleep(250);
    }
    if (!page) throw new Error('Chrome did not start');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolveOpen) => (socket.onopen = resolveOpen));
    let next = 0;
    const waiting = new Map();
    socket.onmessage = (message) => {
      const data = JSON.parse(message.data);
      if (waiting.has(data.id)) waiting.get(data.id)(data);
    };
    const send = (method, params = {}) =>
      new Promise((resolveSend) => {
        const id = ++next;
        waiting.set(id, resolveSend);
        socket.send(JSON.stringify({ id, method, params }));
      });
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 733, deviceScaleFactor: 2.6214, mobile: true });
    await send('Page.navigate', { url });
    await sleep(6000); // the dev server compiles on first load; the demo sessions connect
    const result = await send('Runtime.evaluate', {
      expression: `(async () => {${helpers}${run}})()`,
      awaitPromise: true,
    });
    if (result.result?.exceptionDetails) throw new Error(`${name}: ${JSON.stringify(result.result.exceptionDetails)}`);
    await sleep(1500);
    const png = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(out, `${name}.png`);
    writeFileSync(file, Buffer.from(png.result.data, 'base64'));
    socket.close();
    return file;
  } finally {
    chrome.kill('SIGKILL');
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  }
}

const files = [];
for (const shot of shots) {
  files.push(await render(shot));
  console.log(`rendered ${shot.name}`);
}

// 733 CSS pixels give 1921 device pixels: crop to 1920 and drop the alpha channel.
const python = spawnSync(
  'python3',
  [
    '-c',
    "import sys\nfrom PIL import Image\nfor path in sys.argv[1:]:\n    image = Image.open(path).convert('RGB')\n    assert image.width == 1080 and image.height in (1920, 1921), image.size\n    image.crop((0, 0, 1080, 1920)).save(path, optimize=True)\n    print(path, '1080x1920')",
    ...files,
  ],
  { stdio: 'inherit' },
);
process.exit(python.status ?? 1);
