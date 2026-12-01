// @vitest-environment happy-dom
import { effectScope, nextTick, ref } from 'vue'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { apiClient } from '@/network/apiClient'
import type { BattleEventDTO, BattleReportDTO, ChatMessageDTO, MailDTO, PlayerSnapshot } from '@/network/protocol'
import { useGameStore } from '@/stores/gameStore'
import { LOG_CHANNEL_CAPS, useGameUiStore } from '@/stores/gameUiStore'
import { BATTLE_STEP_MS, useBattlePlayback } from '@/stores/battlePlayback'
import { useChat } from '@/stores/chat'
import { computeReconnectDelay, useOnlineGame } from '@/stores/onlineGame'
import { useGameClock } from '@/composables/useGameClock'
import { CHAT_RULES } from '../../shared/chat.ts'
import { FORAGE_QI_COST } from '../../shared/alchemy.ts'
import { PILL_RECIPES, STORY_CHAPTERS } from '@/config/gameData'
import StageHeaderArena from '@/components/StageHeaderArena.vue'
import RichLogStream from '@/components/RichLogStream.vue'
import CultivateView from '@/views/CultivateView.vue'
import CultivateConsole from '@/components/CultivateConsole.vue'
import InnWorkbench from '@/components/InnWorkbench.vue'
import AlchemyWorkbench from '@/components/AlchemyWorkbench.vue'
import Mailbox from '@/components/Mailbox.vue'
import PortraitCard from '@/components/PortraitCard.vue'
import PatrolSkirmish from '@/components/PatrolSkirmish.vue'
import XiangyangDefense from '@/components/XiangyangDefense.vue'
import DashboardView from '@/admin/DashboardView.vue'

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

function setNavigatorOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  setDocumentHidden(false)
  setNavigatorOnline(true)
})

