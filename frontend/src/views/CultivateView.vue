<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, MapPin } from 'lucide-vue-next'
import { MAPS, ONLINE_MAPS } from '@/config/gameData'
import { MAP_MOOD_LABEL } from '@/config/uiMeta'
import { useGameStore } from '@/stores/gameStore'
import { apiClient, IS_MOCK_MODE } from '@/network/apiClient'
import type { ChapterOneStatueDTO } from '@/network/protocol'
import { CHAPTER_ONE_STATUE_MAP, CHAPTER_ONE_TITLE } from '../../../shared/trialStages.ts'
import SceneBackdrop from '@/components/SceneBackdrop.vue'
import StageHeaderArena from '@/components/StageHeaderArena.vue'
import CultivateConsole from '@/components/CultivateConsole.vue'
import PatrolSkirmish from '@/components/PatrolSkirmish.vue'
import PortraitCard from '@/components/PortraitCard.vue'

const store = useGameStore()
const maps = computed(() => (IS_MOCK_MODE ? MAPS : ONLINE_MAPS).filter(store.canTravelTo))
const atStatue = computed(() => store.currentMap.id === CHAPTER_ONE_STATUE_MAP && !store.activeBattle)
const statue = shallowRef<Pick<ChapterOneStatueDTO, 'nickname' | 'avatarId'> | null>()
const statueError = shallowRef(false)
watch([() => atStatue.value && store.activeTab === 'CULTIVATE', () => store.player.chapterOneChampion], async ([visible], _old, onCleanup) => {
  if (!visible) return
  statueError.value = false
  if (IS_MOCK_MODE) {
    statue.value = store.player.chapterOneChampion ? store.player : null
    return
  }
  statue.value = undefined
  let current = true
  onCleanup(() => { current = false })
  try {
    const result = await apiClient.request<{ statue: ChapterOneStatueDTO | null }>('GET', '/trial/champion')
    if (current) statue.value = result.statue
  } catch {
    if (current) statueError.value = true
  }
}, { immediate: true })

const signs: Record<string, string> = {
  jiaxing_suburb: '嘉兴南湖', zhongnan_forest: '终南后山', damo_caravan: '大漠商道', heizhao_swamp: '湘西黑沼',
}

const previewMapId = ref<string | null>(null)
const previewMap = computed(() => previewMapId.value ? maps.value.find((m) => m.id === previewMapId.value) ?? null : null)
const hasCoCultivation = computed(() => IS_MOCK_MODE ? !!store.player.coCultivatePartner : !!store.activeCoCultivation)
const previewSeconds = computed(() => previewMap.value ? store.mapTravelTime(previewMap.value.id) : 0)

watch([() => store.currentMap.id, () => store.journeyMap?.id, () => store.mapPickerOpen], () => {
  previewMapId.value = null
})

function stepMap(direction: number) {
  if (!maps.value.length) return
  const baseId = previewMapId.value ?? store.currentMap.id
  const current = Math.max(0, maps.value.findIndex((map) => map.id === baseId))
  const next = maps.value[(current + direction + maps.value.length) % maps.value.length]
  previewMapId.value = next.id === store.currentMap.id ? null : next.id
}

function confirmPreviewTravel() {
  const target = previewMap.value
  if (!target) return
  previewMapId.value = null
  void store.travelTo(target.id)
}

function cancelPreviewTravel() {
  previewMapId.value = null
}
</script>

<template>
  <StageHeaderArena v-if="store.activeBattle" />

  <div v-else class="scenic-stage">
    <SceneBackdrop :map-id="store.currentMap.id" :shichen-idx="store.shichenIdx" priority />
    <div class="scenic-shade" aria-hidden="true" />

    <div class="map-heading">
      <div class="map-picker">
        <button aria-label="上一张地图" :disabled="store.onlineActionBusy || !!store.journeyMap || maps.length <= 1" @click="stepMap(-1)"><ChevronLeft /></button>
        <div class="map-plaque" :title="(previewMap ?? store.currentMap).ambientDesc">
          <button
            class="font-brush" aria-label="选择地图" aria-haspopup="dialog" :disabled="store.onlineActionBusy || !!store.journeyMap"
            @click="store.mapPickerOpen = true"
          >{{ (previewMap ?? store.currentMap).name.replace(/（.*?）/, '') }}</button>
          <ChevronDown aria-hidden="true" />
        </div>
        <button aria-label="下一张地图" :disabled="store.onlineActionBusy || !!store.journeyMap || maps.length <= 1" @click="stepMap(1)"><ChevronRight /></button>
      </div>
      <div v-if="previewMap" class="theme-midnight mt-1.5 flex flex-wrap items-center justify-center gap-2 rounded border border-[var(--stage-border)] bg-[var(--stage-panel)] px-2.5 py-1 text-xs" role="status" aria-label="跨图预览">
        <span>预览前往 <b class="text-gold">{{ previewMap.name.replace(/（.*?）/, '') }}</b></span>
        <span :class="previewMap.safety === 'PEACE' ? 'text-jade' : 'text-cinnabar'">{{ previewMap.safety === 'PEACE' ? '和平区' : IS_MOCK_MODE ? '可劫镖' : '纷争区' }}</span>
        <span class="text-[var(--stage-muted)]">{{ previewSeconds ? `约 ${previewSeconds} 秒` : '即刻抵达' }}</span>
        <span v-if="hasCoCultivation" class="text-cinnabar">将中断当前共修</span>
        <button type="button" class="btn btn-sm btn-gold" :disabled="store.onlineActionBusy || !!store.journeyMap" @click="confirmPreviewTravel">确认前往</button>
        <button type="button" class="btn btn-sm" @click="cancelPreviewTravel">取消</button>
      </div>
      <div class="map-weather" :title="MAP_MOOD_LABEL[(previewMap ?? store.currentMap).id]">
        <MapPin :size="13" aria-hidden="true" />
        <span>{{ (previewMap ?? store.currentMap).volumeLabel }}</span>
        <span>· {{ store.shichenLabel.split('·')[0] }}</span>
        <span :class="(previewMap ?? store.currentMap).safety === 'PEACE' ? 'is-peace' : 'is-contested'">
          {{ (previewMap ?? store.currentMap).safety === 'PEACE' ? '和平区' : IS_MOCK_MODE ? '可劫镖' : '纷争区' }}
        </span>
      </div>
    </div>

    <div class="scenic-banner font-brush" aria-hidden="true">{{ signs[store.currentMap.id] ?? store.currentMap.name }}<i>江湖</i></div>

    <section v-if="atStatue" class="well relative mx-auto max-w-sm p-3" aria-label="襄阳天下第一雕像">
      <PortraitCard v-if="statue" bare :name="statue.nickname" :subtitle="CHAPTER_ONE_TITLE" style-type="hero_sword" :avatar-id="statue.avatarId" />
      <p v-else class="hint">{{ statueError ? '暂时无法读取立像记录。' : statue === null ? '石台空着，等待首位战胜华山之巅的侠客。' : '正在查看立像记录。' }}</p>
    </section>
    <PatrolSkirmish v-else />
    <CultivateConsole />
  </div>
</template>
