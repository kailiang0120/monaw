import { describe, expect, it } from 'vitest'
import { areaPixels, pictureSize } from './snapshotPicture'

const size = (width: number, height: number, sharp = false) => {
  const { width: w, height: h } = pictureSize(width, height, sharp)
  return [w, h]
}

describe('the size a snapshot is sent at', () => {
  it.each([
    [2560, 1440, false, [1024, 576]],
    [1920, 1080, false, [1024, 576]],
    [3440, 1440, false, [1187, 496]], // Same pixel count for a wide display, not the same edge.
    [1080, 1920, false, [576, 1024]],
    [2560, 1440, true, [1686, 948]],
    [900, 500, false, [900, 500]], // Never enlarged.
    [900, 500, true, [900, 500]],
    [20000, 50, false, [2048, 5]],
  ])('%i × %i, sharper: %s', (width, height, sharp, expected) => {
    expect(size(width as number, height as number, sharp as boolean)).toEqual(expected)
  })

  it('sends a chosen area with its own pixels, so it is readable and still small', () => {
    const area = areaPixels({ x: 0.25, y: 0.5, width: 0.3, height: 0.25 }, 2560, 1440)
    expect(area).toEqual({ x: 640, y: 720, width: 768, height: 360 })
    expect(pictureSize(area.width, area.height, false)).toEqual({ width: 768, height: 360, scale: 1 })
  })

  it('keeps an area inside the screen', () => {
    expect(areaPixels({ x: 1, y: 0.999, width: 0.5, height: 0.5 }, 100, 100)).toEqual({ x: 99, y: 99, width: 1, height: 1 })
    expect(areaPixels(null, 100, 50)).toEqual({ x: 0, y: 0, width: 100, height: 50 })
  })
})
