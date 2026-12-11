import { useState, useRef, useEffect, useCallback, createContext, useContext } from 'react'
import {
  ChevronRight, ChevronDown,
  Folder, FolderOpen, FolderPlus,
  FileText, File as FilePdf,
  Upload, Plus, Check, X, Trash2, Pencil, FolderInput, Loader2, Zap, Square, RefreshCw,
  ChevronsDownUp, ChevronsUpDown, Crosshair, PenLine,
} from 'lucide-react'
import type { TreeItem } from '../types'
import { getChildren, getAllFolders, startBulkSources, stopBulkSources, getFolderStatus, startBulkBlog, stopBulkBlog, getBulkBlogStatus } from '../api'
import type { FolderStatus, PhaseTiming, BulkBlogStatus } from '../api'

// ── Active bulk-blog jobs context (avoids prop drilling) ─────────────────────
// Maps folder path → its live BulkBlogStatus (for any folder that has an active job).
// Child FolderNodes read this to show "active in ancestor" indicators.
interface BulkBlogCtxValue {
  jobs: Map<string, BulkBlogStatus>
  register: (path: string, s: BulkBlogStatus | null) => void
}
const BulkBlogCtx = createContext<BulkBlogCtxValue>({ jobs: new Map(), register: () => {} })

// ── Timing tooltip ────────────────────────────────────────────────────────────
const fmtSecs = (secs: number) => (secs < 90 ? `${Math.round(secs)}s` : `${(secs / 60).toFixed(1)}m`)

function TimingRow({ label, sub, t }: { label: string; sub: string; t: PhaseTiming }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-slate-300">
        {label} <span className="text-slate-500">{sub}</span>
      </span>
      {t.count > 0 ? (
        <span className="flex items-center gap-2 tabular-nums">
          <span className="text-amber-300" title="Average of the last 10 notes">
            {t.recent_avg != null ? fmtSecs(t.recent_avg) : '—'}<span className="text-slate-600"> recent</span>
          </span>
          <span className="text-slate-400" title={`Average across all ${t.count} notes`}>
            {t.overall_avg != null ? fmtSecs(t.overall_avg) : '—'}<span className="text-slate-600"> all</span>
          </span>
          <span className="text-slate-600">n{t.count}</span>
        </span>
      ) : (
        <span className="text-slate-600">no data</span>
      )}
    </div>
  )
}

function FolderTimingPanel({ status, depth }: { status: FolderStatus; depth: number }) {
  const m = status.metrics
  if (!m || (m.p1.count === 0 && m.p2.count === 0)) return null
  return (
    <div className="flex flex-col gap-0.5 pb-1 select-none"
      style={{ paddingLeft: `${8 + depth * 16 + 20}px` }}>
      {m.p1.count > 0 && (
        <div className="flex items-baseline gap-2">
          <span className="text-[10px] text-slate-600 w-14 flex-shrink-0">P1 7-tabs</span>
          <span className="text-[10px] text-amber-400 tabular-nums" title="Average of last 10 notes">
            {fmtSecs(m.p1.recent_avg ?? 0)} <span className="text-slate-600">recent</span>
          </span>
          <span className="text-[10px] text-slate-500 tabular-nums" title={`All-time average across ${m.p1.count} notes`}>
            {fmtSecs(m.p1.overall_avg ?? 0)} <span className="text-slate-600">all</span>
          </span>
          <span className="text-[10px] text-slate-700">n{m.p1.count}</span>
        </div>
      )}
      {m.p2.count > 0 && (
        <div className="flex items-baseline gap-2">
          <span className="text-[10px] text-slate-600 w-14 flex-shrink-0">P2 sources</span>
          <span className="text-[10px] text-amber-400 tabular-nums" title="Average of last 10 notes">
            {fmtSecs(m.p2.recent_avg ?? 0)} <span className="text-slate-600">recent</span>
          </span>
          <span className="text-[10px] text-slate-500 tabular-nums" title={`All-time average across ${m.p2.count} notes`}>
            {fmtSecs(m.p2.overall_avg ?? 0)} <span className="text-slate-600">all</span>
          </span>
          <span className="text-[10px] text-slate-700">n{m.p2.count}</span>
        </div>
      )}
    </div>
  )
}

interface Actions {
  onSelect: (item: TreeItem) => void
  onCreateFolder: (parentPath: string, name: string) => Promise<void>
  onUploadPDF: (folderPath: string, file: File) => Promise<void>
  onAddText: (folderPath: string) => void
  onDelete: (item: TreeItem) => Promise<void>
  onRename: (path: string, newName: string) => Promise<void>
  onMove: (path: string, destFolder: string) => Promise<void>
  onOpenTrash?: () => void
  readOnly?: boolean
}

