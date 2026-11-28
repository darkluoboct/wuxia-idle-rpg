// @vitest-environment happy-dom
import { effectScope } from 'vue'
import { createPinia, disposePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Compass, Landmark, Mountain, Store, Swords } from 'lucide-vue-next'
import { apiClient, ApiError } from '@/network/apiClient'
import type { BattleReportDTO, PlayerSnapshot } from '@/network/protocol'
import { useOnlineGame } from '@/stores/onlineGame'
import { useGameStore } from '@/stores/gameStore'
import { useBattlePlayback } from '@/stores/battlePlayback'
import { usePlayerStore } from '@/stores/playerStore'
import { useNavBadges, useTaskJournalBadge } from '@/composables/useNavBadges'
import GameHeader from '@/components/GameHeader.vue'
import StageHeaderArena from '@/components/StageHeaderArena.vue'
import PortraitCard from '@/components/PortraitCard.vue'
import AlchemyWorkbench from '@/components/AlchemyWorkbench.vue'
import LocalStartModal from '@/components/LocalStartModal.vue'
import AdminsView from '@/admin/AdminsView.vue'
import ShopView from '@/admin/ShopView.vue'
import { adminApi } from '@/admin/api'
import { PILL_RECIPES } from '@/config/gameData'
import type { AdminAccountDTO, AdminShopGoodsDTO } from '../../shared/admin.ts'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('P0-1: 联机单锁取消重试与登出兜底', () => {
  it('接口 500 锁住后调用 cancelRetry 释放阻塞并允许后续操作', async () => {
    const snap = (revision: number) => ({ revision, serverTime: 100 + revision } as PlayerSnapshot)
    const request = vi.spyOn(apiClient, 'request')
      .mockResolvedValueOnce(snap(1)) // create
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL', '服务异常')) // 第一次 action 500
      .mockResolvedValueOnce(snap(1)) // cancelRetry 触发的 refresh
      .mockResolvedValueOnce({ snapshot: snap(2), result: { ok: true } }) // 解锁后的新 action
    vi.spyOn(apiClient, 'connectWs').mockImplementation(() => {})

    const scope = effectScope()
    const game = scope.run(() => useOnlineGame({
      snapshot: vi.fn(), event: vi.fn(), error: vi.fn(), reset: vi.fn(), disconnected: vi.fn(),
    }, async () => {}))!
    try {
      await game.create('游侠', 'hero_sword', 'jiangmen')
      await game.action('POST', '/cultivate/level', {}, vi.fn())
      expect(game.canRetry.value).toBe(true)

      // 处于待重试态时，后续操作被拦截
      const blockedDone = vi.fn()
      await game.action('POST', '/cultivate/settle', {}, blockedDone)
      expect(blockedDone).not.toHaveBeenCalled()
      expect(request.mock.calls.filter(([, path]) => path === '/cultivate/settle')).toHaveLength(0)

      // 放弃重试后恢复可用
      game.cancelRetry()
      await flushPromises()
      expect(game.canRetry.value).toBe(false)

      const nextDone = vi.fn()
      await game.action('POST', '/cultivate/settle', {}, nextDone)
      expect(nextDone).toHaveBeenCalledWith({ ok: true })
      expect(game.revision.value).toBe(2)
    } finally {
      scope.stop()
    }
  })

  it('logout 遇网络失败仍由 finally 兜底清理会话；expireSession 在 authBusy 时也能同步清理', async () => {
    const snap = { revision: 1, serverTime: 100 } as PlayerSnapshot
    vi.spyOn(apiClient, 'request')
      .mockResolvedValueOnce(snap) // create
      .mockRejectedValueOnce(new Error('network down')) // logout 失败
    vi.spyOn(apiClient, 'connectWs').mockImplementation(() => {})
    const closeWs = vi.spyOn(apiClient, 'closeWs').mockImplementation(() => {})
    const reset = vi.fn()

    const scope = effectScope()
    const game = scope.run(() => useOnlineGame({
      snapshot: vi.fn(), event: vi.fn(), error: vi.fn(), reset, disconnected: vi.fn(),
    }, async () => {}))!
    try {
      await game.create('游侠', 'hero_sword', 'jiangmen')
      expect(game.phase.value).toBe('ready')

      await game.logout()
      expect(game.phase.value).toBe('login')
      expect(reset).toHaveBeenCalledTimes(1)
      expect(closeWs).toHaveBeenCalled()

      // 模拟 authBusy 期间调用同步 expireSession
      vi.spyOn(apiClient, 'request').mockResolvedValueOnce(snap)
      await game.create('再战江湖', 'hero_sword', 'jiangmen')
      expect(game.phase.value).toBe('ready')
      game.authBusy.value = true
      game.expireSession()
      expect(game.phase.value).toBe('login')
      expect(reset).toHaveBeenCalledTimes(2)
    } finally {
      scope.stop()
    }
  })
})

