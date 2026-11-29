import { describe, expect, it, vi } from 'vitest'
import { COOP_RAIDS, ITEMS, LEGACY_SKILL_ID_MAP, migratePlayerSkills, SECTS, SKILLS, STORY_CHAPTERS } from '@/config/gameData'
import { GACHA_POOL } from '@/config/gachaData'
import { readSave, SAVE_VERSION } from '@/stores/persistence'
import { simulateServerBattle } from '../../shared/battle.ts'
import { equippedGearSkill, rollTrialDrop, TRIAL_STAGES, TRIAL_VARIANTS, trialStageOf } from '../../shared/trialStages.ts'
import { newStore } from './helpers'

describe('阶段二 · 后期刷装追求：章末首领特技变体与聚贤庄秘宝', () => {
  it('第 07/13/21/26/30 章末首领共 10 件变体装（新增 8 件均覆盖复战部件并可由巡历与复战产出）', () => {
    expect(TRIAL_VARIANTS).toHaveLength(10)
    const chapterEndStages = [13, 21, 26, 30] as const
    for (const stageId of chapterEndStages) {
      const stage = trialStageOf(stageId)!
      const stageVariants = TRIAL_VARIANTS.filter((item) => item.setId === stage.setId)
      expect(stageVariants, `stage ${stageId}`).toHaveLength(2)
      for (const variant of stageVariants) {
        expect(ITEMS[variant.id]).toBe(variant)
        expect(stage.replayPartIds).toContain(variant.baseItemId)
        expect(variant.combatForm).toBe(ITEMS[variant.baseItemId!].combatForm)
        expect(Boolean(variant.gearSkill || (variant.battleEffects?.length ?? 0) > (ITEMS[variant.baseItemId!].battleEffects?.length ?? 0))).toBe(true)
      }
      // 复战掉落掷点可命中每件变体装
      const dropped = new Set<string>()
      for (const pick of [0, 0.99]) {
        const seq = [pick, 0.5, 0.5, 0.05]
        let idx = 0
        const roll = rollTrialDrop(stage, 'REPLAY', () => seq[idx++] ?? 0.05)
        if (roll) dropped.add(roll.id)
      }
      expect(dropped).toEqual(new Set(stageVariants.map((v) => v.id)))
    }
  })

  it('新增武器特技变体装可在试炼战斗中激活特技与循环特效', () => {
    const s = newStore('DEMO')
    const weaponVariants = [
      ['changbai_canxian_weapon_duoming', '追魂夺命刺'],
      ['bihai_chaosheng_weapon_chaoyin', '碧海双音破'],
      ['tiezhang_kaishan_weapon_fenshi', '焚石破岳掌'],
      ['niluan_jiuyin_weapon_kuangsheng', '逆脉断穹斩'],
    ] as const
    for (const [weaponId, skillName] of weaponVariants) {
      const loadout = { ...s.currentLoadout, weaponId, gearSkillId: weaponId, beltId: 'henglian_tongjia_belt_jushi' }
      const gs = equippedGearSkill(loadout)
      expect(gs?.name).toBe(skillName)
      expect(gs!.rageCost).toBeLessThan(ITEMS[weaponId].gearSkill!.rageCost)
      const report = simulateServerBattle({
        sceneTitle: '变体特技验证', mode: 'SOLO_STORY', trial: true,
        player: s.player, loadout, learnedSkills: s.learnedSkills,
        enemyMain: { name: '木桩', title: '靶子', portrait: 'monk', hp: 80_000, atk: 50, mp: 1000, stance: 'TAICHI' },
        surviveRounds: 6, rng: () => 0.1,
      })
      expect(report.events.some((e) => e.skillName === skillName), weaponId).toBe(true)
    }

    // 逆乱九阴头冠变体：开战获得内力护盾
    const crownReport = simulateServerBattle({
      sceneTitle: '极境头冠护盾', mode: 'SOLO_STORY',
      player: s.player, loadout: { ...s.currentLoadout, headId: 'niluan_jiuyin_head_tongtian' },
      learnedSkills: s.learnedSkills,
      enemyMain: { name: '木桩', title: '靶子', portrait: 'monk', hp: 20_000, atk: 50, mp: 1000, stance: 'TAICHI' },
      surviveRounds: 2, rng: () => 0.5,
    })
    expect(crownReport.events.some((e) => e.effectSourceId === 'niluan_jiuyin_head_tongtian' && (e.shieldDelta ?? 0) > 0)).toBe(true)
  })

  it('聚贤庄三人副本补齐 2 件专属秘宝并可进入全队秘宝槽', () => {
    expect(COOP_RAIDS.juxian.relics.map((r) => r.id)).toEqual(['juxian_juejiao_jiu', 'qiaofeng_qinlong_pu'])
    expect(ITEMS.juxian_juejiao_jiu.slot).toBe('RELIC')
    expect(ITEMS.qiaofeng_qinlong_pu.slot).toBe('RELIC')
  })
})

