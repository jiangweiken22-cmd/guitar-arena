import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')

describe('退役跟弹功能的源码边界', () => {
  it('不再发布跟弹组件或麦克风采集与校准模块', () => {
    for (const path of [
      'src/components/FollowScore.tsx',
      'src/lib/audio/devices.ts',
      'src/config/practice-timing.ts',
    ]) {
      expect(existsSync(resolve(root, path)), path).toBe(false)
    }

    const app = readFileSync(resolve(root, 'src/App.tsx'), 'utf8')
    expect(app).not.toMatch(/MicrophoneCapture|DynamicScoreFollower|开始跟弹|开始校准/)
  })

  it('音频核心只保留视频离线分析所需的纯类型与函数', () => {
    const audio = readFileSync(resolve(root, 'src/lib/audio/audio.ts'), 'utf8')

    expect(audio).not.toMatch(/detectAudioSupport|loadAnalysisWorklet|assessCalibrationQuality|DynamicScoreFollower/)
    expect(audio).not.toMatch(/navigator\.mediaDevices|getUserMedia|AudioWorklet|AnalyserNode/)
    expect(audio).toMatch(/export function detectNoteOnset/)
    expect(audio).toMatch(/export function classifyTargetEventEvidence/)
  })

  it('不再发布退役跟弹与输入设备样式', () => {
    const styles = [
      readFileSync(resolve(root, 'src/styles.css'), 'utf8'),
      readFileSync(resolve(root, 'src/styles/stardew.css'), 'utf8'),
    ].join('\n')

    expect(styles).not.toMatch(/\.mic-status|\.listen-panel|\.input-device-controls|\.signal-checks/)
    expect(styles).not.toMatch(/\.calibration-hint|\.microphone-recovery|\.practice-follow-button|\.sd-follow-score/)
  })

  it('Web 文档不再宣称实时跟弹或原生麦克风权限', () => {
    const requiredDocs = ['docs/pwa-install.md', 'docs/third-party-notices.md']
    for (const path of requiredDocs) {
      expect(existsSync(resolve(root, path)), path).toBe(true)
    }
    const docs = [
      'docs/p0-evaluation-manifest.md',
      ...requiredDocs,
    ]
      .filter((path) => existsSync(resolve(root, path)))
      .map((path) => readFileSync(resolve(root, path), 'utf8'))
      .join('\n')

    expect(docs).not.toMatch(/麦克风用途说明|听音跟练|当前实时单音跟随器|现有 Web Audio 基线|current live pitch path/)
  })
})
