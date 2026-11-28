import { describe, expect, it, vi } from 'vitest'
import { GACHA_BASE_RATES, GACHA_HARD_PITY, gachaEffectiveRedRate, REUNION_AFTER, rollGacha } from '@/config/gachaData'
import { applyGachaDraw, GACHA_DUP_SKILL_FRAGMENTS, GACHA_DUP_SILVER } from '../../shared/gacha.ts'
import { getSkillMasteryCap, MAX_SKILL_MASTERY } from '../../shared/skillMastery.ts'
import { newStore } from './helpers'

/** 可复现的线性同余随机数 */
function lcg(seed = 12345) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
}

describe('抽取引擎（模拟服务端）', () => {
  it('10 万抽统计：各档概率与公示一致，神品间隔不超过硬保底', () => {
    const rng = lcg()
    const N = 100_000
    const cnt = { red: 0, orange: 0, purple: 0, blue: 0 }
    let pity = 0
    let gap = 0
    let maxGap = 0
    for (let i = 0; i < N; i++) {
      const r = rollGacha({ count: 1, pity, pullsSoFar: i, rng })
      pity = r.pity
      const tier = r.draws[0].tier
      cnt[tier]++
      gap++
      if (tier === 'red') {
        maxGap = Math.max(maxGap, gap)
        gap = 0
      }
    }
    const pct = (k: keyof typeof cnt) => (cnt[k] / N) * 100
    expect(maxGap).toBeLessThanOrEqual(GACHA_HARD_PITY)
    expect(Math.abs(pct('orange') - GACHA_BASE_RATES.orange)).toBeLessThan(0.4)
    expect(Math.abs(pct('purple') - GACHA_BASE_RATES.purple)).toBeLessThan(0.7)
    // 含保底的综合出率：公示的解析值应与模拟吻合
    expect(Math.abs(pct('red') - gachaEffectiveRedRate())).toBeLessThan(0.15)
  })

  it('软保底边界：第 69 抽仍是基础 0.8%，第 70 抽起神品概率升到 7.8%', () => {
    // 掷点 6%：第 69 抽时神品只有 0.8%，落入绝品档；第 70 抽软保底升到 7.8%，同一掷点即为神品
    const at = (pity: number) => rollGacha({ count: 1, pity, pullsSoFar: 0, rng: () => 0.06 }).draws[0].tier
    expect(at(68)).not.toBe('red') // 第 69 抽
    expect(at(69)).toBe('red') // 第 70 抽
  })

  it('公示的综合神品出率约 1.8%（规则改动必须同步修改公示）', () => {
    expect(gachaEffectiveRedRate()).toBeGreaterThan(1.7)
    expect(gachaEffectiveRedRate()).toBeLessThan(1.9)
  })

  it('十连必出上品及以上', () => {
    const rng = lcg(7)
    for (let i = 0; i < 3000; i++) {
      expect(rollGacha({ count: 10, pity: 0, pullsSoFar: 0, rng }).draws.some((d) => d.tier !== 'blue')).toBe(true)
    }
  })
})

