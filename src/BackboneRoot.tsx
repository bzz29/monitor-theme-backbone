// The Backbone branch of the original multi-theme App.tsx, on its own: the
// fleet view plus the per-server detail overlay addressed by #/server/<index>.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useProbe } from './use-probe'
import { ProbeHistoryDaysContext } from './use-probe-range'
import { StaleDataBanner } from './StaleDataBanner'

const BackboneApp = lazy(() => import('./backbone/BackboneApp'))
const BackboneServerDetail = lazy(() => import('./backbone/BackboneServerDetail'))

const readDetailIndex = (): number | null => {
  const match = /^#\/server\/(\d+)$/.exec(window.location.hash)
  return match ? Number(match[1]) : null
}

export function BackboneRoot() {
  const { data, error, updatedAt, fromSnapshot } = useProbe()
  const [detailIndex, setDetailIndex] = useState<number | null>(readDetailIndex)
  const scrollRef = useRef(0)

  useEffect(() => {
    const onHashChange = () => {
      const next = readDetailIndex()
      if (next !== null) {
        scrollRef.current = window.scrollY
        window.scrollTo(0, 0)
      } else {
        window.scrollTo(0, scrollRef.current)
      }
      setDetailIndex(next)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const closeDetail = useCallback(() => {
    history.replaceState(null, '', window.location.pathname + window.location.search)
    setDetailIndex(null)
    window.scrollTo(0, scrollRef.current)
  }, [])

  if (!data) {
    return (
      <main className="center">
        {error ? `无法读取节点数据：${error}` : '正在加载…'}
      </main>
    )
  }

  const servers = data.servers || []
  return (
    <ProbeHistoryDaysContext.Provider value={data.history_days}>
      <StaleDataBanner error={error} updatedAt={updatedAt} fromSnapshot={fromSnapshot} />
      <Suspense fallback={<main className="center">正在加载光缆拓扑主题…</main>}>
        <BackboneApp data={data} error={error} updatedAt={updatedAt} fromSnapshot={fromSnapshot} />
        {detailIndex !== null && servers[detailIndex] && (
          <BackboneServerDetail
            key={detailIndex}
            servers={servers}
            forward={data.forward}
            index={detailIndex}
            onSelectIndex={(next) => { location.hash = `#/server/${next}` }}
            onClose={closeDetail}
          />
        )}
      </Suspense>
    </ProbeHistoryDaysContext.Provider>
  )
}
