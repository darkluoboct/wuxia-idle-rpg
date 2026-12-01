import { describe, expect, it, vi } from 'vitest'
import { DISHES } from '@/config/questData'
import { simulateServerBattle } from '@/network/mockEngine'
import { forgeEquipment, forgeMaterials } from '../../shared/equipmentForge.ts'
import { backpackCapacity, equipmentItem, ITEMS, LINAN_CITY_MAP, MAPS, PILL_RECIPES, SKILLS } from '../../shared/gameData.ts'
import { STORY_CHAPTERS } from '../../shared/storyData.ts'
import { appraiseGhostCurio, canEnterMap, cultivationRates, GHOST_APPRAISAL_SWORD, GHOST_CURIO_DAILY_LIMIT, ghostCurioDayKey, ghostCurioRemaining, innVisitDay, karmaAfterEvent, mapTravelMilliseconds, planMapJourney, recipeForPlayer, settlePatrolCaches, SNAKE_FEEDING_RECIPE } from '../../shared/player.ts'
import { QUSAN_CACHE_KEY, QUSAN_CACHE_STAGE, skillFragmentDiscount } from '../../shared/skillMastery.ts'
import {
  advancePatrol, collectTrialDrop, PATROL_BATTLE_MS, PATROL_ELITE_EVERY, PATROL_FIGHT_STEPS, patrolClock, patrolFightSteps, rollPatrolDrops, rollTrialDrop,
  TRIAL_ITEMS, TRIAL_STAGES, trialAffixQuality, trialPartId, trialStageOf, tunePatrolFight,
} from '../../shared/trialStages.ts'
import { patrolBeat } from '@/config/patrolBeat'
import { usePlayerStore } from '@/stores/playerStore'
import type { BattleEventDTO, CombatUnitDTO } from '@/network/protocol'
import { boost, newStore, playNode, type Store } from './helpers'

const DAY = 86400_000
const SAVE_KEY = 'wuxia_idle_save'

describe('称号的客栈与白驼互动', () => {
  it('塞外浪子只对周伯通与洪七公加倍，按实际好感缺口封顶并沿用送礼次数', () => {
    const store = newStore('NEW')
    store.player.maxChapterId = 17
    store.player.silver = 4000
    store.learnedSkills.huyan_qiang = 1
    store.updateLoadout({ titleId: 'title_tabo', outerSkillId: 'huyan_qiang' })
    for (const id of ['zhoubotong', 'hongqigong', 'guojing']) store.companionAffinity[id].met = true
    store.companionAffinity.zhoubotong.affinity = 985
    expect(store.innGiftGain('zhoubotong', true)).toBe(15)
    expect(store.innGiftGain('hongqigong', false)).toBe(40)
    expect(store.innGiftGain('guojing', true)).toBe(80)
    store.giftCompanionInInn('zhoubotong', true)
    store.giftCompanionInInn('zhoubotong', true)
    expect(store.companionAffinity.zhoubotong.affinity).toBe(1000)
    expect(store.player.silver).toBe(2800)
    expect(store.giftsLeft('zhoubotong').gift).toBe(0)
    store.player.graduatedSectIds = ['gaibang']
    expect(store.innGiftGain('hongqigong', false)).toBe(20)
    const midnight = Date.parse('2026-11-13T23:00:00+08:00')
    expect(innVisitDay(midnight) - innVisitDay(midnight - 1)).toBe(1)
  })

  it('祖师殿和别院按实际称号或师门放行，赤炼阎罗进临安遇查延迟 5 秒', () => {
    const store = newStore('NEW')
    const map = (id: string) => MAPS.find((zone) => zone.id === id)!
    const hall = map('chongyang_hall')
    const manor = map('linan_manor')
    const island = map('taohua_isle')
    const { player, currentLoadout } = store
    expect(canEnterMap(hall, player, currentLoadout)).toBe(false)
    player.currentSectId = 'quanzhen'
    expect(canEnterMap(hall, player, currentLoadout, true)).toBe(true)
    player.currentSectId = null
    player.stats.karma = 200
    const hermit = { ...currentLoadout, titleId: 'title_chongyang', innerSkillId: 'quanzhen_tuna' }
    expect(canEnterMap(hall, player, hermit)).toBe(true)
    player.stats.karma = 199
    expect(canEnterMap(hall, player, hermit)).toBe(false)
    const wanderer = { ...currentLoadout, titleId: 'title_bihai', outerSkillId: 'luoying_zhang' }
    expect(canEnterMap(manor, player, wanderer)).toBe(true)
    expect(canEnterMap(island, player, wanderer, true)).toBe(true)
    expect(canEnterMap(island, player, currentLoadout, true)).toBe(false)

    const now = Date.parse('2026-11-13T16:00:00+08:00')
    player.stats.karma = -300
    const demon = { ...currentLoadout, titleId: 'title_youming', outerSkillId: 'jiuyin_baiguzhua' }
    expect(planMapJourney(player, LINAN_CITY_MAP, demon, now)).toMatchObject({ arrivesAt: now + 15000, inspected: true })
    expect(planMapJourney(player, 'jiaxing_suburb', demon, now)).not.toHaveProperty('inspected')
    player.lastCityInspectionAt = now
    expect(planMapJourney(player, LINAN_CITY_MAP, demon, now + 10_000)).toEqual({ mapId: LINAN_CITY_MAP, arrivesAt: now + 20_000 })
    expect(planMapJourney(player, LINAN_CITY_MAP, demon, now + 3_600_000)).toHaveProperty('inspected', true)
    expect(planMapJourney(player, LINAN_CITY_MAP, currentLoadout, now + 3_600_000)).not.toHaveProperty('inspected')
  })

  it('噬魂蛇君在白驼领一次秘方，换配装和读档后仍按秘方实际扣料', () => {
    const store = newStore('NEW')
    store.player.stats.karma = -200
    store.learnedSkills.lingshe_quan = 1
    store.updateLoadout({ titleId: 'title_wandu', outerSkillId: 'lingshe_quan' })
    expect(store.mayReceiveSnakeRecipe).toBe(false)
    store.player.currentSectId = 'baituo'
    expect(store.mayReceiveSnakeRecipe).toBe(true)
    store.claimSnakeRecipe()
    expect(store.player.snakeFeedingRecipe).toBe(true)
    expect(store.mayReceiveSnakeRecipe).toBe(false)
    store.updateLoadout({ titleId: null })
    store.saveNow()
    const restored = newStore()
    restored.continueGame()
    const recipe = PILL_RECIPES[SNAKE_FEEDING_RECIPE]
    expect(recipe.requiredHerbs.find(({ herbId }) => herbId === 'shexian_cao')?.count).toBe(3)
    const adjusted = recipeForPlayer(recipe, restored.player)
    expect(adjusted.requiredHerbs.find(({ herbId }) => herbId === 'shexian_cao')?.count).toBe(2)
    restored.player.qiExp = adjusted.costQi
    restored.player.silver = adjusted.costSilver
    restored.player.stats.intStat = 50
    for (const { herbId, count } of adjusted.requiredHerbs) restored.herbInventory[herbId] = count
    const rolls = vi.spyOn(Math, 'random').mockReturnValue(0)
    try { restored.refinePill(recipe.id) } finally { rolls.mockRestore() }
    expect(restored.player.battleMedicines?.[recipe.targetMedicineId]).toBe(2)
    expect(restored.herbInventory.shexian_cao).toBe(0)
  })
})

