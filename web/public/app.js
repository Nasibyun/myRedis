'use strict'
const paths = {
  terminal: 'M4 6l6 6-6 6m9 0h7',
  book: 'M12 5Q7 2 2 5v15q5-3 10 0 5-3 10 0V5q-5-3-10 0v15',
  code: 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 3l-4 18',
  arrow: 'M6 18 18 6M7 6h11v11',
  reset: 'M3 4v6h6M3 10a9 9 0 1 1 1 7',
  refresh: 'M3 4v6h6M3 10a9 9 0 0 1 16-4m2 14v-6h-6m6 0a9 9 0 0 1-16 4',
  clear: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  enter: 'M20 5v10H4m5-5-5 5 5 5',
  braces: 'M9 3H7q-1 0-1 2v5l-3 2 3 2v5q0 2 1 2h2M15 3h2q1 0 1 2v5l3 2-3 2v5q0 2-1 2h-2',
  db: 'M3 6a9 3.5 0 1 0 18 0 9 3.5 0 1 0-18 0v12a9 3.5 0 0 0 18 0V6M3 12a9 3.5 0 0 0 18 0',
  plus: 'M5 12h14M12 5v14',
  search: 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  next: 'M9 6l6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  play: 'M7 4l12 8-12 8Z',
  count: 'M4 8h17M3 16h17M10 3 6 21M18 3l-4 18',
  clock: 'M12 7v5l4 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  layers: 'M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
}
const $ = (id) => document.getElementById(id)
function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (cls) node.className = cls
  return node
}
function icon(name, node = el('i')) {
  node.setAttribute('aria-hidden', 'true')
  node.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    paths[name] +
    '"/></svg>'
  return node
}
document.querySelectorAll('[data-icon]').forEach((node) => icon(node.dataset.icon, node))
function action(text, cls, click) {
  const button = el('button', text, cls)
  button.onclick = click
  return button
}
const input = $('input'),
  log = $('log'),
  dialog = $('dialog'),
  content = $('content')
let keys = [],
  recent = [],
  expanded,
  history = [],
  cursor = 0,
  busy = false,
  connected = false,
  session = ''
try {
  session = sessionStorage.getItem('myredis') || ''
} catch {}
function modal(title, ...nodes) {
  $('dialogTitle').textContent = title
  content.replaceChildren(...nodes)
  dialog.showModal()
}
$('close').onclick = () => dialog.close()
dialog.onclick = (e) => {
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close()
  }
}
function confirmAction(title, message, label, callback) {
  modal(
    title,
    el('p', message),
    action(label, 'run', () => {
      dialog.close()
      callback()
    }),
  )
}
function setConnected(value) {
  connected = value
  $('status').textContent = value ? 'Connected' : 'Disconnected'
  $('status').className = 'status ' + (value ? 'good' : 'bad')
}
function showValue(r, depth = 0) {
  if (r.value === null) return '(nil)'
  if (r.type === '*')
    return r.value.length
      ? r.value.map((v, i) => '  '.repeat(depth) + (i + 1) + ') ' + showValue(v, depth + 1)).join('\n')
      : '(empty array)'
  return r.type === '$' ? JSON.stringify(r.value) : r.value
}
function quote(value) {
  return /^[\w:.*-]+$/.test(value) ? value : JSON.stringify(value)
}
function record(r) {
  const line = el('div', undefined, 'record')
  const cmd = el('div')
  cmd.append(
    el('strong', r.args[0]),
    document.createTextNode(
      r.args
        .slice(1)
        .map((s) => ' ' + quote(s))
        .join(''),
    ),
  )
  const result = el(
    'div',
    showValue(r),
    'result' + (r.type === '-' ? ' error' : r.type === '$' ? ' string' : ''),
  )
  line.append(el('b', '›'), cmd, result)
  log.append(line)
}
function updateLog() {
  while (log.childElementCount > 100) log.firstChild.remove()
  log.scrollTop = log.scrollHeight
}
function fill(text) {
  input.value = text
  resize()
  input.focus()
  input.setSelectionRange(text.length, text.length)
}
function resize() {
  input.rows = Math.min(6, input.value.split('\n').length)
}
input.oninput = resize
async function request(op, command) {
  if (busy) return
  busy = true
  $('run').disabled = true
  $('reset').disabled = true
  try {
    const response = await fetch('/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Session': session },
      body: JSON.stringify({ command }),
      signal: AbortSignal.timeout(12000),
    })
    const data = await response.json()
    if (!response.ok) {
      if (response.status === 410 || response.status >= 500) setConnected(false)
      log.append(el('p', data.error, 'result error'))
      return
    }
    setConnected(true)
    session = data.id
    try {
      sessionStorage.setItem('myredis', session)
    } catch {}
    if (data.fresh) {
      log.replaceChildren()
      history = []
      cursor = 0
      expanded = undefined
      $('filter').value = ''
      log.append(el('p', '// Sample data loaded on the C++ server', 'note'))
    }
    if (data.results.length) {
      $('proto').textContent = 'RESP2 · ' + data.ms.toFixed(2) + ' ms'
      recent = data.results
      data.results.forEach(record)
      if (op === 'run') {
        history.push(command)
        if (history.length > 80) history.shift()
        cursor = history.length
        if (input.value.trim() === command) {
          input.value = ''
          resize()
        }
      }
    } else if (!log.childElementCount)
      log.append(el('p', '// Session restored. Try KEYS * to list your keys.', 'note'))
    keys = data.keys.map((item) => ({
      ...item,
      until: item.ttl < 0 ? null : Date.now() + (item.ttl + 1) * 1000,
    }))
    renderKeys()
  } catch {
    setConnected(false)
    log.append(el('p', 'Could not reach the engine. Reset the demo to reconnect.', 'result error'))
  } finally {
    busy = false
    $('run').disabled = !connected
    $('reset').disabled = false
    updateLog()
  }
}
function run(command = input.value.trim()) {
  if (!connected) {
    log.append(el('p', 'Reset the demo to reconnect.', 'result error'))
    updateLog()
    return
  }
  if (!busy && command) request('run', command)
}
$('run').onclick = () => {
  run()
  input.focus()
}
input.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    run()
  }
  if (
    (e.key === 'ArrowUp' && input.selectionStart <= input.value.split('\n')[0].length) ||
    (e.key === 'ArrowDown' && !input.value.slice(input.selectionEnd).includes('\n'))
  ) {
    e.preventDefault()
    cursor = Math.max(0, Math.min(history.length, cursor + (e.key === 'ArrowUp' ? -1 : 1)))
    fill(history[cursor] || '')
  }
}
$('clear').onclick = () => {
  log.replaceChildren()
  input.focus()
}
function toggle() {
  const full = document.querySelector('.console').classList.toggle('big')
  $('expand').title = full ? 'Restore console' : 'Expand console'
  $('expand').setAttribute('aria-label', $('expand').title)
  icon(full ? 'close' : 'expand', $('expand').firstElementChild)
  input.focus()
}
$('expand').onclick = toggle
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dialog.open && document.querySelector('.big')) toggle()
})
$('reset').onclick = () =>
  confirmAction(
    'Reset demo?',
    'Replace the keys and console history in this session with the original examples.',
    'Reset demo',
    () => {
      input.value = ''
      resize()
      request('reset')
    },
  )
