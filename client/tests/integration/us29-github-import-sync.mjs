// Integration test for US-29 / Issue #254: GitHub import + two-browser Yjs live sync
// (FR10.1, FR10.2, NFR13).
//
// Drives a live sync-service over real HTTP + WebSocket (SYNC_SERVICE_URL, default
// http://localhost:8081) and verifies:
//   1. Unauthenticated Host can import a public GitHub file in Pair mode without login.
//   2. Applying imported text through Yjs (Y.Text 'monaco') replaces prior editor content and
//      syncs live over WebSocket to a second peer browser's Y.Doc.
//   3. Failing imports (e.g., invalid URL) return structured error and leave both peers unchanged.
//   4. Guest without edit access and Observers are rejected by the server (403).
//   5. Open mode imports target the active module's Yjs doc without altering sibling modules.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'

const api = (process.env.SYNC_SERVICE_URL || 'http://localhost:8081').replace(/\/$/, '')
const wsBase = api.replace(/^http/, 'ws')
const importUrl =
  process.env.US29_TEST_IMPORT_URL || 'https://github.com/octocat/Hello-World/blob/master/README'
const TIMEOUT = 10000
const MESSAGE_SYNC = 0

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

function encodeDocUpdate(update) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  syncProtocol.writeUpdate(encoder, update)
  return encoding.toUint8Array(encoder)
}

function handleIncomingFrame(socket, ydoc, data) {
  const bytes = new Uint8Array(data)
  if (bytes.length === 0) return
  const decoder = decoding.createDecoder(bytes)
  const msgType = decoding.readVarUint(decoder)
  if (msgType !== MESSAGE_SYNC) return
  while (decoding.hasContent(decoder)) {
    const replyEncoder = encoding.createEncoder()
    encoding.writeVarUint(replyEncoder, MESSAGE_SYNC)
    syncProtocol.readSyncMessage(decoder, replyEncoder, ydoc, 'remote')
    if (encoding.length(replyEncoder) > 1) {
      socket.send(encoding.toUint8Array(replyEncoder))
    }
  }
}

function open(url, label, ydoc = null) {
  const socket = new WebSocket(url)
  const state = { socket, texts: [], ydoc }
  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      if (ydoc) {
        handleIncomingFrame(socket, ydoc, data)
      }
      return
    }
    try {
      state.texts.push(JSON.parse(data.toString()))
    } catch {
      /* ignore non-JSON */
    }
  })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`connect timeout: ${label}`)), TIMEOUT)
    socket.once('open', () => {
      clearTimeout(timer)
      if (ydoc) {
        const enc = encoding.createEncoder()
        encoding.writeVarUint(enc, MESSAGE_SYNC)
        syncProtocol.writeSyncStep1(enc, ydoc)
        socket.send(encoding.toUint8Array(enc))
      }
      resolve(state)
    })
    socket.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

const connectControl = (roomId, session) =>
  open(`${wsBase}/ws/rooms/${roomId}?session_id=${session}`, `control ${roomId}`)

const connectDoc = (roomId, moduleId, session, ydoc) =>
  open(`${wsBase}/ws/rooms/${roomId}/docs/${moduleId}?session_id=${session}`, `doc ${roomId}/${moduleId}`, ydoc)

function sendJoin(state, name, ownerToken = null) {
  state.socket.send(
    JSON.stringify({
      type: 'join',
      display_name: name,
      ...(ownerToken ? { owner_token: ownerToken } : {}),
    }),
  )
}

async function waitFor(predicate, description) {
  const start = Date.now()
  while (Date.now() - start < TIMEOUT) {
    const value = predicate()
    if (value) return value
    await sleep(25)
  }
  throw new Error(`timeout: ${description}`)
}

function replaceTextAndBroadcast(ydoc, docSocketState, nextText) {
  const capturedUpdates = []
  const onUpdate = (update, origin) => {
    if (origin === 'local-import') {
      capturedUpdates.push(update)
    }
  }
  ydoc.on('update', onUpdate)
  try {
    ydoc.transact(() => {
      const ytext = ydoc.getText('monaco')
      if (ytext.length > 0) ytext.delete(0, ytext.length)
      if (nextText.length > 0) ytext.insert(0, nextText)
    }, 'local-import')
  } finally {
    ydoc.off('update', onUpdate)
  }
  for (const update of capturedUpdates) {
    docSocketState.socket.send(encodeDocUpdate(update))
  }
}

