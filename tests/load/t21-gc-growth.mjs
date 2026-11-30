// T-21: Scripted long-session Yjs GC comparison (gc: true vs gc: false)
// Uses made-up edits only (no real code). Run with:
//   node --expose-gc t21-gc-growth.mjs --out sample-results/t21-gc-growth.json
import * as Y from 'yjs'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const MODULES = 5
const LENGTHS = [500, 2000, 5000, 10000]
const SYNC_TRIALS = 5

function parseOut(argv) {
  const idx = argv.indexOf('--out')
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null
}

function forceGc() {
  if (typeof global.gc === 'function') global.gc()
}

function heapMb() {
  return Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2))
}

function runSession(gcEnabled, totalCycles) {
  forceGc()
  const baseHeap = heapMb()
  const docs = Array.from({ length: MODULES }, () => new Y.Doc({ gc: gcEnabled }))
  const texts = docs.map((d) => d.getText('monaco'))

  // Seed each of the 5 modules with ~200 lines of made-up placeholder text (~1000 lines total)
  const seedChunk = Array.from({ length: 200 }, (_, i) => `line_${i}_placeholder_text_0123456789\n`).join('')
  for (const t of texts) t.insert(0, seedChunk)

  // Scripted typing, deletions, and pastes (keeps visible text near ~200 lines while accumulating history)
  for (let step = 0; step < totalCycles; step++) {
    const t = texts[step % MODULES]
    const pos = t.length > 40 ? (step * 17) % (t.length - 30) : 0
    if (step % 3 === 0) {
      t.insert(pos, `edit_${step}_abc `)
    } else if (step % 3 === 1 && t.length > 50) {
      t.delete(pos, 12)
    } else {
      t.insert(pos, 'paste_block_xyz_123\n')
      if (t.length > 7000) t.delete(0, 20)
    }
  }

  forceGc()
  const afterHeap = heapMb()

  const updates = docs.map((d) => Y.encodeStateAsUpdate(d))
  const stateBytes = updates.reduce((sum, u) => sum + u.byteLength, 0)
  const visibleText = texts.map((t) => t.toString()).join('')
  const visibleBytes = Buffer.byteLength(visibleText, 'utf8')

  // Measure new-client full-state sync time across all 5 modules
  const syncTimes = []
  for (let trial = 0; trial < SYNC_TRIALS; trial++) {
    const freshDocs = Array.from({ length: MODULES }, () => new Y.Doc({ gc: gcEnabled }))
    const t0 = performance.now()
    for (let i = 0; i < MODULES; i++) {
      Y.applyUpdate(freshDocs[i], updates[i])
    }
    syncTimes.push(performance.now() - t0)
    for (const d of freshDocs) d.destroy()
  }
  syncTimes.sort((a, b) => a - b)
  const medianSyncMs = Number(syncTimes[Math.floor(syncTimes.length / 2)].toFixed(3))

  for (const d of docs) d.destroy()

  return {
    gc: gcEnabled,
    cycles_total: totalCycles,
    cycles_per_module: totalCycles / MODULES,
    modules: MODULES,
    visible_chars: visibleText.length,
    visible_bytes: visibleBytes,
    state_update_bytes: stateBytes,
    state_per_module_bytes: Math.round(stateBytes / MODULES),
    state_to_visible_ratio: Number((stateBytes / Math.max(visibleBytes, 1)).toFixed(2)),
    new_client_sync_median_ms: medianSyncMs,
    heap_used_mb: afterHeap,
    heap_delta_mb: Number((afterHeap - baseHeap).toFixed(2)),
  }
}

const results = []
for (const len of LENGTHS) {
  results.push(runSession(true, len))
  results.push(runSession(false, len))
}

const report = {
  task: 'T-21',
  date: new Date().toISOString(),
  machine: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    cpu: os.cpus()[0]?.model ?? 'unknown',
    ram_gb: Number((os.totalmem() / (1024 * 1024 * 1024)).toFixed(1)),
    expose_gc: typeof global.gc === 'function',
  },
  results,
}

const outPath = parseOut(process.argv)
if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n')
  console.log(`Wrote ${outPath}`)
} else {
  console.log(JSON.stringify(report, null, 2))
}