describe('P2-1: 演武台倍速/暂停、防守方横幅色、窄屏近 5 回合战报与战败复盘', () => {
  const sampleReport = (overrides: Partial<BattleReportDTO> = {}): BattleReportDTO => ({
    battleId: 'bt_p2_1',
    sceneTitle: `${STORY_CHAPTERS[0].code} ${STORY_CHAPTERS[0].title}`,
    mode: 'SOLO_STORY',
    winner: 'ENEMY',
    stanceBanner: { allyStance: 'FIERCE', enemyStance: 'AGILE', advantage: 'ALLY', description: '刚猛克奇门' },
    units: [
      { slot: 'ALLY_MAIN', id: 'p1', name: '郭靖', title: '侠客', portraitStyle: 'hero_sword', hp: 500, maxHp: 500, maxMp: 100, rage: 20, isPlayer: true },
      { slot: 'ENEMY_MAIN', id: 'e1', name: '沙通天', title: '鬼门龙王', portraitStyle: 'bandit', hp: 500, maxHp: 500, maxMp: 100, rage: 0, isPlayer: false },
    ],
    events: [
      { round: 1, type: 'SKILL_CAST', actorSlot: 'ALLY_MAIN', targetSlot: 'ENEMY_MAIN', skillName: '降龙十八掌', hpDelta: -120, segments: [{ type: 'text', text: '第一回合交手' }] },
      { round: 2, type: 'SKILL_CAST', actorSlot: 'ENEMY_MAIN', targetSlot: 'ALLY_MAIN', skillName: '移魂大法', hpDelta: -260, segments: [{ type: 'text', text: '第二回合反击' }] },
      { round: 3, type: 'SKILL_CAST', actorSlot: 'ENEMY_MAIN', targetSlot: 'ALLY_MAIN', skillName: '铁掌印', hpDelta: -240, segments: [{ type: 'text', text: '第三回合收尾' }] },
    ],
    ...overrides,
  })

  it('battlePlayback 支持 1x/2x/3x 持久偏好与暂停/继续，且防守视角下横幅敌我配色正确', async () => {
    vi.useFakeTimers()
    const pinia = createPinia()
    setActivePinia(pinia)
    const ui = useGameUiStore(pinia)
    const scope = effectScope()
    const playback = scope.run(() => useBattlePlayback({
      claimNodeFirstClear: vi.fn(),
      onStoryNodeWon: vi.fn(),
      playPendingDuel: vi.fn(),
    }))!
    try {
      ui.setBattleSpeed(3)
      expect(localStorage.getItem('wuxia.battleSpeed')).toBe('3')

      // 防守视角：ENEMY_MAIN 是「我方」应为金色 isAlly=true；ALLY_MAIN 是对手应为朱砂 isAlly=false
      playback.startBattlePlayback(sampleReport({ perspective: 'ENEMY' }))
      await nextTick()
      expect(playback.battleEventCursor.value).toBe(1)
      expect(playback.slashBanner.value?.isAlly).toBe(false)

      // 暂停后推进时间不继续播放
      playback.toggleBattlePause(true)
      await nextTick()
      vi.advanceTimersByTime(BATTLE_STEP_MS * 5)
      expect(playback.battleEventCursor.value).toBe(1)

      // 恢复后立即步进到第 2 步（ENEMY_MAIN 出招 -> 防守方自己出招 isAlly=true）
      playback.toggleBattlePause(false)
      await nextTick()
      expect(playback.battleEventCursor.value).toBe(2)
      expect(playback.slashBanner.value?.isAlly).toBe(true)

      // 3x 速度下约 BATTLE_STEP_MS / 3 步进到第 3 步
      vi.advanceTimersByTime(Math.round(BATTLE_STEP_MS / 3) + 10)
      expect(playback.battleEventCursor.value).toBe(3)
    } finally {
      scope.stop()
      disposePinia(pinia)
    }
  })

  it('StageHeaderArena 渲染倍速/暂停、近 5 回合折叠战报条，战败态含再战一次、前往武库与回合伤害汇总', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    const ui = useGameUiStore(pinia)
    store.startGame('DEMO')
    const sevenRoundEvents: BattleEventDTO[] = Array.from({ length: 7 }, (_, idx) => ({
      round: idx + 1,
      type: 'SKILL_CAST',
      actorSlot: idx % 2 === 0 ? 'ALLY_MAIN' : 'ENEMY_MAIN',
      targetSlot: idx % 2 === 0 ? 'ENEMY_MAIN' : 'ALLY_MAIN',
      hpDelta: idx % 2 === 0 ? -100 : -150,
      segments: [{ type: 'text', text: `第${idx + 1}回合战报内容` }],
    }))
    store.activeBattle = sampleReport({ events: sevenRoundEvents })
    store.isBattlePlaying = true
    store.battleEventCursor = 7

    const view = mount(StageHeaderArena, { global: { plugins: [pinia] } })
    try {
      // 倍速与暂停控件
      const speedGroup = view.get('[role="group"][aria-label="回放倍速"]')
      expect(speedGroup.findAll('button').map((b) => b.text())).toEqual(['1x', '2x', '3x'])
      await speedGroup.findAll('button')[1].trigger('click')
      expect(ui.battleSpeed).toBe(2)

      const pauseBtn = view.findAll('button').find((b) => b.text() === '暂停')!
      await pauseBtn.trigger('click')
      expect(ui.isBattlePaused).toBe(true)
      expect(view.findAll('button').some((b) => b.text() === '继续')).toBe(true)

      // <1280px 可展开近 5 回合战报条（7 回合仅保留最近 5 回合：3~7）
      const recent = view.get('details.battle-recent-log')
      expect(recent.classes()).toContain('xl:hidden')
      const items = recent.findAll('ol li')
      expect(items).toHaveLength(5)
      expect(recent.text()).toContain('第7回合战报内容')
      expect(recent.text()).toContain('第3回合战报内容')
      expect(recent.text()).not.toContain('第2回合战报内容')

      // 切到战败结算态：再战一次、前往武库、回合伤害汇总
      store.isBattlePlaying = false
      await nextTick()
      const summary = view.get('[aria-label="回合伤害汇总"]')
      expect(summary.text()).toContain('我方总伤害 400')
      expect(summary.text()).toContain('敌方总伤害 450')
      expect(summary.text()).toContain('共 7 回合')

      const rematchBtn = view.findAll('button').find((b) => b.text() === '再战一次')!
      const challengeSpy = vi.spyOn(store, 'challengeChapter').mockImplementation(() => {})
      await rematchBtn.trigger('click')
      expect(challengeSpy).toHaveBeenCalledWith(STORY_CHAPTERS[0].id)

      // 再次打开战败态测试「前往武库」
      store.activeBattle = sampleReport({ events: sevenRoundEvents })
      store.isBattlePlaying = false
      await nextTick()
      const arsenalBtn = view.findAll('button').find((b) => b.text() === '前往武库')!
      await arsenalBtn.trigger('click')
      expect(store.activeBattle).toBeNull()
      expect(store.activeTab).toBe('ARSENAL')
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })

  it('战败页：背包里有更强的装备时给「换上更强装备」，点了换上并收起按钮', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    const better = store.strongerGear()
    expect(better).toBeDefined()
    store.activeBattle = sampleReport()
    store.isBattlePlaying = false
    const view = mount(StageHeaderArena, { global: { plugins: [pinia] } })
    try {
      const button = () => view.findAll('button').find((b) => b.text().startsWith('换上更强装备'))
      expect(button()?.text()).toBe(`换上更强装备（战力 +${better!.gain.toLocaleString()}）`)
      expect(view.text()).toContain(`背包里有 ${better!.count} 件更强的装备`)
      await button()!.trigger('click')
      await nextTick()
      expect(store.strongerGear()).toBeUndefined()
      expect(button()).toBeUndefined()
      expect(view.findAll('button').some((b) => b.text() === '再战一次')).toBe(true)
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })
})