async function main() {
  console.log('Running US-29 GitHub import & two-browser Yjs live-sync integration tests...')
  const sockets = []

  try {
    // 1. Pair mode: unauthenticated Host imports via URL and syncs live to Guest
    const pairCreate = await http('POST', '/v1/rooms', { body: { mode: 'pair', preset: 'teach_interview' } })
    assert.equal(pairCreate.status, 201, `pair room created (${pairCreate.status}): ${pairCreate.raw}`)
    const pairRoomId = pairCreate.body.room_id
    const pairOwnerToken = pairCreate.body.owner_token

    const hostSession = randomUUID()
    const guestSession = randomUUID()

    const hostCtl = await connectControl(pairRoomId, hostSession)
    sockets.push(hostCtl)
    sendJoin(hostCtl, 'Alice Host', pairOwnerToken)
    await waitFor(() => hostCtl.texts.find((m) => m.type === 'joined'), 'pair host joined')

    const guestCtl = await connectControl(pairRoomId, guestSession)
    sockets.push(guestCtl)
    sendJoin(guestCtl, 'Bob Guest')
    await waitFor(() => guestCtl.texts.find((m) => m.type === 'joined'), 'pair guest joined')

    const hostPairYDoc = new Y.Doc()
    const guestPairYDoc = new Y.Doc()
    const hostPairDoc = await connectDoc(pairRoomId, 'main', hostSession, hostPairYDoc)
    const guestPairDoc = await connectDoc(pairRoomId, 'main', guestSession, guestPairYDoc)
    sockets.push(hostPairDoc, guestPairDoc)
    await sleep(150)

    // Pre-populate stale content and ensure live relay works before import
    replaceTextAndBroadcast(hostPairYDoc, hostPairDoc, '# stale code before import\n')
    await waitFor(
      () => guestPairYDoc.getText('monaco').toString() === '# stale code before import\n',
      'guest received initial pair code',
    )

    // Guest without edit access cannot import
    const guestDenied = await http('POST', `/v1/rooms/${pairRoomId}/import`, {
      headers: { 'X-Session-Id': guestSession },
      body: { url: importUrl },
    })
    assert.equal(guestDenied.status, 403, 'guest without edit access denied')
    assert.equal(guestDenied.body?.error?.code, 'NOT_MODULE_WRITER')

    // Host imports public file cleanly with no GitHub login
    const hostImport = await http('POST', `/v1/rooms/${pairRoomId}/import`, {
      headers: { 'X-Session-Id': hostSession },
      body: { url: importUrl },
    })
    assert.equal(hostImport.status, 200, `pair host import succeeded (${hostImport.status}): ${hostImport.raw}`)
    assert.equal(typeof hostImport.body.content, 'string')
    assert.ok(hostImport.body.content.length > 0, 'imported content non-empty')
    assert.ok(!hostImport.raw.includes('token'), 'import response never exposes token fields')

    // Apply via Yjs editing path and confirm live WebSocket convergence on Guest
    replaceTextAndBroadcast(hostPairYDoc, hostPairDoc, hostImport.body.content)
    await waitFor(
      () => guestPairYDoc.getText('monaco').toString() === hostImport.body.content,
      'guest Y.Doc synced exact imported Pair file content',
    )
    console.log('✓ 1. Pair mode import replaced editor content and synced live to second peer')

    // Failing import preserves both Host and Guest Y.Docs
    const badImport = await http('POST', `/v1/rooms/${pairRoomId}/import`, {
      headers: { 'X-Session-Id': hostSession },
      body: { url: 'https://example.com/not-github.py' },
    })
    assert.equal(badImport.status, 422, 'non-github URL rejected with 422')
    assert.equal(hostPairYDoc.getText('monaco').toString(), hostImport.body.content)
    assert.equal(guestPairYDoc.getText('monaco').toString(), hostImport.body.content)
    console.log('✓ 2. Rejected import leaves both peers editor content untouched')

    // 2. Open mode: active module targeted, sibling modules preserved, Observer & non-writer denied
    const openCreate = await http('POST', '/v1/rooms', { body: { mode: 'open', language: 'python' } })
    assert.equal(openCreate.status, 201, `open room created (${openCreate.status}): ${openCreate.raw}`)
    const openRoomId = openCreate.body.room_id
    const openOwnerToken = openCreate.body.owner_token

    const openHostSession = randomUUID()
    const openGuestSession = randomUUID()
    const openObsSession = randomUUID()

    const openHostCtl = await connectControl(openRoomId, openHostSession)
    sockets.push(openHostCtl)
    sendJoin(openHostCtl, 'Open Host', openOwnerToken)
    await waitFor(() => openHostCtl.texts.find((m) => m.type === 'joined'), 'open host joined')

    const openGuestCtl = await connectControl(openRoomId, openGuestSession)
    sockets.push(openGuestCtl)
    sendJoin(openGuestCtl, 'Open Peer')
    await waitFor(() => openGuestCtl.texts.find((m) => m.type === 'joined'), 'open peer joined')

    const openObsCtl = await connectControl(openRoomId, openObsSession)
    sockets.push(openObsCtl)
    sendJoin(openObsCtl, 'Open Observer')
    const obsJoined = await waitFor(() => openObsCtl.texts.find((m) => m.type === 'joined'), 'observer joined')

    const makeObs = await http('PATCH', `/v1/rooms/${openRoomId}/members/${obsJoined.member_id}`, {
      headers: { 'X-Session-Id': openHostSession, 'X-Owner-Token': openOwnerToken },
      body: { role: 'observer' },
    })
    assert.equal(makeObs.status, 200, `member downgraded to observer (${makeObs.status}): ${makeObs.raw}`)

    // Create and approve two modules: solver.py (sibling) and helper.py (import target)
    const reqSibling = await http('POST', `/v1/rooms/${openRoomId}/modules`, {
      headers: { 'X-Session-Id': openHostSession },
      body: { name: 'solver.py' },
    })
    assert.equal(reqSibling.status, 202, `sibling module requested (${reqSibling.status}): ${reqSibling.raw}`)
    const siblingModuleId = reqSibling.body.module_id
    const appSibling = await http('POST', `/v1/rooms/${openRoomId}/modules/${siblingModuleId}/approve`, {
      headers: { 'X-Session-Id': openHostSession, 'X-Owner-Token': openOwnerToken },
      body: {},
    })
    assert.equal(appSibling.status, 200, `sibling module approved (${appSibling.status}): ${appSibling.raw}`)

    const reqHelper = await http('POST', `/v1/rooms/${openRoomId}/modules`, {
      headers: { 'X-Session-Id': openHostSession },
      body: { name: 'helper.py' },
    })
    assert.equal(reqHelper.status, 202, `helper module requested (${reqHelper.status}): ${reqHelper.raw}`)
    const helperModuleId = reqHelper.body.module_id
    const appHelper = await http('POST', `/v1/rooms/${openRoomId}/modules/${helperModuleId}/approve`, {
      headers: { 'X-Session-Id': openHostSession, 'X-Owner-Token': openOwnerToken },
      body: {},
    })
    assert.equal(appHelper.status, 200, `helper module approved (${appHelper.status}): ${appHelper.raw}`)

    // Put distinct content in sibling module and connect both peers to helperModuleId
    const siblingHostYDoc = new Y.Doc()
    const siblingHostDoc = await connectDoc(openRoomId, siblingModuleId, openHostSession, siblingHostYDoc)
    sockets.push(siblingHostDoc)

    const helperHostYDoc = new Y.Doc()
    const helperGuestYDoc = new Y.Doc()
    const helperHostDoc = await connectDoc(openRoomId, helperModuleId, openHostSession, helperHostYDoc)
    const helperGuestDoc = await connectDoc(openRoomId, helperModuleId, openGuestSession, helperGuestYDoc)
    sockets.push(helperHostDoc, helperGuestDoc)
    await sleep(150)

    replaceTextAndBroadcast(siblingHostYDoc, siblingHostDoc, '# sibling module untouched\n')

    // Observer and non-writer peer rejected
    const obsDenied = await http('POST', `/v1/rooms/${openRoomId}/import`, {
      headers: { 'X-Session-Id': openObsSession },
      body: { url: importUrl, module_id: helperModuleId },
    })
    assert.equal(obsDenied.status, 403, `observer import denied (${obsDenied.status}): ${obsDenied.raw}`)

    const peerDenied = await http('POST', `/v1/rooms/${openRoomId}/import`, {
      headers: { 'X-Session-Id': openGuestSession },
      body: { url: importUrl, module_id: helperModuleId },
    })
    assert.equal(peerDenied.status, 403, `non-writer peer import denied (${peerDenied.status}): ${peerDenied.raw}`)

    // Host imports by owner/repo/path into helperModuleId and syncs via Yjs
    const openImportBody = process.env.US29_TEST_IMPORT_URL
      ? { owner: 'octocat', repo: 'Hello-World', path: 'helper.py', module_id: helperModuleId }
      : { owner: 'octocat', repo: 'Hello-World', path: 'README', module_id: helperModuleId }

    const openImport = await http('POST', `/v1/rooms/${openRoomId}/import`, {
      headers: { 'X-Session-Id': openHostSession },
      body: openImportBody,
    })
    assert.equal(openImport.status, 200, `open mode owner/repo/path import succeeded: ${openImport.raw}`)

    replaceTextAndBroadcast(helperHostYDoc, helperHostDoc, openImport.body.content)
    await waitFor(
      () => helperGuestYDoc.getText('monaco').toString() === openImport.body.content,
      'guest Y.Doc synced imported Open-mode module content',
    )
    assert.equal(siblingHostYDoc.getText('monaco').toString(), '# sibling module untouched\n')
    console.log('✓ 3. Open mode import targets active module cleanly & refuses Observer / non-writer')
  } finally {
    for (const s of sockets) {
      try {
        s.socket.close()
      } catch {
        /* ignore */
      }
    }
    await sleep(150)
  }

  console.log('All US-29 live Yjs import & sync integration tests PASSED!')
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('US-29 integration test FAILED:', err)
    process.exit(1)
  })
