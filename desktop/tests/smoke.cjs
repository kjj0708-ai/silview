const { app, dialog, nativeImage } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
app.disableHardwareAcceleration();

const projectRoot = path.resolve(__dirname, '..', '..');
const appRoot = process.env.SILVIEW_PACKAGED_ROOT ? path.resolve(process.env.SILVIEW_PACKAGED_ROOT) : projectRoot;
const { start } = require(path.join(appRoot, 'desktop', 'main.cjs'));
const outputDirectory = path.join(projectRoot, 'desktop-test-results');
const errors = [];
const captureErrors = [];
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  contents.on('did-fail-load', (_event, code, description) => errors.push(`${code}: ${description}`));
});

async function waitFor(window, expression) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${expression}`);
}

async function snapshot(window, name) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const image = await window.webContents.capturePage();
      assert.ok(!image.isEmpty());
      await fs.writeFile(path.join(outputDirectory, name), image.toPNG());
      return;
    } catch (error) {
      if (attempt === 2) captureErrors.push(`${name}: ${error.message || error}`);
      else await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
}

async function testImageOrder(window, profile, runtime) {
  const directory = path.join(profile, '번호순');
  await fs.mkdir(directory);
  const names = ['15.png', '15-1.png', '15-2.png', '15-10.png', '16.png'];
  await Promise.all(names.map(name => fs.copyFile(path.join(appRoot, 'dist-desktop', 'silview-256.png'), path.join(directory, name))));
  const run = js => window.webContents.executeJavaScript(js);
  const current = name => waitFor(window, `document.querySelector('[data-testid=viewer-image]')?.alt === ${JSON.stringify(name)}`);
  const list = () => run("Array.from(document.querySelectorAll('aside p:first-child'), el => el.textContent)");
  await runtime.openPaths([path.join(directory, '15-1.png')]);
  await current('15-1.png');
  assert.deepEqual(await list(), names);
  await run(`document.querySelector('[aria-label="이전 이미지"]').click()`);
  await current('15.png');
  for (const name of names.slice(1)) {
    await run(`document.querySelector('[aria-label="다음 이미지"]').click()`);
    await current(name);
  }
  await run(`document.querySelector('aside button[title="파일명 내림차순"]').click()`);
  await waitFor(window, `document.querySelector('aside p:first-child')?.textContent === '16.png'`);
  assert.deepEqual(await list(), [...names].reverse());
  await current('16.png');
  await run(`document.querySelector('[aria-label="다음 이미지"]').click()`);
  await current('15-10.png');
  await run(`document.querySelector('aside button[title="파일명 오름차순"]').click()`);
  await waitFor(window, `document.querySelector('aside p:first-child')?.textContent === '15.png'`);
  await current('15-10.png');
  await runtime.openPaths([directory]);
  await current('15.png');
  console.log('PASS: 15 → 15-1 → 15-2 → 15-10 → 16, reverse order, selection and folder opening');
}

async function testFullscreen(window) {
  const run = js => window.webContents.executeJavaScript(js);
  const key = key => run(`window.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)} }))`);
  await run('document.querySelector("[aria-label=전체화면]").click()');
  await waitFor(window, '!!document.querySelector("[data-testid=fullscreen-zoom]")');
  assert.equal(window.isFullScreen(), true);
  assert.equal(await run('document.querySelector("header").getBoundingClientRect().height'), 0);
  await key('ArrowRight');
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]").alt === "컷 10.svg"');
  assert.equal(await run('document.querySelector("[data-testid=fullscreen-zoom]").textContent'), '140%');
  await key('ArrowLeft');
  await key('Escape');
  await waitFor(window, '!document.querySelector("[data-testid=fullscreen-zoom]") && document.querySelector("[data-testid=viewer-image]").alt === "컷 02.png"');
  assert.equal(window.isFullScreen(), false);
  await key('f');
  await waitFor(window, '!!document.querySelector("[data-testid=fullscreen-zoom]")');
  await run('document.querySelector("[aria-label=\\"전체화면 종료\\"]").click()');
  await waitFor(window, 'document.querySelector("header").offsetHeight > 0');
  assert.equal(window.isFullScreen(), false);
  console.log('PASS: native fullscreen, 140% navigation, Escape and exit button');
}

async function testCover(window, profile, directory) {
  const run = js => window.webContents.executeJavaScript(js);
  const button = name => `Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
  const click = name => run(button(name) + '.click()');
  const input = event => window.webContents.sendInputEvent(event);
  const source = path.join(directory, '컷 10.svg');
  const original = await fs.readFile(source);
  await click('편집');
  await waitFor(window, 'document.querySelector("canvas.lower-canvas")?.width > 0');
  await waitFor(window, `(() => { const el = document.querySelector('canvas.lower-canvas'); return el.getContext('2d').getImageData(el.width / 2, el.height / 2, 1, 1).data[0] > 200; })()`);
  assert.equal(await run(button('복구') + '.disabled'), true);
  await click('흰색 가리기');
  await click('취소');
  assert.equal(await run(button('복구') + '.disabled'), true);
  const box = await run(`(() => { const { x,y,width,height } = document.querySelector('canvas.upper-canvas').getBoundingClientRect(); return { x,y,width,height }; })()`);
  const scale = Math.min((box.width - 100) / 1600, (box.height - 160) / 800) * 0.85;
  const point = (x, y) => ({ x: Math.round(box.x + box.width / 2 + (x - 800) * scale), y: Math.round(box.y + box.height / 2 + (y - 400) * scale) });
  const drag = (from, to) => {
    input({ type: 'mouseMove', ...from });
    input({ type: 'mouseDown', button: 'left', clickCount: 1, ...from });
    input({ type: 'mouseMove', button: 'left', ...to });
    input({ type: 'mouseUp', button: 'left', clickCount: 1, ...to });
  };
  await click('점선');
  await click('흰색 가리기');
  drag(point(400, 220), point(120, 100));
  await waitFor(window, '!!' + button('대사 입력'));
  await click('삭제');
  await waitFor(window, '!' + button('대사 입력'));
  await click('복구');
  await waitFor(window, `(() => { const el = document.querySelector('canvas.lower-canvas'); const rect = el.getBoundingClientRect(); return el.getContext('2d').getImageData((${point(240,160).x} - rect.x) * el.width / rect.width, (${point(240,160).y} - rect.y) * el.height / rect.height, 1, 1).data[0] === 255; })()`);
  // Move and resize the restored cover, then work on a zoomed, panned image.
  drag(point(240, 160), point(280, 220));
  await waitFor(window, '!!' + button('대사 입력'));
  drag(point(440, 220), point(490, 220));
  const middle = point(800, 400);
  const delta = { x: 48, y: 26 };
  drag(middle, { x: middle.x + delta.x, y: middle.y + delta.y });
  const zoom = Math.min(20, scale * (0.999 ** -320));
  input({type: 'mouseWheel', x: middle.x + delta.x, y: middle.y + delta.y, deltaX: 0, deltaY: 320, canScroll: true});
  await waitFor(window, '!!' + button(Math.round(zoom * 100) + '%'));
  const zoomed = (x, y) => ({ x: Math.round(middle.x + delta.x + (x - 800) * zoom), y: Math.round(middle.y + delta.y + (y - 400) * zoom) });
  await click('흰색 가리기');
  drag(zoomed(555, 315), zoomed(1045, 485));
  await waitFor(window, '!!' + button('대사 입력'));
  await snapshot(window, 'cover.png');
  await click('대사 입력');
  await waitFor(window, 'document.activeElement.tagName === "TEXTAREA"');
  const dialogue = '안녕! 지금 어디야?\n나도 금방 갈게.';
  await window.webContents.insertText(dialogue);
  await waitFor(window, 'document.activeElement.value === ' + JSON.stringify(dialogue));
  const output = path.join(profile, '새 대사.png');
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
  await click('저장');
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]")?.src.startsWith("data:image/png")');
  const result = nativeImage.createFromBuffer(await fs.readFile(output));
  assert.deepEqual(result.getSize(), { width: 1600, height: 800 });
  const bytes = result.toBitmap();
  const pixel = (x, y) => bytes.readUInt32LE((1600 * y + x) * 4);
  assert.equal(pixel(200, 180), 0xffffffff);
  assert.equal(pixel(140, 120), 0xff166534);
  assert.equal(pixel(465, 220), 0xffffffff);
  assert.equal(pixel(100, 150), 0xff166534);
  assert.equal(pixel(605, 400), 0xffffffff);
  let ink = 0;
  for (let y = 315; y < 485; y++) for (let x = 555; x < 1045; x++) {
    const color = pixel(x, y);
    if (color === 0xff000000) ink++;
    assert.notEqual(color, 0xffef4444, 'old dialogue leaked through');
  }
  assert.ok(ink > 100, 'missing replacement dialogue');
  assert.deepEqual(await fs.readFile(source), original);
  await fs.copyFile(output, path.join(outputDirectory, 'dialogue.png'));
  console.log('PASS: reverse drag, cancel, delete, undo, white cover and Korean dialogue saved without touching the original');
}

