// Run with Electron to package the supplied square logo at the platform sizes.
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'public', 'new-icon.png');
const logo = nativeImage.createFromPath(source);
const { width, height } = logo.getSize();
if (width !== height || width < 512) {
  console.error('512px 이상의 정사각형 PNG가 필요합니다.');
  app.exit(1);
}

const png = size => logo.resize({ width: size, height: size, quality: 'best' }).toPNG();
for (const size of [32, 48, 96, 128, 192, 256, 512]) {
  fs.writeFileSync(path.join(root, 'public', `silview-${size}.png`), png(size));
}
fs.writeFileSync(path.join(root, 'public', 'icon500.png'), png(500));
fs.writeFileSync(path.join(root, 'extension', 'icons', 'icon.png'), png(128));

// ICO directory followed by the PNG payloads, including Explorer's small sizes.
const sizes = [16, 24, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
const icons = sizes.map((size, i) => {
  const image = png(size);
  const entry = 6 + 16 * i;
  header[entry] = header[entry + 1] = size === 256 ? 0 : size;
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(image.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += image.length;
  return image;
});
fs.writeFileSync(path.join(root, 'public', 'silview.ico'), Buffer.concat([header, ...icons]));
console.log('ChoView icons packaged', sizes);
app.exit(0);
