declare module 'canvas-confetti' {
  type ConfettiOptions = {
    particleCount?: number
    angle?: number
    spread?: number
    startVelocity?: number
    scalar?: number
    ticks?: number
    zIndex?: number
    origin?: { x?: number; y?: number }
    colors?: string[]
    disableForReducedMotion?: boolean
  }

  export default function confetti(options?: ConfettiOptions): Promise<null> | null
}
