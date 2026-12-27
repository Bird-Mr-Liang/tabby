'use strict'

const { Injectable, NgModule } = require('@angular/core')
const { TerminalDecorator } = require('tabby-terminal')
const { Grant, sessionType, isTerminalReport } = require('./session.cjs')
const { publish } = require('./bridge.cjs')

function attachPanel (tab) {
    const local = tab.profile.type === 'local'
    const shell = sessionType(tab.profile) === 'cmd' ? 'CMD' : 'PowerShell'
    const host = tab.element.nativeElement
    const panel = document.createElement('div')
    panel.className = 'tabby-session-mcp'
    panel.style.cssText = 'flex:none;background:#16202c;color:#e3eef9;border-top:1px solid #33465c;font:13px/1.5 "Segoe UI",sans-serif;user-select:text'
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:5px 10px;flex-wrap:wrap'
    function button (label) {
        const el = document.createElement('button')
        el.type = 'button'
        el.textContent = label
        el.style.cssText = 'border:none;border-radius:5px;padding:4px 10px;background:#29425a;color:white;cursor:pointer'
        return el
    }
    const toggle = button('共享给 AI')
    const status = document.createElement('span')
    const last = document.createElement('code')
    last.style.cssText = 'flex:1;min-width:40px;color:#bbe7ee;white-space:pre;overflow:hidden;text-overflow:ellipsis;direction:ltr;unicode-bidi:isolate'
    const expand = button('记录')
    const log = document.createElement('div')
    log.style.cssText = 'max-height:130px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:2px 12px 8px;font:13px/1.5 Consolas,monospace;direction:ltr;unicode-bidi:isolate'
    log.hidden = true
    expand.hidden = true
    row.append(toggle, status, last, expand)
    panel.append(row, log)
    host.append(panel)

    let grant
    let stop
    let armed = false
    let timer
    function idle (message = local ? shell + ' · 未共享' : 'MCP · 未共享') {
        clearTimeout(timer)
        armed = false
        toggle.textContent = '共享给 AI'
        toggle.style.background = '#236253'
        status.textContent = message
        status.style.color = '#b2c7db'
    }
    idle()
    function revoke () {
        grant?.close()
        if (armed) idle()
    }
    function display (value) {
        const line = document.createElement('div')
        line.textContent = new Date().toLocaleTimeString() + '  AI → ' + value
        log.append(line)
        if (log.childElementCount > 50) log.firstChild.remove()
        last.textContent = last.title = 'AI → ' + value
        expand.hidden = false
        log.scrollTop = log.scrollHeight
    }
    expand.onclick = () => {
        log.hidden = !log.hidden
        expand.textContent = log.hidden ? '记录' : '收起'
        log.scrollTop = log.scrollHeight
        tab.frontend?.focus()
    }
    toggle.onclick = () => {
        tab.frontend?.focus()
        if (grant) return revoke()
        if (!tab.session?.open || tab.session.ptyClosed || !tab.hasFocus) return idle('请先选中已连接的终端')
        if (!armed) {
            armed = true
            toggle.textContent = '确认共享'
            status.textContent = local
                ? '本机 MCP 可读取后续输出，并以当前窗口权限执行命令（包括管理员权限）。'
                : '允许本机 MCP 读取后续输出并发送按键。输入密码前请接管。'
            if (local) {
                status.style.color = '#ffd28d'
                if (tab.profile.options.runAsAdministrator) toggle.textContent = '确认共享管理员终端'
            }
            timer = setTimeout(idle, 8000)
            return
        }
        clearTimeout(timer)
        armed = false
        try {
            grant = new Grant(tab, data => original.call(tab, data), display, () => {
                stop?.()
                stop = undefined
                grant = undefined
                idle('已接管 · AI 已断开')
            })
            log.replaceChildren()
            log.hidden = expand.hidden = true
            expand.textContent = '记录'
            last.textContent = last.title = ''
            toggle.textContent = '立即接管'
            toggle.style.background = '#ad3f36'
            status.textContent = '正在共享…'
            status.style.color = '#7ee0c4'
            stop = publish(grant, () => {
                status.textContent = 'AI 可读写 · ' + grant.id.slice(0, 6)
            }, () => {
                revoke()
                idle('本地 MCP 通道启动失败')
            })
        } catch {
            revoke()
            idle('无法共享，请检查连接并退出多窗同步输入')
        }
    }

    // Tabby also calls sendInput directly for menu paste and hotkeys.
    const original = tab.sendInput
    function manualInput (data) {
        if (!isTerminalReport(data)) revoke()
        return original.call(tab, data)
    }
    tab.sendInput = manualInput
    const events = ['keydown', 'paste', 'compositionstart', 'drop']
    for (const name of events) host.addEventListener(name, revoke, true)
    const reset = () => {
        revoke()
        log.replaceChildren()
        log.hidden = expand.hidden = true
        last.textContent = last.title = ''
        idle()
    }
    const subs = [tab.sessionChanged$.subscribe(reset), tab.blurred$.subscribe(revoke)]
    window.addEventListener('beforeunload', revoke)
    return () => {
        revoke()
        window.removeEventListener('beforeunload', revoke)
        for (const name of events) host.removeEventListener(name, revoke, true)
        for (const sub of subs) sub.unsubscribe()
        if (tab.sendInput === manualInput) tab.sendInput = original
        panel.remove()
    }
}

class SessionDecorator extends TerminalDecorator {
    panels = new WeakMap()
    attach (tab) {
        if (!sessionType(tab.profile) || this.panels.has(tab)) return
        this.panels.set(tab, attachPanel(tab))
    }
    detach (tab) {
        this.panels.get(tab)?.()
        this.panels.delete(tab)
        super.detach(tab)
    }
}
Injectable()(SessionDecorator)

class SessionMCPModule {}
NgModule({
    providers: [{ provide: TerminalDecorator, useClass: SessionDecorator, multi: true }],
})(SessionMCPModule)
exports.default = SessionMCPModule
