import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { connect } from './resp.mjs'

const local = (name) => fileURLToPath(new URL(name, import.meta.url))
const binary =
  process.env.MYREDIS_BIN ||
  [
    '../build/myredis-server',
    '../build/Release/myredis-server.exe',
    '../build/myredis-server.exe',
    '../bin/myredis-server',
  ]
    .map(local)
    .find(existsSync)
if (!binary) throw Error('Build myredis-server first or set MYREDIS_BIN')
const port = Number(process.env.PORT || 8080)
const tcp = Number(process.env.MYREDIS_INTERNAL_PORT || (port === 16399 ? 16400 : 16399))
const secret = () => randomBytes(32).toString('hex')
const password = secret()
const files = new Map(
  [
    ['/', 'index.html', 'text/html'],
    ['/app.js', 'app.js', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
    ['/mark.svg', 'mark.svg', 'image/svg+xml'],
  ].map(([path, file, type]) => [path, [readFileSync(local('public/' + file)), type]]),
)
const child = spawn(binary, [String(tcp), '--sandbox'], {
  stdio: 'inherit',
  env: { ...process.env, MYREDIS_PASSWORD: password },
})
let stopping = false
child.on('error', (err) => {
  console.error(err.message)
  process.exit(1)
})
child.on('exit', () => process.exit(stopping ? 0 : 1))
const sessions = new Map()
const idle = 20 * 60 * 1000
const allowed = new Set(
  (
    'PING ECHO SET GET TYPE DEL EXISTS KEYS DBSIZE EXPIRE TTL PERSIST INCR DECR INCRBY ' +
    'LPUSH RPUSH LPOP RPOP LLEN LINDEX LRANGE MULTI EXEC DISCARD WATCH UNWATCH'
  ).split(' '),
)
const seed = [
  ['SET', 'user:name', 'Nasib'],
  ['SET', 'page:views', '127'],
  ['RPUSH', 'tasks', 'build', 'test', 'deploy'],
  ['SET', 'session:demo', 'active', 'EX', '180'],
  ['GET', 'user:name'],
]
class BadRequest extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
function parse(text) {
  if (typeof text !== 'string' || text.length > 4096) throw new BadRequest('Use up to 4096 characters.')
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim())
  if (!lines.length || lines.length > 12) throw new BadRequest('Run 1–12 lines at a time.')
  let multi = false
  const commands = lines.map((line) => {
    const parts = []
    const token = /\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^\s'"]+)(?=\s|$)/gy
    line = line.trim()
    while (token.lastIndex < line.length) {
      const match = token.exec(line)
      if (!match) throw new BadRequest('Check quotes and spaces between arguments.')
      const raw = match[1]
      try {
        parts.push(raw[0] === '"' ? JSON.parse(raw) : raw[0] === "'" ? raw.slice(1, -1) : raw)
      } catch {
        throw new BadRequest('Invalid escape in a quoted string.')
      }
    }
    const name = (parts[0] = parts[0].toUpperCase())
    if (!allowed.has(name))
      throw new BadRequest('Command unavailable. Open Commands for the sandbox list.')
    if (parts.length > 18 || parts.some((s) => Buffer.byteLength(s) > 512))
      throw new BadRequest('Limit each argument to 512 bytes and each command to 17 arguments.')
    if (['MULTI', 'EXEC', 'DISCARD'].includes(name)) {
      if (parts.length !== 1 || multi === (name === 'MULTI'))
        throw new BadRequest('Use MULTI, then your commands, then EXEC or DISCARD in one run.')
      multi = name === 'MULTI'
    }
    return parts
  })
  if (multi) throw new BadRequest('Include EXEC or DISCARD in this run. Shift + Enter adds a line.')
  return commands
}

function dispose(id) {
  const session = sessions.get(id)
  sessions.delete(id)
  session?.socket?.destroy()
}
setInterval(() => {
  for (const [id, s] of sessions) if (!s.busy && Date.now() - s.last > idle) dispose(id)
}, 30000).unref()

async function inspect(session) {
  const [keys] = await session.send([['KEYS', '*']])
  const names = keys.value.map((entry) => entry.value)
  if (!names.length) return []
  const meta = await session.send(
    names.flatMap((k) => [
      ['TYPE', k],
      ['TTL', k],
    ]),
  )
  const data = await session.send(
    names.map((k, i) => (meta[i * 2].value === 'list' ? ['LRANGE', k, '0', '-1'] : ['GET', k])),
  )
  return names
    .map((key, i) => {
      const type = meta[i * 2].value
      const value = data[i].value
      return {
        key,
        type,
        ttl: Number(meta[i * 2 + 1].value),
        value: type === 'list' ? value.map((v) => v.value) : value,
      }
    })
    .filter((k) => k.ttl !== -2 && k.value !== null && (k.type !== 'list' || k.value.length))
}