interface NodeProps extends Actions {
  item: TreeItem
  depth: number
  selectedPath: string | null
  refreshKey: number
  loadingPaths: Set<string>
  readOnly?: boolean
  collapseKey: number
  expandKey: number
  keepOpenPaths: Set<string>
}

// ── Inline rename ─────────────────────────────────────────────────────────────
function RenameInput({ initial, onCommit, onCancel }: { initial: string; onCommit: (v: string) => void; onCancel: () => void }) {
  const [val, setVal] = useState(initial)
  return (
    <input
      autoFocus
      value={val}
      onChange={e => setVal(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') onCommit(val.trim())
        if (e.key === 'Escape') onCancel()
      }}
      onBlur={() => { if (val.trim() && val.trim() !== initial) onCommit(val.trim()); else onCancel() }}
      onClick={e => e.stopPropagation()}
      className="flex-1 min-w-0 bg-slate-700 border border-amber-500/50 rounded px-1.5 py-0.5 text-sm text-slate-200 outline-none"
    />
  )
}

// ── Move picker ───────────────────────────────────────────────────────────────
function MovePicker({ currentPath, onMove, onClose }: { currentPath: string; onMove: (dest: string) => void; onClose: () => void }) {
  const [folders, setFolders] = useState<string[]>([])
  const currentParent = currentPath.includes('/') ? currentPath.split('/').slice(0, -1).join('/') : ''

  useEffect(() => {
    getAllFolders().then(setFolders)
  }, [])

  return (
    <div
      className="absolute left-0 top-full mt-1 z-50 bg-slate-800 border border-slate-600 rounded-xl shadow-2xl py-1 min-w-[180px] max-h-52 overflow-y-auto"
      onClick={e => e.stopPropagation()}
    >
      <p className="text-xs text-slate-500 px-3 py-1 uppercase tracking-widest font-semibold sticky top-0 bg-slate-800">Move to…</p>
      {['', ...folders]
        .filter(f => f !== currentParent)
        .map(f => (
          <button key={f || '__root__'} onClick={() => { onMove(f); onClose() }}
            className="w-full text-left px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2">
            <Folder size={12} className="text-amber-400 flex-shrink-0" />
            {f || '/ Root'}
          </button>
        ))}
      <button onClick={onClose} className="w-full text-left px-3 py-1.5 text-xs text-slate-500 hover:text-slate-300 border-t border-slate-700 mt-0.5 pt-1.5">
        Cancel
      </button>
    </div>
  )
}

// ── Inline trash confirm ──────────────────────────────────────────────────────
function TrashConfirm({ label, onConfirm, onCancel, indent }: { label: string; onConfirm: () => void; onCancel: () => void; indent: number }) {
  return (
    <div className="flex items-center gap-1.5 py-1.5 pr-2 bg-red-500/8 rounded-lg" style={{ paddingLeft: `${indent}px` }} onClick={e => e.stopPropagation()}>
      <Trash2 size={11} className="text-red-400 flex-shrink-0" />
      <span className="text-xs text-slate-400 truncate flex-1 min-w-0">Move <span className="text-slate-200 font-medium">"{label}"</span> to trash?</span>
      <button onClick={onConfirm} className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white text-xs font-medium flex-shrink-0">Move</button>
      <button onClick={onCancel} className="px-2 py-0.5 rounded hover:bg-slate-700 text-slate-500 hover:text-slate-300 text-xs flex-shrink-0">Cancel</button>
    </div>
  )
}

