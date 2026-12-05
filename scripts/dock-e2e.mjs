// Drags tabs and panes of the mock harness with real mouse input (the Chrome
// DevTools protocol's Input.dispatchMouseEvent) and asserts the layout from
// the DOM: a split to each of the four edges, a pane to the tab strip, a tab
// reordered, a tab picked up with nowhere to go, another tab opening under a
// held pointer and Escape giving it back, a click and a double click, and the
// one preview that glides and does not move when motion is reduced.
//
//   npm run dev                       # in apps/desktop, another terminal
//   node scripts/dock-e2e.mjs ['http://127.0.0.1:1420/?mock&demo#sessions']
//
// SHOTS=/some/dir also saves a screenshot in the middle of each drag. Needs
// google-chrome and Node 22 (the global WebSocket). Builds nothing, starts only
// a headless Chrome and stops it. Exit code 1 when an assertion fails.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.argv[2] ?? "http://127.0.0.1:1420/?mock&demo#sessions";
const single = base.replace("&demo", "&local");
const port = Number(process.env.PORT ?? 9334);
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "dock-e2e-"));
const chrome = spawn(
  "google-chrome",
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--window-size=1440,960",
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function pageSocket() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (
        await fetch(`http://127.0.0.1:${port}/json/list`)
      ).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error("no page");
}

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
}

