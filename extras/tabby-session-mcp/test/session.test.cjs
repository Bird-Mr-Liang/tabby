'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture.cjs')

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