describe('P0-2: 素纸主题演武台/名牌对比度与丹房 cinnabar', () => {
  it('StageHeaderArena 自带 theme-midnight 作用域，素纸主题下不产生暗字配黑底', () => {
    document.documentElement.classList.remove('theme-midnight')
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.activeBattle = {
      battleId: 'bt_paper',
      sceneTitle: '素纸演武核查',
      mode: 'SOLO_STORY',
      winner: 'ALLY',
      stanceBanner: { allyStance: 'FIERCE', enemyStance: 'AGILE', advantage: 'ALLY', description: '刚猛克奇门' },
      units: [
        { slot: 'ALLY_MAIN', id: 'p1', name: '郭靖', title: '侠客', portraitStyle: 'hero_sword', hp: 500, maxHp: 500, maxMp: 100, rage: 20, isPlayer: true },
        { slot: 'ENEMY_MAIN', id: 'e1', name: '沙通天', title: '鬼门龙王', portraitStyle: 'bandit', hp: 500, maxHp: 500, maxMp: 100, rage: 0, isPlayer: false },
      ],
      events: [],
    }
    const view = mount(StageHeaderArena, { global: { plugins: [pinia] } })
    try {
      expect(view.get('.battle-arena').classes()).toContain('theme-midnight')
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })

  it('PortraitCard bare 模式下普通伙伴名牌显式指定 text-ink 与清晰血量文字', () => {
    const view = mount(PortraitCard, {
      props: {
        bare: true,
        name: '黄蓉',
        styleType: 'huangrong',
        hp: 320,
        maxHp: 500,
        rage: 40,
      },
    })
    try {
      const nameplate = view.findAll('div').find((el) => el.classes().includes('text-center') && el.classes().includes('backdrop-blur-[2px]'))!
      expect(nameplate.classes()).toContain('text-ink')
      expect(nameplate.classes()).toContain('[text-shadow:none]')
      const nameEl = nameplate.findAll('div')[0]
      expect(nameEl.text()).toBe('黄蓉')
      expect(nameEl.classes()).toContain('text-ink')
      const hpRow = nameplate.findAll('div').find((el) => el.classes().includes('tabular-nums') && el.text().includes('320'))!
      expect(hpRow.classes()).toContain('text-ink')
    } finally {
      view.unmount()
    }
  })

  it('AlchemyWorkbench 零 crimson 失效类、不足状态使用 cinnabar，且杏林家学显示成丹率拆解', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.player.origin = 'xinglin'
    store.player.qiExp = 0
    store.player.silver = 0
    store.herbInventory = {}

    const view = mount(AlchemyWorkbench, { global: { plugins: [pinia] } })
    try {
      expect(view.html()).not.toContain('crimson')
      expect(view.html()).toContain('text-cinnabar')
      expect(view.html()).toContain('border-cinnabar/30')
      expect(view.text()).toContain('家学 +5%')

      // 切换至三昧真火丹方（若存在）核查火候标签色类
      const samadhi = Object.values(PILL_RECIPES).find((r) => r.furnaceFlame === 'SAMADHI')
      if (samadhi) {
        const btn = view.findAll('.workbench-entry').find((el) => el.text().includes(samadhi.name))
        if (btn) {
          await btn.trigger('click')
          const chip = view.findAll('.chip').find((el) => el.text().includes('三昧真火'))!
          expect(chip.classes()).toContain('text-cinnabar')
        }
      }
    } finally {
      view.unmount()
      disposePinia(pinia)
    }
  })
})

