<script setup lang="ts">
import { computed } from 'vue'
import { useGameStore } from '@/stores/gameStore'
import { BATTLE_SPEEDS, useGameUiStore } from '@/stores/gameUiStore'
import { COMPANIONS, COOP_RAIDS, ONLINE_STORY_CHAPTERS, SKILLS, STORY_CHAPTERS } from '@/config/gameData'
import { TIER_META } from '@/config/uiMeta'
import { IS_MOCK_MODE } from '@/network/apiClient'
import PortraitCard from './PortraitCard.vue'
import SceneBackdrop from './SceneBackdrop.vue'
import ItemIcon from './ItemIcon.vue'
import RichLogSegments from './RichLogSegments.vue'
import { STAGE_LINE_SOURCE } from '../../../shared/stageScripts.ts'
import { TRIAL_STAGES } from '../../../shared/trialStages.ts'

const store = useGameStore()
const ui = useGameUiStore()

const SLOT_ORDER = ['LEFT', 'MAIN', 'RIGHT', 'REAR']
const DEMO_MIRRORS = new Set(['shaoshi_demo_qiao', 'shaoshi_demo_qingfeng'])
const bySide = (side: 'ALLY' | 'ENEMY') =>
  store.battleUnits.filter((unit) => unit.slot.startsWith(side)).sort(
    (a, b) => SLOT_ORDER.indexOf(a.slot.split('_')[1]) - SLOT_ORDER.indexOf(b.slot.split('_')[1])
  )
const allyUnits = computed(() => bySide('ALLY').filter((u) => !u.slot.startsWith('ALLY_ESCORT_')))
const escortUnits = computed(() => store.activeBattle?.units.filter((u) => u.slot.startsWith('ALLY_ESCORT_')) ?? [])
const enemyUnits = computed(() => bySide('ENEMY'))
const stanceBanner = computed(() => store.battleOpponentEntry?.stanceBanner ?? store.activeBattle?.stanceBanner)

const rewards = computed(() => store.activeBattle?.rewards ?? null)
const won = computed(() => store.activeBattle?.winner === (store.activeBattle?.perspective ?? 'ALLY'))
const retreated = computed(() => !!store.activeBattle?.retreated)
const enemyPerspective = computed(() => store.activeBattle?.perspective === 'ENEMY')
const totalRounds = computed(() => store.activeBattle?.events.reduce((max, event) => Math.max(max, event.round), 1) ?? 1)
const raidLog = computed(() => {
  const report = store.activeBattle
  if (report?.raidId !== 'chongyang' && report?.raidId !== 'juxian') return []
  const sources = report.raidId === 'juxian' ? ['raid_wave', 'raid_survival'] : ['enemy_formation']
  return report.events.slice(0, store.battleEventCursor)
    .filter((event) => event.effectSourceId && sources.includes(event.effectSourceId))
    .map(({ round, segments }) => ({
      round, title: segments.find((segment) => segment.type === 'tag')?.text,
      details: segments.flatMap((segment) => segment.type === 'text' ? [segment.text] : []),
    }))
})

/** 关卡剧情的对白按固定节奏一闪而过，在战报条上多留三步 */
const STAGE_LINE_HOLD = 3
const stageLine = computed(() => {
  const events = store.activeBattle?.events ?? []
  const cursor = store.battleEventCursor
  for (let index = cursor - 2; index >= Math.max(0, cursor - 1 - STAGE_LINE_HOLD); index--) {
    if (events[index]?.effectSourceId === STAGE_LINE_SOURCE) return events[index]
  }
  return undefined
})

function inspectReward(id: string) {
  store.inspectById(SKILLS[id] ? 'skill' : 'item', id)
}

/** <1280px 展开式近 5 回合战报条（不遮挡演武台） */
const recentBattleEvents = computed(() => {
  const report = store.activeBattle
  if (!report) return []
  const played = report.events.slice(0, store.battleEventCursor)
  if (!played.length) return []
  const rounds = new Set<number>()
  const picked: typeof played = []
  for (let i = played.length - 1; i >= 0; i--) {
    const ev = played[i]
    if (!rounds.has(ev.round)) {
      if (rounds.size >= 5) break
      rounds.add(ev.round)
    }
    picked.push(ev)
  }
  return picked
})

