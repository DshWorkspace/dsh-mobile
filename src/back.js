import { closeTopModal, modalSelector } from '@deepseek-ai/dsh-client-ui-primitives'

// 与 DSH 的弹层顺序一致。排除收起后仍挂载的抽屉、隐藏面板及失活页面。
function foreground(selector) {
  return Array.from(document.querySelectorAll(selector)).findLast(node =>
    !node.closest('[inert], [aria-hidden="true"]') && node.getClientRects().length &&
    getComputedStyle(node).visibility === 'visible')
}

/** 只询问前景控件。普通会话里连续两次 Escape 会停止生成，不能向整页试发。 */
function dismissPopup(popup, inputFor) {
  if (popup.matches('[data-shortcut-modal="sidebar"]')) {
    closeTopModal(document)
    return true
  }
  if (popup.closest('[data-trigger-menu]')) {
    // @、斜杠和附件候选由编辑器持有，焦点不一定落在列表中。
    const id = popup.closest('[data-composer-session]')?.dataset.composerSession
    return id != null && inputFor(id)?.arbitrate('escape', false) === 'consumed'
  }
  // 让原控件决定退回子菜单还是关闭弹层。
  const target = popup.contains(document.activeElement) ? document.activeElement : popup
  return !target.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
  }))
}

/** 客户端在事件派发结束后立即读取取消状态。一次返回只消费一层。 */
export function installBack(inputFor) {
  function onBack(event) {
    if (event.defaultPrevented) return
    const popup = foreground(`${modalSelector}, [data-model-menu], [role="listbox"]`)
    if (popup) {
      if (dismissPopup(popup, inputFor)) event.preventDefault()
      return
    }
    const toggle = foreground('[data-dsm-header] button[aria-expanded="true"], [data-dsm-tools] > button[aria-expanded="true"]')
    if (toggle) {
      toggle.click()
      event.preventDefault()
    }
  }
  window.addEventListener('dsh:back', onBack)
  return () => window.removeEventListener('dsh:back', onBack)
}
