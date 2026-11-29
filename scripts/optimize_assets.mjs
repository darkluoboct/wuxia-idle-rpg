import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(new URL('../frontend/package.json', import.meta.url))
const sharp = require('sharp')

const DEFAULT_ASSETS_DIR = fileURLToPath(new URL('../frontend/src/assets/', import.meta.url))
const MANIFEST_NAME = '.manifest.json'
const PAPER_NOISE_NAME = 'paper-noise.webp'
const PAPER_NOISE_CONFIG = 'paper-noise:180x180:seed1701:q45:aq20:e6'

const SCENES = ['login-jiaxing', 'selection-scene', 'jiaxing-spring', 'jiaxing-dusk', 'zhongnan', 'damo', 'heizhao']
const AVATARS = ['selection-hero', 'selection-heroine']

async function listWebp(dir) {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith('.webp')).sort()
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
}

async function fileExists(targetPath) {
  try {
    await stat(targetPath)
    return true
  } catch (error) {
    if (error && error.code === 'ENOENT') return false
    throw error
  }
}

async function readManifest(manifestPath) {
  try {
    const raw = await readFile(manifestPath, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object') {
      return parsed.entries
    }
  } catch (error) {
    if (!error || (error.code !== 'ENOENT' && !(error instanceof SyntaxError))) throw error
  }
  return {}
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

async function pruneDirectory(dirPath, keepNames) {
  let removed = 0
  let entries
  try {
    entries = await readdir(dirPath)
  } catch (error) {
    if (error && error.code === 'ENOENT') return 0
    throw error
  }
  for (const name of entries) {
    if (keepNames.has(name)) continue
    await rm(join(dirPath, name), { recursive: true, force: true })
    removed++
  }
  return removed
}

export async function optimizeAssets(options = {}) {
  const assets = resolve(options.assetsDir ?? process.env.WUXIA_ASSETS_DIR ?? DEFAULT_ASSETS_DIR)
  const output = resolve(options.outputDir ?? process.env.WUXIA_OUTPUT_DIR ?? join(assets, '_optimized'))
  await mkdir(output, { recursive: true })

  const manifestPath = join(output, MANIFEST_NAME)
  const prevEntries = await readManifest(manifestPath)
  const nextEntries = {}
  const stats = { encoded: 0, skipped: 0, pruned: 0 }

  const [portraits, items, itemIcons] = await Promise.all([
    listWebp(join(assets, 'portraits')),
    listWebp(join(assets, 'item-illustrations')),
    listWebp(join(assets, 'item-icons')),
  ])

  const existingScenes = []
  for (const name of SCENES) {
    if (await fileExists(join(assets, `${name}.webp`))) existingScenes.push(`${name}.webp`)
  }
  const existingAvatars = []
  for (const name of AVATARS) {
    if (await fileExists(join(assets, `${name}.webp`))) existingAvatars.push(`${name}.webp`)
  }

  const groups = [
    ['scenes', existingScenes, 1600, 900],
    ['avatars-full', existingAvatars, 800],
    ['avatars', existingAvatars, 256],
    ['portraits', portraits.map((name) => `portraits/${name}`), 800],
    ['portraits-thumb', portraits.map((name) => `portraits/${name}`), 256],
    ['item-illustrations', items.map((name) => `item-illustrations/${name}`), 512],
    ['item-thumbs', items.map((name) => `item-illustrations/${name}`), 128],
    ['item-icons', itemIcons.map((name) => `item-icons/${name}`), 512],
  ]

  async function encode(source, folder, width, height) {
    const input = join(assets, source)
    const fileName = basename(source)
    const target = join(output, folder, fileName)
    const key = `${folder}/${fileName}`
    const configKey = `resize:${width}x${height ?? 0}:webp:q80:e6`
    const original = await stat(input)
    const cached = prevEntries[key]
    const targetReady = await fileExists(target)

    if (
      targetReady &&
      cached &&
      cached.configKey === configKey &&
      cached.sourceMtimeMs === original.mtimeMs &&
      cached.sourceSize === original.size
    ) {
      nextEntries[key] = cached
      stats.skipped++
      return
    }

    const sourceBytes = await readFile(input)
    const sourceHash = sha256(sourceBytes)

    if (
      targetReady &&
      cached &&
      cached.configKey === configKey &&
      cached.sourceHash === sourceHash
    ) {
      nextEntries[key] = {
        configKey,
        sourceMtimeMs: original.mtimeMs,
        sourceSize: original.size,
        sourceHash,
      }
      stats.skipped++
      return
    }

    const image = sharp(sourceBytes)
    const dimensions = await image.metadata()
    const encoded = await image
      .resize({ width, height, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80, effort: 6 })
      .toBuffer()
    const pending = `${target}.${process.pid}.tmp`
    if (dimensions.width <= width && (!height || dimensions.height <= height) && encoded.length >= original.size) {
      await copyFile(input, pending)
    } else {
      await writeFile(pending, encoded)
    }
    await rename(pending, target)
    nextEntries[key] = {
      configKey,
      sourceMtimeMs: original.mtimeMs,
      sourceSize: original.size,
      sourceHash,
    }
    stats.encoded++
  }

  for (const [folder, files, width, height] of groups) {
    const folderPath = join(output, folder)
    await mkdir(folderPath, { recursive: true })
    for (let start = 0; start < files.length; start += 6) {
      await Promise.all(files.slice(start, start + 6).map((file) => encode(file, folder, width, height)))
    }
    const keepNames = new Set(files.map((file) => basename(file)))
    stats.pruned += await pruneDirectory(folderPath, keepNames)
  }

  const noise = join(output, PAPER_NOISE_NAME)
  const noiseCached = prevEntries[PAPER_NOISE_NAME]
  if ((await fileExists(noise)) && noiseCached && noiseCached.configKey === PAPER_NOISE_CONFIG) {
    nextEntries[PAPER_NOISE_NAME] = noiseCached
    stats.skipped++
  } else {
    const width = 180
    const height = 180
    const pixels = Buffer.alloc(width * height * 4)
    let seed = 1701
    for (let offset = 0; offset < pixels.length; offset += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      pixels[offset] = 112
      pixels[offset + 1] = 99
      pixels[offset + 2] = 77
      pixels[offset + 3] = (seed >>> 24) & 0x3f
    }
    const texture = await sharp(pixels, { raw: { width, height, channels: 4 } })
      .webp({ quality: 45, alphaQuality: 20, effort: 6 })
      .toBuffer()
    const pending = `${noise}.${process.pid}.tmp`
    await writeFile(pending, texture)
    await rename(pending, noise)
    nextEntries[PAPER_NOISE_NAME] = { configKey: PAPER_NOISE_CONFIG }
    stats.encoded++
  }

  const expectedRoot = new Set([...groups.map(([folder]) => folder), PAPER_NOISE_NAME, MANIFEST_NAME])
  stats.pruned += await pruneDirectory(output, expectedRoot)

  const manifestTmp = `${manifestPath}.${process.pid}.tmp`
  await writeFile(manifestTmp, JSON.stringify({ version: 1, entries: nextEntries }, null, 2))
  await rename(manifestTmp, manifestPath)
  return stats
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stats = await optimizeAssets()
  if (process.env.WUXIA_OPT_STATS === '1') console.log(JSON.stringify(stats))
}
