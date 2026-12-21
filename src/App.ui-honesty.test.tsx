import React from 'react'
import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { clearLocalData } from './lib/db'
import { seedExampleScoreForTest } from './test/seedScore'

describe('learner-facing capability copy', () => {
  beforeEach(async () => { await clearLocalData()
    window.sessionStorage.setItem("tingxian-auth", "ken"); window.localStorage.setItem("tingxian-active-account", "ken")
    await seedExampleScoreForTest() })
  afterEach(() => cleanup())

  it('advertises photo and PDF score imports with an honest size limit', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click((await screen.findAllByRole('button', { name: /上传新曲谱/ }))[0])

    expect(screen.getByLabelText('上传曲谱照片或 PDF')).toHaveAttribute('accept', 'image/png,image/jpeg,image/webp,application/pdf')
    expect(screen.getByText('支持 JPG、PNG、WEBP 照片或 PDF · 单文件不超过 10 MB')).toBeInTheDocument()
    expect(screen.getByText(/照片还能请小伙伴帮忙识谱校对/)).toBeInTheDocument()
  })

  it('describes video analysis without claiming live microphone recognition', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])

    expect(await screen.findByText(/获取 AI 建议，也可请老师点评/)).toBeInTheDocument()
    expect(screen.getByText(/练完还可以上传视频，获取 AI 建议或老师点评/)).toBeInTheDocument()
    expect(screen.queryByText(/麦克风|校准|实时识别/)).toBeNull()
  })

  it('对教师留言、奖杯点亮与探险奖励使用真实能力文案', () => {
    const video = readFileSync(`${process.cwd()}/src/views/VideoReview.tsx`, 'utf8')
    const skills = readFileSync(`${process.cwd()}/src/views/Skills.tsx`, 'utf8')
    const growth = readFileSync(`${process.cwd()}/src/views/Growth.tsx`, 'utf8')
    const shop = readFileSync(`${process.cwd()}/src/views/ShopPage.tsx`, 'utf8')

    expect(video).toContain('若已绑定老师，老师也可以查看存档并留言')
    expect(video).not.toContain('老师可以看到并给你写评语')
    expect(skills).toContain('若已绑定老师，也可以请老师查看并留言')
    expect(skills).not.toContain('老师就能给你写评语')
    expect(shop).toContain('每 7 格开启星光彩蛋宝箱')
    expect(shop).not.toContain('每第 7 格')
    expect(growth).toContain('老师首次评定即点亮对应奖杯')
  })

  it('内置示例谱展示真实生成的示例谱面图,素材加载失败时诚实回退六线谱与说明弹层', async () => {
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await userEvent.setup().click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('region', { name: '当前曲谱' })
    /* 内置示例态(2026-10-02 起):展示生成并登记发布白名单的《欢乐颂》谱面图,
       不再把结构化草稿渲染成字符六线谱;谱面图是真实素材,不属于伪造图片。 */
    const seededPreview = screen.getByRole('button', { name: '放大查看内置示例曲谱' })
    const exampleArt = seededPreview.querySelector('img')
    expect(exampleArt).toHaveAttribute('src', expect.stringContaining('score-example-ode-joy-20261002.png'))
    expect(screen.queryByRole('table', { name: '六线谱' })).not.toBeInTheDocument()
    expect(screen.queryByText('𝄞')).not.toBeInTheDocument()
    // 「放大进入」沉浸查看器:同一真实素材进查看器(可缩放),不是说明弹层
    await userEvent.setup().click(seededPreview)
    expect(screen.getByRole('dialog', { name: '曲谱放大查看' })).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: '关闭曲谱放大' }))

    // 素材加载失败:不展示破图,诚实回退已确认草稿的六线谱;点开是说明弹层
    fireEvent.error(exampleArt!)
    expect(await screen.findByRole('table', { name: '六线谱' })).toBeInTheDocument()
    await userEvent.setup().click(seededPreview)
    expect(screen.getByRole('dialog', { name: '内置示例说明' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '曲谱放大查看' })).not.toBeInTheDocument()
  })

  it('keeps an unscored silent video honest without retired poster workspace buttons', async () => {
    const user = userEvent.setup()
    render(<App videoDecoder={async () => ({ samples: new Float32Array(44100 * 10), sampleRate: 44100 })} />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(screen.queryByRole('button', { name: /海报分享|海报工作区/ })).toBeNull()
    await user.click(await screen.findByRole('button', { name: /上传弹奏视频/ }))
    await screen.findByRole('heading', { name: '上传一段弹奏视频，听听看' })

    const input = screen.getByLabelText('选择弹奏视频')
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(1024)], 'silent.mp4', { type: 'video/mp4' })] } })

    expect(await screen.findByText(/几乎没有听到琴声，没办法给出可靠的弹奏评语/)).toBeInTheDocument()
    expect(await screen.findByText(/声音样本不足，本次不请求 AI 点评、不评分，也不更新技能进度/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /生成双卡纪念|海报双卡|海报分享/ })).toBeNull()
    expect(screen.queryByText(/重新校准|实时单音|准确率|判分/)).toBeNull()
  })
})
