import { describe, expect, it } from 'vitest'
import { displayVideoTitle } from './videoTitle'

describe('displayVideoTitle', () => {
  it('去掉扩展名并保留可读名字', () => {
    expect(displayVideoTitle('practice-demo.mp4')).toBe('practice-demo')
    expect(displayVideoTitle('真实视频线上验收样本')).toBe('真实视频线上验收样本')
    expect(displayVideoTitle('beethoven-demo.MOV')).toBe('beethoven-demo')
    expect(displayVideoTitle('history-check.mp4')).toBe('history-check')
  })

  it('UUID/哈希形态返回空串(调用方回退「练习视频」)', () => {
    expect(displayVideoTitle('f_f56a6071-969f-4baf-969f-6454ed98fa3e.mp4')).toBe('')
    expect(displayVideoTitle('550e8400-e29b-41d4-a716-446655440000.webm')).toBe('')
  })

  it('相机默认名与时间戳名返回空串', () => {
    expect(displayVideoTitle('IMG_6012.mov')).toBe('')
    expect(displayVideoTitle('VID_20260914.mp4')).toBe('')
    expect(displayVideoTitle('20260914_213000.mp4')).toBe('')
  })

  it('空值与纯扩展名安全返回空串', () => {
    expect(displayVideoTitle('')).toBe('')
    expect(displayVideoTitle(null)).toBe('')
    expect(displayVideoTitle(undefined)).toBe('')
    expect(displayVideoTitle('.mp4')).toBe('')
  })
})