async function execute(session, commands) {
  // Bound cumulative writes even across queued transactions, deletes and overwrites.
  const writes = commands.filter(([op]) =>
    ['SET', 'INCR', 'DECR', 'INCRBY', 'LPUSH', 'RPUSH'].includes(op),
  )
  const bytes = Buffer.byteLength(JSON.stringify(writes))
  if (writes.length + session.writes > 128 || (writes.length && bytes + session.bytes > 32768))
    throw new BadRequest('Sandbox write limit reached. Reset the demo to continue.', 429)
  session.writes += writes.length
  if (writes.length) session.bytes += bytes
  const start = performance.now()
  const results = commands.length ? await session.send(commands) : []
  const ms = performance.now() - start
  const keys = await inspect(session)
  session.count += commands.length
  return {
    keys,
    results: results.map((r, i) => ({ ...r, args: commands[i] })),
    ms,
    count: session.count,
  }
}

async function health() {
  const engine = await connect(tcp, password)
  try {
    const [reply] = await engine.send([['PING']])
    if (reply.value !== 'PONG') throw Error('Unexpected health reply')
  } finally {
    engine.socket.destroy()
  }
}

async function body(req) {
  if (
    req.headers['content-type']?.split(';')[0] !== 'application/json' ||
    (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))
  )
    throw new BadRequest('Same-origin JSON required.', 403)
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw new BadRequest('Request too large.', 413)
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString())
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {}
  throw new BadRequest('Invalid JSON.')
}

let budget = 150,
  starts = 24
setInterval(() => {
  budget = 150
  starts = 24
}, 1000).unref()
async function api(req) {
  if (--budget < 0) throw new BadRequest('Busy. Try again shortly.', 429)
  const data = await body(req)
  let id = req.headers['x-session']
  let s = sessions.get(id)
  if (s?.busy) throw new BadRequest('A command is still running.', 409)
  if (s && Date.now() - s.last > idle) {
    dispose(id)
    s = undefined
  }
  const reset = req.url === '/api/reset'
  const open = req.url === '/api/open'
  if (!open && !reset && !s) throw new BadRequest('Session ended. Reset the demo to reconnect.', 410)
  const commands = open || reset ? [] : parse(data.command)
  if (reset && starts <= 0) throw new BadRequest('Busy. Try again shortly.', 429)
  if (reset) {
    dispose(id)
    s = undefined
  }
  const fresh = !s
  if (fresh) {
    if (sessions.size >= 48 || --starts < 0)
      throw new BadRequest('All sessions busy. Try again later.', 429)
    id = secret()
    s = { writes: 0, bytes: 0, count: 0, last: Date.now(), tokens: 10 }
    sessions.set(id, s)
  } else {
    s.tokens = Math.min(10, s.tokens + (Date.now() - s.last) / 100)
    s.last = Date.now()
    if (s.tokens < 1) throw new BadRequest('Wait a moment before running again.', 429)
  }
  s.busy = true
  s.last = Date.now()
  s.tokens--
  try {
    if (fresh) {
      Object.assign(s, await connect(tcp, password))
      s.socket.once('close', () => sessions.delete(id))
    }
    return { id, fresh, ...(await execute(s, fresh ? seed : commands)) }
  } catch (error) {
    if (!(error instanceof BadRequest)) dispose(id)
    throw error
  } finally {
    s.busy = false
  }
}

const server = createServer(
  { requestTimeout: 10000, headersTimeout: 8000, connectionsCheckingInterval: 5000 },
  async (req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    function json(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    try {
      if (req.method === 'GET') {
        if (req.url === '/healthz') {
          await health()
          return json(200, { status: 'ok' })
        }
        const file = files.get(req.url.split('?')[0])
        if (file) {
          res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' })
          return res.end(file[0])
        }
      }
      if (req.method === 'POST' && ['/api/open', '/api/reset', '/api/run'].includes(req.url)) {
        return json(200, await api(req))
      }
      json(404, { error: 'Not found' })
    } catch (err) {
      if (err instanceof BadRequest) json(err.status, { error: err.message })
      else json(503, { error: 'Engine unavailable. Reset the demo to reconnect.' })
    }
  },
)
server.maxConnections = 150
function close() {
  stopping = true
  server.close()
  child.kill()
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
server.once('error', (error) => {
  console.error(error.message)
  child.kill()
})
for (let i = 0; ; ++i) {
  try {
    await health()
    break
  } catch {
    if (i >= 60) {
      child.kill()
      throw Error('Engine startup failed')
    }
    await delay(100)
  }
}
server.listen(port, process.env.HOST || '127.0.0.1', () => console.log('Playground HTTP port', port))
