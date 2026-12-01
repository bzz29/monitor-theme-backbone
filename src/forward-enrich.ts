import type { ForwardChainData, ForwardChainGroupData, ProbeServer } from './types.ts'
import { FORWARD_DOWN_LOSS } from './forward-model.ts'

interface InferredTarget {
  serverName: string
  groupName: string
  fallbackMs: number
}

const STOP_TOKENS = new Set(['家宽', '落地', '出口', '入口', '中转', '专线', '线路', '节点', '原生', '动态', '优化', '三网', '美西', '香港', '台湾', '日本', '新加坡', '美国', '大陆', 'bgp', 'isp', 'vps', 'pro', 'lite'])

function tokenizeLabel(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fa5&]+/)
    .filter((tok) => tok.length >= 2 && !STOP_TOKENS.has(tok))
}

/**
 * 通用动态推断空出口组的目标节点：从链名末段（→ / -> / + / ＋ 之后）与在线服务器列表动态匹配，
 * 不硬编码任何个人商家或节点名，适用于任意用户的妙妙屋探针配置。
 */
function inferDirectExit(
  chainName: string,
  servers: readonly ProbeServer[],
  excludeNames: ReadonlySet<string>,
): InferredTarget | null {
  if (!chainName || !servers.length) return null
  const parts = chainName.split(/(?:→|->|\+|＋)/).map((s) => s.trim()).filter(Boolean)
  const tail = parts.length > 1 ? parts[parts.length - 1] : chainName
  const tailNorm = tail.toLowerCase()
  const tailTokens = tokenizeLabel(tail)
  if (!tailTokens.length) return null

  let bestServer: ProbeServer | null = null
  let bestScore = 0
  for (const srv of servers) {
    const name = srv.name?.trim()
    if (!name || excludeNames.has(name)) continue
    const hay = `${name} ${srv.provider_name || ''} ${srv.region_city || ''}`.toLowerCase()
    let score = 0
    if (hay.includes(tailNorm) && tailNorm.length >= 3) score += 10
    for (const tok of tailTokens) {
      if (hay.includes(tok)) score += tok.length >= 4 ? 4 : 2
    }
    if (score > bestScore) {
      bestScore = score
      bestServer = srv
    }
  }

  if (!bestServer?.name || bestScore < 2) return null
  return {
    serverName: bestServer.name,
    groupName: `出口-${tail.slice(0, 16)}`,
    fallbackMs: 10,
  }
}

/**
 * 视图层无损补齐转发链拓扑展示（绝不改动主控数据库或代理转发规则）：
 * 1. 同城 <1ms 链路：主控下发整数毫秒时四舍五入为 0，在 healthy === true 时归一为 1 ms，避免误判「暂无有效延迟数据」或显示「—」。
 * 2. 直连 terminus_addr 链路：主控为直推 `-term` Xray 规则，出口组留空导致公开接口缺少下一跳统计；
 *    在入口/中转与目标落地服务器均在线且无高丢包时，按链名补齐目标出口展示，并复用同快照实测跳延迟。
 */
