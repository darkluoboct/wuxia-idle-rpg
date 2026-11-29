import { expect, test } from '@playwright/test'

const onlineBuild = process.env.WUXIA_E2E_ONLINE_BUILD === '1'
const guestUrl = (mode: string) => `${onlineBuild ? '/guest/' : '/'}?mode=${mode}`

test('手机竖屏下伙伴、经脉冲穴、任务志纵向堆叠无横向溢出，跨图箭头需预览确认', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(guestUrl('demo'))

  // 1) 底部导航自适应列数且不超出视口宽度
  const mobileNav = page.locator('.wuxia-mobile-nav')
  await expect(mobileNav).toBeVisible()
  const navStyle = await mobileNav.evaluate((el) => ({
    autoFlow: getComputedStyle(el).gridAutoFlow,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }))
  expect(navStyle.autoFlow).toContain('column')
  expect(navStyle.scrollWidth).toBeLessThanOrEqual(navStyle.clientWidth + 1)

  // 2) 地图名左右箭头先预览、确认后才跨图
  const scenicBanner = page.locator('.scenic-banner')
  const beforeBanner = await scenicBanner.textContent()
  await page.getByRole('button', { name: '下一张地图', exact: true }).click()
  const preview = page.getByRole('status', { name: '跨图预览' })
  await expect(preview).toBeVisible()
  expect(await scenicBanner.textContent()).toBe(beforeBanner)
  await preview.getByRole('button', { name: '取消', exact: true }).click()
  await expect(preview).toHaveCount(0)

  await page.getByRole('button', { name: '下一张地图', exact: true }).click()
  await expect(preview).toBeVisible()
  await preview.getByRole('button', { name: '确认前往', exact: true }).click()
  await expect(preview).toHaveCount(0)

  // 3) 武库 -> 伙伴（ArsenalCompanions）：<768px 纵向堆叠、无横向溢出
  await mobileNav.getByRole('tab', { name: '武库' }).click()
  const stage = page.getByRole('region', { name: '江湖舞台' })
  await stage.getByRole('tab', { name: '伙伴', exact: true }).click()
  const roster = stage.getByRole('list', { name: '伙伴列表' })
  const companionDetail = stage.getByRole('article', { name: '伙伴详情' })
  await expect(roster).toBeVisible()
  await expect(companionDetail.getByRole('heading', { name: '郭靖', exact: true })).toBeVisible()
  const [rosterBox, compDetailBox] = await Promise.all([roster.boundingBox(), companionDetail.boundingBox()])
  expect(rosterBox).not.toBeNull()
  expect(compDetailBox).not.toBeNull()
  expect(compDetailBox!.y).toBeGreaterThanOrEqual(rosterBox!.y + rosterBox!.height - 4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  // 4) 武库 -> 经脉冲穴（ArsenalMeridians）：<768px 纵向堆叠、无横向溢出
  await stage.getByRole('tab', { name: '经脉冲穴', exact: true }).click()
  const meridianMap = stage.getByRole('group', { name: '人体穴位图', exact: true })
  const pointDetail = stage.getByRole('complementary', { name: '穴位说明', exact: true })
  await expect(meridianMap).toBeVisible()
  await expect(pointDetail).toBeVisible()
  const [mapBox, pointBox] = await Promise.all([meridianMap.boundingBox(), pointDetail.boundingBox()])
  expect(mapBox).not.toBeNull()
  expect(pointBox).not.toBeNull()
  expect(pointBox!.y).toBeGreaterThanOrEqual(mapBox!.y + mapBox!.height - 4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  // 5) 任务与玩法（TaskJournal）：<768px 纵向堆叠、正文与操作可见且无横向溢出
  await page.getByRole('button', { name: '任务与玩法', exact: true }).click()
  const journal = page.getByRole('dialog', { name: '任务与玩法', exact: true })
  await expect(journal).toBeVisible()
  const journalList = journal.locator('.journal-list')
  const journalSheet = journal.locator('.journal-sheet')
  await expect(journalList).toBeVisible()
  await expect(journalSheet).toBeVisible()
  const [listBox, sheetBox, dialogBox] = await Promise.all([
    journalList.boundingBox(),
    journalSheet.boundingBox(),
    journal.boundingBox(),
  ])
  expect(listBox).not.toBeNull()
  expect(sheetBox).not.toBeNull()
  expect(dialogBox).not.toBeNull()
  expect(sheetBox!.y).toBeGreaterThanOrEqual(listBox!.y + listBox!.height - 4)
  expect(dialogBox!.width).toBeLessThanOrEqual(390)
  await expect(journalSheet.getByRole('button', { name: '前往历练' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
