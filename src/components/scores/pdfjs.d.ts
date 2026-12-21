export const GlobalWorkerOptions: { workerSrc: string }
export function getDocument(options: { data: Uint8Array; useSystemFonts: boolean }): {
  promise: Promise<{
    numPages: number
    getPage(number: number): Promise<{
      getViewport(options: { scale: number }): { width: number; height: number }
      render(options: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number }; transform: number[] }): { promise: Promise<void>; cancel(): void }
    }>
  }>
  destroy(): Promise<void>
}
