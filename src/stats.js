import { useLayoutEffect } from 'react'
import { formatCacheHitPercent, formatTokens } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/token-format.ts'

// Codex 和 ACP 提供模型调用次数。原生 DSH 只统计已结束的步骤，两者不能混用。
function activityText(codex, native, t) {
  if (codex) return t(codex.calls ? 'calls' : 'turns', { turns: codex.byTurn.size, calls: codex.calls })
  if (native?.steps) return t('steps', native)
}

function usageText(usage, t) {
  if (!usage) return
  const { uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = usage
  // DSH 提供互斥的输入分桶。没有缓存明细的来源只提供合计和输出。
  const total = usage.totalTokens ?? uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
  if (!total) return
  const tokens = formatTokens(total, t)
  const hit = cacheReadTokens == null ? null : formatCacheHitPercent(cacheReadTokens, total - outputTokens)
  return hit == null ? tokens : tokens + ' · ' + hit + '%'
}

/** 只给当前输入卡的统计栏提供短读数，按钮、图标、读屏名称和浮卡都由原组件维护。 */
export function useStatReadings(anchor, useProjection, t) {
  const activity = activityText(useProjection('codexStats'), useProjection('sessionStats'), t)
  const usage = usageText(useProjection('tokenUsage'), t)
  useLayoutEffect(() => {
    const dock = anchor.current.closest('[data-composer-card]')?.nextElementSibling
    if (!dock?.matches('[data-composer-dock]')) return
    if (activity) dock.style.setProperty('--dsm-activity', JSON.stringify(activity))
    if (usage) dock.style.setProperty('--dsm-usage', JSON.stringify(usage))
    return () => {
      dock.style.removeProperty('--dsm-activity')
      dock.style.removeProperty('--dsm-usage')
    }
  }, [anchor, activity, usage])
}
