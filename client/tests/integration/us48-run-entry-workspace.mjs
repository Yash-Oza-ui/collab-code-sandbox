// Integration test for US-48 / Issue #212: Run a selection of modules or the whole workspace (FR25.3).
//
// Drives sync-service (and execution-service when US48_CHECK_RUN=1) over real HTTP + WebSocket:
//   1. No entry file set -> 422 NO_ENTRY_FILE.
//   2. Host sets main.py as entry file.
//   3. Never-saved module in selection -> 422 MODULE_NOT_SAVED naming the module.
//   4. Unknown module_id in selection -> 404 MODULE_NOT_FOUND.
//   5. Selected module_ids returns entry + selected only (excludes unselected extra.py).
//   6. "module_ids": "all" returns entry + all approved modules.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'

const syncApi = process.env.SYNC_SERVICE_URL || 'http://localhost:8081'
const execApi = process.env.EXECUTION_API_URL || null
const checkRun = process.env.US48_CHECK_RUN === '1' && Boolean(execApi)
const wsBase = syncApi.replace(/^http/, 'ws')
const internalToken = process.env.INTERNAL_API_TOKEN || 'test-only-integration-token-fixture'
const TIMEOUT = 10000

async function http(baseUrl, method, path, { headers = {}, body } = {}) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const raw = await res.text()
  let json = null
  try {
    json = raw ? JSON.parse(raw) : null
  } catch {
    json = null
  }
  return { status: res.status, body: json, raw }
}

function open(url, label) {
  const socket = new WebSocket(url)
  const state = { socket, texts: [], closeCode: null }
  socket.on('message', (data, isBinary) => {
    if (isBinary) return
    try {
      state.texts.push(JSON.parse(data.toString()))
    } catch {
      /* ignore non-JSON */
    }
  })
  socket.on('close', (code) => {
    state.closeCode = code
  })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`connect timeout: ${label}`)), TIMEOUT)
    socket.once('open', () => {
      clearTimeout(timer)
      resolve(state)
    })
    socket.once('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
  })
}

async function waitFor(predicate, description) {
  const start = Date.now()
  while (Date.now() - start < TIMEOUT) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`timed out waiting for: ${description}`)
}