const recentRoundCount = computed(() => new Set(recentBattleEvents.value.map((ev) => ev.round)).size)

/** 战斗回合伤害汇总（用于战败复盘，兼容攻守双方视角） */
const damageSummary = computed(() => {
  const report = store.activeBattle
  if (!report) return null
  const myPrefix = enemyPerspective.value ? 'ENEMY' : 'ALLY'
  const foePrefix = enemyPerspective.value ? 'ALLY' : 'ENEMY'
  const unitNames = new Map(store.battleUnits.map((u) => [u.slot, u.name]))
  for (const u of report.units) if (!unitNames.has(u.slot)) unitNames.set(u.slot, u.name)

  let myTotal = 0
  let foeTotal = 0
  const byRound = new Map<number, { round: number; myDamage: number; foeDamage: number }>()
  const byUnit = new Map<string, { slot: string; name: string; damage: number }>()

  const roundRow = (round: number) => {
    let row = byRound.get(round)
    if (!row) byRound.set(round, row = { round, myDamage: 0, foeDamage: 0 })
    return row
  }

  for (const ev of report.events) {
    if (ev.hpDelta && ev.hpDelta < 0 && ev.targetSlot) {
      const dmg = -ev.hpDelta
      if (ev.targetSlot.startsWith(foePrefix)) {
        myTotal += dmg
        roundRow(ev.round).myDamage += dmg
        if (ev.actorSlot.startsWith(myPrefix)) {
          const prev = byUnit.get(ev.actorSlot) ?? { slot: ev.actorSlot, name: unitNames.get(ev.actorSlot) ?? '我方', damage: 0 }
          prev.damage += dmg
          byUnit.set(ev.actorSlot, prev)
        }
      } else if (ev.targetSlot.startsWith(myPrefix)) {
        foeTotal += dmg
        roundRow(ev.round).foeDamage += dmg
      }
    }
    if (ev.reflectDelta && ev.reflectDelta < 0) {
      const dmg = -ev.reflectDelta
      if (ev.actorSlot.startsWith(foePrefix)) {
        myTotal += dmg
        roundRow(ev.round).myDamage += dmg
      } else if (ev.actorSlot.startsWith(myPrefix)) {
        foeTotal += dmg
        roundRow(ev.round).foeDamage += dmg
      }
    }
  }

  return {
    myTotal,
    foeTotal,
    units: [...byUnit.values()].sort((a, b) => b.damage - a.damage),
    rounds: [...byRound.values()].sort((a, b) => a.round - b.round),
  }
})

/** 战败/脱身后的快捷再战入口（按当前战报来源还原，无需改动服务端） */
const rematchAction = computed<(() => void) | null>(() => {
  const report = store.activeBattle
  if (!report) return null
  const title = report.sceneTitle
  if (title.endsWith(' · 首领复战')) {
    const base = title.slice(0, -' · 首领复战'.length)
    const stage = TRIAL_STAGES.find((s) => `${s.code} ${s.title}` === base)
    if (stage) return () => { store.closeBattleStage(); void store.replayTrialBoss(stage.id) }
  }
  const trialStage = TRIAL_STAGES.find((s) => `${s.code} ${s.title}` === title)
  if (trialStage) return () => { store.closeBattleStage(); void store.challengeTrialStage(trialStage.id) }

  const chapters = IS_MOCK_MODE ? STORY_CHAPTERS : ONLINE_STORY_CHAPTERS
  const chapter = chapters.find((ch) => `${ch.code} ${ch.title}` === title)
  if (chapter) return () => { store.closeBattleStage(); void store.challengeChapter(chapter.id) }

  if (report.mode === 'SECT_TRIAL' && store.canPromoteSect && !store.sectPromotionBlockReason && !store.gaibangChoicePending) {
    return () => { store.closeBattleStage(); void store.challengeSectPromotion() }
  }
  if (report.mode === 'COOP_3P' && IS_MOCK_MODE) {
    return () => { store.closeBattleStage(); void store.startThreePlayerCoopRaid() }
  }
  if (title.startsWith('故人重逢 · ')) {
    const compName = title.slice('故人重逢 · '.length)
    const comp = Object.values(COMPANIONS).find((c) => c.name === compName)
    if (comp) return () => { store.closeBattleStage(); void store.reunionBattle(comp.id) }
  }
  return null
})

