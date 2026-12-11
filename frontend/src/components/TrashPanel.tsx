import { useState, useEffect, useCallback } from 'react'
import { Trash2, RotateCcw, X, AlertTriangle, Clock, ShieldAlert } from 'lucide-react'
import { getTrash, restoreTrashItem, confirmTrashDelete } from '../api'
import type { TrashItem } from '../api'

interface Props {
  onClose: () => void
  onRestored: () => void
  onCountChange?: (count: number) => void
}

function daysUntil(iso: string): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000))
}

function timeAgo(deletedAt: string): string {
  const ms = Date.now() - new Date(deletedAt).getTime()
  const days = Math.floor(ms / 86400000)
  if (days > 0) return `${days}d ago`
  const hours = Math.floor(ms / 3600000)
  if (hours > 0) return `${hours}h ago`
  const mins = Math.floor(ms / 60000)
  return mins > 0 ? `${mins}m ago` : 'Just now'
}

export function TrashPanel({ onClose, onRestored, onCountChange }: Props) {
  const [items, setItems] = useState<TrashItem[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [confirmPhase, setConfirmPhase] = useState<1 | 2>(1)

  const load = useCallback(async () => {
    setLoading(true)
    const data = await getTrash()
    setItems(data)
    onCountChange?.(data.length)
    setLoading(false)
  }, [onCountChange])

  useEffect(() => { load() }, [load])

  const restore = async (item: TrashItem) => {
    setBusy(item.id)
    setError('')
    try {
      await restoreTrashItem(item.id)
      setItems(prev => { const next = prev.filter(i => i.id !== item.id); onCountChange?.(next.length); return next })
      onRestored()
    } catch (e) {
      setError(String(e).replace('Error: ', ''))
    } finally {
      setBusy(null)
    }
  }

  const startDelete = (id: string) => {
    setConfirmId(id)
    setConfirmPhase(1)
  }

  const doDelete = async () => {
    if (!confirmId) return
    setBusy(confirmId)
    try {
      await confirmTrashDelete(confirmId)
      setItems(prev => { const next = prev.filter(i => i.id !== confirmId); onCountChange?.(next.length); return next })
      setConfirmId(null)
    } catch (e) {
      setError(String(e).replace('Error: ', ''))
    } finally {
      setBusy(null)
    }
  }

  const warningItems = items.filter(i =>
    i.notification_state === 'warned' || i.notification_state === 'dismissed'
  )

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-[540px] max-h-[78vh] flex flex-col" onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Trash2 size={16} className="text-slate-400" />
            <span className="font-semibold text-slate-200">Trash</span>
            <span className="text-xs text-slate-500 bg-slate-800 px-2 py-0.5 rounded-full">
              {items.length} item{items.length !== 1 ? 's' : ''}
            </span>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-slate-300">
            <X size={16} />
          </button>
        </div>

        {/* Grace-period banner */}
        {warningItems.length > 0 && (
          <div className="mx-4 mt-3 flex items-start gap-2.5 px-3 py-2.5 bg-red-500/10 border border-red-500/20 rounded-xl">
            <ShieldAlert size={14} className="text-red-400 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="text-red-300 font-semibold">
                {warningItems.length} item{warningItems.length !== 1 ? 's' : ''} past retention limit
              </span>
              {' — '}
              restore or confirm deletion before the hard deadline to avoid auto-delete.
            </div>
          </div>
        )}

        {/* Delete confirmation dialog */}
        {confirmId && (() => {
          const item = items.find(i => i.id === confirmId)
          if (!item) return null
          return (
            <div className="mx-4 mt-3 p-4 bg-red-600/10 border border-red-500/30 rounded-xl space-y-3">
              {confirmPhase === 1 ? (
                <>
                  <p className="text-sm text-slate-200">
                    <AlertTriangle size={13} className="inline text-amber-400 mr-1.5" />
                    Permanently delete <span className="font-bold text-white">"{item.name}"</span>?
                    {item.file_count > 0 && <span className="text-slate-400"> ({item.file_count} file{item.file_count !== 1 ? 's' : ''})</span>}
                  </p>
                  <div className="flex gap-2">
                    <button onClick={() => setConfirmId(null)} className="flex-1 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs hover:bg-slate-700 transition-colors">Cancel</button>
                    <button onClick={() => setConfirmPhase(2)} className="flex-1 py-1.5 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-600 transition-colors">Yes, delete</button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-red-300 font-semibold">Final confirmation — this cannot be undone.</p>
                  <p className="text-xs text-slate-400">
                    <span className="text-white">"{item.name}"</span>
                    {item.file_count > 0 && ` and its ${item.file_count} file${item.file_count !== 1 ? 's' : ''}`}
                    {' '}will be erased forever.
                  </p>
                  <div className="flex gap-2">
                    <button onClick={() => { setConfirmId(null); setConfirmPhase(1) }} disabled={!!busy} className="flex-1 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs hover:bg-slate-700 transition-colors disabled:opacity-50">Cancel</button>
                    <button onClick={doDelete} disabled={!!busy} className="flex-1 py-1.5 rounded-lg bg-red-700 text-white text-xs font-bold hover:bg-red-600 transition-colors disabled:opacity-50">
                      {busy ? 'Deleting…' : 'Permanently delete'}
                    </button>
                  </div>
                </>
              )}
            </div>
          )
        })()}

        {/* Error */}
        {error && (
          <div className="mx-4 mt-2 flex items-center gap-2 text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
            <AlertTriangle size={12} className="flex-shrink-0" />
            {error}
          </div>
        )}

        {/* List */}
        <div className="flex-1 overflow-y-auto py-2">
          {loading ? (
            <p className="text-center text-slate-500 text-sm py-10">Loading…</p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-14 text-slate-600">
              <Trash2 size={32} className="mb-3 opacity-40" />
              <p className="text-sm">Trash is empty</p>
              <p className="text-xs mt-1 text-slate-700">Deleted items stay for 30 days then prompt for deletion</p>
            </div>
          ) : (
            items.map(item => {
              const isBusy = busy === item.id
              const hardDeadline = item.hard_expires_at ?? item.expires_at ?? ''
              const daysLeft = hardDeadline ? daysUntil(hardDeadline) : null
              const isWarned = item.notification_state === 'warned' || item.notification_state === 'dismissed'
              const urgent = daysLeft !== null && daysLeft <= 3

              return (
                <div key={item.id} className={`flex items-center gap-3 px-4 py-3 hover:bg-slate-800/50 transition-colors border-b border-slate-800/30 last:border-0 ${isBusy ? 'opacity-50' : ''}`}>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      {isWarned && <ShieldAlert size={11} className="text-red-400 flex-shrink-0" />}
                      <p className="text-sm text-slate-200 truncate font-medium" title={item.name}>{item.name}</p>
                      {item.file_count > 0 && (
                        <span className="text-xs text-slate-500 bg-slate-800 px-1.5 py-0.5 rounded-full flex-shrink-0">
                          {item.file_count} file{item.file_count !== 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                    {/* Show only the parent folder, not the full path */}
                    {(() => {
                      const parts = item.original_path.split('/')
                      const parent = parts.length > 1 ? parts.slice(0, -1).join(' / ') : 'Root'
                      return (
                        <p className="text-xs text-slate-600 truncate mt-0.5" title={item.original_path}>
                          📁 {parent}
                        </p>
                      )
                    })()}
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-xs text-slate-600">{timeAgo(item.deleted_at)}</span>
                      {daysLeft !== null && (
                        <>
                          <span className="text-slate-700">·</span>
                          <span className={`flex items-center gap-1 text-xs ${urgent ? 'text-red-400' : isWarned ? 'text-amber-500' : 'text-slate-600'}`}>
                            <Clock size={10} />
                            {daysLeft === 0 ? 'Deletes today' : `${daysLeft}d left`}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      disabled={isBusy}
                      onClick={() => restore(item)}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-emerald-400 hover:bg-emerald-500/10 border border-emerald-500/20 hover:border-emerald-500/40 transition-colors disabled:opacity-50"
                      title="Restore to original location"
                    >
                      <RotateCcw size={11} /> Restore
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() => startDelete(item.id)}
                      className="p-1.5 rounded-lg text-slate-600 hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50"
                      title="Delete permanently"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-800 text-xs text-slate-600">
          Items shown for 30 days then prompt · hard-deleted at 44 days
        </div>
      </div>
    </div>
  )
}