describe('客栈结缘：结算', () => {
  it('元宝不足不能抽、不扣费', () => {
    const s = newStore('NEW')
    expect(s.player.goldIngot).toBe(300)
    s.pullGacha(10)
    expect(s.player.goldIngot).toBe(300)
    expect(s.gachaReveal).toBeNull()
  })

  it('神品抽到未拥有的洪七公 → 觉醒形态入队；再抽到 → 信物 ×40', () => {
    const s = newStore('NEW')
    vi.spyOn(Math, 'random').mockReturnValue(0) // 必落神品档首条：洪七公
    s.pullGacha(1)
    expect(s.player.goldIngot).toBe(200)
    expect(s.gacha.pulls).toBe(1)
    expect(s.gachaReveal?.results).toHaveLength(1)
    const hq = s.companionAffinity.hongqigong
    expect(hq.recruited && hq.form === 'awakened').toBe(true)
    expect(s.companionOf('hongqigong')?.tier).toBe('red')
    s.closeGachaReveal()
    s.pullGacha(1)
    expect(hq.tokens).toBe(40)
    expect(s.gachaReveal?.results[0].isNew).toBe(false)
  })

  it('绝品抽到丘处机 → 入队且资质为「上」（×1.12）', () => {
    const s = newStore('NEW')
    vi.spyOn(Math, 'random').mockReturnValue(0.05) // 绝品档首条，资质掷点 5 < 25
    s.pullGacha(1)
    expect(s.companionAffinity.qiuchuji).toMatchObject({ recruited: true, grade: '上' })
    expect(s.companionOf('qiuchuji')?.baseHp).toBe(Math.round(7000 * 1.12))
  })

  it('第 90 抽硬保底出神品，计数清零；十连保底上品；扣费正确', () => {
    const s = newStore('NEW')
    s.player.goldIngot = 5000
    vi.spyOn(Math, 'random').mockReturnValue(0.99) // 永远落在良品档
    s.player.gacha = { pulls: 0, pity: GACHA_HARD_PITY - 1 }
    s.pullGacha(1)
    expect(s.gachaReveal?.results[0].draw).toMatchObject({ tier: 'red', pityTriggered: true })
    expect(s.gacha.pity).toBe(0)
    s.closeGachaReveal()
    s.pullGacha(10)
    expect(s.gachaReveal!.results).toHaveLength(10)
    expect(s.gachaReveal!.results.some((r) => r.draw.tier !== 'blue')).toBe(true)
    expect(s.player.goldIngot).toBe(5000 - 100 - 950)
  })

  it('揭晓动画未关闭时不能连点再抽；结缘记录与累计抽数一致', () => {
    const s = newStore('NEW')
    s.pullGacha(1)
    const gold = s.player.goldIngot
    s.pullGacha(1)
    expect(s.player.goldIngot).toBe(gold)
    s.closeGachaReveal()
    expect(s.gacha.history).toHaveLength(s.gacha.pulls)
  })

  it('重复武学受经脉重数上限约束：未达上限正常升重，触顶改为发放对应武学残页，满 10 重折算纹银', () => {
    const s = newStore('NEW')
    s.player.level = 10 // 红/橙品上限 2 重，紫品上限 3 重
    s.learnedSkills.kanglong_youhui = 1
    const changes = () => ({ companions: new Set<string>(), skills: new Set<string>(), newSkills: [] as string[], newItems: [] as string[] })
    const target = {
      player: s.player,
      companionAffinity: s.companionAffinity,
      learnedSkills: s.learnedSkills,
      ownedItemIds: s.ownedItemIds,
      affinityCap: 300,
    }
    expect(getSkillMasteryCap('red', 10)).toBe(2)

    // 1 重 -> 2 重：未触顶，正常升重
    const c1 = changes()
    const up = applyGachaDraw(target, { pullNo: 1, tier: 'red', kind: 'SKILL', refId: 'kanglong_youhui' }, c1)
    expect(s.learnedSkills.kanglong_youhui).toBe(2)
    expect(c1.skills.has('kanglong_youhui')).toBe(true)
    expect(up.detail).toContain('第 2 重')

    // 2 重 -> 触及 Lv.10 经脉封印（2 重）：禁止越界到 3 重，改发残页
    const c2 = changes()
    const capped = applyGachaDraw(target, { pullNo: 2, tier: 'red', kind: 'SKILL', refId: 'kanglong_youhui' }, c2)
    expect(s.learnedSkills.kanglong_youhui).toBe(2)
    expect(c2.skills.has('kanglong_youhui')).toBe(false)
    expect(s.player.skillFragments?.kanglong_youhui).toBe(GACHA_DUP_SKILL_FRAGMENTS.red)
    expect(capped.detail).toContain('第 2 重')
    expect(capped.detail).toContain(`残页 ×${GACHA_DUP_SKILL_FRAGMENTS.red}`)

    // Lv.30（红品上限 3 重）：3 重再抽同样发残页，绝不突破至 4 重
    s.player.level = 30
    s.learnedSkills.kanglong_youhui = 3
    const c3 = changes()
    applyGachaDraw(target, { pullNo: 3, tier: 'red', kind: 'SKILL', refId: 'kanglong_youhui' }, c3)
    expect(s.learnedSkills.kanglong_youhui).toBe(3)
    expect(s.player.skillFragments?.kanglong_youhui).toBe(GACHA_DUP_SKILL_FRAGMENTS.red * 2)

    // 满 10 重圆满（Lv.65）：折算纹银
    s.player.level = 65
    s.learnedSkills.kanglong_youhui = MAX_SKILL_MASTERY
    const silverBefore = s.player.silver
    const maxed = applyGachaDraw(target, { pullNo: 4, tier: 'red', kind: 'SKILL', refId: 'kanglong_youhui' }, changes())
    expect(s.learnedSkills.kanglong_youhui).toBe(MAX_SKILL_MASTERY)
    expect(s.player.silver - silverBefore).toBe(GACHA_DUP_SILVER.red)
    expect(maxed.detail).toContain('已臻圆满')
  })
})

describe('故人重逢令', () => {
  it('只对错过的剧情送伙伴生效，固定 150 元宝', () => {
    const s = newStore('NEW')
    expect(s.reunionCandidates).toEqual([])
    s.resolvedAdventureIds.push('huangshan_bishou') // 荒山选了「夺经」
    expect(s.reunionCandidates).toContain('meichaofeng')
    s.player.goldIngot = 100
    s.redeemReunionTicket('meichaofeng')
    expect(s.companionAffinity.meichaofeng.recruited).toBe(false)
    s.player.goldIngot = 200
    s.redeemReunionTicket('meichaofeng')
    expect(s.companionAffinity.meichaofeng.recruited).toBe(true)
    expect(s.player.goldIngot).toBe(50)
    expect(s.reunionCandidates).not.toContain('meichaofeng')
  })

  it('黄蓉不在名单（叫花鸡选乙仍会结识，走客栈免费养成）', () => {
    expect(REUNION_AFTER.huangrong).toBeUndefined()
  })
})
