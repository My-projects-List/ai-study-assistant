import { useState, useEffect, useRef } from 'react'
import { Loader2, ChevronUp, ChevronDown, Check, X, Clock } from 'lucide-react'

interface BulkJob {
  folder: string
  status: string
  done: number
  total: number
  failed: number
  phase: number
  phase_label: string
  current_batch: string[]
  recent_done: string[]
  pending_names: string[]
  avg_secs: number | null
  eta_secs: number | null
  cached_count: number  // files with 7-tab cache (may still need sources)
  elapsed_secs: number | null  // seconds current file has been generating
}

function fmtTime(secs: number): string {
  if (secs < 90) return `${Math.round(secs)}s`
  if (secs < 3600) return `${(secs / 60).toFixed(1)}m`
  const h = Math.floor(secs / 3600)
  const m = Math.round((secs % 3600) / 60)
  return `${h}h ${m}m`
}

export function BulkActivityBar() {
  const [jobs, setJobs] = useState<BulkJob[]>([])
  const [expanded, setExpanded] = useState(false)
  const esRef = useRef<EventSource | null>(null)

  const openStream = () => {
    if (esRef.current) return
    const es = new EventSource('/api/bulk-active-stream')
    esRef.current = es
    es.onmessage = (e) => {
      try { setJobs(JSON.parse(e.data)) } catch { /* ignore */ }
    }
    es.addEventListener('done', () => {
      // Stream ended — fetch final state once then close
      fetch('/api/bulk-active').then(r => r.json()).then(setJobs).catch(() => {})
      es.close()
      esRef.current = null
    })
    es.onerror = () => { es.close(); esRef.current = null }
  }

  // Poll lightly every 8s just to detect new jobs starting (SSE handles real-time updates)
  useEffect(() => {
    const check = () => {
      fetch('/api/bulk-active').then(r => r.json()).then((data: BulkJob[]) => {
        setJobs(data)
        if (data.some(j => j.status === 'generating') && !esRef.current) openStream()
      }).catch(() => {})
    }
    check()
    const t = setInterval(check, 8000)
    return () => { clearInterval(t); esRef.current?.close() }
  }, [])

  const activeJobs = jobs.filter(j => j.status === 'generating')
  const recentJobs = jobs.filter(j => j.status !== 'generating').slice(0, 3)

  // Hide bar if no active jobs and all recent ones are cleanly done
  if (activeJobs.length === 0 && recentJobs.length === 0) return null
  if (activeJobs.length === 0 && recentJobs.every(j => j.status === 'done' || j.status === 'cancelled')) return null

  const primary = activeJobs[0] ?? recentJobs[0]
  const isGenerating = primary.status === 'generating'
  const pct = primary.total > 0 ? Math.round((primary.done / primary.total) * 100) : 0
  const recentDone: string[] = primary.recent_done ?? []
  const currentBatch: string[] = primary.current_batch ?? []
  const pendingNames: string[] = primary.pending_names ?? []

  return (
    <div
      style={{
        position: 'fixed',
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 50,
        background: 'var(--color-background-primary, #1e2330)',
        borderTop: '0.5px solid var(--color-border-secondary, rgba(255,255,255,0.12))',
        boxShadow: '0 -2px 12px rgba(0,0,0,0.3)',
      }}
    >
      {/* Collapsed bar — always visible */}
      <div
        className="flex items-center gap-3 px-4 py-2 cursor-pointer select-none"
        onClick={() => setExpanded(v => !v)}
      >
        {isGenerating
          ? <Loader2 size={14} className="animate-spin text-amber-400 flex-shrink-0" />
          : primary.status === 'done'
            ? <Check size={14} className="text-emerald-400 flex-shrink-0" />
            : primary.status === 'cancelled'
              ? <X size={14} className="text-slate-500 flex-shrink-0" />
              : <X size={14} className="text-red-400 flex-shrink-0" />
        }

        <span className="text-xs text-slate-300 truncate flex-1 min-w-0">
          <span className="text-slate-400 mr-1">{primary.folder.split('/').pop()}</span>
          {isGenerating
            ? <>
                {primary.phase_label && <span className="text-amber-600 mr-1">{primary.phase_label}</span>}
                {/* Show 7-tabs count (P1 metric) as the primary counter during the run */}
                <span className="text-amber-300 font-medium">{primary.cached_count}/{primary.total}</span>
                {primary.failed > 0 && <span className="text-red-400 ml-1">{primary.failed} failed</span>}
              </>
            : primary.status === 'done'
              ? <span className="text-emerald-400">Done · {primary.done}/{primary.total}</span>
              : primary.status === 'cancelled'
                ? <span className="text-slate-500">Stopped · {primary.done}/{primary.total}</span>
                : <span className="text-amber-400">Done with errors · {primary.done}/{primary.total} · {primary.failed} failed</span>
          }
        </span>

        {/* Timing pill — shows avg/note and ETA when available */}
        {isGenerating && primary.avg_secs != null && (
          <span className="flex items-center gap-1 flex-shrink-0 bg-slate-800 border border-slate-700 rounded-full px-2 py-0.5"
            title={`Average ${fmtTime(primary.avg_secs)} per note${primary.eta_secs != null ? ` · ~${fmtTime(primary.eta_secs)} remaining` : ''}`}>
            <Clock size={10} className="text-slate-500" />
            <span className="text-xs text-slate-400">{fmtTime(primary.avg_secs)}/note</span>
            {primary.eta_secs != null && (
              <span className="text-xs text-slate-500">· ~{fmtTime(primary.eta_secs)} left</span>
            )}
          </span>
        )}

        {/* Progress bar */}
        {isGenerating && (
          <div className="w-20 flex-shrink-0 h-1 rounded-full bg-slate-700">
            <div className="h-1 rounded-full bg-amber-400 transition-all duration-500" style={{ width: `${pct}%` }} />
          </div>
        )}

        {expanded ? <ChevronDown size={13} className="text-slate-500 flex-shrink-0" /> : <ChevronUp size={13} className="text-slate-500 flex-shrink-0" />}
      </div>

      {/* Expanded panel */}
      {expanded && (
        <div className="px-4 pb-3 max-h-64 overflow-y-auto border-t border-slate-700/50">

          {/* Timing / progress summary row */}
          {isGenerating && (
            <div className="flex items-center gap-3 pt-2 pb-1.5 border-b border-slate-700/40 mb-1">
              <Clock size={11} className="text-slate-500 flex-shrink-0" />
              <span className="text-xs text-slate-400 leading-relaxed">
                {primary.avg_secs != null ? (
                  <>Avg <span className="text-amber-400 font-medium">{fmtTime(primary.avg_secs)}/note</span>
                  {primary.eta_secs != null && <> · <span className="text-slate-300">~{fmtTime(primary.eta_secs)} left</span></>}
                  <span className="mx-1 text-slate-700">·</span></>
                ) : null}
                <span className="text-amber-300">{primary.cached_count}/{primary.total}</span>
                <span className="text-slate-600"> have 7-tabs</span>
                {primary.cached_count > primary.done && (
                  <> · <span className="text-slate-500">{primary.done} fully done</span></>
                )}
              </span>
            </div>
          )}

          <div className="space-y-0.5">
            {/* Recent done */}
            {recentDone.slice().reverse().map((name, i) => (
              <div key={`done-${i}`} className="flex items-center gap-2 py-0.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
                <span className="text-xs text-slate-400 truncate">{name}</span>
                <span className="text-xs text-slate-600 ml-auto flex-shrink-0">done</span>
              </div>
            ))}

            {/* Currently generating */}
            {isGenerating && currentBatch.length > 0 && (
              <>
                {recentDone.length > 0 && <div className="border-t border-slate-700/40 my-1" />}
                {currentBatch.map((name, i) => (
                  <div key={`active-${i}`} className="flex items-center gap-2 py-0.5">
                    <Loader2 size={10} className="animate-spin text-amber-400 flex-shrink-0" />
                    <span className="text-xs text-amber-300 truncate">{name}</span>
                    <span className="text-xs text-amber-600 ml-auto flex-shrink-0 tabular-nums">
                      {primary.elapsed_secs != null ? `${(primary.elapsed_secs / 60).toFixed(1)}m` : 'generating'}
                    </span>
                  </div>
                ))}
              </>
            )}

            {/* Next up */}
            {isGenerating && pendingNames.length > 0 && (
              <>
                <div className="border-t border-slate-700/40 my-1" />
                {pendingNames.map((name, i) => (
                  <div key={`next-${i}`} className="flex items-center gap-2 py-0.5">
                    <span className="w-2 h-2 rounded-full bg-slate-600 flex-shrink-0" />
                    <span className="text-xs text-slate-500 truncate">{name}</span>
                    {primary.eta_secs != null && primary.avg_secs != null && (
                      <span className="text-xs text-slate-700 ml-auto flex-shrink-0">
                        in ~{fmtTime(primary.avg_secs * (i + 1))}
                      </span>
                    )}
                    {(primary.eta_secs == null || primary.avg_secs == null) && (
                      <span className="text-xs text-slate-700 ml-auto flex-shrink-0">next</span>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