async function main() {
  console.log(`[US-48] Sync-service: ${syncApi}`)

  // 1. Create Open mode room (Python)
  const createRoomRes = await http(syncApi, 'POST', '/v1/rooms', {
    body: { mode: 'open', language: 'python' },
  })
  assert.equal(createRoomRes.status, 201, `Failed to create room: ${createRoomRes.raw}`)
  const roomId = createRoomRes.body.room_id
  const ownerToken = createRoomRes.body.owner_token

  const hostSession = randomUUID()
  const hostCtrl = await open(`${wsBase}/ws/rooms/${roomId}?session_id=${hostSession}`, 'hostCtrl')
  hostCtrl.socket.send(JSON.stringify({ type: 'join', display_name: 'Host Alice', owner_token: ownerToken }))
  await waitFor(() => hostCtrl.texts.some((m) => m.type === 'joined'), 'host joined')

  // 2. Create modules: main.py, helper.py, extra.py
  const mainRes = await http(syncApi, 'POST', `/v1/rooms/${roomId}/modules`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: { name: 'main.py' },
  })
  assert.equal(mainRes.status, 201)
  const mainId = mainRes.body.module_id

  const helperRes = await http(syncApi, 'POST', `/v1/rooms/${roomId}/modules`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: { name: 'helper.py' },
  })
  assert.equal(helperRes.status, 201)
  const helperId = helperRes.body.module_id

  const extraRes = await http(syncApi, 'POST', `/v1/rooms/${roomId}/modules`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: { name: 'extra.py' },
  })
  assert.equal(extraRes.status, 201)
  const extraId = extraRes.body.module_id

  // 3. No entry file set -> 422 NO_ENTRY_FILE
  const noEntrySnap = await http(syncApi, 'POST', `/internal/rooms/${roomId}/snapshot`, {
    headers: { 'X-Internal-Token': internalToken },
    body: { source: { kind: 'saved', target: 'entry', module_ids: 'all' } },
  })
  assert.equal(noEntrySnap.status, 422)
  assert.equal(noEntrySnap.body.error.code, 'NO_ENTRY_FILE')

  // 4. Designate main.py as entry file and save main.py & helper.py (leave extra.py unsaved)
  const setEntryRes = await http(syncApi, 'PATCH', `/v1/rooms/${roomId}/modules/${mainId}`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: { is_entry: true },
  })
  assert.equal(setEntryRes.status, 200)

  const saveMain = await http(syncApi, 'POST', `/v1/rooms/${roomId}/modules/${mainId}/save`, {
    headers: { 'X-Session-Id': hostSession },
    body: { text: 'from helper import add\nprint(add(2, 3))\n' },
  })
  assert.equal(saveMain.status, 200)

  const saveHelper = await http(syncApi, 'POST', `/v1/rooms/${roomId}/modules/${helperId}/save`, {
    headers: { 'X-Session-Id': hostSession },
    body: { text: 'def add(a, b):\n    return a + b\n' },
  })
  assert.equal(saveHelper.status, 200)

  // 5. Never-saved module in selection -> 422 MODULE_NOT_SAVED naming extra.py
  const unsavedSnap = await http(syncApi, 'POST', `/internal/rooms/${roomId}/snapshot`, {
    headers: { 'X-Internal-Token': internalToken },
    body: { source: { kind: 'saved', target: 'entry', module_ids: [extraId] } },
  })
  assert.equal(unsavedSnap.status, 422)
  assert.equal(unsavedSnap.body.error.code, 'MODULE_NOT_SAVED')
  assert.ok(unsavedSnap.body.error.message.includes('extra.py'))

  // 6. Unknown module id -> 404 MODULE_NOT_FOUND
  const unknownSnap = await http(syncApi, 'POST', `/internal/rooms/${roomId}/snapshot`, {
    headers: { 'X-Internal-Token': internalToken },
    body: { source: { kind: 'saved', target: 'entry', module_ids: ['mod_unknown_123'] } },
  })
  assert.equal(unknownSnap.status, 404)
  assert.equal(unknownSnap.body.error.code, 'MODULE_NOT_FOUND')

  // 7. Selected module_ids returns main.py + helper.py only (excludes extra.py)
  const selectedSnap = await http(syncApi, 'POST', `/internal/rooms/${roomId}/snapshot`, {
    headers: { 'X-Internal-Token': internalToken },
    body: { source: { kind: 'saved', target: 'entry', module_ids: [helperId] } },
  })
  assert.equal(selectedSnap.status, 200)
  assert.equal(selectedSnap.body.entry, 'main.py')
  assert.equal(selectedSnap.body.modules.length, 2)
  assert.deepEqual(
    selectedSnap.body.modules.map((m) => m.name),
    ['main.py', 'helper.py'],
  )

  // 8. Save extra.py, then "module_ids": "all" returns all 3 modules
  const saveExtra = await http(syncApi, 'POST', `/v1/rooms/${roomId}/modules/${extraId}/save`, {
    headers: { 'X-Session-Id': hostSession },
    body: { text: 'X = 99\n' },
  })
  assert.equal(saveExtra.status, 200)

  const allSnap = await http(syncApi, 'POST', `/internal/rooms/${roomId}/snapshot`, {
    headers: { 'X-Internal-Token': internalToken },
    body: { source: { kind: 'saved', target: 'entry', module_ids: 'all' } },
  })
  assert.equal(allSnap.status, 200)
  assert.equal(allSnap.body.modules.length, 3)

  if (checkRun) {
    const runRes = await http(execApi, 'POST', '/v1/runs', {
      body: {
        request_id: randomUUID(),
        room_id: roomId,
        session_id: hostSession,
        language: 'python',
        source: { kind: 'saved', target: 'entry', module_ids: [helperId] },
      },
    })
    assert.equal(runRes.status, 200, `Expected 200 for entry run, got ${runRes.raw}`)
    assert.equal(runRes.body.stdout.trim(), '5')
    assert.equal(runRes.body.saved_versions.length, 2)
  }

  hostCtrl.socket.close()
  await new Promise((r) => setTimeout(r, 200))
  console.log('[US-48] All integration checks passed!')
}

main().catch((err) => {
  console.error('[US-48] Integration test failed:', err)
  process.exit(1)
})