async function testLongPanel(window, profile, runtime) {
  const source = path.join(profile, '긴 만화.svg');
  await fs.writeFile(source, '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10000"><rect width="1000" height="10000" fill="#334155"/><rect width="1000" height="400" fill="#ef4444"/><rect y="9600" width="1000" height="400" fill="#22c55e"/></svg>');
  const run = js => window.webContents.executeJavaScript(js);
  const click = label => run(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
  await runtime.openPaths([source]);
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]")?.naturalHeight === 10000');
  await click('편집');
  await waitFor(window, 'document.querySelector("canvas.lower-canvas")?.width > 0');
  await waitFor(window, `(() => { const el = document.querySelector('canvas.lower-canvas'); return el.getContext('2d').getImageData(el.width/2, el.height/2, 1, 1).data[0] === 51; })()`);
  await click('흰색 가리기');
  const box = await run(`(() => { const b = document.querySelector('canvas.upper-canvas').getBoundingClientRect(); return {x: Math.round(b.x + b.width/2), y: Math.round(b.y + b.height/2)}; })()`);
  const draw = (dx, dy) => {
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', x: box.x - dx, y: box.y - dy, clickCount: 1 });
    window.webContents.sendInputEvent({ type: 'mouseMove', button: 'left', x: box.x + dx, y: box.y + dy });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', x: box.x + dx, y: box.y + dy, clickCount: 1 });
  };
  draw(9, 18);
  await waitFor(window, 'document.body.innerText.includes("대사 입력")');
  const output = path.join(profile, '편집한 만화.png');
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
  await click('저장');
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]")?.naturalHeight === 8192');
  const result = nativeImage.createFromBuffer(await fs.readFile(output));
  assert.deepEqual(result.getSize(), { width: 819, height: 8192 });
  const bytes = result.toBitmap();
  for (const [y, color] of [[50, 0xffef4444], [4096, 0xffffffff], [8140, 0xff22c55e]]) {
    assert.equal(bytes.readUInt32LE((819 * y + 409) * 4), color);
  }
  await click('편집');
  await waitFor(window, 'document.querySelector("canvas.lower-canvas")?.width > 0');
  await waitFor(window, `(() => { const el = document.querySelector('canvas.lower-canvas'); return el.getContext('2d').getImageData(el.width/2, el.height/2, 1, 1).data[0] === 255; })()`);
  const crop = path.join(profile, '잘라낸 만화.png');
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: crop });
  await click('자르기');
  draw(18, 25);
  await waitFor(window, 'Number(document.querySelector("input[type=number]").value) < 819');
  const cropped = nativeImage.createFromBuffer(await fs.readFile(crop));
  assert.ok(cropped.getSize().width > 0 && cropped.getSize().height < 8192);
  console.log('PASS: long webtoon keeps both ends, white cover and a separate crop export');
}

