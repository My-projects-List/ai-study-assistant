import { useState } from 'react'
import { Trash2, RotateCcw, AlertTriangle, Clock, X, ShieldAlert } from 'lucide-react'
import type { TrashItem } from '../api'
import { markNotificationSeen, confirmTrashDelete, restoreTrashItem } from '../api'

interface Props {
  items: TrashItem[]
  onDismissAll: () => void
  onRestored: () => void
}

function daysUntil(iso: string): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000))
}

function pluralFiles(n: number) {
  return n === 1 ? '1 file' : `${n} files`
}

export function TrashNotificationModal({ items, onDismissAll, onRestored }: Props) {
  const [idx, setIdx] = useState(0)
  const [phase, setPhase] = useState<'warn' | 'confirm1' | 'confirm2'>('warn')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const item = items[idx]
  if (!item) return null

  const daysLeft = daysUntil(item.hard_expires_at)
  const isLastItem = idx === items.length - 1

  const advance = () => {
    setPhase('warn')
    setError('')
    if (isLastItem) onDismissAll()
    else setIdx(i => i + 1)
  }

  const handleRemindLater = async () => {
    setBusy(true)
    try {
      await markNotificationSeen(item.id)
      // Store today's date in localStorage so we don't re-show until tomorrow
      localStorage.setItem(`trash_notif_seen_${item.id}`, new Date().toDateString())
    } catch { /* ignore */ }
    setBusy(false)
    advance()
  }

  const handleRestore = async () => {
    setBusy(true)
    setError('')
    try {
      await restoreTrashItem(item.id)
      onRestored()
      advance()
    } catch (e) {
      setError(String(e).replace('Error: ', ''))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteConfirm2 = async () => {
    setBusy(true)
    setError('')
    try {
      await confirmTrashDelete(item.id)
      advance()
    } catch (e) {
      setError(String(e).replace('Error: ', ''))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-[480px] flex flex-col overflow-hidden">

        {/* Header */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-slate-800 bg-red-500/5">
          <ShieldAlert size={18} className="text-red-400 flex-shrink-0" />
          <span className="font-semibold text-red-300">
            {phase === 'warn' ? 'Trash expiry warning' : phase === 'confirm1' ? 'Confirm deletion' : 'Final confirmation'}
          </span>
          {items.length > 1 && (
            <span className="ml-auto text-xs text-slate-500">{idx + 1} / {items.length}</span>
          )}
        </div>

        {/* Body */}
        <div className="px-5 py-5 space-y-4">
          {phase === 'warn' && (
            <>
              <div className="flex items-start gap-3 p-4 bg-red-500/10 border border-red-500/20 rounded-xl">
                <AlertTriangle size={16} className="text-red-400 flex-shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm text-slate-200 font-medium leading-snug break-words">
                    {item.item_type === 'folder' ? 'Folder' : 'File'}{' '}
                    <span className="text-white font-bold">"{item.name}"</span>{' '}
                    {item.item_type === 'folder' && item.file_count > 0 && (
                      <span className="text-slate-300">with {pluralFiles(item.file_count)} </span>
                    )}
                    will be <span className="text-red-400 font-bold">permanently deleted</span>.
                  </p>
                  <p className="text-xs text-slate-500 mt-2 flex items-center gap-1.5">
                    <Clock size={11} />
                    Hard deadline in <span className="text-amber-400 font-medium">{daysLeft} day{daysLeft !== 1 ? 's' : ''}</span>
                    {daysLeft === 0 && <span className="text-red-400 font-bold ml-1">— deletes today!</span>}
                  </p>
                  <p className="text-xs text-slate-500 mt-1 truncate" title={item.original_path}>
                    📁 {item.original_path}
                  </p>
                </div>
              </div>

              {error && (
                <p className="text-xs text-red-400 flex items-center gap-1.5">
                  <AlertTriangle size={11} /> {error}
                </p>
              )}

              <div className="flex flex-col gap-2">
                <button
                  disabled={busy}
                  onClick={() => setPhase('confirm1')}
                  className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-semibold transition-colors disabled:opacity-50"
                >
                  Delete permanently
                </button>
                <button
                  disabled={busy}
                  onClick={handleRestore}
                  className="w-full py-2.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-sm font-medium transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <RotateCcw size={13} /> Restore to original location
                </button>
                <button
                  disabled={busy}
                  onClick={handleRemindLater}
                  className="w-full py-2 rounded-xl text-slate-500 hover:text-slate-300 text-sm transition-colors disabled:opacity-50"
                >
                  Remind me tomorrow
                  {daysLeft > 0 && <span className="text-xs ml-1 text-slate-600">({daysLeft}d left)</span>}
                </button>
              </div>
            </>
          )}

          {phase === 'confirm1' && (
            <>
              <div className="flex items-start gap-3 p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl">
                <AlertTriangle size={16} className="text-amber-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-slate-200">
                  Are you sure you want to permanently delete{' '}
                  <span className="font-bold text-white">"{item.name}"</span>?
                  {item.item_type === 'folder' && item.file_count > 0 && (
                    <span className="text-slate-400"> This contains {pluralFiles(item.file_count)}.</span>
                  )}
                  <span className="block mt-1 text-xs text-red-400">This action cannot be undone.</span>
                </p>
              </div>
              <div className="flex gap-2">
                <button onClick={() => setPhase('warn')} className="flex-1 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm transition-colors">
                  Back
                </button>
                <button
                  onClick={() => setPhase('confirm2')}
                  className="flex-1 py-2.5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-sm font-semibold transition-colors"
                >
                  Yes, I'm sure
                </button>
              </div>
            </>
          )}

          {phase === 'confirm2' && (
            <>
              <div className="flex items-start gap-3 p-4 bg-red-600/15 border border-red-600/30 rounded-xl">
                <Trash2 size={16} className="text-red-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-slate-200">
                  <span className="block font-bold text-red-300 mb-1">Final confirmation</span>
                  <span className="text-white font-semibold">"{item.name}"</span>
                  {item.item_type === 'folder' && item.file_count > 0 && (
                    <span className="text-slate-300"> and its {pluralFiles(item.file_count)}</span>
                  )}{' '}
                  will be <span className="text-red-400 font-bold">erased forever</span>. No recovery possible.
                </p>
              </div>
              {error && <p className="text-xs text-red-400 flex items-center gap-1.5"><AlertTriangle size={11} />{error}</p>}
              <div className="flex gap-2">
                <button onClick={() => setPhase('warn')} disabled={busy} className="flex-1 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm transition-colors disabled:opacity-50">
                  Cancel
                </button>
                <button
                  onClick={handleDeleteConfirm2}
                  disabled={busy}
                  className="flex-1 py-2.5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-sm font-bold transition-colors disabled:opacity-50"
                >
                  {busy ? 'Deleting…' : 'Permanently delete'}
                </button>
              </div>
            </>
          )}
        </div>

        {/* Footer note */}
        <div className="px-5 pb-4 flex items-center justify-between">
          <p className="text-xs text-slate-600">
            Hard deadline: {new Date(item.hard_expires_at).toLocaleDateString()}
          </p>
          <button onClick={advance} className="text-xs text-slate-600 hover:text-slate-400 flex items-center gap-1">
            <X size={11} /> Skip
          </button>
        </div>
      </div>
    </div>
  )
}
