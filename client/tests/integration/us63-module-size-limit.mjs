// US-63 (NFR15) integration test: the module size limit is enforced at the save (US-45).
// A save at the limit is accepted; one byte over is refused with 409 LIMIT_REACHED and the
// previous saved version stays. The size is the UTF-8 byte length of `text`, not characters.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const BASE_URL = (process.env.SYNC_SERVICE_URL || 'http://localhost:8081').replace(/\/+$/, '')
const WS_BASE = BASE_URL.replace(/^http/, 'ws')
// Must match the sync-service setting (docs/host-config.md); the default is 1 MiB.
const LIMIT = Number(process.env.APP_ROOM_LIMITS_MAX_MODULE_SIZE_BYTES || 1048576)

async function jsonReq(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { status: res.status, data }
}

function connectControl(roomId, sessionId, displayName, ownerToken) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws/rooms/${encodeURIComponent(roomId)}?session_id=${encodeURIComponent(sessionId)}`)
    const timer = setTimeout(() => reject(new Error(`Timeout joining ${displayName}`)), 5000)
    ws.addEventListener('open', () => {
      const joinMsg = { type: 'join', display_name: displayName }
      if (ownerToken) joinMsg.owner_token = ownerToken
      ws.send(JSON.stringify(joinMsg))
    })
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.type === 'joined') {
        clearTimeout(timer)
        resolve({ ws, memberId: msg.member_id })
      }
    })
    ws.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error(`WebSocket error for ${displayName}`))
    })
  })
}

function save(roomId, moduleId, sessionId, text) {
  return jsonReq(`/v1/rooms/${roomId}/modules/${moduleId}/save`, {
    method: 'POST',
    headers: { 'X-Session-Id': sessionId },
    body: JSON.stringify({ text }),
  })
}

async function savedVersion(roomId, moduleId, sessionId) {
  const list = await jsonReq(`/v1/rooms/${roomId}/modules`, { headers: { 'X-Session-Id': sessionId } })
  assert.equal(list.status, 200)
  const mod = list.data.find((m) => m.module_id === moduleId)
  assert.ok(mod, 'module is listed')
  return mod.version
}

function assertRefused(res, label) {
  assert.equal(res.status, 409, `${label}: expected 409, got ${res.status} ${JSON.stringify(res.data)}`)
  assert.equal(res.data.error.code, 'LIMIT_REACHED', label)
  assert.ok(res.data.error.message.includes(`${LIMIT} bytes`), `${label}: message names the limit`)
}

async function run() {
  assert.ok(Number.isInteger(LIMIT) && LIMIT >= 2, `APP_ROOM_LIMITS_MAX_MODULE_SIZE_BYTES must be >= 2 for this test (got ${LIMIT})`)

  const created = await jsonReq('/v1/rooms', {
    method: 'POST',
    body: JSON.stringify({ mode: 'open', language: 'python' }),
  })
  assert.equal(created.status, 201)
  const roomId = created.data.room_id
  const ownerToken = created.data.owner_token

  const hostSession = randomUUID()
  const hostCtrl = await connectControl(roomId, hostSession, 'Host', ownerToken)

  const mod = await jsonReq(`/v1/rooms/${roomId}/modules`, {
    method: 'POST',
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: JSON.stringify({ name: 'big.py' }),
  })
  assert.equal(mod.status, 201)
  const moduleId = mod.data.module_id

  // 1. Exactly at the limit is accepted.
  const atLimit = await save(roomId, moduleId, hostSession, 'a'.repeat(LIMIT))
  assert.equal(atLimit.status, 200, `at limit: ${JSON.stringify(atLimit.data)}`)
  assert.equal(atLimit.data.version, 1)

  // 2. One byte over is refused, and the previous saved version stays.
  assertRefused(await save(roomId, moduleId, hostSession, 'a'.repeat(LIMIT + 1)), 'one byte over')
  assert.equal(await savedVersion(roomId, moduleId, hostSession), 1)

  // 3. The size is counted in UTF-8 bytes: 'é' is 1 character but 2 bytes.
  const half = Math.floor(LIMIT / 2)
  const fits = await save(roomId, moduleId, hostSession, 'é'.repeat(half)) // <= LIMIT bytes
  assert.equal(fits.status, 200, `utf-8 within limit: ${JSON.stringify(fits.data)}`)
  assert.equal(fits.data.version, 2)
  // half + 1 characters is far below LIMIT characters, but over LIMIT bytes.
  assertRefused(await save(roomId, moduleId, hostSession, 'é'.repeat(half + 1)), 'utf-8 over')
  assert.equal(await savedVersion(roomId, moduleId, hostSession), 2)

  await closeSocket(hostCtrl.ws)
  console.log(`US-63 module size limit integration test passed (limit ${LIMIT} bytes)`)
}

// Wait for the socket to finish closing and let Node exit on its own: calling
// process.exit() while a socket is still closing crashes Node on Windows.
function closeSocket(ws) {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve()
  return new Promise((resolve) => {
    ws.addEventListener('close', () => resolve(), { once: true })
    ws.close()
  })
}

run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