describe('阶段二 · 双胞胎武学 ID 合并、存档兼容与沉睡武学盘活', () => {
  it('5 组旧双胞胎 ID 不再出现在枚举武学表与任何主线/历练/门派/抽卡投放中', () => {
    const legacyIds = Object.keys(LEGACY_SKILL_ID_MAP)
    expect(legacyIds).toEqual(['lanhua_shou', 'kurong_changong', 'xiaoyaoyou_quan', 'tonggui_jian', 'mizong_da_shou'])
    const enumerableIds = Object.keys(SKILLS)
    for (const id of legacyIds) {
      expect(enumerableIds).not.toContain(id)
    }
    for (const sect of SECTS) {
      for (const id of sect.signatureSkills.flat()) expect(legacyIds).not.toContain(id)
    }
    for (const node of STORY_CHAPTERS) {
      for (const id of node.dropSkillIds ?? []) expect(legacyIds).not.toContain(id)
    }
    for (const stage of TRIAL_STAGES) {
      if (stage.clearSkillId) expect(legacyIds).not.toContain(stage.clearSkillId)
    }
    for (const entry of Object.values(GACHA_POOL).flat()) {
      if (entry.kind === 'SKILL') expect(legacyIds).not.toContain(entry.id)
    }
  })

  it('单机读档与 migratePlayerSkills 兼容 5 组旧 ID（重数取高、残页合并、跨槽不错配）', () => {
    const s = newStore('DEMO')
    s.saveNow()
    const raw = JSON.parse(localStorage.getItem('wuxia_idle_save')!)
    raw.version = SAVE_VERSION
    raw.data.learnedSkills = {
      lanhua_shou: 3, lanhua_fuxue: 2,
      kurong_changong: 4,
      xiaoyaoyou_quan: 2, xiaoyao_you: 5,
      tonggui_jian: 3,
      mizong_da_shou: 2,
    }
    raw.data.player.skillFragments = { lanhua_shou: 4, lanhua_fuxue: 3, mizong_da_shou: 5 }
    raw.data.player.boundSkillFragments = { lanhua_shou: 2, lanhua_fuxue: 2 }
    raw.data.presets[1].outerSkillId = 'tonggui_jian'
    raw.data.presets[1].ultSkillId = null
    raw.data.presets[1].innerSkillId = 'kurong_changong'
    raw.data.presets[2].outerSkillId = 'lanhua_shou'
    raw.data.presets[3].outerSkillId = 'mizong_da_shou'
    localStorage.setItem('wuxia_idle_save', JSON.stringify(raw))

    const loaded = readSave<typeof raw.data>()!
    expect(loaded.data.learnedSkills).toEqual({
      lanhua_fuxue: 3,
      kurong_chan: 4,
      xiaoyao_you: 5,
      tonggui_jianfa: 3,
      dashouyin: 2,
    })
    expect(loaded.data.player.skillFragments).toEqual({ lanhua_fuxue: 7, dashouyin: 5 })
    expect(loaded.data.player.boundSkillFragments).toEqual({ lanhua_fuxue: 4 })
    // tonggui_jian（旧外功）合并为 tonggui_jianfa（绝技）后自动清外功槽并移入空绝技槽
    expect(loaded.data.presets[1].outerSkillId).toBeNull()
    expect(loaded.data.presets[1].ultSkillId).toBe('tonggui_jianfa')
    expect(loaded.data.presets[1].innerSkillId).toBe('kurong_chan')
    expect(loaded.data.presets[2].outerSkillId).toBe('lanhua_fuxue')
    expect(loaded.data.presets[3].outerSkillId).toBe('dashouyin')

    // 若绝技槽已被占用，迁移时不覆盖已有绝技，仅清空旧外功槽
    const occupied = { ...loaded.data.presets[1], outerSkillId: 'tonggui_jian', ultSkillId: 'yiyang_zhi' }
    migratePlayerSkills({ loadouts: [occupied] })
    expect(occupied.outerSkillId).toBeNull()
    expect(occupied.ultSkillId).toBe('yiyang_zhi')
  })

  it('曲三暗格抽到旧 ID lanhua_shou 时自动归并至规范 ID lanhua_fuxue', () => {
    const s = newStore('DEMO')
    s.player.trial.rewardedStageIds.push(24)
    s.player.trial.selectedStageId = 24
    s.ownedItemIds.push('qianying_mixing_acc')
    s.currentLoadout.accId = 'qianying_mixing_acc'
    vi.spyOn(Math, 'random').mockReturnValue(0.3) // QUSAN_FRAGMENT_IDS[1] = lanhua_shou
    s.openQusanCache()
    expect(s.player.skillFragments?.lanhua_shou).toBeUndefined()
    expect(s.player.skillFragments?.lanhua_fuxue).toBe(1)
  })

  it('10 门精选沉睡武学已接入主线与高难历练首通掉落', () => {
    const reachable = new Set<string>([
      ...STORY_CHAPTERS.flatMap((n) => n.dropSkillIds ?? []),
      ...TRIAL_STAGES.flatMap((t) => t.clearSkillId ? [t.clearSkillId] : []),
    ])
    for (const id of [
      'lvshuang_pobing', 'fumo_zhang', 'jiuyin_cuixin_jue', 'baimang_bian', 'bipo_shengong',
      'luoxuan_jiuying', 'hanyin_shenjian', 'feilong_zaitian', 'da_fumo_quan', 'yihun_dafa',
    ]) {
      expect(SKILLS[id], id).toBeDefined()
      expect(reachable.has(id), id).toBe(true)
    }
  })
})
