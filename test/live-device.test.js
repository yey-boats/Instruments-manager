const assert = require('assert')
const http = require('http')
const { makeManager } = require('./test-utils')

async function withServer (handler, fn) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    return await fn(server.address().port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function registerLiveDevice (manager, auth, port, id = 'yey-d-live') {
  manager.registerDevice({ device: { id, name: 'Live' } }, auth)
  manager.updateStatus(id, {
    network: { ip: '127.0.0.1', hostname: id, domain: 'local' },
    config: { hash: 'old' }
  }, auth)
  // fetchDeviceJson resolves through deviceHttpCandidates now; override it so
  // the fake server's dynamic port is used instead of the hardcoded :80.
  manager.deviceHttpCandidates = () => [`http://127.0.0.1:${port}`]
  manager.deviceHttpBase = () => `http://127.0.0.1:${port}`
  return id
}

module.exports = (async () => {
  // #19: each device has its own password; the fake device enforces it.
  let devicePassword = null
  await withServer((req, res) => {
    const expectedAuth = `Basic ${Buffer.from(`yeyboats:${devicePassword}`).toString('base64')}`
    assert.strictEqual(req.headers.authorization, expectedAuth)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/state') {
      res.end(JSON.stringify({ wifi: { ip: '127.0.0.1' }, sk: { state: 'live' } }))
      return
    }
    if (req.url === '/api/logs?since=7') {
      res.end(JSON.stringify({
        entries: [
          { seq: 8, line: 'hello' },
          { seq: 9, line: '[mgr] applied webAuth.username/password: username=yeyboats password_len=43' },
          { seq: 10, line: '[mgr] applied webAuth.username=skipper jones' },
          { seq: 11, line: '[mgr] applied webAuth.password (len=43)' },
          { seq: 12, line: '[web] login on, user skipper jones, password set, managed' },
          { seq: 13, line: '[web] sign in at http://10.0.0.5/editor as skipper jones' },
          { seq: 14, line: '[wifi] saved ssid=\'boat\' (pass len 12)' }
        ],
        lastSeq: 14
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async (port) => {
    const { manager, auth } = makeManager({
      auth: { mode: 'dev-shared-token', devToken: 'test-token' },
      deviceWebAuth: { enabled: true, username: 'yeyboats' }
    })
    const id = registerLiveDevice(manager, auth, port)
    devicePassword = manager.generateConfig(id).webAuth.password

    const status = await manager.getLiveStatus(id)
    assert.strictEqual(status.sk.state, 'live')
    const logs = await manager.getLiveLogs(id, 7)
    assert.strictEqual(logs.entries[0].line, 'hello')
    // #98: the device's own web-auth username and password length can show
    // up in its log lines; the manager redacts those fields before Live
    // logs reaches the UI, keeping the rest of the line intact.
    assert.deepStrictEqual(logs.entries.slice(1).map((e) => e.line), [
      '[mgr] applied webAuth.username/password: username=[redacted]',
      '[mgr] applied webAuth.username=[redacted]',
      '[mgr] applied webAuth.password (len=[redacted])',
      '[web] login on, user [redacted], password set, managed',
      '[web] sign in at http://10.0.0.5/editor as [redacted]',
      '[wifi] saved ssid=\'boat\' (pass len 12)'
    ])
  })

  await withServer((req, res) => {
    assert.strictEqual(req.headers.authorization, undefined)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ sk: { state: 'open' } }))
  }, async (port) => {
    const { manager, auth } = makeManager({
      auth: { mode: 'dev-shared-token', devToken: 'test-token' },
      deviceWebAuth: { enabled: false, username: 'yeyboats' }
    })
    const id = registerLiveDevice(manager, auth, port, 'yey-d-open')

    const status = await manager.getLiveStatus(id)
    assert.strictEqual(status.sk.state, 'open')
  })

  await withServer((req, res) => {
    res.statusCode = 401
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: 'auth required' }))
  }, async (port) => {
    const { manager, auth } = makeManager({
      auth: { mode: 'dev-shared-token', devToken: 'test-token' },
      deviceWebAuth: { enabled: true, username: 'yeyboats' }
    })
    const id = registerLiveDevice(manager, auth, port, 'yey-d-unauthorized')

    await assert.rejects(
      () => manager.getLiveStatus(id),
      (err) => err.status === 401 &&
        err.payload &&
        err.payload.error &&
        err.payload.error.code === 'device_http_error'
    )
  })
})()
