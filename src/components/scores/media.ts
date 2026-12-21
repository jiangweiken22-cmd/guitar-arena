/**
 * P3 曲谱库共用的文件/预览小工具(与 App.tsx 的私有 blob 助手同形,
 * 独立成模块供 src/components/scores/ 下的组件使用,不回改 App 的私有实现)。
 */
import { sha256Hex } from '../../lib/sha256'

/** Blob → objectURL;不支持 createObjectURL 的环境(jsdom/内嵌 webview)降级 data URL。 */
export async function blobPreviewUrl(blob: Blob): Promise<string> {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') return URL.createObjectURL(blob)
  if (typeof FileReader === 'undefined') throw new Error('当前环境无法预览文件')
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('文件预览失败'))
    reader.onerror = () => reject(reader.error ?? new Error('文件预览失败'))
    reader.readAsDataURL(blob)
  })
}

export function releaseBlobPreviewUrl(url: string): void {
  if (!url.startsWith('blob:')) return
  URL.revokeObjectURL?.(url)
}

export async function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  if (typeof FileReader === 'undefined') throw new Error('当前环境无法读取文件')
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => reader.result instanceof ArrayBuffer
      ? resolve(new Uint8Array(reader.result))
      : reject(new Error('文件读取失败'))
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'))
    reader.readAsArrayBuffer(blob)
  })
}

/** Blob → base64(不带 data: 前缀),供 POST /media 的 JSON body。分块转换避免栈溢出。 */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = await blobBytes(blob)
  let binary = ''
  const CHUNK = 0x8000
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK))
  }
  return btoa(binary)
}

/**
 * 照片谱的内容指纹:曲名 + 文件名 + 字节内容 → SHA-256 hex。
 * 同一照片重复导入得到相同 scoreKey;不同照片即使同名同尺寸也不同键。
 */
export async function scoreContentHash(title: string, fileName: string, bytes: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`photo-score:${title}:${fileName}:`)
  const digestInput = new Uint8Array(header.length + bytes.length)
  digestInput.set(header)
  digestInput.set(bytes, header.length)
  return sha256Hex(digestInput)
}
