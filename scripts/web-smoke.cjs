// Test the production web build in an isolated Chromium renderer without desktop IPC.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const express = require('express');
const root = path.resolve(__dirname, '..');
app.disableHardwareAcceleration();

async function checkWeb() {
  const web = express();
  web.use(express.static(path.join(root, 'dist')));
  const server = web.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  await app.whenReady();
  const win = new BrowserWindow({
    width: 1280, height: 840, show: false, useContentSize: true, frame: false,
    webPreferences: { partition: 'choview-test', sandbox: true, backgroundThrottling: false },
  });
  const run = (js, gesture = false) => win.webContents.executeJavaScript(js, gesture);
  const waitFor = async expression => {
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      if (await run(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Error('Timed out waiting for ' + expression);
  };
  const size = async width => {
    win.setContentSize(width, 840);
    await waitFor('innerWidth === ' + width);
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert.ok(await run('document.documentElement.scrollWidth <= innerWidth'), 'overflow at ' + width);
  };
  // This test uses local fixtures only, including in place of live RSS.
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_details, done) => done({ cancel: true }));
  await win.loadURL(base + '/');
  await waitFor('document.querySelector("header img")?.naturalWidth === 96');
  assert.ok(await run('document.title.startsWith("초뷰") && !window.silviewDesktop'));
  await run(`(async () => {
    const transfer = new DataTransfer();
    for (const [name, size] of [['15-10.png', 256], ['15-1.png', 512], ['15.png', 256], ['15-2.png', 256]]) {
      transfer.items.add(new File([await (await fetch('/silview-' + size + '.png')).blob()], name, {type: 'image/png'}));
    }
    document.querySelector('main').dispatchEvent(new DragEvent('drop', {dataTransfer: transfer, bubbles: true}));
  })()`);
  await waitFor('document.querySelector("[data-testid=viewer-image]")?.naturalWidth > 0');
  assert.equal(await run('document.querySelector("[data-testid=viewer-image]").alt'), '15.png');
  assert.deepEqual(await run("Array.from(document.querySelectorAll('aside p:first-child'), el => el.textContent)"),
    ['15.png', '15-1.png', '15-2.png', '15-10.png']);
  for (const width of [320, 375, 768, 1024, 1280]) {
    await size(width);
    assert.ok(await run('document.querySelector("header button[title=닫기]").getBoundingClientRect().right <= innerWidth'), 'cropped header at ' + width);
  }
  await run('document.querySelector("[aria-label=전체화면]").click()', true);
  await waitFor('document.fullscreenElement === document.querySelector("[data-testid=viewer-viewport]") && document.querySelector("[data-testid=fullscreen-zoom]") !== null');
  await run('document.querySelector("[aria-label=\\"다음 이미지\\"]").click()');
  await waitFor('document.querySelector("[data-testid=viewer-image]").naturalWidth === 512');
  assert.equal(await run('document.querySelector("[data-testid=viewer-image]").alt'), '15-1.png');
  await run('document.exitFullscreen()');
  await waitFor('!document.fullscreenElement && !document.querySelector("[data-testid=fullscreen-zoom]") && document.querySelector("header").offsetHeight');
  console.log('PASS: web fullscreen, navigation, native exit and compact toolbar');
  await size(375);
  await waitFor('!document.querySelector("aside") && document.querySelector("[data-testid=viewer-viewport]").offsetWidth === innerWidth');
  await run('Array.from(document.querySelectorAll("nav button")).find(b => b.textContent.trim() === "편집").click()');
  await waitFor('document.querySelector("canvas.upper-canvas")?.width > 0');
  await waitFor(`(() => {const el=document.querySelector('canvas.lower-canvas'); return el.getContext('2d').getImageData(el.width/2,el.height/2,1,1).data[2] > 100;})()`);
  await run('Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "흰색 가리기").click()');
  await waitFor('document.querySelector("[role=status]")?.textContent.includes("드래그")');
  const box = await run(`(() => { const b = document.querySelector('canvas.upper-canvas').getBoundingClientRect(); return {x: Math.round(b.x + b.width/2), y: Math.round(b.y + b.height/2)}; })()`);
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', x: box.x - 35, y: box.y - 18, clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseMove', button: 'left', x: box.x + 35, y: box.y + 18 });
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', x: box.x + 35, y: box.y + 18, clickCount: 1 });
  await waitFor('document.body.innerText.includes("대사 입력")');
  assert.ok(await run('document.documentElement.scrollWidth <= innerWidth'));
  await waitFor('document.querySelector("canvas.upper-canvas").clientWidth === innerWidth');
  await fs.mkdir(path.join(root, 'desktop-test-results'), { recursive: true });
  await fs.writeFile(path.join(root, 'desktop-test-results', 'web-mobile.png'), (await win.webContents.capturePage()).toPNG());
  console.log('PASS: mobile web white cover and dialogue controls');
  await win.loadURL(base + '/promo.html');
  await waitFor('document.querySelector(".hero img")?.naturalWidth > 0');
  assert.ok(await run('document.title.startsWith("초뷰") && document.body.innerText.includes("흰색 가리기")'));
  for (const width of [320, 375, 768, 1280]) await size(width);
  console.log('PASS: updated product page at 320, 375, 768 and 1280 px');
  server.close();
  win.destroy();
}

checkWeb().then(() => app.exit(0)).catch(error => { console.error(error.stack); app.exit(1); });