describe('赶路与随身背包', () => {
  const desert = 'damo_caravan'
  const swamp = 'heizhao_swamp'
  const lake = 'guiyun_lake'
  const home = 'jiaxing_suburb'
  const dunes = trialPartId('damo_qibing', 'BOOTS')
  const courier = trialPartId('jinwang_fuxiu', 'BOOTS')
  const mud = trialPartId('huanghe_sigui', 'BOOTS')
  const water = trialPartId('taihu_shuizhai', 'BOOTS')

  it('只按行程地形和出发时实穿的鞋计算耗时', () => {
    expect(mapTravelMilliseconds(home, desert)).toBe(10000)
    expect(mapTravelMilliseconds(home, desert, dunes)).toBe(9524)
    expect(mapTravelMilliseconds(desert, home, dunes)).toBe(9524)
    expect(mapTravelMilliseconds(home, swamp, dunes)).toBe(15000)
    expect(mapTravelMilliseconds(home, swamp, mud)).toBe(12500)
    expect(mapTravelMilliseconds(swamp, lake, mud)).toBe(12500)
    expect(mapTravelMilliseconds(lake, home, water)).toBe(10000)
    expect(mapTravelMilliseconds(home, swamp, water)).toBe(15000)
    expect(mapTravelMilliseconds(home, lake, courier)).toBe(13636)
  })

  it('出发后原地等候，提前抵达与改道无效，换装或读档保留原定时间', () => {
    vi.useFakeTimers()
    try {
      const time = Date.parse('2026-11-13T10:00:00+08:00')
      vi.setSystemTime(time)
      const store = newStore('NEW')
      store.ownedItemIds.push(dunes)
      store.equipItem(dunes)
      store.travelTo(desert)
      expect(store.player.mapJourney).toEqual({ mapId: desert, arrivesAt: time + 9524 })
      store.updateLoadout({ bootsId: null })
      store.moveMap(desert, 'arrive')
      store.travelTo(swamp)
      expect(store.player.currentMapId).toBe(home)
      expect(store.journeyMap?.id).toBe(desert)
      store.saveNow()
      vi.setSystemTime(time + 9524)
      const restored = newStore()
      restored.continueGame()
      expect(restored.player.mapJourney).toEqual({ mapId: desert, arrivesAt: time + 9524 })
      restored.moveMap(desert, 'arrive')
      expect(restored.player.currentMapId).toBe(desert)
      expect(restored.player.mapJourney).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('背包容量随当前腰带换装，并保留其余物品和原装备词条', () => {
    const store = newStore('NEW')
    const belts = [trialPartId('zuixian_xingshang', 'BELT'), trialPartId('changbai_canxian', 'BELT'), trialPartId('jiamian_piaoping', 'BELT')]
    store.ownedItemIds.push(...belts)
    expect(backpackCapacity(store.currentLoadout)).toBe(24)
    for (const [i, belt] of belts.entries()) {
      store.equipItem(belt)
      expect(backpackCapacity(store.currentLoadout)).toBe(24 + [3, 5, 8][i])
      expect(store.ownedItemIds).toEqual(expect.arrayContaining(belts))
    }
    expect(ITEMS[belts[1]].battleEffects).toContainEqual({ kind: 'PERIODIC_REDUCTION', category: 'poison', percent: 35 })
    store.updateLoadout({ beltId: null })
    expect(backpackCapacity(store.currentLoadout)).toBe(24)
  })
})

describe('鬼市一口价', () => {
  it('垂带与腰牌各自打九折，同时佩戴取高，按实际标价扣银且存档保留成交', () => {
    const store = newStore('NEW')
    const listing = store.ghostListings.find(({ id }) => id === 'mk_2')!
    const belt = trialPartId('jinwang_fuxiu', 'BELT')
    const token = trialPartId('jinwang_fuxiu', 'ACC')
    store.ownedItemIds.push(belt, token)
    expect(store.ghostListingPrice(listing)).toBe(8500)
    store.equipItem(belt)
    expect(store.ghostListingPrice(listing)).toBe(7650)
    store.updateLoadout({ beltId: null })
    store.equipItem(token)
    expect(store.ghostListingPrice(listing)).toBe(7650)
    store.equipItem(belt)
    expect(store.ghostListingPrice(listing)).toBe(7650)
    store.player.silver = 7649
    store.buyMarketListing(listing.id)
    expect(store.player.silver).toBe(7649)
    expect(store.ownedItemIds).not.toContain(listing.itemId)
    store.player.silver = 7650
    store.buyMarketListing(listing.id)
    store.buyMarketListing(listing.id)
    expect(store.player.silver).toBe(0)
    expect(store.ownedItemIds.filter((id) => id === listing.itemId)).toEqual([listing.itemId])
    expect(store.player.ghostMarketPurchases).toEqual([listing.id])
    expect(store.ghostListings.some(({ id }) => id === listing.id)).toBe(false)
    store.saveNow()
    const restored = newStore()
    restored.continueGame()
    expect(restored.player.ghostMarketPurchases).toEqual([listing.id])
    expect(restored.ghostListings.some(({ id }) => id === listing.id)).toBe(false)
  })

  it('赤炼阎罗生效时一口价取八折，叠穿九折装备仍只按八折结算', () => {
    const store = newStore('NEW')
    const listing = store.ghostListings.find(({ id }) => id === 'mk_2')!
    store.player.stats.karma = -300
    store.learnedSkills.jiuyin_baiguzhua = 1
    const beltId = trialPartId('jinwang_fuxiu', 'BELT')
    store.ownedItemIds.push(beltId)
    store.updateLoadout({ titleId: 'title_youming', outerSkillId: 'jiuyin_baiguzhua', beltId })
    expect(store.ghostListingPrice(listing)).toBe(6800)
    store.player.stats.karma++
    expect(store.ghostListingPrice(listing)).toBe(7650)
    store.player.stats.karma--
    store.player.silver = 6800
    store.buyMarketListing(listing.id)
    expect(store.player.silver).toBe(0)
    expect(store.ownedItemIds).toContain(listing.itemId)
  })
})

describe('鬼市鉴宝与侠义装备', () => {
  const daytime = Date.parse('2026-11-13T12:00:00+08:00')
  const costume = trialPartId('jiamian_piaoping', 'HEAD')
  const shoes = trialPartId('huangshan_kulou', 'BOOTS')
  const bronzeMask = trialPartId('huangshan_kulou', 'HEAD')

  it('以实际穿戴累加 35 个百分点避查，命中概率边界时照常扣侠义；每日限 3 次且按北京时间次日重置', () => {
    const store = newStore('NEW')
    const player = store.player
    player.currentSectId = 'quanzhen'
    player.silver = 3000
    player.stats.karma = 50
    const qiBefore = player.qiExp
    const preset = { ...store.currentLoadout, headId: costume, bootsId: shoes }
    const change = vi.fn((delta: number) => delta)
    expect(ghostCurioRemaining(player, daytime)).toBe(GHOST_CURIO_DAILY_LIMIT)
    const r1 = appraiseGhostCurio(player, preset, true, false, daytime, change, () => 0.349)
    expect(r1).toMatchObject({ inspection: 'EVADED', evasionPercent: 35, karmaDelta: 0, remainingToday: 2, reward: { kind: 'FRAGMENT', qty: 1 } })
    const r2 = appraiseGhostCurio(player, preset, true, false, daytime, change, () => 0.35)
    expect(r2).toMatchObject({ inspection: 'CAUGHT', evasionPercent: 35, karmaDelta: -25, remainingToday: 1, reward: { kind: 'FRAGMENT', qty: 1 } })
    const r3 = appraiseGhostCurio(player, preset, true, true, daytime, change, () => 0.99)
    expect(r3).toMatchObject({ inspection: 'NONE', karmaDelta: 0, remainingToday: 0, reward: { kind: 'FRAGMENT', qty: 1 } })
    expect(change).toHaveBeenCalledExactlyOnceWith(-25)
    expect(player.silver).toBe(1200)
    expect(player.qiExp).toBe(qiBefore)
    expect(player.battleMedicines?.jiuhua_yulu_wan).toBeUndefined()
    expect(Object.values(player.skillFragments ?? {}).reduce((sum, n) => sum + n, 0)).toBe(3)
    expect(player.ghostCurioDay).toBe(ghostCurioDayKey(daytime))
    expect(player.ghostCurioCount).toBe(3)
    expect(ghostCurioRemaining(player, daytime)).toBe(0)
    // 同日第 4 次返回 GHOST_CURIO_LIMIT 且不扣纹银
    expect(appraiseGhostCurio(player, preset, true, false, daytime, change, () => 0.99)).toMatchObject({ error: expect.any(String), code: 'GHOST_CURIO_LIMIT' })
    expect(player.silver).toBe(1200)
    expect(player.wearingMask).toBe(true)
    // 北京时间次日零点重置次数
    const nextDay = Date.parse('2026-11-14T00:00:00+08:00')
    expect(ghostCurioRemaining(player, nextDay)).toBe(GHOST_CURIO_DAILY_LIMIT)
    expect(appraiseGhostCurio(player, preset, true, true, nextDay, change, () => 0.5)).toMatchObject({ spentSilver: 600, remainingToday: 2 })
    expect(player.ghostCurioDay).toBe('2026-11-14')
    expect(player.ghostCurioCount).toBe(1)
  })

  it('鬼面按实际侠义事件增减，越过上下限时按实际差额记，鉴出重剑后不再产出真气与九花丸', () => {
    const store = newStore('NEW')
    store.ownedItemIds.push(bronzeMask)
    store.equipItem(bronzeMask)
    store.player.stats.intStat = 28
    store.player.stats.karma = -980
    store.player.currentSectId = 'quanzhen'
    store.player.silver = 1800
    const qi = store.player.qiExp
    store.appraiseGhostCurio(false)
    expect(store.player.stats.karma).toBe(-1000)
    expect(store.ownedItemIds.filter((id) => id === GHOST_APPRAISAL_SWORD)).toHaveLength(1)
    expect(store.player.battleMedicines?.jiuhua_yulu_wan).toBeUndefined()
    store.appraiseGhostCurio(true)
    expect(store.player.battleMedicines?.jiuhua_yulu_wan).toBeUndefined()
    expect(store.player.qiExp).toBe(qi)
    expect(Object.values(store.player.skillFragments ?? {}).reduce((sum, n) => sum + n, 0)).toBe(1)
    expect(store.player.silver).toBe(600)
    expect(karmaAfterEvent(0, -25, bronzeMask)).toBe(-28)
    expect(karmaAfterEvent(0, 25, bronzeMask)).toBe(28)
    expect(karmaAfterEvent(980, 25, bronzeMask)).toBe(1000)
    expect(karmaAfterEvent(0, -25, costume)).toBe(-25)
  })
})

describe('巡历遭遇', () => {
  it('每分钟一场、每 30 场一场精英：保留不足一场的余量，路引令只加快场次，换关清空旧池余量', () => {
    const t = clock()
    const store = newStore('NEW')
    const token = trialPartId('huanghe_sigui', 'ACC')
    store.ownedItemIds.push(token)
    store.trial.maxStageId = 2
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
    t.add(15 * 60_000 + 30_000)
    expect(store.mockSettlePatrol()).toMatchObject({ patrolBattles: 15 })
    expect(store.trialPatrolStatus()).toMatchObject({ battles: 15, encounters: 0 })
    store.equipItem(token)
    // 余下半分钟，再走 13 分钟按 110% 计：共 14.8 场的量
    t.add(13 * 60_000)
    store.mockSettlePatrol()
    expect(store.trialPatrolStatus()).toMatchObject({ battles: 29, encounters: 0 })
    expect(store.player.equipmentForge).toBeUndefined()
    t.add(60_000)
    expect(store.mockSettlePatrol()).toMatchObject({ patrolBattles: 1, forgeMaterials: 1 })
    expect(store.trialPatrolStatus()).toMatchObject({ battles: 30, encounters: 1 })
    expect(store.trialPatrolStatus().hours).toBeCloseTo(29.5 / 60)
    expect(store.player.equipmentForge).toMatchObject({ iron: 1, stones: 1 })
    expect(store.mockSettlePatrol()).toEqual({})
    t.add(20 * 60_000)
    store.setPatrolStage(2)
    t.add(9 * 60_000)
    store.mockSettlePatrol()
    expect(store.trialPatrolStatus()).toMatchObject({ stageId: 2, hours: 9 / 60, battles: 9, encounters: 0 })
    // 换关前那 20 分钟按 110% 记在第 1 关；换回来场次接着数
    store.setPatrolStage(1)
    expect(store.trialPatrolStatus()).toMatchObject({ battles: 52, encounters: 1 })
  })

  it('掉落按场掷，记下掉在第几场；巡历时钟与结算同一节奏，结算前后场次接得上', () => {
    const stage = trialStageOf(7)!
    const run = { battles: 3, elites: 0, firstBattle: 41 }
    const rolls = [0.5, 0.001, 0, 0.5, 0.5, 0.9]
    expect(rollPatrolDrops(stage, run, () => rolls.shift()!)).toEqual([expect.objectContaining({ battle: 42, affixRoll: 0 })])

    const trial = { ...newStore('NEW').player.trial, lastPatrolAt: 0, encounterProgress: 0 }
    const minute = PATROL_BATTLE_MS
    const before = patrolClock(trial, 90.5 * minute, 100)
    expect(before).toMatchObject({ pending: 90, battle: 91, battleMs: minute })
    expect(before.intoBattleMs).toBeCloseTo(minute / 2)
    expect(advancePatrol(trial, 90.5 * minute, 100)).toEqual({ battles: 90, elites: 3, firstBattle: 1 })
    expect(patrolClock(trial, 90.5 * minute, 100)).toEqual({ ...before, pending: 0 })
    expect(patrolClock(trial, 91 * minute, 110).battleMs).toBeCloseTo(minute / 1.1)
  })

  it('同场复用战报，出战装备改变或气血微沸到期后重新推演', () => {
    const store = newStore('DEMO')
    const player = usePlayerStore()
    player.nowTick = Date.parse('2026-11-23T12:00:00+08:00')
    const fight = () => store.patrolFight(TRIAL_STAGES[0], 1)
    const first = fight()
    expect(first).toBeDefined()
    player.player = { ...JSON.parse(JSON.stringify(player.player)), silver: 1 }
    player.nowTick += 30_000
    expect(fight()).toBe(first)

    player.currentLoadout.weaponId = 'henglian_tongjia_weapon_cuixin'
    const withoutGearSkill = fight()
    player.currentLoadout.gearSkillId = player.currentLoadout.weaponId
    const withGearSkill = fight()
    expect(withGearSkill).toBeDefined()
    expect(withGearSkill).not.toBe(withoutGearSkill)
    expect(fight()).toBe(withGearSkill)

    player.currentLoadout.weaponId = null
    player.currentLoadout.gearSkillId = null
    const unarmed = fight()
    expect(unarmed).toBeDefined()
    expect(unarmed).not.toBe(first)
    player.player.qiDeviationUntil = player.nowTick + 30_000
    const weakened = fight()
    const mainHp = (result: typeof first) => result?.report.units.find((unit) => unit.slot === 'ALLY_MAIN')?.maxHp
    expect(mainHp(weakened)).toBeLessThan(mainHp(unarmed)!)
    player.nowTick += 30_000
    expect(mainHp(fight())).toBe(mainHp(unarmed))
  })

  it('巡历画面：各关的小怪与精英都能打赢，一场在一分钟里演得完', () => {
    const store = newStore('NEW')
    const weak = { ...store.currentLoadout, leftCompanionId: null, rightCompanionId: null, weaponId: null, armorId: null }
    for (const stage of TRIAL_STAGES) {
      Object.assign(store.player, { level: Math.max(1, stage.id - 1) })
      for (const battle of [1, PATROL_ELITE_EVERY]) {
        const fight = tunePatrolFight(stage, battle, (foe) => simulateServerBattle({
          sceneTitle: stage.title, mode: 'SOLO_STORY', player: store.player, loadout: weak, enemyMain: foe, rng: () => 0.5,
        }))
        expect(fight?.report.winner, `${stage.code} 第 ${battle} 场`).toBe('ALLY')
        expect(patrolFightSteps(fight!.report).length).toBeLessThanOrEqual(PATROL_FIGHT_STEPS.elite[1])
        expect(fight!.foe.elite).toBe(battle === PATROL_ELITE_EVERY)
      }
    }
  })

  it('巡历画面的一招：按招式兵器出特效，绝技打横幅，小怪按画像出招，闪避由对面主将冲上来', () => {
    const units = [
      { slot: 'ALLY_MAIN', name: '陆小鱼', portraitStyle: 'hero_sword' }, { slot: 'ALLY_LEFT', name: '郭靖', portraitStyle: 'guojing' },
      { slot: 'ENEMY_MAIN', name: '荒山草贼', portraitStyle: 'bandit' },
    ] as CombatUnitDTO[]
    const beat = (patch: Partial<BattleEventDTO>) => patrolBeat({ round: 1, type: 'SKILL_CAST', actorSlot: 'ALLY_MAIN', targetSlot: 'ENEMY_MAIN', segments: [], ...patch }, units)

    expect(beat({ skillId: 'quanzhen_jianfa', skillName: '全真剑法', skillTier: 'blue', hitResult: 'HIT', hpDelta: -387 })).toMatchObject({
      attacker: 'ALLY_MAIN', target: 'ENEMY_MAIN', fx: 'slash', tone: 'steel', hit: true, crit: false,
      callout: { text: '全真剑法', tier: 'blue' }, popups: { ENEMY_MAIN: { text: '-387', tone: 'hurt' } },
    })
    expect(beat({ type: 'ASSIST_ATTACK', actorSlot: 'ALLY_LEFT', skillId: 'xianglong_18', skillName: '双龙取水', hitResult: 'CRIT', hpDelta: -904,
      segments: [{ type: 'damage', value: 904, category: 'qi' }] })).toMatchObject({
      attacker: 'ALLY_LEFT', fx: 'palm', tone: 'gold', crit: true, callout: { text: '双龙取水', sub: '追击' }, popups: { ENEMY_MAIN: { text: '暴击 -904', tone: 'crit' } },
    })
    const ult = beat({ skillId: 'tonggui_jianfa', skillName: '全真·同归剑法', isUlt: true, hpDelta: -858 })
    expect(ult.ult).toEqual({ text: '全真·同归剑法', sub: '陆小鱼 · 使出绝技' })
    expect(ult.callout).toBeUndefined()
    const foe = beat({ actorSlot: 'ENEMY_MAIN', targetSlot: 'ALLY_MAIN', hpDelta: -70 })
    expect(foe).toMatchObject({ attacker: 'ENEMY_MAIN', fx: 'slash', hit: true })
    expect(foe.callout).toBeUndefined()
    expect(beat({ type: 'DODGE', targetSlot: 'ALLY_MAIN', hitResult: 'DODGE' })).toMatchObject({
      attacker: 'ENEMY_MAIN', target: 'ALLY_MAIN', fx: 'dodge', hit: false, popups: { ALLY_MAIN: { text: '闪避', tone: 'dodge' } },
    })
    const heal = beat({ type: 'EFFECT', targetSlot: 'ALLY_MAIN', hpDelta: 120 })
    expect(heal).toMatchObject({ fx: 'heal', tone: 'jade', hit: false, popups: { ALLY_MAIN: { text: '+120', tone: 'heal' } } })
    expect(heal.attacker).toBeUndefined()
    expect(beat({ type: 'DOT_TICK', hpDelta: -30, segments: [{ type: 'damage', value: 30, category: 'poison' }] })).toMatchObject({
      fx: 'burst', tone: 'venom', popups: { ENEMY_MAIN: { text: '毒伤 -30', tone: 'venom' } },
    })
    expect(beat({ hpDelta: -50, reflectDelta: -12 }).popups.ALLY_MAIN).toEqual({ text: '反伤 -12', tone: 'hurt' })
  })

  it('掉落按来源分别掷部位和成色，特技款与极品可同时出现', () => {
    const stage = trialStageOf(7)!
    const roll = (source: 'PATROL' | 'REPLAY', ...values: number[]) => rollTrialDrop(stage, source, () => values.shift()!)
    const dagger = trialPartId(stage.setId, 'WEAPON')
    expect(roll('PATROL', 0.25)).toBeUndefined()
    expect(roll('PATROL', 0, 0, 0.799, 0.2)).toMatchObject({ id: dagger, affixRoll: 0 })
    expect(roll('PATROL', 0, 0, 0.8, 0.5, 0.2)).toMatchObject({ id: dagger, affixRoll: 14 })
    expect(roll('PATROL', 0, 0, 0.96, 0.99, 0.19)).toMatchObject({ id: `${dagger}_cuixin`, affixRoll: 38 })
    expect(roll('PATROL', 0, 0.6, 0, 0)).toMatchObject({ id: trialPartId(stage.setId, 'BELT') + '_jushi' })
    expect(roll('REPLAY', 0, 0.449, 0.2)).toMatchObject({ id: dagger, affixRoll: 0 })
    expect(roll('REPLAY', 0, 0.45, 0, 0.2)).toMatchObject({ id: dagger, affixRoll: 10 })
    expect(roll('REPLAY', 0, 0.85, 0.5, 0.19)).toMatchObject({ id: `${dagger}_cuixin`, affixRoll: 31 })
    expect(roll('REPLAY', 0.5, 0)).toMatchObject({ id: trialPartId(stage.setId, 'ARMOR'), affixRoll: 0 })
  })

  it('同款保留较高值，特殊款独立持有，集齐部位后重复件只记明细', () => {
    const store = newStore('NEW')
    const stage = trialStageOf(7)!
    const dagger = trialPartId(stage.setId, 'WEAPON')
    const variant = dagger + '_cuixin'
    const award = (id: string, affixRoll: number) => collectTrialDrop(store.player, store.ownedItemIds, stage, {
      id, name: ITEMS[id].name, tier: ITEMS[id].tier, affixRoll,
    }, Date.now())

    expect(award(dagger, 25)).toMatchObject({ outcome: 'NEW' })
    store.equipItem(dagger)
    const before = store.derivedStats.atk
    expect(award(dagger, 31)).toMatchObject({ outcome: 'UPGRADED' })
    expect(store.derivedStats.atk - before).toBe(6)
    expect(award(dagger, 31)).toMatchObject({ outcome: 'DUPLICATE', marksEarned: 1 })
    expect(award(variant, 19)).toMatchObject({ outcome: 'NEW' })
    expect(equipmentItem(dagger, store.player)?.atkBonus).toBe(156)
    expect(equipmentItem(variant, store.player)?.atkBonus).toBe(144)
    expect(equipmentItem(dagger)?.atkBonus).toBe(125)
    const belt = trialPartId(stage.setId, 'BELT')
    for (const item of TRIAL_ITEMS.filter((item) => item.setId === stage.setId && item.id !== dagger)) {
      award(item.id === belt ? belt + '_jushi' : item.id, 0)
    }
    expect(award(dagger, 0)).toMatchObject({ outcome: 'DUPLICATE', marksEarned: undefined })
    expect(store.trial.recentDrops[0]).toMatchObject({ id: dagger, affixRoll: 0, outcome: 'DUPLICATE' })
    expect(store.trial.marks['7']).toBe(1)
    store.trial.marks['7'] = 4
    store.redeemTrialPart(7, 'BELT')
    expect(store.trial.marks['7']).toBe(4)
    expect(store.ownedItemIds).not.toContain(belt)
    store.saveNow()
    const restored = newStore()
    restored.continueGame()
    expect(restored.player.equipmentAffixes).toEqual({ [dagger]: 31, [variant]: 19 })
    expect(restored.derivedStats.atk).toBe(store.derivedStats.atk)
  })

  it('已穿戴的收益装升档前先按旧词条结清，再按新档累积', () => {
    const t = clock()
    const store = newStore('NEW')
    const id = trialPartId('pomiao_caomang', 'ACC')
    store.ownedItemIds.push(id)
    store.equipItem(id)
    const before = cultivationRates(store.player, store.currentLoadout)
    const silver = store.player.silver
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
      .mockReturnValueOnce(0).mockReturnValueOnce(0.9).mockReturnValueOnce(0.99).mockReturnValueOnce(0.99)
    t.add(30 * 60_000)
    store.mockSettlePatrol()
    expect(store.trial.recentDrops[0]).toMatchObject({ id, affixRoll: 5, outcome: 'UPGRADED' })
    expect(trialAffixQuality(id, 5)).toBe('极品')
    expect(store.player.lastSettleAt).toBe(t.now)
    expect(store.player.silver - silver).toBe(Math.round(Math.round(before.silverBasis * 0.5) * 0.28))
    const after = cultivationRates(store.player, store.currentLoadout)
    expect(after.silverBasis).toBeGreaterThan(before.silverBasis)
    expect(after.qi).toBe(before.qi)
    expect(equipmentItem(id, store.player)?.patrolSilverBonus).toBe(10)
  })

  it('固定每小时真气的辟水玄珠升级也先结清旧时段', () => {
    const t = clock()
    const store = newStore('NEW')
    const stage = trialStageOf(10)!
    const id = trialPartId(stage.setId, 'ACC')
    store.trial.maxStageId = stage.id
    store.setPatrolStage(stage.id)
    store.ownedItemIds.push(id)
    store.equipItem(id)
    const before = cultivationRates(store.player, store.currentLoadout)
    const qi = store.player.qiExp
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
      .mockReturnValueOnce(0).mockReturnValueOnce(0.9).mockReturnValueOnce(0.99).mockReturnValueOnce(0.99)
    t.add(30 * 60_000)
    store.mockSettlePatrol()
    expect(store.trial.recentDrops[0]).toMatchObject({ id, affixRoll: 90, outcome: 'UPGRADED' })
    expect(store.player.qiExp - qi).toBe(Math.round(before.qi / 2))
    expect(cultivationRates(store.player, store.currentLoadout).qi).toBe(before.qi + 90)
  })
})

/** 接管 Date.now，返回一个可随时改时间的设置器（afterEach 自动还原） */
function clock(start = Date.now()) {
  let t = start
  vi.spyOn(Date, 'now').mockImplementation(() => t)
  return {
    set: (v: number) => (t = v),
    add: (ms: number) => (t += ms),
    get now() {
      return t
    },
  }
}

describe('装备淬炼与鬼市重铸', () => {
  const ghostHour = Date.UTC(2026, 10, 13, 15)

  it('巡历材料按精英场发放，分解扣装备且重复结算不会多发，读档保留星级', () => {
    const t = clock()
    const store = newStore('NEW')
    const itemId = 'cloth_bracers'
    store.ownedItemIds.push(itemId)
    store.player.equipmentAffixes = { [itemId]: 2 }
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
    t.add(29 * 60_000)
    store.mockSettlePatrol()
    expect(store.player.equipmentForge).toBeUndefined()
    t.add(60_000)
    store.mockSettlePatrol()
    store.mockSettlePatrol()
    expect(store.player.equipmentForge).toMatchObject({ iron: 1, stones: 1 })
    store.changeEquipmentForge({ action: 'salvage', itemId })
    store.changeEquipmentForge({ action: 'salvage', itemId })
    expect(store.ownedItemIds).not.toContain(itemId)
    expect(store.player.equipmentAffixes?.[itemId]).toBeUndefined()
    expect(store.player.equipmentForge).toMatchObject({ iron: 3, stones: 2 })
    store.changeEquipmentForge({ action: 'temper', itemId: 'qinggang_sword' })
    expect(store.player.equipmentForge).toMatchObject({ iron: 2, stones: 1, items: { qinggang_sword: { stars: 1, pity: 0 } } })
    store.saveNow()
    const restored = newStore()
    restored.continueGame()
    expect(restored.player.equipmentForge).toEqual(store.player.equipmentForge)
    expect(restored.ownedItemIds).not.toContain(itemId)
    expect(restored.derivedStats.atk).toBe(store.derivedStats.atk)
  })

  it('五星保底后失败只扣石，逐次提高成功率，九星封顶且仍按基础叠加', () => {
    const store = newStore('NEW')
    const item = ITEMS.qinggang_sword
    const input = { action: 'temper', itemId: item.id } as const
    const materials = forgeMaterials(store.player, 100, 100)
    const rng = vi.fn(() => 0.99)
    const attempt = () => forgeEquipment(store.player, item, input, { presets: [], now: ghostHour, rng })
    for (let stars = 1; stars <= 5; stars++) expect(attempt()).toMatchObject({ success: true, stars, pity: 0 })
    expect(rng).not.toHaveBeenCalled()
    expect(materials).toMatchObject({ iron: 85, stones: 91 })
    for (let pity = 10; pity <= 30; pity += 10) {
      expect(attempt()).toMatchObject({ success: false, stars: 5, pity, iron: 0, stones: 3 })
    }
    expect(materials).toMatchObject({ iron: 85, stones: 82 })
    expect(attempt()).toMatchObject({ success: true, stars: 6, pity: 0, iron: 6, stones: 3 })
    rng.mockReturnValue(0)
    for (let stars = 7; stars <= 9; stars++) expect(attempt()).toMatchObject({ success: true, stars, pity: 0 })
    expect(attempt()).toHaveProperty('error')
    expect(materials).toMatchObject({ iron: 55, stones: 66 })
    expect(equipmentItem(item.id, store.player)).toMatchObject({
      atkBonus: 86, critBonus: 5.7, battleEffects: [{ kind: 'STAT_BONUS', stats: { agi: 10 } }],
    })
    expect(item.atkBonus).toBe(45)
  })

  it('闲置才可分解，所有预设的伙伴、已淬炼装备与门派装备受保护', () => {
    const store = newStore('NEW')
    const item = ITEMS.cloth_bracers
    const input = { action: 'salvage', itemId: item.id } as const
    const other = { ...store.currentLoadout, presetIdx: 3 as const, companionEquipment: { huangrong: { WRIST: item.id } } }
    const options = { presets: [other], now: ghostHour }
    expect(forgeEquipment(store.player, item, input, options)).toHaveProperty('error')
    expect(store.player.equipmentForge).toBeUndefined()
    expect(forgeEquipment(store.player, ITEMS.iron_bagua, { ...input, itemId: 'iron_bagua' }, options)).toHaveProperty('error')
    const material = forgeMaterials(store.player, 10, 10)
    material.items[item.id] = { stars: 1, pity: 0 }
    expect(forgeEquipment(store.player, item, input, { ...options, presets: [] })).toHaveProperty('error')
    expect(material).toMatchObject({ iron: 10, stones: 10, items: { [item.id]: { stars: 1 } } })
  })

  it('紫/橙多余装备可分解产高阶锻材，红装/唯一真品/门派装仍受保护', () => {
    const store = newStore('NEW')
    const purple = ITEMS.snow_hood
    const orange = ITEMS.wucan_baoyi
    const red = ITEMS.ruanwei_armor
    expect(forgeEquipment(store.player, purple, { action: 'salvage', itemId: purple.id }, { presets: [], now: ghostHour }))
      .toEqual({ action: 'salvage', iron: 8, stones: 4 })
    expect(forgeEquipment(store.player, orange, { action: 'salvage', itemId: orange.id }, { presets: [], now: ghostHour }))
      .toEqual({ action: 'salvage', iron: 16, stones: 8 })
    expect(store.player.equipmentForge).toMatchObject({ iron: 24, stones: 12 })
    expect(forgeEquipment(store.player, red, { action: 'salvage', itemId: red.id }, { presets: [], now: ghostHour })).toHaveProperty('error')
  })

  it('嘉兴鬼市全天重铸、子时半价（300/450），非子时原价（600/900）；锁词条与旧词条规则不变', () => {
    const store = newStore('NEW')
    const item = ITEMS.pomiao_caomang_acc
    const { player } = store
    const costs = forgeMaterials(player, 1, 1)
    costs.items[item.id] = { stars: 5, pity: 0 }
    player.equipmentAffixes = { [item.id]: 5 }
    player.silver = 3000
    const input = { action: 'reforge', itemId: item.id, lock: 'primary' } as const
    const settle = vi.fn(() => expect(player.equipmentAffixes?.[item.id]).toBe(5))
    const options = { presets: [{ ...store.currentLoadout, accId: item.id }], now: ghostHour, settle, rng: () => 0 }
    player.currentMapId = 'damo_caravan'
    expect(forgeEquipment(player, item, input, options)).toHaveProperty('error')
    player.currentMapId = 'jiaxing_suburb'
    expect(forgeEquipment(player, item, { ...input, lock: 'secondary' }, options)).toHaveProperty('error')
    expect(player.silver).toBe(3000)

    // 非子时（22:59 北京时间）：全天开炉，原价 900 两（锁主词条）
    const dayReforge = forgeEquipment(player, item, input, { ...options, now: ghostHour - 1 })
    expect(dayReforge).toMatchObject({ affixRoll: 5, silver: 900, secondary: { stat: 'crit', value: 2 } })
    expect(equipmentItem(item.id, player)).toMatchObject({ attributeBonus: { luck: 5 }, patrolSilverBonus: 10 })

    // 子时（23:00~00:59 北京时间）：半价 450 两（锁副词条）与 300 两（不锁）
    const midnightLocked = forgeEquipment(player, item, { ...input, lock: 'secondary' }, { ...options, now: ghostHour + 3_600_000 })
    expect(midnightLocked).toMatchObject({ affixRoll: 1, silver: 450, secondary: { stat: 'crit', value: 2 } })
    expect(equipmentItem(item.id, player)).toMatchObject({ patrolSilverBonus: 6, battleEffects: [{ kind: 'STAT_BONUS', stats: { crit: 2 } }] })
    const midnightOpen = forgeEquipment(player, item, { action: 'reforge', itemId: item.id }, { ...options, now: ghostHour, settle: vi.fn() })
    expect(midnightOpen).toMatchObject({ silver: 300 })
    expect(player.silver).toBe(3000 - 900 - 450 - 300)
    expect(settle).toHaveBeenCalledTimes(2)
  })
})

describe('巡历与武学残页', () => {
  it('沙海长靴只在大漠增加真气，穿脱先结清旧时段，纹银沿用原值', () => {
    const t = clock()
    const store = newStore('NEW')
    const bootsId = trialPartId('damo_qibing', 'BOOTS')
    store.player.stats.con = 0
    store.ownedItemIds.push(bootsId)
    const gear = { ...store.currentLoadout, bootsId }
    expect(cultivationRates(store.player, gear)).toEqual(cultivationRates(store.player, store.currentLoadout))
    store.player.currentMapId = 'damo_caravan'
    const before = cultivationRates(store.player, store.currentLoadout)
    const after = cultivationRates(store.player, gear)
    expect(after.qi).toBe(Math.round(before.qi * 1.05))
    expect(after.silverBasis).toBe(before.silverBasis)
    store.player.lastSettleAt = t.now
    const qi = store.player.qiExp
    t.add(3_600_000)
    store.equipItem(bootsId)
    expect(store.player.qiExp - qi).toBe(before.qi)
    expect(store.effectiveQiPerHour).toBe(after.qi)
    t.add(3_600_000)
    store.updateLoadout({ bootsId: null })
    expect(store.player.qiExp - qi).toBe(before.qi + after.qi)
  })

  it('巡历宝箱按场掷，30 场合计与原先每次遭遇相同；铁八卦提高相对概率 15%，福缘读取真实配装', () => {
    const store = newStore('NEW')
    const { player } = store
    player.stats.luck = 0
    const none = { ...store.currentLoadout, accId: null }
    const bagua = { ...none, accId: 'iron_bagua' }
    // 福缘 0：每场 5% ÷ 30，铁八卦再 ×1.15
    const roll = () => 0.0018
    expect(settlePatrolCaches(player, none, 2, Date.now(), roll)).toBeUndefined()
    const silver = player.silver
    expect(settlePatrolCaches(player, bagua, 2, Date.now(), roll)).toEqual({ count: 2, silver: 240 })
    expect(player.silver - silver).toBe(240)
    expect(player.trial.recentCache).toMatchObject({ count: 2, silver: 240 })
    const lucky = { ...none, accId: trialPartId('niluan_jiuyin', 'ACC') }
    expect(settlePatrolCaches(player, lucky, 1, Date.now(), roll)).toEqual({ count: 1, silver: 120 })
    expect(settlePatrolCaches(player, bagua, 1, Date.now(), () => 0.00192)).toBeUndefined()
  })

  it('曲三酒馆暗格需持钥巡历第 24 关，零点刷新且残页只在对应武学成功参悟时扣除', () => {
    const t = clock(Date.parse('2026-11-13T23:59:59+08:00'))
    const store = newStore('NEW')
    vi.spyOn(Math, 'random').mockReturnValue(0)
    store.trial.maxStageId = QUSAN_CACHE_STAGE + 1
    store.openQusanCache()
    expect(store.player.skillFragments).toBeUndefined()
    store.ownedItemIds.push(QUSAN_CACHE_KEY)
    store.equipItem(QUSAN_CACHE_KEY)
    store.trial.rewardedStageIds.push(QUSAN_CACHE_STAGE)
    store.openQusanCache()
    expect(store.player.skillFragments).toBeUndefined()
    store.setPatrolStage(QUSAN_CACHE_STAGE)
    store.openQusanCache()
    store.openQusanCache()
    const id = 'luoying_zhang'
    expect(store.player.skillFragments).toEqual({ [id]: 1 })
    t.add(1000)
    store.openQusanCache()
    expect(store.player.skillFragments).toEqual({ [id]: 2 })
    store.saveNow()
    const restored = newStore()
    restored.continueGame()
    restored.openQusanCache()
    expect(restored.player.skillFragments).toEqual({ [id]: 2 })
    restored.learnedSkills[id] = 1
    const full = restored.getSkillUpgradeCost(id)
    const discounted = skillFragmentDiscount(SKILLS[id], full, 2)
    restored.player.qiExp = discounted.spentQi - 1
    restored.upgradeSkillMastery(id, true)
    expect(restored.learnedSkills[id]).toBe(1)
    expect(restored.player.skillFragments).toEqual({ [id]: 2 })
    restored.player.qiExp = discounted.spentQi
    restored.upgradeSkillMastery(id, true)
    expect(restored.learnedSkills[id]).toBe(2)
    expect(restored.player.skillFragments).toEqual({ [id]: 0 })
    expect(restored.player.qiExp).toBe(0)
    expect(discounted.spentQi).toBe(full - Math.floor(full * 0.1))
  })
})

describe('本地存档', () => {
  it('保存后重启可继续，主线进度与配装都恢复', () => {
    const s1 = newStore()
    expect(s1.savedGame).toBeNull()
    s1.startGame('NEW')
    playNode(s1, 1)
    s1.saveNow()
    expect(localStorage.getItem(SAVE_KEY)).not.toBeNull()

    const s2 = newStore()
    expect(s2.gameMode).toBeNull()
    expect(s2.savedGame).toMatchObject({ mode: 'NEW', node: '1-2' })
    s2.continueGame()
    expect(s2.gameMode).toBe('NEW')
    expect(s2.player.maxChapterId).toBe(2)
    expect(s2.currentLoadout.outerSkillId).toBe('kaishan_zhang')
  })

  it('旧档缺字段时补默认值，已删除的伙伴被丢弃', () => {
    const s1 = newStore('NEW')
    s1.saveNow()
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY)!)
    delete raw.data.reunion
    delete raw.data.feast
    delete raw.data.player.trial
    raw.data.companionAffinity = { guojing: { affinity: 150, recruited: true, taught: false, met: true }, ghost_companion: { affinity: 1 } }
    localStorage.setItem(SAVE_KEY, JSON.stringify(raw))

    const s = newStore()
    s.continueGame()
    expect(s.companionAffinity.guojing).toMatchObject({ affinity: 150, tokens: 0, form: 'base' })
    expect('ghost_companion' in s.companionAffinity).toBe(false)
    expect(s.companionAffinity.zhebie).toBeDefined()
    expect(s.feast.cooked).toEqual([])
    expect(s.reunionView('meichaofeng').clues).toBe(0)
    expect(s.trial).toMatchObject({ selectedStageId: 1, maxStageId: 1, rewardedStageIds: [] })
  })

  it('历练、巡历、行历和炼丹数据随试玩角色存档恢复', () => {
    const t = clock()
    const s = newStore('DEMO')
    s.challengeTrialStage(1)
    s.skipBattleToEnd()
    expect(s.activeBattle?.winner).toBe('ALLY')
    s.closeBattleStage()
    s.claimFtueReward()
    s.setPatrolStage(2)
    t.add(35 * 60_000)
    s.mockSettlePatrol()
    s.forageHerbs()
    expect(s.trialPatrolStatus().hours).toBeGreaterThan(0)
    expect(s.ftue.claimed).toEqual([1])
    s.saveNow()

    const resumed = newStore()
    resumed.continueGame()
    expect(resumed.trial).toEqual(s.trial)
    expect(resumed.trial.rewardedStageIds).toEqual([1])
    expect(resumed.ftue.claimed).toEqual([1])
    expect(resumed.herbInventory).toEqual(s.herbInventory)
    expect(resumed.openedAcupointIds).toEqual(s.openedAcupointIds)
    expect(resumed.ownedItemIds).toEqual(s.ownedItemIds)
  })

  it('本地角色切换及重启后保留角色身份和各自的剧情进度', () => {
    const s = newStore('DEMO')
    const defaultId = s.player.id
    const createdId = s.createLocalCharacter('归云侠客', 'hero_sword_male')!
    s.selectLocalCharacter(createdId)
    s.startGame('NEW')
    expect(playNode(s, 1)).toBe('ALLY')
    s.selectLocalCharacter(defaultId)
    expect(s.player.maxChapterId).toBe(5)
    s.selectLocalCharacter(createdId)
    expect(s.player).toMatchObject({ id: createdId, nickname: '归云侠客', avatarId: 'hero_sword_male', maxChapterId: 2 })
    expect(s.claimedNodeIds).toEqual([1])
    s.saveNow()

    const resumed = newStore()
    expect(resumed.savedGame?.playerId).toBe(createdId)
    resumed.selectLocalCharacter(createdId)
    resumed.continueGame()
    expect(resumed.player).toMatchObject({ id: createdId, maxChapterId: 2 })
    expect(resumed.claimedNodeIds).toEqual([1])
  })

  it('版本不符的存档被忽略；可删除存档', () => {
    const s1 = newStore('NEW')
    s1.saveNow()
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY)!)
    localStorage.setItem(SAVE_KEY, JSON.stringify({ ...raw, version: 999 }))
    expect(newStore().savedGame).toBeNull()

    s1.saveNow()
    s1.deleteSave()
    expect(localStorage.getItem(SAVE_KEY)).toBeNull()
    expect(s1.savedGame).toBeNull()
  })

  it('VITE_LOCAL_SAVE=false 时不读不写', async () => {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ version: 1, savedAt: 1, data: { gameMode: 'NEW' } }))
    vi.stubEnv('VITE_LOCAL_SAVE', 'false')
    vi.resetModules()
    const p = await import('@/stores/persistence')
    expect(p.LOCAL_SAVE_ENABLED).toBe(false)
    expect(p.readSave()).toBeNull()
    expect(p.writeSave({ x: 1 })).toBe(false)
    expect(JSON.parse(localStorage.getItem(SAVE_KEY)!).savedAt).toBe(1)
  })

  it('同一会话里玩过新游戏，再选演武模式会完整还原', () => {
    const s = newStore('NEW')
    playNode(s, 1)
    s.backToTitle()
    expect(s.gameMode).toBeNull()
    s.startGame('DEMO')
    expect(s.player.level).toBe(32)
    expect(s.player.maxChapterId).toBe(5)
    expect(s.companionAffinity.huangyaoshi.recruited).toBe(true)
  })
})

