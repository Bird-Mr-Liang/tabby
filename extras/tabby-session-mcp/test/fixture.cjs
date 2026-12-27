const { Grant } = require('../session.cjs')

function stream () {
    const listeners = new Set()
    return {
        subscribe (fn) {
            listeners.add(fn)
            return { unsubscribe: () => listeners.delete(fn) }
        },
        emit (data) { listeners.forEach(fn => fn(data)) },
        get count () { return listeners.size },
    }
}

function fixture (type = 'ssh', options = {}) {
    const tab = {
        profile: { type, options }, hasFocus: true, enablePassthrough: true,
        session: { open: true, closed$: stream(), destroyed$: stream() },
        output$: stream(), sessionChanged$: stream(), blurred$: stream(), destroyed$: stream(),
    }
    const sent = []
    const shown = []
    tab.output$.emit('not shared')
    const grant = new Grant(tab, data => sent.push(data), value => shown.push(value), () => {})
    const request = (op, args = {}) => grant.request(op, { id: grant.id, ...args })
    return { tab, grant, sent, shown, request }
}

module.exports = { fixture }