$('refresh').onclick = () => request('open')
$('filter').oninput = renderKeys
function remaining(k) {
  return Math.max(0, Math.ceil((k.until - Date.now()) / 1000) - 1)
}
function renderKeys() {
  const root = $('keys')
  root.replaceChildren()
  const lists = keys.filter((k) => k.type === 'list').length
  const strings = keys.length - lists
  $('count').textContent = keys.length
  $('types').textContent =
    strings +
    ' string' +
    (strings === 1 ? '' : 's') +
    '  ·  ' +
    lists +
    ' list' +
    (lists === 1 ? '' : 's') +
    '  ·  ' +
    keys.filter((k) => k.until).length +
    ' expiring'
  keys.forEach((item, index) => {
    const { key, type, value, until } = item
    if (!key.toLowerCase().includes($('filter').value.toLowerCase())) return
    const open = expanded === key
    const row = action('', 'key' + (open ? ' active' : ''), () => {
      expanded = open ? undefined : key
      renderKeys()
      $('k' + index)?.focus({ preventScroll: true })
    })
    row.setAttribute('aria-expanded', open)
    row.id = 'k' + index
    const ttl = el('span', until ? remaining(item) + 's' : '∞', until ? 'ttl' : 'forever')
    ttl.title = until ? 'Seconds remaining' : 'No expiry'
    if (until) ttl.dataset.index = index
    const name = el('span', key || '""', 'name')
    name.title = key
    row.append(name, el('span', type, 'badge ' + type), ttl, icon('next'))
    root.append(row)
    if (open) {
      const detail = el('div', undefined, 'detail')
      const text =
        type === 'list'
          ? value.map((s, i) => i + '  ' + JSON.stringify(s)).join('\n')
          : JSON.stringify(value)
      detail.append(
        el('pre', text),
        action('Read', '', () =>
          run(type === 'list' ? 'LRANGE ' + quote(key) + ' 0 -1' : 'GET ' + quote(key)),
        ),
      )
      if (type === 'string' && !/[\r\n]/.test(key + value))
        detail.append(action('Edit', '', () => edit(key, value)))
      detail.append(
        action('Delete', 'bad', () =>
          confirmAction(
            'Delete key?',
            JSON.stringify(key) + ' will be removed from this session.',
            'Delete',
            () => run('DEL ' + quote(key)),
          ),
        ),
      )
      root.append(detail)
    }
  })
  if (!root.childElementCount)
    root.append(
      el('p', keys.length ? 'No matching keys.' : 'No keys yet. Add a key or run an example.', 'empty'),
    )
}
setInterval(() => {
  if (busy || !connected || document.hidden) return
  if (keys.some((k) => k.until && k.until <= Date.now())) {
    request('open')
    return
  }
  document
    .querySelectorAll('[data-index]')
    .forEach((node) => (node.textContent = remaining(keys[node.dataset.index]) + 's'))
}, 500)
function edit(key = '', value = '') {
  const editing = arguments.length > 0
  const form = el('form')
  function field(title, current, required = false) {
    const label = el('label', title)
    const box = el('input')
    box.value = current
    box.required = required
    box.maxLength = 512
    label.append(box)
    form.append(label)
    return box
  }
  const name = field('Key', key, !editing),
    val = field('String value', value),
    ttl = field('Expiry in seconds (optional)', '')
  name.readOnly = editing
  ttl.type = 'number'
  ttl.min = '1'
  ttl.max = '2147483647'
  form.append(
    el(
      'p',
      editing
        ? 'Leave expiry blank to remove the existing TTL.'
        : 'Use LPUSH or RPUSH in the console to create lists.',
    ),
    el('button', editing ? 'Save value' : 'Add key', 'run'),
  )
  name.oninput = () => name.setCustomValidity('')
  form.onsubmit = (e) => {
    e.preventDefault()
    if (!editing && keys.some((item) => item.key === name.value)) {
      name.setCustomValidity('This key already exists.')
      name.reportValidity()
      return
    }
    dialog.close()
    run('SET ' + quote(name.value) + ' ' + quote(val.value) + (ttl.value ? ' EX ' + ttl.value : ''))
  }
  modal(editing ? 'Edit string' : 'Add string', form)
}
$('add').onclick = () => edit()
$('wire').onclick = () => {
  modal(
    'RESP2 protocol',
    el('p', 'The latest run, as sent over TCP. Each visible \\r\\n marks a line ending.'),
  )
  if (!recent.length) content.append(el('p', 'Run a command to capture its frames.'))
  for (const item of recent) {
    const show = (s) => s.replaceAll('\r\n', '\\r\\n\n')
    content.append(
      el('strong', item.args[0]),
      el('pre', '→ Request\n' + show(item.request) + '\n← Reply\n' + show(item.reply)),
    )
  }
}
const examples = [
  ['count', 'Atomic counter', 'Increment a page view count', 'INCR page:views\nGET page:views'],
  ['clock', 'Expiring key', 'Watch a 30-second countdown', 'SET token active EX 30\nTTL token'],
  [
    'layers',
    'Transaction',
    'Queue and commit two writes',
    'MULTI\nSET order:42 paid\nRPUSH events order:42\nEXEC',
  ],
]
for (const [art, title, description, script] of examples) {
  const button = action('', 'example', () => {
    run(script)
    document.querySelector('.console').scrollIntoView({ block: 'nearest' })
  })
  const label = el('span', title)
  label.append(el('small', description))
  button.append(icon(art, el('i', undefined, 'art')), label, icon('play'))
  button.title = script
  $('examples').append(button)
}
$('guide').onclick = () => {
  modal(
    'Commands',
    el(
      'p',
      'Select a command to put an example in the console. Use double quotes for spaces. Submit up to 12 lines together, including the entire MULTI block.',
    ),
  )
  for (const [line, desc] of [
    ['PING', 'Check connection'],
    ['ECHO "hello"', 'Return text'],
    ['SET city Panipat', 'Write a string'],
    ['GET user:name', 'Read a string'],
    ['TYPE tasks', 'Check type'],
    ['KEYS *', 'List keys or use prefix*'],
    ['DBSIZE', 'Count all keys'],
    ['EXISTS tasks', 'Check existence'],
    ['DEL city', 'Delete keys'],
    ['INCR page:views', 'Add one'],
    ['DECR page:views', 'Subtract one'],
    ['INCRBY page:views 5', 'Add an integer'],
    ['SET token active EX 30', 'Write with expiry'],
    ['EXPIRE tasks 60', 'Set expiry'],
    ['TTL tasks', 'Seconds left, −1 permanent, −2 absent'],
    ['PERSIST tasks', 'Remove expiry'],
    ['LPUSH tasks plan', 'Prepend'],
    ['RPUSH tasks ship', 'Append'],
    ['LLEN tasks', 'List length'],
    ['LRANGE tasks 0 -1', 'Read a range'],
    ['LINDEX tasks -1', 'Read last item'],
    ['LPOP tasks', 'Remove first'],
    ['RPOP tasks', 'Remove last'],
    [examples[2][3], 'Commit a transaction'],
    ['MULTI\nDEL tasks\nDISCARD', 'Cancel a transaction'],
    ['WATCH tasks', 'Track writes'],
    ['UNWATCH', 'Clear watches'],
  ]) {
    const row = action('', 'guide', () => {
      dialog.close()
      fill(line)
    })
    row.append(el('code', line), el('span', desc))
    content.append(row)
  }
}
request('open')