describe('故人寻访', () => {
  function setup() {
    const s = newStore('NEW')
    boost(s)
    s.player.maxChapterId = 6
    s.player.silver = 9_999_999
    s.resolvedAdventureIds.push('huangshan_bishou')
    const c = clock(Date.now() + 3 * 3600_000)
    const settleAfter = (mins: number) => {
      s.player.lastSettleAt = c.now - mins * 60_000
      s.settleOfflineQi()
    }
    return { s, c, settleAfter }
  }

  function gatherClues(s: Store, id: string, node: number, c: ReturnType<typeof clock>) {
    let days = 0
    while (s.reunionView(id).step === 'CLUES' && days < 60) {
      if (days > 0) c.add(DAY)
      days++
      s.player.lastSettleAt = c.now - 2 * 3600_000
      s.settleOfflineQi()
      expect(playNode(s, node)).toBe('ALLY')
      s.inquireReunion(id)
    }
    return days
  }

  it('三种线索来源各有每日上限，被拒时不扣银', () => {
    const { s, settleAfter } = setup()
    expect(s.reunionCandidates).toContain('meichaofeng')
    settleAfter(120)
    settleAfter(120)
    expect(s.reunionView('meichaofeng').clues, '闭关打听每日上限 5').toBe(5)
    playNode(s, 3)
    playNode(s, 3)
    expect(s.reunionView('meichaofeng').clues, '旧地重游每日上限 3').toBe(8)
    const silver = s.player.silver
    s.inquireReunion('meichaofeng')
    s.inquireReunion('meichaofeng')
    expect(s.reunionView('meichaofeng').clues).toBe(10)
    expect(s.player.silver).toBe(silver - 300)
  })

  it('每日满额恰好 30 天集齐；故地累计相候 2 小时（离开不计时）→ 备礼 → 重逢战 → 入队', () => {
    const { s, c } = setup()
    const days = gatherClues(s, 'meichaofeng', 3, c)
    expect(days).toBe(30)
    expect(s.reunionView('meichaofeng').step).toBe('WAIT')

    s.completeReunionWait('meichaofeng')
    expect(s.reunionView('meichaofeng').step, '未候满不能赴约').toBe('WAIT')
    const t0 = c.now
    c.set(t0 + 3600_000)
    s.moveMap('zhongnan_forest') // 已候 1 小时，离开
    c.set(t0 + 5 * 3600_000)
    s.moveMap('jiaxing_suburb') // 离开期间不计时
    c.set(t0 + 6 * 3600_000 + 60_000)
    s.completeReunionWait('meichaofeng')
    expect(s.reunionView('meichaofeng').step).toBe('GIFT')

    s.reunionGift('meichaofeng')
    expect(s.reunionView('meichaofeng').step).toBe('BATTLE')
    s.player.stats.agi = 80
    s.player.level = 26 // 重逢战按等级取推荐等级不超过它的主线首领（卷一最高 Lv.40），Lv.26 对上 4-2
    s.reunionBattle('meichaofeng')
    expect(s.activeBattle).toMatchObject({ sceneTitle: '故人重逢 · 梅超风', winner: 'ALLY' })
    expect(s.activeBattle?.units.find((unit) => unit.slot === 'ENEMY_LEFT')?.name).toBe('全真执剑弟子')
    expect(s.activeBattle?.events.find((event) => event.actorSlot === 'ENEMY_LEFT' && event.type === 'SKILL_CAST')).toBeDefined()
    const maxMp = s.activeBattle!.units.find((unit) => unit.slot === 'ENEMY_MAIN')!.maxMp
    expect(s.activeBattle?.events.find((event) => event.actorSlot === 'ENEMY_MAIN' && (event.mpDelta ?? 0) < 0))
      .toMatchObject({ round: 3, mpDelta: -Math.round(maxMp * 0.25), rageDelta: -85 })
    expect(s.activeBattle?.events.find((event) => event.actorSlot === 'ENEMY_MAIN' && event.skillId === 'quanzhen_jianfa'))
      .toMatchObject({ round: 3, isUlt: true })
    expect(s.activeBattle?.events.find((event) => event.actorSlot === 'ENEMY_MAIN' && event.effectSourceId === 'quanzhen_tuna' && (event.mpDelta ?? 0) > 0))
      .toBeDefined()
    expect(s.companionAffinity.meichaofeng.recruited).toBe(false)
    s.skipBattleToEnd()
    expect(s.companionAffinity.meichaofeng.recruited).toBe(true)
    expect(s.reunionView('meichaofeng').step).toBe('DONE')
    expect(s.reunionCandidates).not.toContain('meichaofeng')
    s.closeBattleStage()
  })

  it('铁枪庙告别后可寻访杨铁心，段天德蓄力可用太极化解，金兵斥候独立出手', () => {
    const s = newStore('NEW')
    boost(s)
    s.player.maxChapterId = 5
    s.player.silver = 9_999_999
    expect(playNode(s, 5)).toBe('ALLY')
    expect(s.pendingAdventure?.templateId).toBe('tieqiangmiao')
    s.resolveAdventure('B')
    expect(s.reunionCandidates).toContain('yangtiexin')
    const c = clock(Date.now() + 3 * 3600_000)
    expect(gatherClues(s, 'yangtiexin', 5, c)).toBe(30)
    s.moveMap('zhongnan_forest')
    c.add(2 * 3600_000 + 60_000)
    s.completeReunionWait('yangtiexin')
    s.reunionGift('yangtiexin')
    expect(s.reunionView('yangtiexin').step).toBe('BATTLE')
    s.player.level = 12
    s.player.realmTier = 2
    Object.assign(s.player.stats, { str: 35, con: 55, agi: 29, intStat: 32 })
    // 重逢战按等级取推荐等级不超过它的最后一个主线节点（Lv.12 是 3-1），血量攻击打九折
    const ref = [...STORY_CHAPTERS].reverse().find((node) => node.recLevel <= 12)!
    s.updateLoadout({ stance: 'TAICHI' })
    try {
      s.reunionBattle('yangtiexin')
      const report = s.activeBattle
      expect(report).toMatchObject({ sceneTitle: '故人重逢 · 杨铁心', winner: 'ALLY' })
      expect(ref.code).toBe('3-1')
      const hp = Math.round(ref.bossHp * 0.9)
      expect(report?.units.find((unit) => unit.slot === 'ENEMY_MAIN')).toMatchObject({ name: '金兵统领·段天德', maxHp: hp })
      expect(report?.units.find((unit) => unit.slot === 'ENEMY_LEFT')).toMatchObject({ name: '金兵搜山斥候', maxHp: Math.round(hp * 0.3) })
      expect(report?.events.find((event) => event.actorSlot === 'ENEMY_LEFT' && event.type === 'SKILL_CAST')).toBeDefined()
      expect(report?.events.find((event) => event.effectSourceId === 'taichi_deflect')).toMatchObject({
        round: 3, targetSlot: 'ENEMY_MAIN', segments: [{ text: '太极借力 · 化解金兵合围' }],
      })
      s.reunionBattle('yangtiexin')
      expect(s.activeBattle).toBe(report)
      expect(s.companionAffinity.yangtiexin.recruited).toBe(false)
      s.skipBattleToEnd()
      s.skipBattleToEnd()
      expect(s.companionAffinity.yangtiexin).toMatchObject({ recruited: true, affinity: 100 })
      expect(s.reunionView('yangtiexin').step).toBe('DONE')
    } finally {
      s.closeBattleStage()
    }
  })
})