/** 打输了而背包里有更强的装备：一键换上再战 */
const strongerGear = computed(() => !won.value && !retreated.value && !store.isBattlePlaying && rematchAction.value ? store.strongerGear() : undefined)

function goArsenal() {
  store.closeBattleStage()
  store.selectTab('ARSENAL')
}

</script>

<template>
  <section class="panel battle-arena theme-midnight overflow-hidden">
    <div v-if="store.activeBattle" class="relative flex min-h-full flex-col justify-between">
      <SceneBackdrop :map-id="store.activeBattle.raidId === 'chongyang' ? COOP_RAIDS.chongyang.mapId : store.player.currentMapId"
        :shichen-idx="store.shichenIdx" battle />
      <div v-if="store.isBattlePlaying && store.slashBanner?.sanskrit" :key="store.slashBanner.key"
        class="sanskrit-flow pointer-events-none absolute inset-x-0 top-1/4 z-30 text-center text-3xl text-gold"
        aria-hidden="true">ॐ&#x3000;अ&#x3000;इ&#x3000;उ&#x3000;ऋ&#x3000;ऐ&#x3000;औ&#x3000;ॐ</div>

      <!-- 破屏书法招式横幅 -->
      <div
        v-if="store.slashBanner && store.isBattlePlaying"
        :key="store.slashBanner.key"
        class="pointer-events-none absolute left-1/2 top-[3.4rem] z-40 [animation:brushBanner_1s_cubic-bezier(0.16,1,0.3,1)_forwards] md:top-[3.8rem]"
      >
        <div
          class="min-w-[12rem] px-10 py-2 text-center shadow-2xl [clip-path:polygon(0_14%,2%_0,98%_10%,100%_46%,99%_100%,3%_90%)]"
          :class="store.slashBanner.isUlt ? 'bg-black/90' : 'bg-black/80'"
          :style="{ borderBlock: `1px solid ${store.slashBanner.isAlly ? 'var(--gold)' : 'var(--cinnabar)'}` }"
        >
          <div
            class="font-brush whitespace-nowrap leading-none"
            :class="[store.slashBanner.isAlly || store.slashBanner.sanskrit ? 'text-gold' : 'text-cinnabar', store.slashBanner.isUlt ? 'text-4xl' : 'text-3xl']"
          >
            「{{ store.slashBanner.text }}」
          </div>
          <div class="mt-1.5 whitespace-nowrap text-xs tracking-widest text-[#b9b2a4]">{{ store.slashBanner.sub }}</div>
        </div>
      </div>

      <!-- 战斗标题与控制 -->
      <div class="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--stage-border)] bg-black/30 px-3 py-2 backdrop-blur-[2px]">
        <div class="flex min-w-0 items-center gap-2.5">
          <span class="chip chip-gold shrink-0">{{ store.activeBattle.mode === 'COOP_3P' ? '三人合战' : '战斗' }}</span>
          <h3 class="font-brush truncate text-xl leading-none">{{ store.activeBattle.sceneTitle }}</h3>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-xs tabular-nums text-[var(--stage-muted)]">第 {{ Math.max(1, store.currentBattleEvent?.round ?? 1) }} / {{ totalRounds }} 回合</span>
          <div v-if="store.isBattlePlaying" class="inline-flex items-center gap-0.5" role="group" aria-label="回放倍速">
            <button
              v-for="speed in BATTLE_SPEEDS" :key="speed" type="button" class="btn btn-sm px-1.5 tabular-nums"
              :class="{ 'btn-gold': ui.battleSpeed === speed }" :aria-pressed="ui.battleSpeed === speed"
              @click="ui.setBattleSpeed(speed)"
            >{{ speed }}x</button>
          </div>
          <button
            v-if="store.isBattlePlaying" type="button" class="btn btn-sm"
            :class="{ 'btn-gold': ui.isBattlePaused }" :aria-pressed="ui.isBattlePaused"
            @click="ui.toggleBattlePause()"
          >{{ ui.isBattlePaused ? '继续' : '暂停' }}</button>
          <button class="btn btn-sm xl:hidden" @click="store.mobileDrawer = 'WORLD'">战报</button>
          <button v-if="store.isBattlePlaying" class="btn btn-sm btn-gold" @click="store.skipBattleToEnd()">跳过回放</button>
          <button v-else class="btn btn-sm btn-seal" @click="store.closeBattleStage()">
            返回 <kbd class="hidden font-sans text-[0.75rem] opacity-70 md:inline">Space</kbd>
          </button>
        </div>
      </div>

      <!-- 对峙 -->
      <div class="relative z-10 grid items-end gap-2 px-3 py-4 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:gap-3">
        <!-- 敌（手机端在上） -->
        <div class="order-1 md:order-3">
          <div class="mx-auto grid gap-1.5" :class="{
            'max-w-[18rem] grid-cols-2': enemyUnits.length === 4,
            'grid-cols-[1fr_1.2fr_1fr]': enemyUnits.length === 2 || enemyUnits.length === 3,
            'w-1/2 max-w-[11rem] grid-cols-1': enemyUnits.length === 1,
          }">
            <PortraitCard
              v-for="u in enemyUnits" :key="u.slot"
              :name="u.name" :subtitle="enemyPerspective && u.id === store.player.id ? `你 · ${u.title}` : u.title" :style-type="u.portraitStyle" :avatar-id="u.avatarId"
              :hp="store.liveUnitStates[u.slot]?.hp ?? u.hp" :max-hp="u.maxHp"
              :rage="store.liveUnitStates[u.slot]?.rage ?? u.rage"
              :anim="store.liveUnitStates[u.slot]?.anim ?? 'NONE'" :anim-key="store.battleEventCursor"
              :popup="store.floatingPopups[u.slot] ?? null"
              :is-main="u.slot === 'ENEMY_MAIN'" size="md" :is-enemy="!enemyPerspective"
              :class="u.slot === 'ENEMY_MAIN' ? '' : 'scale-[0.92] origin-bottom'"
            />
          </div>
        </div>

        <!-- 中：对决印 -->
        <div class="order-2 flex items-center justify-center gap-2 md:flex-col">
          <span class="h-px w-10 bg-line md:hidden" />
          <div class="seal-gold seal flex h-11 w-11 items-center justify-center rounded-full text-lg md:h-12 md:w-12">斗</div>
          <span class="h-px w-10 bg-line md:hidden" />
        </div>

        <!-- 我 -->
        <div class="order-3 md:order-1">
          <div class="mx-auto grid grid-cols-[1fr_1.2fr_1fr] gap-1.5">
            <PortraitCard
              v-for="u in allyUnits" :key="u.slot"
              :name="u.name" :subtitle="store.activeBattle.mode === 'COOP_3P' && u.id === store.player.id ? `你 · ${u.title}` : u.title" :style-type="u.portraitStyle"
              :avatar-id="DEMO_MIRRORS.has(u.id) ? undefined : u.avatarId"
              :hp="store.liveUnitStates[u.slot]?.hp ?? u.hp" :max-hp="u.maxHp"
              :rage="store.liveUnitStates[u.slot]?.rage ?? u.rage"
              :anim="store.liveUnitStates[u.slot]?.anim ?? 'NONE'" :anim-key="store.battleEventCursor"
              :popup="store.floatingPopups[u.slot] ?? null"
              :is-main="u.slot === 'ALLY_MAIN'" size="md" :is-enemy="enemyPerspective"
              :class="u.slot === 'ALLY_MAIN' ? '' : 'scale-[0.92] origin-bottom'"
            />
          </div>
          <div v-if="escortUnits.length" class="mx-auto mt-2 grid max-w-[17rem] grid-cols-2 gap-1.5">
            <PortraitCard
              v-for="u in escortUnits" :key="u.slot"
              :name="u.name" :subtitle="u.title" :style-type="u.portraitStyle"
              :hp="store.liveUnitStates[u.slot]?.hp ?? u.hp" :max-hp="u.maxHp"
              :anim="store.liveUnitStates[u.slot]?.anim ?? 'NONE'" :anim-key="store.battleEventCursor" :popup="store.floatingPopups[u.slot] ?? null"
              size="sm"
            />
          </div>
        </div>
      </div>

      <p v-if="store.currentBattleEvent" class="battle-summary relative z-10 border-t border-[var(--stage-border)] bg-[var(--stage-panel)] px-3 py-2 text-sm" aria-label="本回合战报">
        <span v-if="store.isBattlePlaying && stageLine" class="block text-gold"><RichLogSegments :segments="stageLine.segments" /></span>
        <RichLogSegments :segments="store.currentBattleEvent.segments" @inspect="store.inspectById" />
      </p>

      <details v-if="recentBattleEvents.length" class="battle-recent-log relative z-10 border-t border-[var(--stage-border)] bg-[var(--stage-panel)] px-3 py-1.5 text-xs xl:hidden">
        <summary class="cursor-pointer select-none text-[var(--stage-muted)]">近 5 回合战报（{{ recentRoundCount }} 回合 · {{ recentBattleEvents.length }} 条）</summary>
        <ol class="mt-1.5 max-h-36 space-y-1 overflow-y-auto pr-1" aria-label="近五回合战报列表">
          <li v-for="(ev, idx) in recentBattleEvents" :key="`${ev.round}-${idx}`" class="flex gap-2 border-b border-[var(--stage-border)]/40 pb-1 last:border-b-0">
            <span class="shrink-0 tabular-nums text-gold">{{ ev.round }}回</span>
            <span class="min-w-0 flex-1"><RichLogSegments :segments="ev.segments" @inspect="store.inspectById" /></span>
          </li>
        </ol>
      </details>

      <!-- 架势态势 / 战果 -->
      <div class="relative z-10 border-t border-line bg-black/35 px-3 py-2 backdrop-blur-[2px]">
        <p
          class="text-center text-sm leading-relaxed"
          :class="
            stanceBanner?.advantage === 'ALLY'
              ? 'text-gold'
              : stanceBanner?.advantage === 'ENEMY'
                ? 'text-cinnabar'
                : 'text-[var(--stage-muted)]'
          "
        >
          {{ stanceBanner?.description }}
        </p>

        <details v-if="raidLog.length" class="mt-2 text-sm text-jade">
          <summary class="cursor-pointer text-center">{{ raidLog.at(-1)?.title }}</summary>
          <ol class="mx-auto mt-1 max-h-32 w-fit space-y-1 overflow-y-auto px-2">
            <li v-for="(entry, index) in raidLog" :key="index">
              第 {{ entry.round }} 回合 · {{ entry.title }}
              <p v-for="(detail, detailIndex) in entry.details" :key="detailIndex" class="pl-2 text-ink2">{{ detail }}</p>
            </li>
          </ol>
        </details>

        <div v-if="!store.isBattlePlaying" class="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-line pt-2">
          <span
            class="anim-stamp seal h-11 w-14 text-2xl"
            :class="won ? '' : 'bg-transparent text-ink3 shadow-none outline-ink3'"
          >{{ won ? '告捷' : retreated ? '脱身' : '惜败' }}</span>
          <template v-if="won && rewards">
            <span class="chip chip-jade tabular-nums">真气 +{{ rewards.qiExp.toLocaleString() }}</span>
            <span class="chip chip-gold tabular-nums">纹银 +{{ rewards.silver.toLocaleString() }}</span>
            <span v-if="rewards.sectContrib" class="chip tabular-nums">门派贡献 +{{ rewards.sectContrib }}</span>
            <span v-if="rewards.karma" class="chip tabular-nums">侠义 +{{ rewards.karma }}</span>
            <span v-if="rewards.ingot" class="chip chip-gold tabular-nums">元宝 +{{ rewards.ingot }}</span>
            <button
              v-for="it in rewards.items ?? []" :key="it.id"
              class="chip tier-chip inline-flex items-center gap-1" :class="TIER_META[it.tier].cls" @click="inspectReward(it.id)"
            >
              <ItemIcon v-if="!SKILLS[it.id]" :item-id="it.id" class="[--item-icon-size:1.3rem]" />
              {{ TIER_META[it.tier].label }} · {{ it.name }}
            </button>
            <span v-for="id in rewards.companions ?? []" :key="id" class="chip chip-jade">{{ COMPANIONS[id]?.name }}入队</span>
          </template>
          <template v-else-if="retreated">
            <span class="text-sm text-ink3">已退出本场战斗。可重新挑战。</span>
            <button v-if="rematchAction" type="button" class="btn btn-sm btn-gold" :disabled="store.onlineActionBusy" @click="rematchAction()">再战一次</button>
            <button type="button" class="btn btn-sm" @click="goArsenal">前往武库</button>
          </template>
          <template v-else-if="!won">
            <span class="text-sm text-ink3">{{ strongerGear ? `背包里有 ${strongerGear.count} 件更强的装备，换上再来一战。` : '可以先去武库换打法、挑件装备，再来一战。' }}</span>
            <div class="flex flex-wrap items-center gap-2">
              <button
                v-if="strongerGear" type="button" class="btn btn-sm btn-gold" :disabled="store.onlineActionBusy"
                @click="store.equipStrongest()"
              >换上更强装备（战力 +{{ strongerGear.gain.toLocaleString() }}）</button>
              <button v-if="rematchAction" type="button" class="btn btn-sm btn-seal" :disabled="store.onlineActionBusy" @click="rematchAction()">再战一次</button>
              <button type="button" class="btn btn-sm btn-gold" @click="goArsenal">前往武库</button>
            </div>
            <div v-if="damageSummary" class="w-full space-y-1.5 border-t border-line pt-2 text-xs" aria-label="回合伤害汇总">
              <div class="flex flex-wrap items-center justify-center gap-2 tabular-nums">
                <span class="chip chip-gold">我方总伤害 {{ damageSummary.myTotal.toLocaleString() }}</span>
                <span class="chip chip-red">敌方总伤害 {{ damageSummary.foeTotal.toLocaleString() }}</span>
                <span v-for="unit in damageSummary.units" :key="unit.slot" class="chip">{{ unit.name }} {{ unit.damage.toLocaleString() }}</span>
              </div>
              <details v-if="damageSummary.rounds.length" class="mx-auto max-w-md text-center">
                <summary class="cursor-pointer select-none text-ink2">展开各回合伤害明细（共 {{ damageSummary.rounds.length }} 回合）</summary>
                <ol class="mt-1 max-h-28 space-y-0.5 overflow-y-auto text-left tabular-nums">
                  <li v-for="row in damageSummary.rounds" :key="row.round" class="flex justify-between gap-3 px-2">
                    <span class="text-ink3">第 {{ row.round }} 回合</span>
                    <span>我方 <b class="text-gold">{{ row.myDamage.toLocaleString() }}</b> · 敌方 <b class="text-cinnabar">{{ row.foeDamage.toLocaleString() }}</b></span>
                  </li>
                </ol>
              </details>
            </div>
          </template>
        </div>
      </div>
    </div>

  </section>
</template>

<style scoped>
.sanskrit-flow {
  animation: sanskrit-flow 700ms ease-out forwards;
  text-shadow: 0 0 12px currentColor;
}

.battle-arena:has(.sanskrit-flow) {
  animation: sanskrit-impact 200ms ease-out;
}

@keyframes sanskrit-flow {
  from { opacity: 0.9; transform: translateY(0.6rem); }
  to { opacity: 0; transform: translateY(-0.9rem); }
}

@keyframes sanskrit-impact {
  25% { transform: translateX(-3px); }
  50% { transform: translateX(3px); }
  75% { transform: translateX(-1px); }
}

@media (prefers-reduced-motion: reduce) {
  .sanskrit-flow, .battle-arena:has(.sanskrit-flow) { animation: none; }
}
</style>
