'use strict'

const { randomBytes } = require('node:crypto')
const { stripVTControlCharacters } = require('node:util')
const { win32 } = require('node:path')

function sessionType (profile) {
    if (profile?.type === 'ssh' || profile?.type === 'serial') return profile.type
    if (profile?.type !== 'local') return null
    const options = profile.options
    const executable = value => typeof value === 'string'
        ? win32.basename(value.trim().replace(/^"(.+)"$/, '$1')).toLowerCase()
        : ''
    let command = executable(options?.command)
    // Tabby may wrap a local profile in its UAC helper before attaching the decorator.
    if (command === 'uac.exe' && options.runAsAdministrator) command = executable(options.args?.[0])
    if (/^cmd(?:\.exe)?$/.test(command)) return 'cmd'
    if (/^(?:powershell|pwsh)(?:\.exe)?$/.test(command)) return 'powershell'
    return null
}

// ConPTY requests a cursor-position report after commands. xterm sends the
// reply through the same input channel as typing and focus notifications.
function isTerminalReport (data) {
    return /^\x1b\[(?:[IO]|\??[0-9]{1,5};[0-9]{1,5}R)$/.test(data.toString())
}

const keys = Object.freeze({
    Enter: '\r', Tab: '\t', Escape: '\x1b', Backspace: '\x7f',
    'Ctrl+C': '\x03', 'Ctrl+D': '\x04',
    Up: '\x1b[A', Down: '\x1b[B', Left: '\x1b[D', Right: '\x1b[C',
})
const capacity = 65536
const page = 16384

function encode (args) {
    if (Object.hasOwn(args, 'key')) {
        if (typeof args.key !== 'string' || !Object.hasOwn(keys, args.key) ||
            'text' in args || 'enter' in args) throw Error('Invalid key')
        return { data: keys[args.key], display: '[' + args.key + ']' }
    }
    if (typeof args.text !== 'string' || !args.text.length || args.text.length > 2048 ||
        /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(args.text) ||
        ('enter' in args && typeof args.enter !== 'boolean')) {
        throw Error('Expected a single printable line, 1–2048 characters')
    }
    return {
        data: args.text + (args.enter ? '\r' : ''),
        display: JSON.stringify(args.text) + (args.enter ? ' ↵' : ''),
    }
}

// A grant is tied to the actual session object, never the currently selected tab.
class Grant {
    constructor (tab, send, display, onClose) {
        this.id = randomBytes(16).toString('hex')
        this.tab = tab
        this.type = sessionType(tab.profile)
        this.session = tab.session
        this.send = send
        this.display = display
        this.onClose = onClose
        this.buffer = ''
        this.cursor = 0
        this.active = true
        this.subs = []
        this.check()
        const stop = () => this.close()
        for (const stream of [tab.sessionChanged$, tab.blurred$, tab.destroyed$, this.session.closed$, this.session.destroyed$]) {
            this.subs.push(stream.subscribe(stop))
        }
        this.subs.push(tab.output$.subscribe(data => {
            if (!this.active) return
            this.cursor += data.length
            this.buffer = (this.buffer + data).slice(-capacity)
        }))
    }

    close () {
        if (!this.active) return
        this.active = false
        for (const sub of this.subs) sub.unsubscribe()
        this.buffer = ''
        this.onClose()
    }

    check () {
        if (!this.active || !this.type || sessionType(this.tab.profile) !== this.type ||
            !this.tab.hasFocus || !this.session?.open || this.session.ptyClosed ||
            this.tab.session !== this.session || !this.tab.enablePassthrough ||
            this.tab.parent?._allFocusMode || this.tab.activeKIPrompt) {
            this.close()
            throw Error('Session unavailable. Select a connected, single pane and share again.')
        }
    }

    request (op, args) {
        this.check()
        if (args.id !== this.id) throw Error('Expired session ID')
        if (op === 'info') return { id: this.id, type: this.type, cursor: this.cursor }
        if (op === 'read') {
            const cursor = args.cursor ?? 0
            if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.cursor) throw Error('Invalid cursor')
            const first = this.cursor - this.buffer.length
            let start = Math.max(cursor, first) - first
            if (/[\uDC00-\uDFFF]/.test(this.buffer.charAt(start))) start++
            let end = Math.min(start + page, this.buffer.length)
            if (/[\uD800-\uDBFF]/.test(this.buffer.charAt(end - 1)) && end < this.buffer.length) end--
            return {
                output: stripVTControlCharacters(this.buffer.slice(start, end)),
                cursor: first + end, truncated: cursor < first, more: end < this.buffer.length,
            }
        }
        if (op === 'send') {
            const { data, display } = encode(args)
            const cursor = this.cursor
            // No asynchronous queue between the final permission check and send.
            this.check()
            this.send(data)
            this.display(display)
            return { sent: true, cursor }
        }
        if (op === 'release') {
            this.close()
            return { released: true }
        }
        throw Error('Unknown operation')
    }
}

module.exports = { Grant, keys, sessionType, isTerminalReport }
