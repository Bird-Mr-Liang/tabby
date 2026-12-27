'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture.cjs')
const { sessionType, isTerminalReport } = require('../session.cjs')

test('ConPTY cursor replies keep sharing, manual input still revokes', () => {
    for (const response of ['\x1b[I', '\x1b[O', '\x1b[7;49R', '\x1b[?12;1R']) {
        assert.equal(isTerminalReport(Buffer.from(response)), true)
    }
    for (const data of ['x', '\r', '\x03', '\x1b[A', '\x1b[7;49Rx', '\x1b[7;49R\r']) {
        assert.equal(isTerminalReport(data), false)
    }
})

for (const [command, type] of [
    ['CMD.EXE', 'cmd'],
    ['C:\\Windows\\System32\\cmd.exe', 'cmd'],
    ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe"', 'powershell'],
    ['C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', 'powershell'],
    ['pwsh', 'powershell'],
]) {
    test('share existing local terminal ' + command, () => {
        const { request, tab, sent } = fixture('local', { command })
        assert.equal(request('info').type, type)
        request('send', { text: 'echo hello', enter: true })
        assert.deepEqual(sent, ['echo hello\r'])
        tab.output$.emit('hello\r\n')
        assert.equal(request('read').output, 'hello\r\n')
        tab.session.ptyClosed = true
        assert.throws(() => request('send', { key: 'Enter' }))
        assert.equal(sent.length, 1)
    })
}

test('only allow supported local executables, including Tabby UAC wrappers', () => {
    const local = options => sessionType({ type: 'local', options })
    for (const command of ['bash.exe', 'wsl.exe', 'custom-cmd.exe', 'cmd.exe /k', null, 'python.exe']) {
        assert.equal(local({ command, shellType: 'cmd' }), null)
        assert.throws(() => fixture('local', { command }))
    }
    const wrapper = { command: 'C:\\Tabby\\UAC.exe', args: ['powershell.exe'] }
    assert.equal(local(wrapper), null)
    assert.equal(local({ ...wrapper, runAsAdministrator: true }), 'powershell')
    assert.equal(sessionType({ type: 'telnet', options: { command: 'cmd.exe' } }), null)
})

test('switching local shell type does not transfer the old grant', () => {
    const { request, tab, sent } = fixture('local', { command: 'cmd' })
    tab.profile.options.command = 'pwsh.exe'
    assert.throws(() => request('send', { text: 'echo test' }))
    assert.deepEqual(sent, [])
})

test('SSH sends once and displays text even without echo', () => {
    const { request, tab, sent, shown } = fixture()
    assert.equal(request('read').output, '')
    tab.output$.emit('prompt> ')
    const { cursor } = request('send', { text: '你好', enter: true })
    assert.deepEqual(sent, ['你好\r'])
    assert.deepEqual(shown, ['"你好" ↵'])
    tab.output$.emit('\x1b[32mOK\x1b[0m\r\n')
    const result = request('read', { cursor })
    assert.equal(result.output, 'OK\r\n')
    assert.equal(request('read', { cursor: result.cursor }).output, '')
})

test('serial sends original input through Tabby, including special keys', () => {
    const { request, sent, shown } = fixture('serial')
    request('send', { text: 'AT' })
    request('send', { key: 'Enter' })
    request('send', { key: 'Ctrl+C' })
    assert.deepEqual(sent, ['AT', '\r', '\x03'])
    assert.deepEqual(shown, ['"AT"', '[Enter]', '[Ctrl+C]'])
})

test('rejects wrong session, hidden controls, bidi, mixed fields and oversized writes', () => {
    const { request, sent } = fixture()
    for (const args of [
        { id: 'old', text: 'ok' }, { text: 'a\nb' }, { text: 'a\rb' }, { text: '\x1b[A' },
        { text: '\u202eabc' }, { text: 'abc', key: 'Enter' }, { text: 'x'.repeat(2049) },
        { text: 'ok', enter: 'yes' }, { key: '__proto__' }, { key: 'toString' },
    ]) assert.throws(() => request('send', args))
    assert.deepEqual(sent, [])
    assert.throws(() => request('read', { cursor: -1 }))
    assert.throws(() => request('read', { cursor: 1 }))
})

for (const [name, revoke] of Object.entries({
    blur: t => t.blurred$.emit(),
    closed: t => t.session.closed$.emit(),
    reconnect: t => t.sessionChanged$.emit(),
    destroy: t => t.destroyed$.emit(),
    replacement: t => { t.session = { open: true } },
    broadcast: t => { t.parent = { _allFocusMode: true } },
    transfer: t => { t.enablePassthrough = false },
    authentication: t => { t.activeKIPrompt = {} },
})) {
    test(name + ' blocks queued sends and clears the buffer', async () => {
        const { request, tab, sent, grant } = fixture()
        tab.output$.emit('sensitive')
        const pending = Promise.resolve().then(() => request('send', { text: 'late' }))
        revoke(tab)
        await assert.rejects(pending)
        assert.throws(() => request('read'))
        assert.deepEqual(sent, [])
        assert.equal(grant.buffer, '')
        assert.equal(tab.output$.count, 0)
    })
}

test('bounded output warns on overflow and paginates without splitting emoji', () => {
    const { request, tab } = fixture()
    const text = 'a'.repeat(16383) + '😄' + 'b'.repeat(49151)
    tab.output$.emit('excess' + text)
    let result = request('read')
    assert.ok(result.truncated)
    assert.equal(result.output.length, 16383)
    let got = result.output
    while (result.more) {
        result = request('read', { cursor: result.cursor })
        got += result.output
    }
    assert.equal(got, text)
})