describe('北丐·十道绝味', () => {
  it('结识洪七公后开启；未呈齐时好感再高也不入队', () => {
    const s = newStore('NEW')
    s.player.maxChapterId = 17
    s.player.silver = 9_999_999
    expect(s.feastActive).toBe(false)
    s.companionAffinity.hongqigong.met = true
    expect(s.feastActive).toBe(true)
    s.companionAffinity.hongqigong.affinity = 300
    s.giftCompanionInInn('hongqigong', false)
    expect(s.companionAffinity.hongqigong.recruited).toBe(false)
  })

  it('食材在对应地图挂机采办，每日只能掌勺一道，十天呈齐后入队', () => {
    const s = newStore('NEW')
    s.player.maxChapterId = 17
    s.player.silver = 9_999_999
    s.companionAffinity.hongqigong.met = true
    const c = clock(Date.now() + 10 * DAY + 4 * 3600_000)
    for (const d of DISHES) {
      c.add(DAY)
      if (s.player.currentMapId !== d.mapId) s.moveMap(d.mapId)
      s.player.lastSettleAt = c.now - 40 * 60_000
      s.settleOfflineQi()
      expect(s.feast.ingredients.includes(d.id) || s.feast.cooked.includes(d.id), d.ingredient).toBe(true)
      s.cookDish(d.id)
      const another = DISHES.find((x) => x.id !== d.id && s.feast.ingredients.includes(x.id))
      if (another) {
        const n = s.feast.cooked.length
        s.cookDish(another.id)
        expect(s.feast.cooked.length, '每日只能掌勺一道').toBe(n)
      }
    }
    expect(s.feast.cooked).toHaveLength(10)
    expect(s.companionAffinity.hongqigong.recruited).toBe(true)
    expect(s.storyFlags).toContain('hong_feast_done')
    expect(s.feastActive).toBe(false)
  })

  it('离线不足 30 分钟采不到食材；已入队（抽卡 / 演武）则不开启', () => {
    const s = newStore('NEW')
    s.companionAffinity.hongqigong.met = true
    s.player.lastSettleAt = Date.now() - 10 * 60_000
    s.settleOfflineQi()
    expect(s.feast.ingredients).toEqual([])
    expect(newStore('DEMO').feastActive).toBe(false)
  })
})
