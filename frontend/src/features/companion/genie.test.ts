import { afterEach, expect, it, vi } from 'vitest'
import { genieFrames, motionAllowed, moveGenie } from './genie'

const points = (frame: Keyframe) => [...String(frame.clipPath).matchAll(/(-?[\d.]+)px (-?[\d.]+)px/g)].map(([, x, y]) => [Number(x), Number(y)])

afterEach(() => vi.unstubAllGlobals())

it('starts as the whole panel, narrows its lower edge first, and ends inside the mascot', () => {
  const [width, height, x, y] = [360, 160, 310, 240]
  const frames = genieFrames(width, height, x, y)
  const first = points(frames[0])
  // The outline first holds the panel and its shadow, so nothing changes until it moves.
  expect(Math.min(...first.map(([left]) => left))).toBeLessThan(0)
  expect(Math.max(...first.map(([right]) => right))).toBeGreaterThan(width)
  expect(frames[0]).toMatchObject({ transform: 'translateY(0.0px) scaleX(1.0000)', opacity: 1 })
  // Every frame has the same number of points, or the browser would jump between them.
  expect(new Set(frames.map(frame => points(frame).length)).size).toBe(1)
  const early = points(frames[6])
  const rows = early.length / 2
  const widthAt = (row: number) => early[early.length - 1 - row][0] - early[row][0]
  expect(widthAt(rows - 1)).toBeLessThan(widthAt(0) * 0.8)
  const last = frames[frames.length - 1]
  expect(last.opacity).toBeCloseTo(0)
  expect(Number(/translateY\(([\d.]+)px/.exec(String(last.transform))![1])).toBeGreaterThanOrEqual(y)
})

it('turns a running motion round, and stays still when motion is reduced', () => {
  const motion = { currentTime: 0, playbackRate: 1, play: vi.fn() } as unknown as Animation
  const panel = Object.assign(document.createElement('div'), { animate: vi.fn(() => motion) })
  const mascot = document.createElement('button')
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  expect(moveGenie(panel, mascot, true, null)).toBe(motion)
  expect(motion.playbackRate).toBeLessThan(0)
  motion.currentTime = 120
  expect(moveGenie(panel, mascot, false, motion)).toBe(motion)
  expect(motion.playbackRate).toBeGreaterThan(1) // closing is a little faster
  expect(motion.currentTime).toBe(120)
  expect(panel.animate).toHaveBeenCalledOnce()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  expect(motionAllowed(panel)).toBe(false)
  expect(moveGenie(panel, mascot, false, null)).toBeNull()
})