describe('P0-3: 任务志红点迁回顶栏与门派请安假红点修复', () => {
  it('ftueReady/每日/奇遇红点不再错挂 JIANGHU，而由任务志按钮展示且保留精确 aria-label', () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    store.player.currentSectId = null
    store.adventureQueue = ['adv_test']

    const navBadges = useNavBadges(store)
    const taskBadge = useTaskJournalBadge(store)
    expect(navBadges.value.JIANGHU).toBeUndefined()
    expect(taskBadge.value).toBeTruthy()

    const header = mount(GameHeader, {
      props: {
        tabs: [
          { key: 'CULTIVATE', label: '修行', icon: Landmark, hotkey: '1' },
          { key: 'JIANGHU', label: '江湖', icon: Compass, hotkey: '2' },
          { key: 'ARSENAL', label: '武库', icon: Swords, hotkey: '3' },
          { key: 'SECT', label: '门派', icon: Mountain, hotkey: '4' },
          { key: 'MARKET', label: '市井', icon: Store, hotkey: '5' },
        ],
        badges: navBadges.value,
        taskBadge: taskBadge.value,
        inBattle: false,
        wideWorkspace: false,
        arsenalWorkspace: false,
        journalReturn: false,
        unreadMail: 0,
        chatPrivateUnread: 0,
        chatPublicUnread: false,
      },
      global: { plugins: [pinia] },
    })
    try {
      const taskBtn = header.get('button[aria-label="任务与玩法"]')
      expect(taskBtn.attributes('aria-description')).toBe(taskBadge.value)
      expect(taskBtn.find('i.rounded-full').exists()).toBe(true)
    } finally {
      header.unmount()
      disposePinia(pinia)
    }
  })

  it('canSaluteSect 散人不亮红点，入门请安一次后当日熄灭且不可重复领取', () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('DEMO')
    store.player.currentSectId = null
    store.player.sectSaluteDay = undefined

    const navBadges = useNavBadges(store)
    expect(store.canSaluteSect).toBe(false)
    expect(navBadges.value.SECT).toBeUndefined()

    store.player.currentSectId = 'quanzhen'
    store.player.sectRank = 1
    expect(store.canSaluteSect).toBe(true)

    const beforeQi = store.player.qiExp
    store.saluteChiefPlayer()
    expect(store.player.qiExp).toBeGreaterThan(beforeQi)
    expect(store.canSaluteSect).toBe(false)

    const afterFirstQi = store.player.qiExp
    store.saluteChiefPlayer()
    expect(store.player.qiExp).toBe(afterFirstQi)
    disposePinia(pinia)
  })
})