// ── File node ─────────────────────────────────────────────────────────────────
function FileNode({ item, depth, selectedPath, loadingPaths, readOnly, onSelect, onDelete, onRename, onMove }: NodeProps) {
  const [hovered, setHovered] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [showMove, setShowMove] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const selected = selectedPath === item.path
  const generating = loadingPaths.has(item.path)
  const Icon = item.type === 'pdf' ? FilePdf : FileText

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter') { onSelect(item); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = Array.from(document.querySelectorAll<HTMLElement>('[data-navpath]'))
    const idx = all.findIndex(el => el.dataset.navpath === item.path)
    if (idx === -1) return
    const next = e.key === 'ArrowDown' ? all[idx + 1] : all[idx - 1]
    next?.focus()
  }

  return (
    <div className="relative"
      data-navpath={item.path}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); setShowMove(false) }}>
      {confirming ? (
        <TrashConfirm
          label={item.name}
          indent={8 + depth * 16 + 20}
          onConfirm={() => { setConfirming(false); onDelete(item) }}
          onCancel={() => setConfirming(false)}
        />
      ) : (
        <div
          className={`flex items-center gap-2 py-1.5 px-2 rounded-lg cursor-pointer transition-colors ${
            selected ? 'bg-amber-500/15 text-amber-300' : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
          }`}
          style={{ paddingLeft: `${8 + depth * 16 + 20}px` }}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onClick={() => !renaming && onSelect(item)}
        >
          <Icon size={13} className={`flex-shrink-0 ${selected ? 'text-amber-400' : generating ? 'text-amber-500/50' : 'text-slate-500'}`} />
          {renaming ? (
            <RenameInput initial={item.name}
              onCommit={n => { onRename(item.path, n); setRenaming(false) }}
              onCancel={() => setRenaming(false)} />
          ) : (
            <span className={`text-sm truncate flex-1 ${selected ? 'font-medium' : ''}`}
              title={item.name}
              onDoubleClick={e => { e.stopPropagation(); setRenaming(true) }}>
              {item.name}
            </span>
          )}
          {generating && (
            <span title="Generating…" className="flex-shrink-0"><Loader2 size={12} className="animate-spin text-amber-500/70" /></span>
          )}
          {!generating && item.cached && !hovered && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-shrink-0" title="Cached" />
          )}
          {hovered && !renaming && !generating && !readOnly && (
            <div className="flex items-center gap-0.5 flex-shrink-0" onClick={e => e.stopPropagation()}>
              <button onClick={() => setRenaming(true)} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-slate-300" title="Rename"><Pencil size={11} /></button>
              <button onClick={() => setShowMove(v => !v)} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-blue-400" title="Move to…"><FolderInput size={11} /></button>
              <button onClick={e => { e.stopPropagation(); setConfirming(true) }} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-red-400" title="Move to trash"><Trash2 size={11} /></button>
            </div>
          )}
        </div>
      )}
      {showMove && <MovePicker currentPath={item.path} onMove={dest => onMove(item.path, dest)} onClose={() => setShowMove(false)} />}
    </div>
  )
}

