/** How the lines of a text atlas are drawn. */
export interface TextAtlasLook {
  /** A cell's size in pixels; one cell per line, one column */
  readonly cellWidth: number;
  readonly cellHeight: number;
  /** CSS font families; the size is the cell's height times `fontScale` */
  readonly fontFamily: string;
  readonly fontWeight: number;
  readonly fontScale: number;
  readonly fill: string;
  /** An outline around the glyphs, so they read over any background; width in pixels */
  readonly stroke?: { readonly color: string; readonly width: number };
}

/**
 * Lines of text drawn into an image, one centred line per cell of a single column, top to
 * bottom: cell `i` is `lines[i]`. A line wider than its cell is drawn narrower to fit.
 */
export function createTextAtlas(
  lines: readonly string[],
  look: TextAtlasLook,
): ImageData {
  const { cellWidth, cellHeight } = look;
  const canvas = new OffscreenCanvas(cellWidth, cellHeight * Math.max(1, lines.length));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('[textAtlas] no 2d context');
  context.font = `${look.fontWeight} ${Math.round(cellHeight * look.fontScale)}px ${look.fontFamily}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  const margin = look.stroke?.width ?? 0;
  lines.forEach((line, i) => {
    const x = cellWidth / 2;
    const y = cellHeight * (i + 0.5);
    const maxWidth = cellWidth - 2 * margin;
    if (look.stroke) {
      context.strokeStyle = look.stroke.color;
      context.lineWidth = look.stroke.width;
      context.strokeText(line, x, y, maxWidth);
    }
    context.fillStyle = look.fill;
    context.fillText(line, x, y, maxWidth);
  });
  return context.getImageData(0, 0, canvas.width, canvas.height);
}
