'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const net = require('node:net')
const { once } = require('node:events')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const { fixture } = require('./fixture.cjs')

test('real MCP stdio client and local IPC, revoke, new grant and release', { timeout: 15000 }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'))
    process.env.USERPROFILE = process.env.HOME = dir
    assert.equal(os.homedir(), dir)
    const { publish } = require('../bridge.cjs')
    const client = new Client({ name: 'local-test', version: '1' })
    t.after(async () => {
        await client.close()
        fs.rmdirSync(path.join(dir, '.tabby-session-mcp'))
        fs.rmdirSync(dir)
    })
    await client.connect(new StdioClientTransport({
        command: process.execPath, args: [path.resolve(__dirname, '../dist/server.cjs')],
        env: { USERPROFILE: dir, HOME: dir },
    }))
    async function invoke (name, args = {}) {
        const reply = await client.callTool({ name, arguments: args })
        if (reply.isError) throw Error(reply.content[0].text)
        return JSON.parse(reply.content[0].text)
    }
    async function share () {
        const pane = fixture('serial')
        await new Promise((resolve, reject) => {
            pane.grant.onClose = publish(pane.grant, resolve, reject)
        })
        return pane
    }
    assert.equal((await client.listTools()).tools.length, 5)
    assert.deepEqual(await invoke('list_sessions'), [])
    const { tab, grant, sent } = await share()
    const id = grant.id
    assert.deepEqual(await invoke('list_sessions'), [{ type: 'serial', id, cursor: 0 }])
    const address = process.platform === 'win32'
        ? '\\\\.\\pipe\\tabby-mcp-' + id : path.join(dir, '.tabby-session-mcp', id + '.sock')
    const socket = net.createConnection(address)
    socket.write(JSON.stringify({ op: 'send', token: 'invalid', args: { id, text: 'invalid' } }) + '\n')
    await once(socket, 'close')
    assert.deepEqual(sent, [])
    await invoke('send_input', { id, text: 'hello', enter: true })
    await invoke('send_key', { id, key: 'Tab' })
    assert.deepEqual(sent, ['hello\r', '\t'])
    const read = invoke('read_output', { id, waitMs: 1500 })
    setTimeout(() => tab.output$.emit('device reply'), 100)
    assert.equal((await read).output, 'device reply')
    const pending = invoke('read_output', { id, cursor: 12, waitMs: 1500 })
    setTimeout(() => grant.close(), 100)
    await assert.rejects(pending)
    const next = await share()
    assert.notEqual(id, next.grant.id)
    await assert.rejects(invoke('send_input', { id, text: 'stale' }))
    assert.deepEqual(next.sent, [])
    await invoke('release_session', { id: next.grant.id })
    assert.deepEqual(await invoke('list_sessions'), [])
})