describe('P0-4: 删档二次确认、后台密码框、商店数值拦截与接口超时幂等键', () => {
  it('LocalStartModal 点击删除存档先弹二次确认框，确认后才清空存档', async () => {
    const pinia = createPinia()
    const store = useGameStore(pinia)
    store.startGame('NEW', 'jiangmen')
    store.backToTitle()
    expect(store.savedGame).not.toBeNull()

    const modal = mount(LocalStartModal, { global: { plugins: [pinia] } })
    try {
      const deleteBtn = modal.findAll('button').find((b) => b.text() === '删除存档')!
      await deleteBtn.trigger('click')
      expect(store.savedGame).not.toBeNull()
      expect(store.confirmDialog?.tone).toBe('danger')
      expect(store.confirmDialog?.title).toContain('删除')

      store.resolveConfirm(false)
      expect(store.savedGame).not.toBeNull()

      await deleteBtn.trigger('click')
      store.resolveConfirm(true)
      expect(store.savedGame).toBeNull()
    } finally {
      modal.unmount()
      disposePinia(pinia)
    }
  })

  it('ShopView 改价与改库存拦截 NaN/非法输入，合法值正确提交且不调 window.prompt', async () => {
    const sampleItem: AdminShopGoodsDTO = {
      id: 'shop-1',
      title: '玄铁礼匣',
      description: '',
      goods: { silver: 500 },
      currency: 'INGOT',
      price: 100,
      limit: null,
      stock: 10,
      sold: 2,
      revenue: 200,
      buyers: 2,
      startsAt: Date.now() - 1000,
      endsAt: null,
      hidden: false,
      sort: 0,
      createdBy: 'admin',
    }
    const promptSpy = vi.spyOn(window, 'prompt')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/shop') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([sampleItem]), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

    const view = mount(ShopView, { props: { can: () => true } })
    try {
      await flushPromises()
      const postCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')

      // 改价拦截非法值（abc / 0 / 空）
      await view.findAll('button').find((b) => b.text() === '改价')!.trigger('click')
      expect(promptSpy).not.toHaveBeenCalled()
      for (const bad of ['abc', '0', '', '-10', '12.5']) {
        await view.get('input[aria-label="新价格"]').setValue(bad)
        await view.get('dialog form').trigger('submit')
        await flushPromises()
        expect(postCalls()).toHaveLength(0)
        expect(view.get('dialog [role="alert"]').text()).toContain('正整数')
      }

      // 改价合法值提交
      await view.get('input[aria-label="新价格"]').setValue('250')
      await view.get('dialog form').trigger('submit')
      await flushPromises()
      expect(postCalls()).toHaveLength(1)
      expect(JSON.parse(String(postCalls()[0][1]?.body))).toEqual({ price: 250 })

      // 改库存拦截非法值（abc / -1），留空提交 null（不限量）
      await view.findAll('button').find((b) => b.text() === '库存')!.trigger('click')
      for (const bad of ['abc', '-1', '3.5']) {
        await view.get('input[aria-label="总库存"]').setValue(bad)
        await view.get('dialog form').trigger('submit')
        await flushPromises()
        expect(postCalls()).toHaveLength(1)
        expect(view.get('dialog [role="alert"]').text()).toContain('非负整数')
      }
      await view.get('input[aria-label="总库存"]').setValue('')
      await view.get('dialog form').trigger('submit')
      await flushPromises()
      expect(postCalls()).toHaveLength(2)
      expect(JSON.parse(String(postCalls()[1][1]?.body))).toEqual({ stock: null })
    } finally {
      view.unmount()
    }
  })

  it('AdminsView 重设密码使用 type=password 弹窗且阻断短密码，不调用 window.prompt', async () => {
    const accounts: AdminAccountDTO[] = [
      { id: 'admin-1', login: 'root', role: 'SUPER', disabled: false, createdAt: Date.now() },
      { id: 'admin-2', login: 'ops1', role: 'OPERATOR', disabled: false, createdAt: Date.now() },
    ]
    const promptSpy = vi.spyOn(window, 'prompt')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/admins') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify(accounts), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

    const view = mount(AdminsView, { props: { me: { id: 'admin-1', login: 'root', role: 'SUPER' } } })
    try {
      await flushPromises()
      await view.findAll('button').find((b) => b.text() === '重设密码')!.trigger('click')
      expect(promptSpy).not.toHaveBeenCalled()

      const pwdInput = view.get('dialog input[aria-label="新密码"]')
      expect(pwdInput.attributes('type')).toBe('password')

      // 少于 12 位拦截
      await pwdInput.setValue('short123')
      await view.get('dialog form').trigger('submit')
      await flushPromises()
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
      expect(view.get('dialog [role="alert"]').text()).toContain('12')

      // 满 12 位正常提交
      await pwdInput.setValue('StrongPass1234!')
      await view.get('dialog form').trigger('submit')
      await flushPromises()
      const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')
      expect(posts).toHaveLength(1)
      expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ password: 'StrongPass1234!' })
    } finally {
      view.unmount()
    }
  })

  it('adminApi 附带 AbortSignal 超时保护，写请求自动携带 Idempotency-Key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    await adminApi('GET', '/dashboard')
    await adminApi('POST', '/mails', { title: 't' })
    await adminApi('PUT', '/boosts/1', { active: true }, { idempotencyKey: 'fixed-key-1' })
    await adminApi('DELETE', '/boosts/1')

    const [, getInit] = fetchMock.mock.calls[0]
    const getHeaders = getInit?.headers as Record<string, string>
    expect(getHeaders['Idempotency-Key']).toBeUndefined()
    expect(getInit?.signal).toBeInstanceOf(AbortSignal)

    const [, postInit] = fetchMock.mock.calls[1]
    const postHeaders = postInit?.headers as Record<string, string>
    expect(postHeaders['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/i)
    expect(postInit?.signal).toBeInstanceOf(AbortSignal)

    const [, putInit] = fetchMock.mock.calls[2]
    expect((putInit?.headers as Record<string, string>)['Idempotency-Key']).toBe('fixed-key-1')

    const [, delInit] = fetchMock.mock.calls[3]
    expect((delInit?.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/i)
  })
})

