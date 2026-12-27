'use strict'

const net = require('node:net')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomBytes } = require('node:crypto')

const root = path.join(os.homedir(), '.tabby-session-mcp')
const valid = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const file = id => path.join(root, id + '.json')
const endpoint = id => process.platform === 'win32'
    ? '\\\\.\\pipe\\tabby-mcp-' + id
    : path.join(root, id + '.sock')

// One bounded newline-delimited JSON frame per local connection.
function receive (socket, limit, handle) {
    let frame = ''
    let done = false
    socket.setEncoding('utf8')
    socket.setTimeout(2500, () => socket.destroy())
    socket.on('data', data => {
        if (done) return
        frame += data
        if (frame.length > limit) return socket.destroy()
        if (!frame.includes('\n')) return
        done = true
        try {
            handle(JSON.parse(frame))
        } catch {
            socket.destroy()
        }
    })
}

function publish (grant, ready, failed) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    const token = randomBytes(32).toString('hex')
    let published = false
    let stopped = false
    const server = net.createServer(socket => {
        socket.on('error', () => socket.destroy())
        receive(socket, 16384, message => {
            if (message?.token !== token) return socket.destroy()
            let response
            try {
                response = { result: grant.request(message.op, message.args) }
            } catch (e) {
                response = { error: e.message }
            }
            socket.end(JSON.stringify(response) + '\n')
        })
    })
    server.maxConnections = 8
    server.on('error', () => { if (!stopped) failed() })
    server.listen(endpoint(grant.id), () => {
        if (stopped) return server.close()
        try {
            fs.writeFileSync(file(grant.id), JSON.stringify({ token }), { flag: 'wx', mode: 0o600 })
            published = true
            ready()
        } catch {
            failed()
        }
    })
    return () => {
        stopped = true
        server.close()
        if (published) {
            try { fs.unlinkSync(file(grant.id)) } catch { /* stale markers cannot grant access */ }
        }
    }
}

async function call (op, args) {
    if (!valid(args.id)) throw Error('Invalid session ID')
    let token
    try {
        token = JSON.parse(await fs.promises.readFile(file(args.id), 'utf8')).token
    } catch {
        throw Error('Session no longer shared')
    }
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(endpoint(args.id))
        const fail = () => reject(Error('Tabby disconnected. Check session state before retrying.'))
        socket.once('error', fail)
        socket.once('close', fail)
        socket.once('connect', () => socket.write(JSON.stringify({ token, op, args }) + '\n'))
        receive(socket, 131072, reply => {
            socket.destroy()
            if (reply.error) reject(Error(reply.error))
            else resolve(reply.result)
        })
    })
}

async function list () {
    let names
    try {
        names = await fs.promises.readdir(root)
    } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
    }
    const sessions = await Promise.all(names.filter(name => /^[a-f0-9]{32}\.json$/.test(name))
        .map(name => call('info', { id: name.slice(0, 32) }).catch(() => null)))
    return sessions.filter(Boolean)
}

module.exports = { publish, call, list }