try {
  const ws = new WebSocket(await pageSocket());
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const n = ++id;
      pending.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression) => {
    const out = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (out.result?.exceptionDetails)
      throw new Error(JSON.stringify(out.result.exceptionDetails));
    return out.result?.result?.value;
  };
  await send("Page.enable");

  // --- the page ---------------------------------------------------------------
  const open = async (url, tabs, panes) => {
    await send("Page.navigate", { url: "about:blank" });
    await sleep(150);
    await send("Page.navigate", { url });
    for (let i = 0; i < 120; i++) {
      const state = await evaluate(
        `[document.querySelectorAll('[data-dock-tab]').length, document.querySelectorAll('section[data-pane-id]').length]`,
      ).catch(() => [0, 0]);
      if (state[0] === tabs && state[1] === panes) break;
      await sleep(250);
    }
    await sleep(1200);
  };
  /** Opens the tab (a click on it) and waits until the page shows it. */
  const activate = async (index) => {
    for (let i = 0; i < 20; i++) {
      const s = await state();
      if (s.tabs[index]?.active) return;
      const c = centre(s.tabs[index].box);
      await mouse("mouseMoved", c.x, c.y);
      await mouse("mousePressed", c.x, c.y, { buttons: 1 });
      await mouse("mouseReleased", c.x, c.y);
      await sleep(250);
    }
    throw new Error(`tab ${index} did not open`);
  };
  /** Everything the checks read, in one round trip. */
  const state = () =>
    evaluate(`(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
      const tabs = [...document.querySelectorAll('[data-dock-tab]')].map((el) => ({
        id: el.dataset.dockTab,
        name: el.querySelector('.name')?.textContent ?? '',
        active: el.classList.contains('active'),
        lifted: el.classList.contains('lifted'),
        box: box(el),
      }));
      const stages = [...document.querySelectorAll('.stage')].map((stage) => [...stage.querySelectorAll('section[data-pane-id]')].map((p) => p.getAttribute('aria-label')));
      const panes = Object.fromEntries([...document.querySelectorAll('section[data-pane-id]')].map((el) => [el.getAttribute('aria-label'), { id: el.dataset.paneId, visible: el.offsetParent !== null, lifted: el.classList.contains('lifted'), box: box(el) }]));
      const preview = document.querySelector('.dock-preview');
      const ghost = document.querySelector('.dock-ghost');
      return {
        tabs, stages, panes,
        preview: preview ? { box: box(preview), shown: preview.classList.contains('shown'), marker: preview.classList.contains('marker'), opacity: getComputedStyle(preview).opacity, shadow: getComputedStyle(preview).boxShadow, running: preview.getAnimations().length } : null,
        ghost: ghost ? { text: ghost.textContent.trim(), box: box(ghost), opacity: getComputedStyle(ghost.firstElementChild).opacity, shadow: getComputedStyle(ghost.firstElementChild).boxShadow } : null,
        rename: !!document.querySelector('input.rename'),
        status: document.querySelector('.sr-only[role=status]')?.textContent ?? '',
        dragging: document.documentElement.hasAttribute('data-dock-drag'),
      };
    })()`);
  const names = (s) => s.tabs.map((t) => t.name);

  // --- the mouse --------------------------------------------------------------
  const mouse = (type, x, y, extra = {}) =>
    send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" && !extra.buttons ? "none" : "left",
      buttons: type === "mouseReleased" ? 0 : (extra.buttons ?? 0),
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  let at = { x: 0, y: 0 };
  const press = async (x, y) => {
    at = { x, y };
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y, { buttons: 1 });
  };
  /** Moves in steps of about 12 px, a frame apart, like a hand. */
  const glide = async (x, y) => {
    const steps = Math.max(2, Math.ceil(Math.hypot(x - at.x, y - at.y) / 12));
    for (let i = 1; i <= steps; i++) {
      const px = at.x + ((x - at.x) * i) / steps;
      const py = at.y + ((y - at.y) * i) / steps;
      await mouse("mouseMoved", px, py, { buttons: 1 });
      await sleep(16);
    }
    at = { x, y };
  };
  const release = async () => mouse("mouseReleased", at.x, at.y);
  const key = async (name) => {
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: name,
      code: name,
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: name,
      code: name,
    });
  };
  const centre = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  let shot = 0;
  const screenshot = async (label) => {
    if (!shots) return;
    const { result } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(
      join(shots, `${String(++shot).padStart(2, "0")}-${label}.png`),
      Buffer.from(result.data, "base64"),
    );
  };
  const near = (a, b, tolerance = 2) => Math.abs(a - b) <= tolerance;
  const headerOf = (s, title) => {
    const b = s.panes[title].box;
    return { x: b.x + b.w * 0.3, y: b.y + 17 };
  };

  // 1. A split to each of the four edges ------------------------------------------
  for (const edge of ["left", "right", "top", "bottom"]) {
    await open(base, 2, 3);
    let s = await state();
    check(
      `${edge}: starts with atlas-prod (two panes) and relay-edge`,
      names(s).join() === "atlas-prod,relay-edge" && s.stages[0].length === 2,
      JSON.stringify(names(s)),
    );
    // The tab of relay-edge is not open: it is carried onto the open tab.
    await activate(0);
    s = await state();
    const grab = centre(s.tabs[1].box);
    const target = s.panes["atlas-prod 1"].box;
    const inset = 14;
    const point = {
      left: { x: target.x + inset, y: target.y + target.h / 2 },
      right: { x: target.r - inset, y: target.y + target.h / 2 },
      top: { x: target.x + target.w / 2, y: target.y + inset },
      bottom: { x: target.x + target.w / 2, y: target.b - inset },
    }[edge];
    await press(grab.x, grab.y);
    await glide(grab.x + 30, grab.y + 40);
    s = await state();
    check(
      `${edge}: the chip shows the tab and the tab dims`,
      s.ghost?.text === "relay-edge" && s.tabs[1].lifted && s.dragging,
      JSON.stringify(s.ghost),
    );
    await glide(point.x, point.y);
    await sleep(380);
    s = await state();
    const half = {
      left: {
        x: target.x + 4,
        y: target.y + 4,
        w: target.w / 2 - 8,
        h: target.h - 8,
      },
      right: {
        x: target.x + target.w / 2 + 4,
        y: target.y + 4,
        w: target.w / 2 - 8,
        h: target.h - 8,
      },
      top: {
        x: target.x + 4,
        y: target.y + 4,
        w: target.w - 8,
        h: target.h / 2 - 8,
      },
      bottom: {
        x: target.x + 4,
        y: target.y + target.h / 2 + 4,
        w: target.w - 8,
        h: target.h / 2 - 8,
      },
    }[edge];
    const p = s.preview;
    check(
      `${edge}: the preview covers the half the terminal will take`,
      !!p &&
        p.shown &&
        !p.marker &&
        near(p.box.x, half.x) &&
        near(p.box.y, half.y) &&
        near(p.box.w, half.w) &&
        near(p.box.h, half.h),
      JSON.stringify({ p: p?.box, half }),
    );
    check(
      `${edge}: the preview has the float shadow, and the chip a shadow too`,
      !!p &&
        p.shadow !== "none" &&
        !!s.ghost &&
        s.ghost.shadow !== "none" &&
        s.ghost.opacity === "1",
      `${p?.shadow} / ${s.ghost?.shadow} / ${s.ghost?.opacity}`,
    );
    await screenshot(`split-${edge}`);
    await release();
    await sleep(500);
    s = await state();
    const moved = s.panes["relay-edge"]?.box;
    const first = s.panes["atlas-prod 1"]?.box;
    const second = s.panes["atlas-prod 2"]?.box;
    const placed =
      !!moved &&
      !!first &&
      {
        left: moved.r <= first.x + 1 && near(moved.y, first.y, 3),
        right: moved.x >= first.r - 1 && near(moved.y, first.y, 3),
        top: moved.b <= first.y + 1 && near(moved.x, first.x, 3),
        bottom: moved.y >= first.b - 1 && near(moved.x, first.x, 3),
      }[edge];
    check(
      `${edge}: relay-edge lands ${edge} of atlas-prod 1, in the one remaining tab of three panes`,
      names(s).join() === "atlas-prod" &&
        s.stages[0].length === 3 &&
        placed &&
        !!second,
      JSON.stringify({ tabs: names(s), moved, first }),
    );
    check(
      `${edge}: the preview fades away, the chip is gone, nothing is dimmed`,
      s.preview === null || !s.preview.shown,
      JSON.stringify(s.preview),
    );
    await sleep(300);
    s = await state();
    check(
      `${edge}: the drag leaves no trace`,
      s.preview === null &&
        s.ghost === null &&
        !s.dragging &&
        s.tabs.every((t) => !t.lifted),
      JSON.stringify({ p: s.preview, g: s.ghost }),
    );
  }

  // 2. A pane to the tab strip --------------------------------------------------------
  for (const [where, expected, place] of [
    ["between the tabs", 1, (a, b) => (a.r + b.x) / 2 + 1],
    ["in front of the first tab", 0, (a) => a.x + 12],
    ["after the last tab", 2, (a, b) => b.r + 30],
  ]) {
    await open(base, 2, 3);
    await activate(0);
    let s = await state();
    const before = s.tabs.map((t) => t.id);
    const header = headerOf(s, "atlas-prod 2");
    const [a, b] = s.tabs.map((t) => t.box);
    const x = place(a, b);
    const y = a.y + a.h / 2;
    await press(header.x, header.y);
    await glide(header.x - 40, header.y + 30);
    s = await state();
    check(
      `strip (${where}): the pane dims and the chip names it`,
      s.panes["atlas-prod 2"].lifted && s.ghost?.text === "atlas-prod",
      JSON.stringify(s.ghost),
    );
    await glide(x, y);
    await sleep(380);
    s = await state();
    check(
      `strip (${where}): one marker, as tall as a tab`,
      !!s.preview &&
        s.preview.marker &&
        s.preview.shown &&
        near(s.preview.box.h, a.h, 2) &&
        s.preview.box.w <= 4,
      JSON.stringify(s.preview?.box),
    );
    await screenshot(`strip-${where.replaceAll(" ", "-")}`);
    await release();
    await sleep(500);
    s = await state();
    const after = s.tabs.map((t) => t.id);
    const created = after.find((tab) => !before.includes(tab));
    check(
      `strip (${where}): the pane is a tab of its own at place ${expected}`,
      after.length === 3 &&
        after.indexOf(created) === expected &&
        s.stages.every((panes) => panes.length === 1) &&
        s.tabs[expected].active,
      JSON.stringify({ before, after, stages: s.stages }),
    );
  }

  // 3. A tab reordered -----------------------------------------------------------------
  await open(base, 2, 3);
  await activate(0);
  let s = await state();
  const [first, second] = s.tabs.map((t) => t.box);
  await press(second.x + second.w / 2, second.y + second.h / 2);
  await glide(first.x + 14, first.y + first.h / 2);
  await sleep(380);
  s = await state();
  check(
    "reorder: the marker is in front of the first tab",
    !!s.preview && s.preview.marker && near(s.preview.box.x, first.x - 1.5, 3),
    JSON.stringify(s.preview?.box),
  );
  await release();
  await sleep(120);
  const mid = await evaluate(
    `document.getAnimations().filter((a) => a instanceof CSSTransition === false).length`,
  );
  await sleep(500);
  s = await state();
  check(
    "reorder: relay-edge is first, atlas-prod keeps its two panes",
    names(s).join() === "relay-edge,atlas-prod" && s.stages[1].length === 2,
    JSON.stringify(names(s)),
  );
  check(
    "reorder: the tab that made room slides (a web animation ran)",
    mid > 0,
    `${mid} animations`,
  );

  // 4. A tab picked up with nowhere to go ---------------------------------------------
  await open(single, 1, 1);
  s = await state();
  const only = centre(s.tabs[0].box);
  await press(only.x, only.y);
  await glide(only.x + 60, only.y + 200);
  await sleep(250);
  s = await state();
  check(
    "single: the only tab can be picked up, with no zone over its own pane",
    !!s.ghost && s.dragging && s.preview === null,
    JSON.stringify({ g: s.ghost, p: s.preview }),
  );
  await key("Escape");
  await sleep(300);
  s = await state();
  check(
    "single: Escape puts it down, nothing changed",
    s.ghost === null && !s.dragging && s.tabs.length === 1 && !s.tabs[0].lifted,
  );
  await release();

  // 5. Another tab opens under a held pointer, Escape brings the first back -----------
  await open(base, 2, 3);
  await activate(0);
  s = await state();
  const head = headerOf(s, "atlas-prod 2");
  await press(head.x, head.y);
  const hover = centre(s.tabs[1].box);
  await glide(hover.x, hover.y);
  // The pointer holds still over relay-edge: when does it open?
  const arrived = Date.now();
  let opened = -1;
  for (let i = 0; i < 40 && opened < 0; i++) {
    await sleep(25);
    if ((await state()).tabs[1].active) opened = Date.now() - arrived;
  }
  s = await state();
  check(
    "hover: relay-edge opens after about 400 ms of holding still, and shows its pane",
    opened > 150 &&
      opened < 650 &&
      s.tabs[1].active &&
      s.panes["relay-edge"].visible,
    JSON.stringify({ opened, active: s.tabs.map((t) => t.active) }),
  );
  await key("Escape");
  await sleep(300);
  s = await state();
  check(
    "hover: Escape brings the first tab back and leaves the layout alone",
    s.tabs[0].active &&
      names(s).join() === "atlas-prod,relay-edge" &&
      s.stages[0].length === 2,
    JSON.stringify(names(s)),
  );
  await release();

  // 6. A click and a double click --------------------------------------------------------
  await open(base, 2, 3);
  s = await state();
  const target2 = centre(s.tabs[1].box);
  await mouse("mouseMoved", target2.x, target2.y);
  await mouse("mousePressed", target2.x, target2.y, { buttons: 1 });
  await mouse("mouseMoved", target2.x + 2, target2.y + 1, { buttons: 1 });
  await mouse("mouseReleased", target2.x + 2, target2.y + 1);
  await sleep(150);
  s = await state();
  check(
    "click: a press that moves 2 px opens the tab, with no chip",
    s.tabs[1].active && s.ghost === null,
    JSON.stringify(s.tabs.map((t) => t.active)),
  );
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: target2.x,
    y: target2.y,
    button: "left",
    buttons: 1,
    clickCount: 2,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: target2.x,
    y: target2.y,
    button: "left",
    buttons: 0,
    clickCount: 2,
  });
  await sleep(150);
  s = await state();
  check("double click: the name opens for renaming", s.rename);

  // 7. The preview glides, and holds still when motion is reduced ----------------------
  for (const reduced of [false, true]) {
    await send("Emulation.setEmulatedMedia", {
      features: [
        {
          name: "prefers-reduced-motion",
          value: reduced ? "reduce" : "no-preference",
        },
      ],
    });
    await open(base, 2, 3);
    await activate(0);
    s = await state();
    const grab = centre(s.tabs[1].box);
    const t = s.panes["atlas-prod 1"].box;
    await press(grab.x, grab.y);
    await glide(t.x + 14, t.y + t.h / 2);
    await sleep(380);
    // From now on, every frame: where the preview is and whether it is moving.
    await evaluate(`(() => {
      const el = document.querySelector('.dock-preview');
      window.__preview = el;
      window.__frames = [];
      const tick = () => { window.__frames.push({ x: el.getBoundingClientRect().x, running: el.getAnimations().length }); window.__raf = requestAnimationFrame(tick); };
      tick();
      return 0;
    })()`);
    const x0 = (await state()).preview.box.x;
    await glide(t.r - 14, t.y + t.h / 2);
    await sleep(380);
    const run = await evaluate(`(() => {
      cancelAnimationFrame(window.__raf);
      const el = document.querySelector('.dock-preview');
      const xs = window.__frames.map((f) => f.x);
      return { same: el === window.__preview, running: Math.max(...window.__frames.map((f) => f.running)), duration: getComputedStyle(el).transitionDuration, x0: xs[0], x1: xs[xs.length - 1], between: xs.filter((x) => x > xs[0] + 1 && x < xs[xs.length - 1] - 1).length };
    })()`);
    check(
      reduced
        ? "reduced motion: the preview jumps to the other half (no transition, no frame in between)"
        : "motion: one preview element glides from the left half to the right half (frames in between)",
      run.same &&
        run.x1 > x0 + 20 &&
        (reduced
          ? /^(0s,? ?)+$/.test(run.duration) &&
            run.running === 0 &&
            run.between === 0
          : run.running > 0 && run.between > 3),
      JSON.stringify({ run, x0 }),
    );
    await key("Escape");
    await release();
    await sleep(300);
  }
  await send("Emulation.setEmulatedMedia", { features: [] });
  ws.close();
} finally {
  chrome.kill("SIGTERM");
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
console.log(
  failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`,
);
process.exit(failures === 0 ? 0 : 1);