// ── Folder node — lazy-loads children on first expand ─────────────────────────
function FolderNode({ item, depth, selectedPath, refreshKey, loadingPaths, readOnly, collapseKey, expandKey, keepOpenPaths, onSelect, onCreateFolder, onUploadPDF, onAddText, onDelete, onRename, onMove }: NodeProps) {
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<TreeItem[] | null>(null)
  const [loadingChildren, setLoadingChildren] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newName, setNewName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [folderStatus, setFolderStatus] = useState<FolderStatus | null>(null)
  const [bulkBlogStatus, setBulkBlogStatus] = useState<BulkBlogStatus | null>(null)
  const esRef = useRef<EventSource | null>(null)
  const esBlogRef = useRef<EventSource | null>(null)
  const { jobs: blogJobs, register: registerBlogJob } = useContext(BulkBlogCtx)
  const newFolderInputRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const loadStatus = useCallback(async () => {
    try {
      const s = await getFolderStatus(item.path)
      setFolderStatus(s)
    } catch { /* ignore */ }
  }, [item.path])

  // Load status on mount
  useEffect(() => { loadStatus() }, [loadStatus])

  const openBulkStream = (path: string) => {
    if (esRef.current) esRef.current.close()
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    const es = new EventSource(`/api/bulk-stream/${encoded}`)
    esRef.current = es
    es.onmessage = (e) => {
      try {
        const res = JSON.parse(e.data)
        setFolderStatus(prev => prev ? {
          ...prev,
          generating: res.status === 'generating',
          bulk_status: res.status ?? prev.bulk_status,
          bulk_done: res.done ?? prev.bulk_done,
          bulk_total: res.total ?? prev.bulk_total,
          bulk_failed: res.failed ?? prev.bulk_failed,
          bulk_phase: res.phase ?? prev.bulk_phase,
          bulk_phase_label: res.phase_label ?? prev.bulk_phase_label,
          bulk_avg_secs: res.avg_secs ?? prev.bulk_avg_secs,
          bulk_eta_secs: res.eta_secs ?? prev.bulk_eta_secs,
          bulk_cached_count: res.cached_count ?? prev.bulk_cached_count,
        } : prev)
      } catch { /* ignore parse errors */ }
    }
    es.addEventListener('done', () => { es.close(); esRef.current = null; loadStatus() })
    es.onerror = () => { es.close(); esRef.current = null }
  }

  const handleBulkGenerate = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (folderStatus?.generating) return
    setFolderStatus(prev => prev ? { ...prev, generating: true, bulk_status: 'generating' } : prev)
    try {
      await startBulkSources(item.path)
    } catch {
      setFolderStatus(prev => prev ? { ...prev, generating: false, bulk_status: 'idle' } : prev)
      return
    }
    openBulkStream(item.path)
  }

  const handleStop = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await stopBulkSources(item.path)
    } catch { /* ignore */ }
    esRef.current?.close(); esRef.current = null
    setFolderStatus(prev => prev ? { ...prev, generating: false, bulk_status: 'cancelled' } : prev)
  }

  const updateBlogStatus = useCallback((s: BulkBlogStatus | null) => {
    setBulkBlogStatus(s)
    registerBlogJob(item.path, s)
  }, [item.path, registerBlogJob])

  const openBulkBlogStream = (path: string) => {
    if (esBlogRef.current) esBlogRef.current.close()
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    const es = new EventSource(`/api/bulk-blog-stream/${encoded}`)
    esBlogRef.current = es
    es.onmessage = (e) => {
      try {
        const res = JSON.parse(e.data)
        updateBlogStatus(res)
        if (res.status !== 'generating') { es.close(); esBlogRef.current = null }
      } catch { /* ignore */ }
    }
    es.onerror = () => { es.close(); esBlogRef.current = null }
  }

  const handleBulkBlog = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (bulkBlogStatus?.status === 'generating' && esBlogRef.current) return
    const initial: BulkBlogStatus = { status: 'generating', done: 0, total: 0, failed: 0, current: '', current_folder: '', recent_done: [], log: [] }
    updateBlogStatus(initial)
    try {
      await startBulkBlog(item.path)
      openBulkBlogStream(item.path)
    } catch {
      updateBlogStatus(null)
    }
  }

  const handleStopBlog = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try { await stopBulkBlog(item.path) } catch { /* ignore */ }
    esBlogRef.current?.close(); esBlogRef.current = null
    setBulkBlogStatus(prev => {
      const next = prev ? { ...prev, status: 'cancelled' } : null
      registerBlogJob(item.path, null)
      return next
    })
  }

  // Load bulk blog status on mount
  useEffect(() => {
    getBulkBlogStatus(item.path).then(s => { if (s.status !== 'idle') setBulkBlogStatus(s) }).catch(() => {})
  }, [item.path]) // eslint-disable-line

  // Reconnect SSE if folder was already generating when this component mounted (e.g. page refresh)
  useEffect(() => {
    if (folderStatus?.generating && !esRef.current) {
      openBulkStream(item.path)
    }
  }, [folderStatus?.generating]) // eslint-disable-line

  useEffect(() => () => { esRef.current?.close(); esBlogRef.current?.close() }, [])

  const fetchChildren = useCallback(async () => {
    setLoadingChildren(true)
    try {
      const data = await getChildren(item.path)
      setChildren(data)
    } catch {
      setChildren([])
    } finally {
      setLoadingChildren(false)
    }
  }, [item.path])

  // Collapse / expand all
  useEffect(() => {
    if (collapseKey === 0) return
    if (keepOpenPaths.has(item.path)) {
      if (children === null) fetchChildren()
      setOpen(true)
    } else {
      setOpen(false)
    }
  }, [collapseKey]) // eslint-disable-line
  useEffect(() => { if (expandKey > 0) { if (children === null) fetchChildren(); setOpen(true) } }, [expandKey]) // eslint-disable-line

  // Re-fetch when refreshKey changes and folder is already open
  useEffect(() => {
    if (open && refreshKey > 0) fetchChildren()
  }, [refreshKey]) // eslint-disable-line

  const toggleOpen = async () => {
    if (!open && children === null) {
      await fetchChildren()
    }
    setOpen(o => !o)
  }

  const startCreating = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!open) { fetchChildren().then(() => setOpen(true)) }
    else setOpen(true)
    setCreatingFolder(true)
    setTimeout(() => newFolderInputRef.current?.focus(), 50)
  }

  const commitFolder = async () => {
    const name = newName.trim()
    if (name) await onCreateFolder(item.path, name)
    setCreatingFolder(false)
    setNewName('')
  }

  return (
    <div>
      {/* Inline trash confirm */}
      {confirming && (
        <TrashConfirm
          label={item.name}
          indent={8 + depth * 16}
          onConfirm={() => { setConfirming(false); onDelete(item) }}
          onCancel={() => setConfirming(false)}
        />
      )}
      {/* Row */}
      {!confirming && <div
        className="relative flex items-center gap-1 py-1.5 px-2 rounded-lg cursor-pointer hover:bg-slate-800/60 select-none"
        style={{ paddingLeft: `${8 + depth * 16}px` }}
        onClick={() => !renaming && toggleOpen()}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <span className="text-slate-600 w-4 flex-shrink-0">
          {loadingChildren
            ? <Loader2 size={12} className="animate-spin text-amber-500/60" />
            : open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
        {open ? <FolderOpen size={14} className="text-amber-400 flex-shrink-0" /> : <Folder size={14} className="text-amber-400 flex-shrink-0" />}

        {renaming ? (
          <RenameInput initial={item.name}
            onCommit={n => { onRename(item.path, n); setRenaming(false) }}
            onCancel={() => setRenaming(false)} />
        ) : (
          <span className="text-slate-300 text-sm flex-1 truncate ml-1"
            title={item.name}
            onDoubleClick={e => { e.stopPropagation(); setRenaming(true) }}>
            {item.name}
          </span>
        )}

        {/* Persistent status badge — always visible */}
        {folderStatus && !renaming && (() => {
          const { total, cached, generating, bulk_status, bulk_phase, bulk_phase_label, bulk_done, bulk_total, bulk_failed, bulk_avg_secs, bulk_eta_secs, bulk_cached_count } = folderStatus
          const allDone = total > 0 && cached >= total && bulk_status !== 'interrupted'

          const fmtTime = (secs: number) =>
            secs < 90 ? `${Math.round(secs)}s` : `${(secs / 60).toFixed(1)}m`

          if (generating) return (
            <span className="flex items-center gap-1 flex-shrink-0 ml-1"
              title={[
                bulk_total > 0 ? `${bulk_cached_count}/${bulk_total} have 7-tabs` : 'Generating…',
                bulk_cached_count > bulk_done ? `${bulk_done} fully done (sources complete)` : '',
                bulk_avg_secs != null ? `avg ${fmtTime(bulk_avg_secs)}/note` : '',
                bulk_eta_secs != null ? `~${fmtTime(bulk_eta_secs)} left` : '',
                bulk_failed > 0 ? `${bulk_failed} failed` : '',
              ].filter(Boolean).join(' · ')}>
              <Loader2 size={11} className="animate-spin text-amber-400" />
              <span className="text-xs text-amber-400">
                {bulk_total > 0
                  ? <>
                      {bulk_phase_label && <span className="opacity-60 mr-0.5">{bulk_phase_label} </span>}
                      {/* Primary counter = 7-tabs cached count (P1 metric users are familiar with) */}
                      {bulk_cached_count}/{bulk_total}
                    </>
                  : `${cached}/${total}`}
              </span>
              {bulk_avg_secs != null && (
                <span className="text-xs text-amber-600">·{fmtTime(bulk_avg_secs)}/note</span>
              )}
              <button onClick={handleStop} title="Stop bulk generation"
                className="p-0.5 rounded hover:bg-red-900/40 text-red-400 hover:text-red-300 transition-colors">
                <Square size={10} />
              </button>
            </span>
          )
          if (allDone) return (
            <span className="flex items-center gap-1 flex-shrink-0 ml-1"
              title={`All ${total} files generated`}>
              <Check size={11} className="text-emerald-400" />
              <span className="text-xs text-emerald-400">{total}</span>
              <button onClick={e => { e.stopPropagation(); loadStatus() }} title="Refresh status"
                className="p-0.5 rounded hover:bg-slate-700 text-slate-600 hover:text-slate-400 transition-colors">
                <RefreshCw size={9} />
              </button>
            </span>
          )
          if (bulk_status === 'cancelled') return (
            <span className="flex items-center gap-1 flex-shrink-0 ml-1"
              title={`Cancelled · ${cached}/${total} cached — click ⚡ to resume`}>
              <span className="text-xs text-slate-500">{cached}/{total}</span>
              <span className="text-xs text-slate-600">·stopped</span>
              <button onClick={e => { e.stopPropagation(); loadStatus() }} title="Refresh status"
                className="p-0.5 rounded hover:bg-slate-700 text-slate-600 hover:text-slate-400 transition-colors">
                <RefreshCw size={9} />
              </button>
            </span>
          )
          if (bulk_status === 'done_with_errors') return (
            <span className="flex items-center gap-1 flex-shrink-0 ml-1"
              title={`${cached}/${total} cached, ${bulk_failed} failed — click ⚡ to retry`}>
              <span className="text-xs text-amber-400">{cached}/{total}</span>
              {bulk_failed > 0 && <span className="text-xs text-red-400">·{bulk_failed}✗</span>}
              <button onClick={e => { e.stopPropagation(); loadStatus() }} title="Refresh status"
                className="p-0.5 rounded hover:bg-slate-700 text-slate-600 hover:text-slate-400 transition-colors">
                <RefreshCw size={9} />
              </button>
            </span>
          )
          if (bulk_status === 'interrupted') return (
            <span className="flex items-center gap-1 flex-shrink-0 ml-1"
              title={`Phase ${bulk_phase} interrupted (${cached}/${total} have 7-tabs) — click ⚡ to resume`}>
              <span className="text-xs text-amber-600">{cached}/{total}</span>
              <span className="text-xs text-slate-600">·P{bulk_phase}⚠</span>
              <button onClick={e => { e.stopPropagation(); loadStatus() }} title="Refresh status"
                className="p-0.5 rounded hover:bg-slate-700 text-slate-600 hover:text-slate-400 transition-colors">
                <RefreshCw size={9} />
              </button>
            </span>
          )
          if (total > 0) return (
            <span className="flex items-center gap-1 flex-shrink-0 ml-1"
              title={`${cached} of ${total} files generated`}>
              <span className={`text-xs ${cached === 0 ? 'text-slate-600' : 'text-slate-400'}`}>{cached}/{total}</span>
              <button onClick={e => { e.stopPropagation(); loadStatus() }} title="Refresh status"
                className="p-0.5 rounded hover:bg-slate-700 text-slate-600 hover:text-slate-400 transition-colors">
                <RefreshCw size={9} />
              </button>
            </span>
          )
          return null
        })()}

        {hovered && !renaming && !readOnly && (
          <div className="flex items-center gap-0.5 flex-shrink-0" onClick={e => e.stopPropagation()}>
            {!folderStatus?.generating && (
              <button onClick={handleBulkGenerate}
                className={`p-1 rounded hover:bg-slate-700 transition-colors ${folderStatus?.cached === folderStatus?.total && (folderStatus?.total ?? 0) > 0 ? 'text-emerald-400 hover:text-emerald-300' : 'text-slate-500 hover:text-amber-400'}`}
                title="Generate 7 tabs + all flashcard/quiz sources for every file in this folder (recursive)">
                <Zap size={12} />
              </button>
            )}
            {bulkBlogStatus?.status === 'generating' ? (
              <button onClick={handleStopBlog}
                className="p-1 rounded hover:bg-slate-700 text-amber-400 hover:text-red-400 transition-colors"
                title={`Stop blog generation (${bulkBlogStatus.done}/${bulkBlogStatus.total} done)`}>
                <Square size={12} />
              </button>
            ) : (
              <button onClick={handleBulkBlog}
                className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-violet-400 transition-colors"
                title="Generate Blog + LinkedIn post for every cached note in this folder">
                <PenLine size={12} />
              </button>
            )}
            <button onClick={startCreating} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-amber-400" title="New folder"><FolderPlus size={12} /></button>
            <button onClick={() => fileRef.current?.click()} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-blue-400" title="Add PDF"><Upload size={12} /></button>
            <button onClick={() => onAddText(item.path)} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-emerald-400" title="Add text"><Plus size={12} /></button>
            <button onClick={() => setRenaming(true)} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-slate-300" title="Rename"><Pencil size={12} /></button>
            <button onClick={e => { e.stopPropagation(); setConfirming(true) }} className="p-1 rounded hover:bg-slate-700 text-slate-500 hover:text-red-400" title="Move to trash"><Trash2 size={12} /></button>
          </div>
        )}

      </div>}

      {/* Timing stats — always visible when data exists */}
      {folderStatus && !folderStatus.generating && (
        <FolderTimingPanel status={folderStatus} depth={depth} />
      )}

      {/* Bulk blog progress bar — own job running */}
      {bulkBlogStatus && bulkBlogStatus.status === 'generating' && (
        <div style={{ paddingLeft: `${8 + depth * 16 + 20}px` }} className="pr-2 py-1">
          <div className="flex items-center gap-1.5">
            <PenLine size={9} className="text-violet-400 flex-shrink-0 animate-pulse" />
            <span className="text-xs text-slate-500 truncate flex-1">
              {bulkBlogStatus.current_folder
                ? <><span className="text-slate-600">{bulkBlogStatus.current_folder}/</span><span className="text-slate-400">{bulkBlogStatus.current}</span></>
                : <span className="text-slate-400">{bulkBlogStatus.current || 'blog & linkedin…'}</span>}
            </span>
            <span className="text-xs text-slate-600 flex-shrink-0">
              {bulkBlogStatus.done}/{bulkBlogStatus.total}
            </span>
          </div>
          {bulkBlogStatus.total > 0 && (
            <div className="mt-1 h-0.5 rounded bg-slate-800">
              <div
                className="h-full rounded bg-violet-500/60 transition-all"
                style={{ width: `${Math.round((bulkBlogStatus.done / bulkBlogStatus.total) * 100)}%` }}
              />
            </div>
          )}
        </div>
      )}
      {bulkBlogStatus && bulkBlogStatus.status === 'done' && (
        <div style={{ paddingLeft: `${8 + depth * 16 + 20}px` }} className="pr-2 py-0.5">
          <span className="text-xs text-violet-400/70">✓ blog done ({bulkBlogStatus.done} posts)</span>
        </div>
      )}
      {/* Subfolder indicator — shown when an ancestor job is currently processing this subfolder */}
      {(() => {
        if (bulkBlogStatus?.status === 'generating') return null  // own job shown above
        for (const [, job] of blogJobs) {
          if (job.status !== 'generating') continue
          // Check if current_folder starts with this folder's name (relative match)
          const folderName = item.path.split('/').pop() ?? item.path
          const cf = job.current_folder
          if (cf === folderName || cf.startsWith(folderName + '/') || cf === item.path || cf.startsWith(item.path + '/')) {
            return (
              <div style={{ paddingLeft: `${8 + depth * 16 + 20}px` }} className="pr-2 py-0.5">
                <div className="flex items-center gap-1.5">
                  <PenLine size={9} className="text-violet-400/60 flex-shrink-0 animate-pulse" />
                  <span className="text-xs text-violet-400/50 truncate">{job.current}</span>
                  <span className="text-xs text-slate-700 flex-shrink-0">{job.done}/{job.total}</span>
                </div>
              </div>
            )
          }
        }
        return null
      })()}

      <input ref={fileRef} type="file" accept=".pdf" multiple className="hidden"
        onChange={e => { Array.from(e.target.files ?? []).forEach(f => onUploadPDF(item.path, f)); e.target.value = '' }} />

      {/* Children */}
      {open && (
        <div>
          {(children ?? []).map(child => (
            <TreeNode key={child.path} item={child} depth={depth + 1} selectedPath={selectedPath}
              refreshKey={refreshKey} loadingPaths={loadingPaths} readOnly={readOnly}
              collapseKey={collapseKey} expandKey={expandKey} keepOpenPaths={keepOpenPaths}
              onSelect={onSelect} onCreateFolder={onCreateFolder}
              onUploadPDF={onUploadPDF} onAddText={onAddText} onDelete={onDelete}
              onRename={onRename} onMove={onMove} />
          ))}

          {creatingFolder && (
            <div className="flex items-center gap-1.5 py-1 pr-2" style={{ paddingLeft: `${8 + (depth + 1) * 16 + 20}px` }}>
              <Folder size={13} className="text-amber-400 flex-shrink-0" />
              <input ref={newFolderInputRef} value={newName} onChange={e => setNewName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') commitFolder(); if (e.key === 'Escape') { setCreatingFolder(false); setNewName('') } }}
                placeholder="folder name"
                className="flex-1 min-w-0 bg-slate-700 border border-amber-500/40 rounded px-2 py-0.5 text-sm text-slate-200 outline-none" />
              <button onClick={commitFolder} className="text-emerald-400 p-0.5"><Check size={12} /></button>
              <button onClick={() => { setCreatingFolder(false); setNewName('') }} className="text-slate-500 p-0.5"><X size={12} /></button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function TreeNode(props: NodeProps) {
  return props.item.type === 'folder' ? <FolderNode {...props} /> : <FileNode {...props} />
}


// ── Sidebar ───────────────────────────────────────────────────────────────────
interface SidebarProps extends Actions {
  tree: TreeItem[]
  selectedPath: string | null
  refreshKey: number
  loadingPaths: Set<string>
  onOpenTrash: () => void
  readOnly?: boolean
  trashCount?: number
}

export function Sidebar({ tree, selectedPath, refreshKey, loadingPaths, readOnly, trashCount = 0, onSelect, onCreateFolder, onUploadPDF, onAddText, onDelete, onRename, onMove, onOpenTrash }: SidebarProps) {
  const [creatingRoot, setCreatingRoot] = useState(false)
  const [rootName, setRootName] = useState('')
  const [collapseKey, setCollapseKey] = useState(0)
  const [expandKey, setExpandKey] = useState(0)
  const [keepOpenPaths, setKeepOpenPaths] = useState<Set<string>>(new Set())
  const [activeBlogJobs, setActiveBlogJobs] = useState<Map<string, BulkBlogStatus>>(new Map())
  const registerBlogJob = useCallback((path: string, s: BulkBlogStatus | null) => {
    setActiveBlogJobs(prev => {
      const next = new Map(prev)
      if (s && s.status === 'generating') next.set(path, s)
      else next.delete(path)
      return next
    })
  }, [])
  const rootInputRef = useRef<HTMLInputElement>(null)
  const rootFileRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const commitRoot = async () => {
    const name = rootName.trim()
    if (name) await onCreateFolder('', name)
    setCreatingRoot(false)
    setRootName('')
  }

  const focusSelected = () => {
    // Build set of ancestor paths so those folders stay open
    const ancestors = new Set<string>()
    if (selectedPath) {
      const parts = selectedPath.split('/')
      for (let i = 1; i < parts.length; i++) {
        ancestors.add(parts.slice(0, i).join('/'))
      }
    }
    setKeepOpenPaths(ancestors)
    setCollapseKey(k => k + 1)
    // Wait for folders to open and children to render
    setTimeout(() => {
      if (!selectedPath) return
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-navpath="${CSS.escape(selectedPath)}"]`)
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus() }
    }, 150)
  }

  return (
    <aside className="w-64 flex-shrink-0 border-r border-slate-800 bg-slate-900/40 flex flex-col min-h-0">
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-slate-800">
        <span className="text-xs font-bold uppercase tracking-widest text-slate-500">Files</span>
        <div className="flex items-center gap-0.5">
          <button onClick={() => setCollapseKey(k => k + 1)}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-500 hover:text-slate-300" title="Collapse all"><ChevronsDownUp size={13} /></button>
          <button onClick={() => setExpandKey(k => k + 1)}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-500 hover:text-slate-300" title="Expand all"><ChevronsUpDown size={13} /></button>
          <button onClick={focusSelected}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-500 hover:text-amber-400" title="Collapse all & focus current file"><Crosshair size={13} /></button>
          {!readOnly && (
            <>
              <button onClick={() => { setCreatingRoot(true); setTimeout(() => rootInputRef.current?.focus(), 30) }}
                className="p-1.5 rounded hover:bg-slate-800 text-slate-500 hover:text-amber-400" title="New folder"><FolderPlus size={13} /></button>
              <button onClick={() => rootFileRef.current?.click()}
                className="p-1.5 rounded hover:bg-slate-800 text-slate-500 hover:text-blue-400" title="Upload PDF"><Upload size={13} /></button>
              <button onClick={() => onAddText('')}
                className="p-1.5 rounded hover:bg-slate-800 text-slate-500 hover:text-emerald-400" title="Add text note"><Plus size={13} /></button>
              <button onClick={onOpenTrash}
                className="relative p-1.5 rounded hover:bg-slate-800 text-slate-500 hover:text-red-400" title={`Trash${trashCount > 0 ? ` (${trashCount} item${trashCount !== 1 ? 's' : ''})` : ''}`}>
                <Trash2 size={13} />
                {trashCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] bg-red-500 text-white text-[9px] font-bold rounded-full flex items-center justify-center px-0.5">
                    {trashCount > 99 ? '99+' : trashCount}
                  </span>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      <input ref={rootFileRef} type="file" accept=".pdf" multiple className="hidden"
        onChange={e => { Array.from(e.target.files ?? []).forEach(f => onUploadPDF('', f)); e.target.value = '' }} />

      <BulkBlogCtx.Provider value={{ jobs: activeBlogJobs, register: registerBlogJob }}>
      <div ref={scrollRef} className="flex-1 overflow-y-auto py-1 px-1">
        {creatingRoot && (
          <div className="flex items-center gap-1.5 py-1 px-2 mb-1">
            <Folder size={13} className="text-amber-400 flex-shrink-0" />
            <input ref={rootInputRef} value={rootName} onChange={e => setRootName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') commitRoot(); if (e.key === 'Escape') { setCreatingRoot(false); setRootName('') } }}
              placeholder="folder name"
              className="flex-1 min-w-0 bg-slate-700 border border-amber-500/40 rounded px-2 py-0.5 text-sm text-slate-200 outline-none" />
            <button onClick={commitRoot} className="text-emerald-400 p-0.5"><Check size={12} /></button>
            <button onClick={() => { setCreatingRoot(false); setRootName('') }} className="text-slate-500 p-0.5"><X size={12} /></button>
          </div>
        )}

        {tree.length === 0 && !creatingRoot && (
          <p className="text-slate-600 text-xs text-center mt-8 px-4 leading-relaxed">
            No files yet.<br />Use the buttons above to add a folder, PDF, or text note.
          </p>
        )}

        {tree.map(item => (
          <TreeNode key={item.path} item={item} depth={0} selectedPath={selectedPath}
            refreshKey={refreshKey} loadingPaths={loadingPaths} readOnly={readOnly}
            collapseKey={collapseKey} expandKey={expandKey} keepOpenPaths={keepOpenPaths}
            onSelect={onSelect} onCreateFolder={onCreateFolder}
            onUploadPDF={onUploadPDF} onAddText={onAddText} onDelete={onDelete}
            onRename={onRename} onMove={onMove} />
        ))}
      </div>
      </BulkBlogCtx.Provider>
    </aside>
  )
}