(async () => {
  await fs.mkdir(outputDirectory, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'silview-ui-'));
  const directory = path.join(profile, '한글 사진 폴더');
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, '컷 01.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="1200"><rect width="400" height="1200" fill="#1e3a8a"/><rect width="400" height="60" fill="#fbbf24"/><rect y="1140" width="400" height="60" fill="#22c55e"/><text x="200" y="620" fill="white" text-anchor="middle" font-size="42">PORTRAIT</text></svg>');
  await fs.copyFile(path.join(appRoot, 'dist-desktop', 'silview-512.png'), path.join(directory, '컷 02.png'));
  await fs.writeFile(path.join(directory, '컷 10.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="800"><rect width="1600" height="800" fill="#166534"/><ellipse cx="800" cy="400" rx="360" ry="200" stroke="black" stroke-width="8" fill="white"/><text x="800" y="430" fill="#ef4444" text-anchor="middle" font-size="72">기존 대사</text></svg>');
  await fs.writeFile(path.join(directory, '설명.txt'), 'Not an image');
  process.argv.push(path.join(directory, '컷 02.png'));
  const runtime = start({ appRoot, userData: path.join(profile, 'profile'), testMode: true });
  await runtime.ready;
  const window = runtime.getWindow();
  window.showInactive();
  assert.equal(window.webContents.getLastWebPreferences().sandbox, true);
  assert.equal(window.webContents.getLastWebPreferences().nodeIntegration, false);
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]")?.alt === "컷 02.png" && document.querySelector("[data-testid=viewer-image]").naturalWidth > 0');
  assert.equal(runtime.getLibrary().files.length, 3);
  console.log('PASS: opening one image loads the same folder and focuses the selected image');

  const original = await fs.readFile(path.join(directory, '컷 02.png'));
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(profile, '복사본.png') });
  await window.webContents.executeJavaScript('window.silviewDesktop.saveImage(document.querySelector("[data-testid=viewer-image]").src, "복사본.png")');
  assert.deepEqual(await fs.readFile(path.join(profile, '복사본.png')), original);
  console.log('PASS: native save copies the exact original image bytes');

  // Exercise the actual native file-dialog IPC behind the visible image-open button.
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(directory, '컷 01.svg')] });
  await window.webContents.executeJavaScript('document.querySelector("button[aria-label=\\"이미지 열기\\"]").click()');
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]")?.alt === "컷 01.svg" && document.querySelector("[data-testid=viewer-image]").naturalHeight === 1200');
  assert.equal(runtime.getLibrary().files.length, 3);
  console.log('PASS: in-app image-open loads the same folder without a folder picker');

  const fit = await window.webContents.executeJavaScript('(() => { const image = document.querySelector("[data-testid=viewer-image]").getBoundingClientRect(); const viewport = document.querySelector("[data-testid=viewer-viewport]").getBoundingClientRect(); return image.top >= viewport.top && image.bottom <= viewport.bottom && image.left >= viewport.left && image.right <= viewport.right; })()');
  assert.equal(fit, true);
  await snapshot(window, 'portrait-fit.png');
  console.log('PASS: portrait top and bottom fit on screen at 100%');

  await window.webContents.executeJavaScript('document.querySelector("button[title=확대]").click(); document.querySelector("button[title=확대]").click()');
  await waitFor(window, 'document.querySelector("[data-testid=viewer-zoom]")?.textContent === "140%"');
  await window.webContents.executeJavaScript('document.querySelector("[aria-label=\\"다음 이미지\\"]").click()');
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]")?.alt === "컷 02.png"');
  assert.equal(await window.webContents.executeJavaScript('document.querySelector("[data-testid=viewer-zoom]").textContent'), '140%');
  await snapshot(window, 'zoom-next.png');
  console.log('PASS: next image retains 140% zoom');
  await testFullscreen(window);

  await window.webContents.executeJavaScript('Array.from(document.querySelectorAll("nav button")).find(button => button.textContent.trim() === "편집").click()');
  await waitFor(window, 'document.querySelector("canvas.lower-canvas")?.width > 0');
  await new Promise(resolve => setTimeout(resolve, 500));
  const editedPng = await window.webContents.executeJavaScript('document.querySelector("canvas.lower-canvas").toDataURL("image/png")');
  assert.equal(editedPng.startsWith('data:image/png;base64,'), true);
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(profile, '편집본.png') });
  await window.webContents.executeJavaScript(`window.silviewDesktop.saveImage(${JSON.stringify(editedPng)}, "편집본.png")`);
  assert.deepEqual(await fs.readFile(path.join(profile, '편집본.png')), Buffer.from(editedPng.split(',')[1], 'base64'));
  console.log('PASS: local image editor exports a PNG without a tainted canvas');
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(directory, '컷 02.png') });
  await window.webContents.executeJavaScript(`window.silviewDesktop.saveImage(${JSON.stringify(editedPng)}, "편집본.png")`);
  assert.deepEqual(await fs.readFile(path.join(directory, '컷 02.png')), original);
  await waitFor(window, 'document.querySelector("[role=alert]")?.textContent.includes("원본을 보존")');
  console.log('PASS: edited export refuses to overwrite an original image');
  await window.webContents.executeJavaScript('Array.from(document.querySelectorAll("nav button")).find(button => button.textContent.trim() === "뷰어").click()');

  const second = spawn(process.execPath, [path.join(__dirname, 'second-instance.cjs'), path.join(directory, '컷 10.svg')], { env: { ...process.env, SILVIEW_TEST_PROFILE: path.join(profile, 'profile') }, windowsHide: true, stdio: 'pipe' });
  let secondError = '';
  second.stderr.on('data', data => { secondError += data; });
  const secondExit = await new Promise((resolve, reject) => { second.on('error', reject); second.on('exit', resolve); });
  assert.equal(secondExit, 0, secondError);
  await waitFor(window, 'document.querySelector("[data-testid=viewer-image]")?.alt === "컷 10.svg" && document.querySelector("[data-testid=viewer-image]").naturalWidth > 0');
  assert.equal(await window.webContents.executeJavaScript('document.querySelector("[data-testid=viewer-zoom]").textContent'), '140%');
  console.log('PASS: a second Explorer-style launch reuses the window and selects the new file');
  await testCover(window, profile, directory);
  await testLongPanel(window, profile, runtime);
  await testImageOrder(window, profile, runtime);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(outputDirectory, 'result.json'), JSON.stringify({ passed: true, packagedResources: Boolean(process.env.SILVIEW_PACKAGED_ROOT), tests: ['single-file-folder', 'native-save', 'in-app-open', 'portrait-fit', 'zoom-retained', 'fullscreen', 'editor-export', 'original-protection', 'second-instance', 'white-cover-dialogue', 'long-panel-crop', 'numbered-image-order'], errors, captureErrors }, null, 2));
  app.exit(0);
})().catch(async error => {
  console.error(error.stack || error);
  await fs.mkdir(outputDirectory, { recursive: true });
  await fs.writeFile(path.join(outputDirectory, 'result.json'), JSON.stringify({ passed: false, error: error.stack || String(error), errors }, null, 2));
  app.exit(1);
});
