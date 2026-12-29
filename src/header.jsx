import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

/** 直接展开原生标签行，保留插件视图、固定状态和 DSH 自己的溢出菜单。 */
export function Header({ t }) {
  const ref = useRef(null)
  const [view, setView] = useState(null)
  const [panel, setPanel] = useState('')
  useLayoutEffect(() => {
    const header = ref.current.closest('header')
    const update = () => {
      const tabs = header.querySelector('[data-conversation-tabs]')
      setView(tabs ? tabs.querySelector('[aria-selected="true"]')?.textContent || t('views') : null)
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(header, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['aria-selected'] })
    const select = event => {
      if (event.target.closest('[data-conversation-tabs] [role="tab"]')) setPanel('')
    }
    header.addEventListener('click', select)
    return () => { observer.disconnect(); header.removeEventListener('click', select) }
  }, [t])
  function toggle(key) {
    setPanel(current => current === key ? '' : key)
  }
  return <span ref={ref} data-dsm-header={panel}>
    {view && <Button size="sm" variant="ghost" aria-label={t('views') + ' · ' + view}
      aria-expanded={panel === 'views'} onClick={() => toggle('views')}>
      <span className="dsm-view">{view}</span>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </Button>}
    <Button size="sm" variant="ghost" aria-label={t('actions')} aria-expanded={panel === 'actions'}
      onClick={() => toggle('actions')}><span className="dsm-ellipsis" aria-hidden="true">⋯</span></Button>
  </span>
}
