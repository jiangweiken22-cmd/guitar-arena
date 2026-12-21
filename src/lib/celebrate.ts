import confetti from 'canvas-confetti'

/** One restrained burst for meaningful milestones; respect the user's motion preference. */
export function celebrateMilestone() {
  if (typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  void confetti({ particleCount: 54, spread: 62, startVelocity: 34, origin: { y: 0.68 }, colors: ['#FE6A2E', '#FFC24B', '#58CC02', '#1CB0F6'], disableForReducedMotion: true })
}