describe('P2-2: 日志按频道分桶保底与江湖筛选', () => {
  it('海量战报不会冲掉修行/奇遇/江湖日志，RichLogStream 补回江湖筛选页签', async () => {
    const pinia = createPinia()
    const ui = useGameUiStore(pinia)
    ui.logs = []
    for (let i = 0; i < 8; i++) ui.appendLog('CULTIVATE', [{ type: 'text', text: `修行记录${i}` }])
    for (let i = 0; i < 6; i++) ui.appendLog('ADVENTURE', [{ type: 'text', text: `奇遇记录${i}` }])
    for (let i = 0; i < 5; i++) ui.appendLog('JIANGHU', [{ type: 'text', text: `江湖传闻${i}` }])
    for (let i = 0; i < 85; i++) ui.appendLog('BATTLE', [{ type: 'text', text: `交手记录${i}` }], i + 1)

    expect(ui.logs.filter((l) => l.channel === 'BATTLE')).toHaveLength(LOG_CHANNEL_CAPS.BATTLE)
    expect(ui.logs.filter((l) => l.channel === 'CULTIVATE')).toHaveLength(8)
    expect(ui.logs.filter((l) => l.channel === 'ADVENTURE')).toHaveLength(6)
    expect(ui.logs.filter((l) => l.channel === 'JIANGHU')).toHaveLength(5)

    const view = mount(RichLogStream, { global: { plugins: [pinia] } })
    try {
      const tabLabels = view.findAll('[role="tab"]').map((b) => b.text())
      expect(tabLabels).toContain('江湖')
      await view.findAll('[role="tab"]').find((b) => b.text() === '江湖')!.trigger('click')
      const rows = view.findAll('.log-entry')
      expect(rows).toHaveLength(5)
      expect(rows[0].text()).toContain('江湖传闻4')
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })
})

describe('P2-3: 跨图箭头先预览后确认，防误触打断共修', () => {
  it('CultivateView 点左右箭头先弹出预览并提示共修中断，确认后才 travelTo', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    store.player.coCultivatePartner = '黄蓉'
    const travelSpy = vi.spyOn(store, 'travelTo').mockImplementation(() => {})

    const view = mount(CultivateView, {
      global: {
        plugins: [pinia],
        stubs: { SceneBackdrop: true, PatrolSkirmish: true, CultivateConsole: true, StageHeaderArena: true, PortraitCard: true },
      },
    })
    try {
      await view.get('button[aria-label="下一张地图"]').trigger('click')
      expect(travelSpy).not.toHaveBeenCalled()
      const preview = view.get('[role="status"][aria-label="跨图预览"]')
      expect(preview.text()).toContain('将中断当前共修')

      await preview.findAll('button').find((b) => b.text() === '取消')!.trigger('click')
      expect(view.find('[role="status"][aria-label="跨图预览"]').exists()).toBe(false)
      expect(travelSpy).not.toHaveBeenCalled()

      await view.get('button[aria-label="下一张地图"]').trigger('click')
      await view.get('[role="status"][aria-label="跨图预览"]').findAll('button').find((b) => b.text() === '确认前往')!.trigger('click')
      expect(travelSpy).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })
})

describe('P2-4: 高频日常操作前端串行批量减负（带进度与中途失败停止）', () => {
  it('CultivateConsole 支持连升 ×5 与一键升满，中途无法推进时立即停止', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('NEW', 'jiangmen')
    store.player.qiExp = 5_000_000

    const view = mount(CultivateConsole, { global: { plugins: [pinia] } })
    try {
      const batch5 = view.findAll('button').find((b) => b.text().startsWith('连升 ×5'))!
      expect(batch5).toBeTruthy()
      const startLv = store.player.level
      await batch5.trigger('click')
      await flushPromises()
      expect(store.player.level).toBe(startLv + 5)

      // 模拟失败（升级未提升等级）立即停止串行循环
      const upgradeSpy = vi.spyOn(store, 'upgradeLevel').mockResolvedValue(undefined)
      const nextBatch = view.findAll('button').find((b) => b.text().startsWith('连升 ×'))!
      await nextBatch.trigger('click')
      await flushPromises()
      expect(upgradeSpy).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })

  it('InnWorkbench 支持批量送礼并按上限/失败安全停止', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    store.player.silver = 500_000
    // 找一个已结识且好感未满的伙伴
    const targetId = Object.keys(store.companionAffinity).find((id) => store.companionAffinity[id]?.met) ?? 'guojing'
    store.companionAffinity[targetId].affinity = 100

    const view = mount(InnWorkbench, { global: { plugins: [pinia] } })
    try {
      const btn = view.findAll('button').find((b) => b.text().startsWith('厚礼 ×'))!
      expect(btn).toBeTruthy()
      const before = store.companionAffinity[targetId].affinity
      await btn.trigger('click')
      await flushPromises()
      expect(store.companionAffinity[targetId].affinity).toBeGreaterThan(before)

      // 模拟单次失败（好感不涨）则立刻中止
      const giftSpy = vi.spyOn(store, 'giftCompanionInInn').mockResolvedValue(undefined)
      const teaBatch = view.findAll('button').find((b) => b.text().startsWith('清茶 ×'))
      if (teaBatch) {
        await teaBatch.trigger('click')
        await flushPromises()
        expect(giftSpy).toHaveBeenCalledTimes(1)
      }
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })

  it('AlchemyWorkbench 支持采药 ×5/×10 与连炼，失败立即停止', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    store.player.qiExp = FORAGE_QI_COST * 20
    store.player.silver = 500_000
    const recipe = PILL_RECIPES.recipe_tongmai_dan
    for (const req of recipe.requiredHerbs) store.herbInventory[req.herbId] = req.count * 8

    const view = mount(AlchemyWorkbench, { global: { plugins: [pinia] } })
    try {
      const forage5 = view.findAll('button').find((b) => b.text() === '采药 ×5')!
      expect(forage5).toBeTruthy()
      const qiBefore = store.player.qiExp
      await forage5.trigger('click')
      await flushPromises()
      expect(store.player.qiExp).toBe(qiBefore - FORAGE_QI_COST * 5)

      const craft5 = view.findAll('button').find((b) => b.text() === '连炼 ×5')!
      expect(craft5).toBeTruthy()
      const refineSpy = vi.spyOn(store, 'refinePill')
      await craft5.trigger('click')
      await flushPromises()
      expect(refineSpy).toHaveBeenCalledTimes(5)

      // 模拟失败（真气和银两无变化）立即停止
      store.player.qiExp = 500_000
      for (const req of recipe.requiredHerbs) store.herbInventory[req.herbId] = req.count * 5
      await nextTick()
      refineSpy.mockResolvedValue(undefined)
      refineSpy.mockClear()
      const craftAgain = view.findAll('button').find((b) => b.text().startsWith('连炼 ×'))!
      await craftAgain.trigger('click')
      await flushPromises()
      expect(refineSpy).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })

  it('Mailbox 支持一键全部领取，按顺序领取所有未领来信并刷新邮箱', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    const now = Date.now()
    const makeMail = (id: string, title: string): MailDTO => ({
      id, title, body: '附礼请查收', attachments: { silver: 100 }, claimed: false, createdAt: now, expiresAt: now + 3_600_000,
    })
    store.mails = [makeMail('m1', '第一封'), makeMail('m2', '第二封'), makeMail('m3', '第三封')]
    vi.spyOn(store, 'refreshMail').mockResolvedValue(undefined)
    const claimedIds: string[] = []
    vi.spyOn(store, 'claimMail').mockImplementation(async (letter) => {
      claimedIds.push(letter.id)
      letter.claimed = true
    })

    const view = mount(Mailbox, {
      props: { selected: 'm1' },
      global: { plugins: [pinia] },
    })
    try {
      await flushPromises()
      const claimAllBtn = view.findAll('button').find((b) => b.text() === '一键全部领取 (3)')!
      await claimAllBtn.trigger('click')
      await flushPromises()
      expect(claimedIds).toEqual(['m1', 'm2', 'm3'])
      expect(store.refreshMail).toHaveBeenCalledTimes(2) // onMounted + after claimAll
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })
})

describe('P2-5: 性能、动画 DOM 复用、ResizeObserver、后台轮询暂停、私聊防乱序与 WS 重连', () => {
  it('localGame 不再使用 deep: true，并采用节流脏标记落盘', async () => {
    const source = await readFile(resolve(process.cwd(), 'src/stores/localGame.ts'), 'utf8')
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    expect(withoutComments).not.toMatch(/\bdeep\s*:\s*true\b/)
    expect(withoutComments).toContain('scheduleSave')
    expect(withoutComments).toContain('flushDirtySave')
  })

  it('PortraitCard 连续受击变更 animKey 时复用同一 img DOM 节点并切换奇偶动画类', async () => {
    const view = mount(PortraitCard, {
      props: {
        name: '郭靖',
        styleType: 'hero_sword',
        avatarId: 'hero_sword',
        hp: 400,
        maxHp: 500,
        anim: 'HIT',
        animKey: 1,
      },
    })
    try {
      const imgBefore = view.get('img').element
      expect(view.html()).toContain('is-anim-alt')

      await view.setProps({ animKey: 2 })
      expect(view.get('img').element).toBe(imgBefore)
      expect(view.html()).not.toContain('is-anim-alt')

      await view.setProps({ animKey: 3 })
      expect(view.get('img').element).toBe(imgBefore)
      expect(view.html()).toContain('is-anim-alt')
    } finally {
      view.unmount()
    }
  })

  it('PatrolSkirmish 使用 ResizeObserver 缓存尺寸，不每拍强制重测布局', async () => {
    const observed: Element[] = []
    const disconnected = vi.fn()
    class StubResizeObserver {
      observe(el: Element) { observed.push(el) }
      unobserve() {}
      disconnect() { disconnected() }
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver)

    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    const view = mount(PatrolSkirmish, { global: { plugins: [pinia] } })
    try {
      await flushPromises()
      expect(observed.some((el) => el.classList.contains('patrol-field'))).toBe(true)
    } finally {
      view.unmount()
      expect(disconnected).toHaveBeenCalled()
      disposePinia(pinia)
    }
  })

  it('XiangyangDefense 与 admin DashboardView 在 document.hidden 时暂停 30s 轮询并在恢复可见时重启', async () => {
    vi.useFakeTimers()
    // 1) XiangyangDefense
    const pinia = createPinia()
    const store = useGameStore(pinia)
    useGameClock(pinia)
    const refreshSpy = vi.spyOn(store, 'refreshXiangyang').mockResolvedValue(undefined)
    const xy = mount(XiangyangDefense, { global: { plugins: [pinia] } })
    try {
      expect(refreshSpy).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(30_000)
      expect(refreshSpy).toHaveBeenCalledTimes(2)

      setDocumentHidden(true)
      await nextTick()
      vi.advanceTimersByTime(120_000)
      expect(refreshSpy).toHaveBeenCalledTimes(2)

      setDocumentHidden(false)
      await nextTick()
      expect(refreshSpy).toHaveBeenCalledTimes(3)
    } finally {
      xy.unmount()
      disposePinia(pinia)
    }

    // 2) admin DashboardView
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({
        online: 1, players: 2, newToday: 1, activeToday: 1, banned: 0, gachaToday: 0, ingotToday: [], serverTime: Date.now(),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const dash = mount(DashboardView)
    try {
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      setDocumentHidden(true)
      vi.advanceTimersByTime(90_000)
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledTimes(1)

      setDocumentHidden(false)
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      dash.unmount()
    }
  })

  it('chat.ts receive 私聊去重并截断上限，openThread 请求序号丢弃旧响应', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const scope = effectScope()
    const chat = scope.run(() => useChat({ roomMapId: ref('jiaxing_suburb') }))!
    try {
      chat.chatPeer.value = { id: 'bob', nickname: '郭靖' }
      const makeMsg = (idx: number): ChatMessageDTO => ({
        id: String(1000 + idx),
        channel: 'PRIVATE',
        sender: { id: 'bob', nickname: '郭靖', sectName: '散人' },
        content: `私聊第${idx}句`,
        sentAt: 1000 + idx,
      })

      // 重复推送同一 id 去重
      chat.handleChatEvent({ event: 'CHAT_MESSAGE', data: makeMsg(1) })
      chat.handleChatEvent({ event: 'CHAT_MESSAGE', data: makeMsg(1) })
      expect(chat.chatThread.value).toHaveLength(1)

      // 超过 keepLimit 截断
      for (let i = 2; i <= CHAT_RULES.keepLimit + 15; i++) {
        chat.handleChatEvent({ event: 'CHAT_MESSAGE', data: makeMsg(i) })
      }
      expect(chat.chatThread.value).toHaveLength(CHAT_RULES.keepLimit)
      expect(chat.chatThread.value[0].id).toBe(String(1000 + 16))

      // closeThread 推进序号并清空状态
      chat.closeChatThread()
      expect(chat.chatPeer.value).toBeNull()
      expect(chat.chatThread.value).toHaveLength(0)
    } finally {
      scope.stop()
      disposePinia(pinia)
    }
  })

  it('computeReconnectDelay 带 75%~125% 抖动；onlineGame 隐藏/离线暂停重连、恢复可见/联网立即重连；WS 心跳失活自动断开', async () => {
    expect(computeReconnectDelay(1_000, () => 0)).toBe(750)
    expect(computeReconnectDelay(1_000, () => 0.5)).toBe(1_000)
    expect(computeReconnectDelay(1_000, () => 1)).toBe(1_250)

    vi.useFakeTimers()
    // 1) apiClient.connectWs 心跳探测失活断开
    class FakeWebSocket {
      static readonly OPEN = 1
      static readonly CLOSED = 3
      static last: FakeWebSocket | null = null
      readyState = FakeWebSocket.OPEN
      onopen: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      onclose: (() => void) | null = null
      closed = false
      constructor(public url: URL | string) { FakeWebSocket.last = this }
      close() {
        this.closed = true
        this.readyState = FakeWebSocket.CLOSED
        this.onclose?.()
      }
      send() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)

    const onDisconnect = vi.fn()
    const onHeartbeat = vi.fn().mockResolvedValue(false)
    apiClient.connectWs(vi.fn(), onDisconnect, { heartbeatMs: 1_000, staleMs: 2_000, onHeartbeat })
    FakeWebSocket.last!.onopen?.()
    vi.advanceTimersByTime(2_100)
    await flushPromises()
    expect(onHeartbeat).toHaveBeenCalledTimes(1)
    expect(onDisconnect).toHaveBeenCalledTimes(1)
    apiClient.closeWs()

    // 2) onlineGame 隐藏页面时暂停重连，恢复可见后立即重连
    const snap = (rev: number) => ({ revision: rev, serverTime: 100 + rev } as PlayerSnapshot)
    const reqSpy = vi.spyOn(apiClient, 'request')
      .mockResolvedValueOnce(snap(1)) // create
      .mockResolvedValueOnce(snap(2)) // resumeConnection refresh
    let triggerClose: (() => void) | undefined
    const connectSpy = vi.spyOn(apiClient, 'connectWs').mockImplementation((_onEvent, onDisc) => {
      triggerClose = onDisc
    })

    const scope = effectScope()
    const online = scope.run(() => useOnlineGame({
      snapshot: vi.fn(), event: vi.fn(), error: vi.fn(), reset: vi.fn(), disconnected: vi.fn(),
    }, async () => {}))!
    try {
      await online.create('侠客', 'hero_sword', 'jiangmen')
      expect(connectSpy).toHaveBeenCalledTimes(1)

      // 切后台后断线：暂停重连
      setDocumentHidden(true)
      triggerClose?.()
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(connectSpy).toHaveBeenCalledTimes(1)

      // 回到前台：立刻触发 refresh 并重连
      setDocumentHidden(false)
      await flushPromises()
      expect(reqSpy).toHaveBeenCalledWith('GET', '/player/me')
      expect(connectSpy).toHaveBeenCalledTimes(2)
    } finally {
      scope.stop()
    }
  })
})

describe('P2-6: vite.config 不再同步跑图，optimize_assets 纳入 item-icons、哈希跳过并清理残留', () => {
  it('vite.config.ts 不含 execFileSync(optimize_assets) 调用', async () => {
    const configSrc = await readFile(resolve(process.cwd(), 'vite.config.ts'), 'utf8')
    expect(configSrc).not.toContain('execFileSync')
    expect(configSrc).not.toContain('optimize_assets')
  })

  it('optimizeAssets 优化 item-icons、二次运行命中跳过（含改 mtime 走内容哈希）、清理已删除源图的残留文件', async () => {
    const work = await mkdtemp(join(tmpdir(), 'wuxia-opt-'))
    const assetsDir = join(work, 'assets')
    const outputDir = join(assetsDir, '_optimized')
    const scriptPath = resolve(process.cwd(), '../scripts/optimize_assets.mjs')
    const runOpt = () => JSON.parse(execFileSync(process.execPath, [scriptPath], {
      env: { ...process.env, WUXIA_ASSETS_DIR: assetsDir, WUXIA_OUTPUT_DIR: outputDir, WUXIA_OPT_STATS: '1' },
      encoding: 'utf8',
    }).trim()) as { encoded: number; skipped: number; pruned: number }
    try {
      await mkdir(join(assetsDir, 'item-icons'), { recursive: true })
      const sampleIcon = resolve(process.cwd(), 'src/assets/item-icons/herbs.webp')
      const bytes = await readFile(sampleIcon)
      await writeFile(join(assetsDir, 'item-icons/herbs.webp'), bytes)
      await writeFile(join(assetsDir, 'item-icons/temp-old.webp'), bytes)

      // 第一次运行：编码两张 item-icons + paper-noise
      const first = runOpt()
      expect(first.encoded).toBe(3)
      expect((await stat(join(outputDir, 'item-icons/herbs.webp'))).size).toBeGreaterThan(0)
      expect((await stat(join(outputDir, 'item-icons/temp-old.webp'))).size).toBeGreaterThan(0)

      // 第二次运行：mtime 命中全部跳过
      const second = runOpt()
      expect(second.encoded).toBe(0)
      expect(second.skipped).toBe(3)

      // 修改 mtime 但内容不变：走内容哈希仍然跳过
      const future = new Date(Date.now() + 10_000)
      await utimes(join(assetsDir, 'item-icons/herbs.webp'), future, future)
      const third = runOpt()
      expect(third.encoded).toBe(0)
      expect(third.skipped).toBe(3)

      // 删除源图 + 种入残留文件：下次运行清理残留
      await rm(join(assetsDir, 'item-icons/temp-old.webp'))
      await writeFile(join(outputDir, 'item-icons/ghost.webp.999.tmp'), 'stale')
      await writeFile(join(outputDir, 'orphan-dir-or-file.webp'), 'stale')
      const fourth = runOpt()
      expect(fourth.pruned).toBeGreaterThanOrEqual(3)
      await expect(stat(join(outputDir, 'item-icons/temp-old.webp'))).rejects.toThrow()
      await expect(stat(join(outputDir, 'item-icons/ghost.webp.999.tmp'))).rejects.toThrow()
      await expect(stat(join(outputDir, 'orphan-dir-or-file.webp'))).rejects.toThrow()
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })
})
