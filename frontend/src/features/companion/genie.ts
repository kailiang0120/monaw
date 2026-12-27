/** The panel drains into the mascot and grows back out of it, like a window going into the macOS Dock. */
const DURATION = 340
const STEPS = 24
const ROWS = 14
const EDGE = 24 // room around the panel, so its shadow is not cut
const NECK = 16 // half the width of the panel where it meets the mascot

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const ease = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t) }
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount

/** From the open panel to nothing. `x` and `y` are the mascot's centre, measured from the panel's top left corner. */
export function genieFrames(width: number, height: number, x: number, y: number): Keyframe[] {
  const depth = y + EDGE
  return Array.from({ length: STEPS + 1 }, (_, step) => {
    const progress = step / STEPS
    // The lower edge narrows first, then the whole panel slides down through the narrowing.
    const narrowing = ease(progress / 0.5)
    const slide = ease((progress - 0.15) / 0.85) * depth
    const sides = (screenY: number) => {
      const amount = ease((screenY + EDGE) / depth) * narrowing
      return [mix(-EDGE, x - NECK, amount), mix(width + EDGE, x + NECK, amount)]
    }
    const [topLeft, topRight] = sides(slide - EDGE)
    const squeeze = (topRight - topLeft) / (width + 2 * EDGE)
    const last = Math.min(height + EDGE, y - slide)
    const left: string[] = []
    const right: string[] = []
    for (let row = 0; row <= ROWS; row++) {
      const panelY = mix(-EDGE, last, row / ROWS)
      // The outline is drawn before the panel is squeezed, so undo the squeeze here.
      const [from, to] = sides(panelY + slide).map(side => x + (side - x) / squeeze)
      left.push(`${from.toFixed(1)}px ${panelY.toFixed(1)}px`)
      right.unshift(`${to.toFixed(1)}px ${panelY.toFixed(1)}px`)
    }
    return {
      clipPath: `polygon(${[...left, ...right].join(', ')})`,
      transform: `translateY(${slide.toFixed(1)}px) scaleX(${squeeze.toFixed(4)})`,
      transformOrigin: `${x}px 0`,
      opacity: 1 - clamp((progress - 0.85) / 0.15),
    }
  })
}

export function motionAllowed(element: Element): boolean {
  return typeof element.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Starts the motion, or turns a running one round from where it is. Null when nothing should move. */
export function moveGenie(panel: HTMLElement, mascot: HTMLElement, open: boolean, running: Animation | null): Animation | null {
  if (!running && !motionAllowed(panel)) return null
  let motion = running
  if (!motion) {
    const from = panel.getBoundingClientRect()
    const to = mascot.getBoundingClientRect()
    motion = panel.animate(
      genieFrames(from.width, from.height, to.left + to.width / 2 - from.left, to.top + to.height / 2 - from.top),
      { duration: DURATION, fill: 'both' },
    )
    if (open) motion.currentTime = DURATION
  }
  motion.playbackRate = open ? -1 : 1.25
  motion.play()
  return motion
}

/** A hidden window plays nothing, so never wait for the motion alone. */
export function genieFinished(motion: Animation): Promise<unknown> {
  return Promise.race([motion.finished.catch(() => {}), new Promise(resolve => setTimeout(resolve, DURATION + 150))])
}
