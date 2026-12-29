import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { installMobileEnter } from './enter.js'

/** Global Terminal 挂在 main 同级。只订阅它的开关和数量，沿用原按钮的终端选择逻辑。 */
function Terminal({ anchor, label, onOpen }) {
  const [entry, setEntry] = useState(null)
  useLayoutEffect(() => {
    const root = anchor.current.closest('[data-slot="main"]')?.parentElement
    if (!root) return
    const observer = new MutationObserver(read)
    function read() {
      observer.disconnect()
      observer.observe(root, { childList: true })
      const terminal = root.querySelector(':scope > .dgt')
      // 展开的终端会持续输出。无需观察屏幕节点，只追踪面板开合与折叠开关。
      if (terminal) observer.observe(terminal, { childList: true, attributes: true, attributeFilter: ['data-open'] })
      const button = terminal?.querySelector(':scope > .dgt-bar > button[aria-expanded="false"]')
      if (button) observer.observe(button, { attributes: true, attributeFilter: ['aria-label', 'disabled'] })
      const count = button?.getAttribute('aria-label')?.match(/\(\d+\)/)?.[0]
      setEntry(button ? { button, count } : null)
    }
    read()
    return () => observer.disconnect()
  }, [anchor])
  if (!entry) return null
  return <Button size="sm" variant="ghost" disabled={entry.button.disabled} data-dsm-terminal=""
    onClick={() => { entry.button.click(); onOpen() }}>{label} {entry.count}</Button>
}

/** 诊断按钮的轨道在会话外。只把主输入区的上沿传给浮层，原生拖动仍按轨道长度计算。 */
function reserveComposer(anchor) {
  const seat = anchor.closest('[data-composer-seat]')
  const overlay = document.querySelector('[data-shell-overlay]')
  if (!seat || !overlay || !seat.closest('[data-conversation-variant="main"]')) return
  const update = () => {
    const { top, height } = seat.getBoundingClientRect()
    overlay.toggleAttribute('data-dsm-composer', height > 0)
    overlay.style.setProperty('--dsm-composer-top', top + 'px')
  }
  const observer = new ResizeObserver(update)
  observer.observe(seat)
  observer.observe(seat.parentElement)
  update()
  return () => {
    observer.disconnect()
    overlay.removeAttribute('data-dsm-composer')
    overlay.style.removeProperty('--dsm-composer-top')
  }
}

/** 展开时仍使用原 Slot 和原编辑器，避免更换视图丢掉输入法组合、草稿和焦点。 */
export function Tools({ t, input }) {
  const anchor = useRef(null)
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => reserveComposer(anchor.current), [])
  useLayoutEffect(() => installMobileEnter(input), [input])
  return <span ref={anchor} data-dsm-tools={expanded}>
    <Button size="sm" variant="ghost" aria-expanded={expanded} aria-label={t('tools')}
      onMouseDown={event => event.preventDefault()} onClick={() => setExpanded(value => !value)}>
      <span className="dsm-ellipsis" aria-hidden="true">⋯</span>
    </Button>
    {expanded && <Terminal anchor={anchor} label={t('terminal')} onOpen={() => setExpanded(false)} />}
  </span>
}