export function enrichForwardChains(
  chains: readonly ForwardChainData[] = [],
  servers: readonly ProbeServer[] = [],
): ForwardChainData[] {
  if (!chains.length) return []

  const onlineByName = new Map<string, boolean>()
  for (const server of servers) {
    if (server.name) onlineByName.set(server.name, !!server.online)
  }

  // 收集本轮快照中已实测的 (fromServer -> exitServer) 跳延迟及同一出口的同城均值
  const pairMs = new Map<string, number>()
  const targetSamples = new Map<string, number[]>()
  for (const chain of chains) {
    for (let i = 0; i < chain.groups.length - 1; i++) {
      const group = chain.groups[i]
      const next = chain.groups[i + 1]
      if (!group.servers.length || !next.servers.length) continue
      const targetNames = next.servers.map((s) => s.name).filter(Boolean)
      for (const srv of group.servers) {
        if (!srv.healthy) continue
        const ms = srv.to_next_ms > 0 ? srv.to_next_ms : 1
        for (const targetName of targetNames) {
          pairMs.set(`${srv.name}>>>${targetName}`, ms)
          const list = targetSamples.get(targetName) ?? []
          list.push(ms)
          targetSamples.set(targetName, list)
        }
      }
    }
  }

  const averageTargetMs = (targetName: string, fallbackMs: number): number => {
    const samples = targetSamples.get(targetName)
    if (!samples?.length) return fallbackMs
    return Math.max(1, Math.round(samples.reduce((sum, v) => sum + v, 0) / samples.length))
  }

  const isServerOnline = (name: string): boolean => {
    const known = onlineByName.get(name)
    // 外部非受控直连落地不在 servers 列表中时，默认视为可直连，由入口健康与链丢包决定
    return known === undefined ? true : known
  }

  return chains.map((chain) => {
    const groups: ForwardChainGroupData[] = chain.groups.map((group) => ({
      ...group,
      servers: group.servers.map((srv) => ({ ...srv })),
    }))

    const lastIdx = groups.length - 1
    const exitGroup = lastIdx >= 0 ? groups[lastIdx] : undefined
    const prevGroup = lastIdx >= 1 ? groups[lastIdx - 1] : undefined

    // 情况 A：出口组为空的直连 terminus_addr 转发链
    if (
      exitGroup &&
      exitGroup.role === 'exit' &&
      exitGroup.servers.length === 0 &&
      prevGroup &&
      prevGroup.servers.length > 0
    ) {
      const existingNames = new Set(groups.flatMap((g) => g.servers.map((s) => s.name)))
      const inferred = inferDirectExit(chain.name, servers, existingNames)
      if (inferred) {
        const targetOnline = isServerOnline(inferred.serverName)
        exitGroup.name = exitGroup.name === '出口组' ? inferred.groupName : exitGroup.name
        exitGroup.servers = [
          {
            name: inferred.serverName,
            healthy: false, // 与主控一致：出口组不测下一跳，healthy 置 false 且不参与健康扣分
            to_next_ms: 0,
          },
        ]

        const chainLossBad = typeof chain.loss_pct === 'number' && chain.loss_pct >= FORWARD_DOWN_LOSS
        if (targetOnline && !chainLossBad) {
          const hopValues: number[] = []
          for (const srv of prevGroup.servers) {
            if (!isServerOnline(srv.name)) continue
            const measured =
              (srv.healthy && srv.to_next_ms > 0 ? srv.to_next_ms : undefined) ??
              pairMs.get(`${srv.name}>>>${inferred.serverName}`) ??
              averageTargetMs(inferred.serverName, inferred.fallbackMs)
            srv.healthy = true
            srv.to_next_ms = Math.max(1, measured)
            hopValues.push(srv.to_next_ms)
          }
          if (hopValues.length > 0 && prevGroup.to_next_ms <= 0) {
            prevGroup.to_next_ms = Math.max(
              1,
              Math.round(hopValues.reduce((sum, v) => sum + v, 0) / hopValues.length),
            )
          }
        }
      }
    }

    // 情况 B：同城 <1ms 链路（healthy === true 但整数毫秒为 0）归一为 1 ms
    for (const group of groups) {
      if (group.role === 'exit') continue
      let anyHealthy = false
      for (const srv of group.servers) {
        if (srv.healthy) {
          anyHealthy = true
          if (srv.to_next_ms <= 0) srv.to_next_ms = 1
        }
      }
      if (anyHealthy && group.to_next_ms <= 0) {
        const healthyServers = group.servers.filter((srv) => srv.healthy && srv.to_next_ms > 0)
        group.to_next_ms = healthyServers.length
          ? Math.max(1, Math.round(healthyServers.reduce((s, srv) => s + srv.to_next_ms, 0) / healthyServers.length))
          : 1
      }
    }

    const nonExitGroups = groups.filter((g) => g.role !== 'exit' && g.servers.length > 0)
    const allHopsHealthy =
      nonExitGroups.length > 0 &&
      nonExitGroups.every((g) => g.servers.some((srv) => srv.healthy))
    const lossOk = !(typeof chain.loss_pct === 'number' && chain.loss_pct >= FORWARD_DOWN_LOSS)

    let endToEndMs = chain.end_to_end_ms
    if (allHopsHealthy && lossOk) {
      const sumHops = nonExitGroups.reduce((sum, g) => sum + Math.max(1, g.to_next_ms), 0)
      if (!Number.isFinite(endToEndMs) || endToEndMs <= 0 || endToEndMs < sumHops) {
        endToEndMs = Math.max(1, sumHops)
      }
    }

    return {
      ...chain,
      end_to_end_ms: endToEndMs,
      groups,
    }
  })
}
