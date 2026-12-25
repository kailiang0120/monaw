/**
 * The picture a snapshot is sent as. Models charge by width and height, not by
 * file size, so the usual picture is small; a smaller area keeps its own pixels
 * and is both cheaper and easier to read than a sharper picture of everything.
 * The backend applies the same kind of limit again before any request.
 */
const USUAL_PIXELS = 1024 * 576
const SHARP_PIXELS = 1600 * 1000
const MAX_EDGE = 2048
/** Below this, ordinary interface text is no longer reliably readable. */
const READABLE_SCALE = 0.8

/** Fractions of the whole screen, so they hold at any display size. */
export interface Area { x: number; y: number; width: number; height: number }
export interface Picture { dataUrl: string; width: number; height: number; readable: boolean }

export function pictureSize(width: number, height: number, sharp: boolean): { width: number; height: number; scale: number } {
  const scale = Math.min(1, Math.sqrt((sharp ? SHARP_PIXELS : USUAL_PIXELS) / (width * height)), MAX_EDGE / Math.max(width, height))
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), scale }
}

/** The area's pixels in the source, always at least one and never outside it. */
export function areaPixels(area: Area | null, width: number, height: number) {
  if (!area) return { x: 0, y: 0, width, height }
  const x = Math.min(width - 1, Math.max(0, Math.round(area.x * width)))
  const y = Math.min(height - 1, Math.max(0, Math.round(area.y * height)))
  return {
    x, y,
    width: Math.min(width - x, Math.max(1, Math.round(area.width * width))),
    height: Math.min(height - y, Math.max(1, Math.round(area.height * height))),
  }
}

export async function renderPicture(source: string, area: Area | null, sharp: boolean): Promise<Picture> {
  const image = new Image()
  image.src = source
  await image.decode()
  const from = areaPixels(area, image.naturalWidth, image.naturalHeight)
  const size = pictureSize(from.width, from.height, sharp)
  const readable = size.scale >= READABLE_SCALE
  if (!area && size.scale === 1) return { dataUrl: source, width: size.width, height: size.height, readable }
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Monaw couldn’t prepare the picture. Take the snapshot again.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, from.x, from.y, from.width, from.height, 0, 0, size.width, size.height)
  return { dataUrl: canvas.toDataURL('image/png'), width: size.width, height: size.height, readable }
}
