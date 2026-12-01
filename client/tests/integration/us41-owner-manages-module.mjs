// Integration test for US-41 / Issue #209: Rename, delete, or transfer a module (FR21.4, FR21.3, V2.6, V2.25).
//
// Drives sync-service over real HTTP + WebSocket:
//   1. Non-owner (including Host) receives 403 NOT_MODULE_OWNER for rename, delete, and transfer.
//   2. Owner renames module: rejects wrong extension (422) and taken name (409 NAME_TAKEN),
//      succeeds (200) preserving module_id, and broadcasts module-updated.
//   3. Owner transfers module: rejects unknown member (404 MEMBER_NOT_FOUND) and Observer (422),
//      succeeds (200) making target single owner, revokes previous owner implicit access, and broadcasts module-updated.
//   4. Owner deletes entry module: returns 204, broadcasts module-updated deleted=true,
//      clears entry file, and closes/refuses doc socket connections (4405).
//   5. Pair mode refuses rename, delete, and transfer with 422 INVALID_REQUEST.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'

const api = (process.env.SYNC_SERVICE_URL || 'http://localhost:8081').replace(/\/$/, '')
const wsBase = api.replace(/^http/, 'ws')
const TIMEOUT = 15000
const sockets = []

async function http(method, path, { headers = {}, body } = {}) {
  const res = await fetch(api + path, {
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
  const socket = new WebSocket(url, { handshakeTimeout: TIMEOUT })
  sockets.push(socket)
  const state = { socket, texts: [], closeCode: null }
  socket.on('message', (data, isBinary) => {
    if (isBinary) return
    try {
      state.texts.push(JSON.parse(data.toString()))
    } catch {
      // ignore non-JSON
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

const connectControl = (roomId, session) =>
  open(`${wsBase}/ws/rooms/${encodeURIComponent(roomId)}?session_id=${encodeURIComponent(session)}`, `control ${roomId}`)

function sendJoin(state, name, ownerToken) {
  state.socket.send(
    JSON.stringify({ type: 'join', display_name: name, ...(ownerToken ? { owner_token: ownerToken } : {}) }),
  )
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
  console.log(`[US-41] Target sync-service: ${api}`)

  // 1. Create Open mode room (Python)
  const openRes = await http('POST', '/v1/rooms', { body: { mode: 'open', language: 'python' } })
  assert.equal(openRes.status, 201, `Failed to create Open room: ${openRes.raw}`)
  const roomId = openRes.body.room_id
  const ownerToken = openRes.body.owner_token

  const hostSession = randomUUID()
  const guestSession = randomUUID()
  const obsSession = randomUUID()

  const hostCtrl = await connectControl(roomId, hostSession)
  sendJoin(hostCtrl, 'HostAlice', ownerToken)
  await waitFor(() => hostCtrl.texts.some((m) => m.type === 'joined'), 'host joined')
  const hostMemberId = hostCtrl.texts.find((m) => m.type === 'joined').member_id

  const guestCtrl = await connectControl(roomId, guestSession)
  sendJoin(guestCtrl, 'GuestBob')
  await waitFor(() => guestCtrl.texts.some((m) => m.type === 'joined'), 'guest joined')
  const guestMemberId = guestCtrl.texts.find((m) => m.type === 'joined').member_id

  const obsCtrl = await connectControl(roomId, obsSession)
  sendJoin(obsCtrl, 'ObserverEve')
  await waitFor(() => obsCtrl.texts.some((m) => m.type === 'joined'), 'observer joined')
  const obsMemberId = obsCtrl.texts.find((m) => m.type === 'joined').member_id

  const obsPatch = await http('PATCH', `/v1/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(obsMemberId)}`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: { role: 'observer' },
  })
  assert.equal(obsPatch.status, 200, `Failed to set observer role: ${obsPatch.raw}`)

  // Host creates main.py; Guest requests helper.py and Host approves it (Guest owns helper.py)
  const createMain = await http('POST', `/v1/rooms/${encodeURIComponent(roomId)}/modules`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: { name: 'main.py' },
  })
  assert.equal(createMain.status, 201)

  const reqHelper = await http('POST', `/v1/rooms/${encodeURIComponent(roomId)}/modules`, {
    headers: { 'X-Session-Id': guestSession },
    body: { name: 'helper.py' },
  })
  assert.equal(reqHelper.status, 202)
  const helperId = reqHelper.body.module_id

  const approveHelper = await http('POST', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}/approve`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: {},
  })
  assert.equal(approveHelper.status, 200)
  assert.equal(approveHelper.body.owner_member_id, guestMemberId)

  // Host marks helper.py as the entry file
  const setEntry = await http('PATCH', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': hostSession, 'X-Owner-Token': ownerToken },
    body: { is_entry: true },
  })
  assert.equal(setEntry.status, 200)
  assert.equal(setEntry.body.is_entry, true)

  // 2. Host (non-owner) gets 403 NOT_MODULE_OWNER for rename, transfer, delete
  const hostRename = await http('PATCH', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': hostSession },
    body: { name: 'hacked.py' },
  })
  assert.equal(hostRename.status, 403)
  assert.equal(hostRename.body.error.code, 'NOT_MODULE_OWNER')

  const hostTransfer = await http('POST', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}/transfer`, {
    headers: { 'X-Session-Id': hostSession },
    body: { to_member_id: hostMemberId },
  })
  assert.equal(hostTransfer.status, 403)
  assert.equal(hostTransfer.body.error.code, 'NOT_MODULE_OWNER')

  const hostDelete = await http('DELETE', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': hostSession },
  })
  assert.equal(hostDelete.status, 403)
  assert.equal(hostDelete.body.error.code, 'NOT_MODULE_OWNER')

  // 3. Guest (owner) renames helper.py -> validates DR4 & NAME_TAKEN, preserves module_id
  const badExt = await http('PATCH', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': guestSession },
    body: { name: 'wrong.js' },
  })
  assert.equal(badExt.status, 422)
  assert.equal(badExt.body.error.code, 'INVALID_REQUEST')

  const takenName = await http('PATCH', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': guestSession },
    body: { name: 'main.py' },
  })
  assert.equal(takenName.status, 409)
  assert.equal(takenName.body.error.code, 'NAME_TAKEN')

  const okRename = await http('PATCH', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': guestSession },
    body: { name: 'utils.py' },
  })
  assert.equal(okRename.status, 200)
  assert.equal(okRename.body.module_id, helperId)
  assert.equal(okRename.body.name, 'utils.py')

  await waitFor(
    () =>
      hostCtrl.texts.some((m) => m.type === 'module-updated' && m.module_id === helperId && m.name === 'utils.py') &&
      obsCtrl.texts.some((m) => m.type === 'module-updated' && m.module_id === helperId && m.name === 'utils.py'),
    'Host and Observer receive live module-updated for rename',
  )

  // 4. Guest transfers utils.py -> refuses unknown & Observer, succeeds to Host
  const missingMember = await http('POST', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}/transfer`, {
    headers: { 'X-Session-Id': guestSession },
    body: { to_member_id: 'm_nonexistent' },
  })
  assert.equal(missingMember.status, 404)
  assert.equal(missingMember.body.error.code, 'MEMBER_NOT_FOUND')

  const obsTarget = await http('POST', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}/transfer`, {
    headers: { 'X-Session-Id': guestSession },
    body: { to_member_id: obsMemberId },
  })
  assert.equal(obsTarget.status, 422)
  assert.equal(obsTarget.body.error.code, 'INVALID_REQUEST')

  const okTransfer = await http('POST', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}/transfer`, {
    headers: { 'X-Session-Id': guestSession },
    body: { to_member_id: hostMemberId },
  })
  assert.equal(okTransfer.status, 200)
  assert.equal(okTransfer.body.owner_member_id, hostMemberId)

  await waitFor(
    () =>
      guestCtrl.texts.some(
        (m) => m.type === 'module-updated' && m.module_id === helperId && m.owner_member_id === hostMemberId,
      ),
    'Guest receives live module-updated for transfer',
  )

  // Previous owner no longer owns the module
  const prevOwnerRename = await http('PATCH', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': guestSession },
    body: { name: 'utils2.py' },
  })
  assert.equal(prevOwnerRename.status, 403)
  assert.equal(prevOwnerRename.body.error.code, 'NOT_MODULE_OWNER')

  // 5. New owner (Host) deletes utils.py (the entry file)
  const okDelete = await http('DELETE', `/v1/rooms/${encodeURIComponent(roomId)}/modules/${encodeURIComponent(helperId)}`, {
    headers: { 'X-Session-Id': hostSession },
  })
  assert.equal(okDelete.status, 204)

  await waitFor(
    () =>
      guestCtrl.texts.some((m) => m.type === 'module-updated' && m.module_id === helperId && m.deleted === true) &&
      obsCtrl.texts.some((m) => m.type === 'module-updated' && m.module_id === helperId && m.deleted === true),
    'Guest and Observer receive live module-updated deleted=true',
  )

  const listAfterDelete = await http('GET', `/v1/rooms/${encodeURIComponent(roomId)}/modules`, {
    headers: { 'X-Session-Id': hostSession },
  })
  assert.equal(listAfterDelete.status, 200)
  assert.equal(listAfterDelete.body.some((m) => m.module_id === helperId), false)
  assert.equal(listAfterDelete.body.some((m) => m.is_entry), false)

  // Connecting a doc socket to the deleted moduleId is refused with 4405
  const deletedDocState = await new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `${wsBase}/ws/rooms/${encodeURIComponent(roomId)}/docs/${encodeURIComponent(helperId)}?session_id=${encodeURIComponent(hostSession)}`,
      { handshakeTimeout: TIMEOUT },
    )
    sockets.push(ws)
    const timer = setTimeout(() => reject(new Error('timeout waiting for 4405 on deleted module')), TIMEOUT)
    ws.on('close', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
    ws.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
  assert.equal(deletedDocState, 4405)

  // 6. Pair mode refuses rename, delete, and transfer
  const pairRes = await http('POST', '/v1/rooms', { body: { mode: 'pair', preset: 'teach_interview' } })
  assert.equal(pairRes.status, 201)
  const pairRoomId = pairRes.body.room_id
  const pairToken = pairRes.body.owner_token
  const pairHostSession = randomUUID()
  const pairCtrl = await connectControl(pairRoomId, pairHostSession)
  sendJoin(pairCtrl, 'PairHost', pairToken)
  await waitFor(() => pairCtrl.texts.some((m) => m.type === 'joined'), 'pair host joined')

  const pairRename = await http('PATCH', `/v1/rooms/${encodeURIComponent(pairRoomId)}/modules/main`, {
    headers: { 'X-Session-Id': pairHostSession },
    body: { name: 'other.py' },
  })
  assert.equal(pairRename.status, 422)
  assert.equal(pairRename.body.error.code, 'INVALID_REQUEST')

  const pairDelete = await http('DELETE', `/v1/rooms/${encodeURIComponent(pairRoomId)}/modules/main`, {
    headers: { 'X-Session-Id': pairHostSession },
  })
  assert.equal(pairDelete.status, 422)
  assert.equal(pairDelete.body.error.code, 'INVALID_REQUEST')

  const pairTransfer = await http('POST', `/v1/rooms/${encodeURIComponent(pairRoomId)}/modules/main/transfer`, {
    headers: { 'X-Session-Id': pairHostSession },
    body: { to_member_id: 'm_someone' },
  })
  assert.equal(pairTransfer.status, 422)
  assert.equal(pairTransfer.body.error.code, 'INVALID_REQUEST')

  console.log('PASS: US-41 module rename, delete, transfer, refusals, entry clear, and Pair mode checks')
}

main()
  .catch((err) => {
    console.error('US-41 integration test failed:', err)
    process.exitCode = 1
  })
  .finally(() => {
    for (const s of sockets.reverse()) {
      try { s.close() } catch {}
    }
  })