describe('P0-5: 本地模式战内词条防复刷对齐', () => {
  const makeLootReport = (winner: 'ALLY' | 'ENEMY', retreated = false): BattleReportDTO => ({
    battleId: 'bt_loot',
    sceneTitle: '防复刷校验',
    mode: 'SOLO_STORY',
    winner,
    ...(retreated ? { retreated: true as const } : {}),
    stanceBanner: { allyStance: 'FIERCE', enemyStance: 'AGILE', advantage: 'ALLY', description: '' },
    units: [
      { slot: 'ALLY_MAIN', id: 'p1', name: '侠客', title: '侠客', portraitStyle: 'hero_sword', hp: 500, maxHp: 500, maxMp: 100, rage: 0, isPlayer: true },
      { slot: 'ENEMY_MAIN', id: 'e1', name: '盗贼', title: '盗贼', portraitStyle: 'bandit', hp: 100, maxHp: 100, maxMp: 0, rage: 0, isPlayer: false },
    ],
    events: [
      { round: 1, type: 'EFFECT', actorSlot: 'ALLY_MAIN', silverDrop: 300, qiDrop: 500, segments: [{ type: 'text', text: '缴获' }] },
    ],
  })

  it('仅在胜利、未撤退且 allowEffectLoot=true 时入账，免费复刷与战败/撤退均不入账', () => {
    const pinia = createPinia()
    const playerStore = usePlayerStore(pinia)
    const scope = effectScope()
    const playback = scope.run(() => useBattlePlayback({
      claimNodeFirstClear: vi.fn(),
      onStoryNodeWon: vi.fn(),
      playPendingDuel: vi.fn(),
    }))!
    try {
      playerStore.player.silver = 1000
      playerStore.player.qiExp = 2000

      // 1) 默认免费复刷（allowEffectLoot=false）即使获胜也不入账
      playback.startLocalBattle(makeLootReport('ALLY'))
      playback.skipBattleToEnd()
      expect(playerStore.player.silver).toBe(1000)
      expect(playerStore.player.qiExp).toBe(2000)

      // 2) 允许掉落但战败不入账
      playback.startLocalBattle(makeLootReport('ENEMY'), null, null, undefined, true)
      playback.skipBattleToEnd()
      expect(playerStore.player.silver).toBe(1000)
      expect(playerStore.player.qiExp).toBe(2000)

      // 3) 允许掉落但撤退不入账
      playback.startLocalBattle(makeLootReport('ALLY', true), null, null, undefined, true)
      playback.skipBattleToEnd()
      expect(playerStore.player.silver).toBe(1000)
      expect(playerStore.player.qiExp).toBe(2000)

      // 4) 首通/有消耗且获胜正常入账
      playback.startLocalBattle(makeLootReport('ALLY'), null, null, undefined, true)
      playback.skipBattleToEnd()
      expect(playerStore.player.silver).toBe(1300)
      expect(playerStore.player.qiExp).toBe(2500)
    } finally {
      scope.stop()
      disposePinia(pinia)
    }
  })
})
