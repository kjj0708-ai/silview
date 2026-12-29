import { Canvas, Rect, Textbox, type FabricObject, type Point } from 'fabric';

export type RegionTool = 'crop' | 'cover';

export function isCover(object?: FabricObject | null) {
  return object instanceof Rect && 'name' in object && object.name === 'whiteCover';
}

export function createDialogue(cover: FabricObject) {
  const center = cover.getCenterPoint();
  const width = cover.getScaledWidth() * 0.94;
  const dialogueHeight = cover.getScaledHeight() * 0.92;
  const text = new Textbox('새 대사', {
    left: center.x, top: center.y, angle: cover.angle,
    originX: 'center', originY: 'center', textAlign: 'center', splitByGrapheme: true,
    width, minWidth: 1, fontSize: Math.min(dialogueHeight * 0.6, width / 4),
    fill: '#000000', fontFamily: 'Inter, sans-serif', lineHeight: 1.1,
  });
  text.set({ dialogueHeight });
  return text;
}

// Refit on input (including pasted Korean and explicit line breaks), keeping the
// textbox centred. The maximum height is in scene units, not screen pixels.
export function fitDialogue(text: FabricObject) {
  if (!(text instanceof Textbox) || !('dialogueHeight' in text) || typeof text.dialogueHeight !== 'number') return;
  const limit = text.dialogueHeight;
  let low = 1;
  let high = Math.min(limit * 0.6, text.width / 4);
  text.set('fontSize', high);
  if (text.height <= limit) return;
  while (high - low > 0.5) {
    const size = (low + high) / 2;
    text.set('fontSize', size);
    if (text.height > limit) high = size;
    else low = size;
  }
  text.set('fontSize', low);
}

// Fabric scene points are independent of the current pan, zoom and display DPI.
export function drawRegion(canvas: Canvas, tool: RegionTool, complete: (region: Rect) => void) {
  const image = canvas.getObjects().find(o => 'name' in o && o.name === 'baseImage');
  if (!image) return;
  const bounds = image.getBoundingRect();
  const constrain = (point: Point) => ({
    x: Math.max(bounds.left, Math.min(bounds.left + bounds.width, point.x)),
    y: Math.max(bounds.top, Math.min(bounds.top + bounds.height, point.y)),
  });
  let start: { x: number; y: number } | undefined;
  let region: Rect | undefined;
  canvas.discardActiveObject();
  canvas.selection = false;
  canvas.skipTargetFind = true;
  canvas.defaultCursor = 'crosshair';
  canvas.setCursor('crosshair');
  canvas.requestRenderAll();

  const offDown = canvas.on('mouse:down', ({ scenePoint }) => {
    if (region) return;
    start = constrain(scenePoint);
    const unit = 1 / canvas.getZoom();
    region = new Rect({
      left: start.x, top: start.y, width: 0, height: 0,
      selectable: false, evented: false, excludeFromExport: true,
      ...(tool === 'cover'
        ? { fill: '#ffffff', stroke: null, strokeWidth: 0 }
        : { fill: 'rgba(59,130,246,0.12)', stroke: '#3b82f6', strokeWidth: 2 * unit, strokeDashArray: [6 * unit, 4 * unit] }),
    });
    canvas.add(region);
  });

  const resize = (point: Point) => {
    if (!start || !region) return;
    const end = constrain(point);
    region.set({
      left: Math.min(start.x, end.x), top: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
    });
    region.setCoords();
    canvas.requestRenderAll();
  };
  const offMove = canvas.on('mouse:move', ({ scenePoint }) => resize(scenePoint));
  const offUp = canvas.on('mouse:up', ({ scenePoint }) => {
    if (!region) return;
    resize(scenePoint);
    const finished = region;
    region = undefined;
    start = undefined;
    const minimum = tool === 'crop' ? 5 : 2 / canvas.getZoom();
    if (finished.width < minimum || finished.height < minimum) {
      canvas.remove(finished);
      return;
    }
    complete(finished);
  });
  return () => {
    offDown();
    offMove();
    offUp();
    if (region) canvas.remove(region);
    canvas.defaultCursor = 'grab';
    canvas.setCursor('grab');
    canvas.selection = true;
    canvas.skipTargetFind = false;
    canvas.requestRenderAll();
  };
}
