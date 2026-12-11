import { useState, useEffect, useCallback, useRef } from 'react'
import { Brain, RefreshCw, Loader2, Wifi, WifiOff, PanelLeftOpen, PanelLeftClose, Smartphone, ChevronLeft, ChevronRight, Trash2, X, Search } from 'lucide-react'
import {
  getTree, getContent, createFolder, deleteFolder,
  uploadFile, addText, deleteFile, clearCache,
  renameItem, moveItem, STATIC_MODE, regenerateTab, stopGenerate, getChildren,
  getTrashNotifications,
} from './api'
import type { TreeItem, LearningContent } from './types'
import type { TrashItem } from './api'
import { Sidebar } from './components/Sidebar'
import { LearningWidget } from './components/LearningWidget'
import { AddTextModal } from './components/AddTextModal'
import { TrashPanel } from './components/TrashPanel'
import { TrashNotificationModal } from './components/TrashNotificationModal'
import { SearchModal } from './components/SearchModal'


type ContentState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'streaming'; content: Partial<LearningContent> }
  | { status: 'loaded'; content: LearningContent; generatedIn?: number }
  | { status: 'error'; message: string }

const EMPTY_CONTENT: LearningContent = {
  memory_palace: null, flashcards: null, mnemonics: null, story: null,
  visual_map: null, quiz: null, cheat_sheet: null,
  flashcards_sources: {}, quiz_sources: {},
}

type CliStatus = 'checking' | 'connected' | 'error'

export default function App() {
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 768
  const [sidebarOpen, setSidebarOpen] = useState(!isMobile)
  const [tree, setTree] = useState<TreeItem[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [states, setStates] = useState<Record<string, ContentState>>({})
  const [cliStatus, setCliStatus] = useState<CliStatus>('checking')
  const [cliError, setCliError] = useState('')
  const [textModalFolder, setTextModalFolder] = useState<string | null>(null)
  const [showTrash, setShowTrash] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  // Incrementing this tells open FolderNodes to re-fetch their children after mutations
  const [refreshKey, setRefreshKey] = useState(0)
  const [navSiblings, setNavSiblings] = useState<TreeItem[]>([])
  const [trashNotifications, setTrashNotifications] = useState<TrashItem[]>([])
  const [trashToast, setTrashToast] = useState<{ name: string } | null>(null)
  const [trashCount, setTrashCount] = useState(0)
  const [showSearch, setShowSearch] = useState(false)
  const trashToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const statesRef = useRef(states)
  statesRef.current = states
  // Active SSE streams per path — closed when path changes or generation completes
  const activeStreams = useRef<Map<string, EventSource>>(new Map())
  // Stores when generation started per path — persists across file-tab switches
  const loadStartedAt = useRef<Map<string, number>>(new Map())

  // Health check (skipped in static mode)
  useEffect(() => {
    if (STATIC_MODE) { setCliStatus('connected'); return }
    fetch('/api/health')
      .then(r => r.json())
      .then(d => {
        setCliStatus(d.status === 'connected' ? 'connected' : 'error')
        if (d.status !== 'connected') setCliError(d.detail ?? '')
      })
      .catch(() => { setCliStatus('error'); setCliError('Backend unreachable') })
  }, [])

  const refreshTree = useCallback(async () => {
    const data = await getTree()
    setTree(data)
    return data
  }, [])

  useEffect(() => { refreshTree() }, [refreshTree])

  // Check for trash items needing deletion confirmation — once on load, then hourly
  useEffect(() => {
    if (STATIC_MODE) return
    const checkNotifications = async () => {
      try {
        const items = await getTrashNotifications()
        // Filter out items the user already dismissed today
        const today = new Date().toDateString()
        const due = items.filter(item => {
          const seenDate = localStorage.getItem(`trash_notif_seen_${item.id}`)
          // Show if: never seen OR seen on a different day AND in grace period
          return seenDate !== today
        })
        setTrashNotifications(due)
      } catch { /* ignore */ }
    }
    checkNotifications()
    const interval = setInterval(checkNotifications, 60 * 60 * 1000) // hourly
    return () => clearInterval(interval)
  }, [])

  // ⌘K / Ctrl+K to open search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); setShowSearch(true) }
      if (e.key === 'Escape') setShowSearch(false)
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // Fetch siblings for prev/next navigation whenever the active file changes
  useEffect(() => {
    if (!activePath) { setNavSiblings([]); return }
    const parent = activePath.includes('/') ? activePath.split('/').slice(0, -1).join('/') : ''
    getChildren(parent).then(items => {
      setNavSiblings(items.filter(i => i.type !== 'folder'))
    }).catch(() => setNavSiblings([]))
  }, [activePath])

  function encodePath(p: string) { return p.split('/').map(encodeURIComponent).join('/') }

  const openStream = useCallback((path: string) => {
    // Close any existing stream for this path
    activeStreams.current.get(path)?.close()

    const es = new EventSource(`/api/generate-stream/${encodePath(path)}`)
    activeStreams.current.set(path, es)

    es.onmessage = (e) => {
      const msg = JSON.parse(e.data) as { type: string; tab?: string; data?: unknown; content?: LearningContent; message?: string }

      if (msg.type === 'tab' && msg.tab && msg.data) {
        setStates(prev => {
          const cur = prev[path]
          const base = cur?.status === 'streaming' ? cur.content : EMPTY_CONTENT
          return { ...prev, [path]: { status: 'streaming', content: { ...base, [msg.tab!]: msg.data } } }
        })
      }

      if (msg.type === 'complete' && msg.content) {
        es.close(); activeStreams.current.delete(path)
        loadStartedAt.current.delete(path)
        setStates(prev => ({ ...prev, [path]: { status: 'loaded', content: msg.content! } }))
        refreshTree()
      }

      if (msg.type === 'done') {
        es.close(); activeStreams.current.delete(path)
        const startedAt = loadStartedAt.current.get(path)
        const generatedIn = startedAt ? Math.round((Date.now() - startedAt) / 1000) : undefined
        loadStartedAt.current.delete(path)
        setStates(prev => {
          const cur = prev[path]
          const content = (cur?.status === 'streaming' ? cur.content : EMPTY_CONTENT) as LearningContent
          return { ...prev, [path]: { status: 'loaded', content, generatedIn } }
        })
        refreshTree()
      }

      if (msg.type === 'error') {
        es.close(); activeStreams.current.delete(path)
        setStates(prev => ({ ...prev, [path]: { status: 'error', message: msg.message ?? 'Generation failed' } }))
      }
    }

    es.onerror = () => {
      // Only treat as fatal if we never got any tabs (connection died before starting)
      const cur = statesRef.current[path]
      if (cur?.status === 'loading') {
        es.close(); activeStreams.current.delete(path)
        setStates(prev => ({ ...prev, [path]: { status: 'error', message: 'Lost connection to server' } }))
      }
      // If streaming already started, keep the partial content visible
    }
  }, [refreshTree])

  // Fire-and-forget: called directly from upload/import.
  const startBackground = useCallback(async (path: string) => {
    const cur = statesRef.current[path]
    if (cur?.status === 'loading' || cur?.status === 'streaming' || cur?.status === 'loaded') return
    loadStartedAt.current.set(path, Date.now())
    setStates(prev => ({ ...prev, [path]: { status: 'loading' } }))
    openStream(path)
  }, [openStream])

  // Called when user clicks a file — checks cache first, then streams generation.
  const loadContent = useCallback(async (path: string, force = false) => {
    const cur = statesRef.current[path]
    if (!force && (cur?.status === 'loading' || cur?.status === 'streaming' || cur?.status === 'loaded')) return

    loadStartedAt.current.set(path, Date.now())
    setStates(prev => ({ ...prev, [path]: { status: 'loading' } }))

    try {
      if (force) await clearCache(path)

      // Static/mobile: check cache only, never generate
      if (STATIC_MODE || isMobile) {
        const initial = await getContent(path)
        if (!('status' in initial)) {
          loadStartedAt.current.delete(path)
          setStates(prev => ({ ...prev, [path]: { status: 'loaded', content: initial } }))
        } else {
          setStates(prev => ({ ...prev, [path]: { status: 'idle' } }))
        }
        return
      }

      // Open SSE stream — it checks cache itself and skips generation if already cached
      openStream(path)
    } catch (e) {
      setStates(prev => ({ ...prev, [path]: { status: 'error', message: String(e) } }))
    }
  }, [openStream])

  useEffect(() => {
    if (activePath) loadContent(activePath)
  }, [activePath, loadContent])

  // ── Sidebar handlers ────────────────────────────────────────────────────

  const handleSelect = (item: TreeItem) => {
    if (item.type !== 'folder') setActivePath(item.path)
  }

  const bump = () => setRefreshKey(k => k + 1)

  const handleCreateFolder = async (parentPath: string, name: string) => {
    const path = parentPath ? `${parentPath}/${name}` : name
    await createFolder(path)
    await refreshTree(); bump()
  }

  const handleUploadPDF = async (folderPath: string, file: File) => {
    const { path } = await uploadFile(folderPath, file)
    await refreshTree(); bump()
    startBackground(path)  // start generation immediately — independent of navigation
    setActivePath(path)
  }

  const handleAddText = async (filename: string, content: string) => {
    const folder = textModalFolder ?? ''
    const { path } = await addText(folder, filename, content)
    setTextModalFolder(null)
    await refreshTree(); bump()
    startBackground(path)  // start generation immediately — independent of navigation
    setActivePath(path)
  }

  const showTrashToast = (name: string) => {
    if (trashToastTimer.current) clearTimeout(trashToastTimer.current)
    setTrashToast({ name })
    trashToastTimer.current = setTimeout(() => setTrashToast(null), 5000)
  }

  const handleDelete = async (item: TreeItem) => {
    if (item.type === 'folder') {
      await deleteFolder(item.path)
    } else {
      await deleteFile(item.path)
      if (activePath === item.path) setActivePath(null)
    }
    await refreshTree(); bump()
    setTrashCount(c => c + 1)
    showTrashToast(item.name)
  }

  const handleRename = async (path: string, newName: string) => {
    const { path: newPath } = await renameItem(path, newName)
    if (activePath === path) setActivePath(newPath)
    // Update content state key
    setStates(prev => {
      const cur = prev[path]
      if (!cur) return prev
      const next = { ...prev }
      delete next[path]
      next[newPath] = cur
      return next
    })
    await refreshTree(); bump()
  }

  const handleMove = async (path: string, destFolder: string) => {
    const { path: newPath } = await moveItem(path, destFolder)
    if (activePath === path) setActivePath(newPath)
    setStates(prev => {
      const cur = prev[path]
      if (!cur) return prev
      const next = { ...prev }
      delete next[path]
      next[newPath] = cur
      return next
    })
    await refreshTree(); bump()
  }

  const [regenMissingLoading, setRegenMissingLoading] = useState(false)

  const handleRegenerate = async () => {
    if (!activePath) return
    await clearCache(activePath)
    loadContent(activePath, true)
  }

  const handleRegenMissing = async () => {
    if (!activePath) return
    // If streaming is in progress, close the SSE before regenerating to avoid a race
    const es = activeStreams.current.get(activePath)
    if (es) {
      es.close()
      activeStreams.current.delete(activePath)
      loadStartedAt.current.delete(activePath)
      try {
        await stopGenerate(activePath)
      } catch {
        // no-op: if backend already finished/stopped, continue with fix-missing flow
      }
    }
    setRegenMissingLoading(true)
    try {
      const updated = await regenerateTab(activePath, 'all_missing')
      setStates(prev => ({ ...prev, [activePath]: { status: 'loaded', content: updated } }))
    } catch (e) {
      alert(`Failed to regenerate missing tabs: ${e}`)
    } finally {
      setRegenMissingLoading(false)
    }
  }

  // Root-level drag-and-drop
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    Array.from(e.dataTransfer.files)
      .filter(f => f.name.toLowerCase().endsWith('.pdf'))
      .forEach(f => handleUploadPDF('', f))
  }

  const activeState: ContentState = activePath
    ? (states[activePath] ?? { status: 'idle' })
    : { status: 'idle' }

  const activeName = activePath
    ? activePath.split('/').pop()?.replace(/\.(pdf|txt)$/i, '') ?? ''
    : ''

  const activeIdx = navSiblings.findIndex(f => f.path === activePath)
  const prevFile = activeIdx > 0 ? navSiblings[activeIdx - 1] : null
  const nextFile = activeIdx >= 0 && activeIdx < navSiblings.length - 1 ? navSiblings[activeIdx + 1] : null

  // Breadcrumb: parent folders of the active file
  const breadcrumb = activePath
    ? activePath.split('/').slice(0, -1).map(p => p.replace(/\.(pdf|txt)$/i, ''))
    : []

  return (
    <div
      className="h-screen bg-slate-950 text-slate-100 flex flex-col overflow-hidden"
      onDragOver={e => { e.preventDefault(); setIsDragging(true) }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur z-50 flex-shrink-0">
        <div className="px-4 h-13 flex items-center justify-between" style={{ height: '52px' }}>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setSidebarOpen(o => !o)}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
              title={sidebarOpen ? 'Close sidebar' : 'Open sidebar'}
            >
              {sidebarOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            </button>
            <Brain className="text-amber-400" size={20} />
            <span className="text-base font-bold tracking-tight text-white">Study Bot</span>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowSearch(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs text-slate-400 hover:text-slate-200 bg-slate-800/60 hover:bg-slate-700 border border-slate-700 transition-colors"
              title="Search files (⌘K)"
            >
              <Search size={13} />
              <span className="hidden sm:inline">Search</span>
            </button>
            {STATIC_MODE ? (
              <span className="flex items-center gap-1.5 text-xs text-slate-400 bg-slate-800 border border-slate-700 px-2.5 py-1 rounded-full">
                Read-only
              </span>
            ) : (
              <>
                {cliStatus === 'checking' && (
                  <span className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Loader2 size={11} className="animate-spin" /> Connecting…
                  </span>
                )}
                {cliStatus === 'connected' && (
                  <span className="flex items-center gap-1.5 text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-full">
                    <Wifi size={11} /> Claude CLI
                  </span>
                )}
                {cliStatus === 'error' && (
                  <span
                    className="flex items-center gap-1.5 text-xs text-red-400 bg-red-500/10 border border-red-500/20 px-2.5 py-1 rounded-full cursor-help"
                    title={cliError}
                  >
                    <WifiOff size={11} /> CLI error
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      {/* Body: sidebar + main */}
      <div className="flex flex-1 overflow-hidden relative">
        {/* Mobile overlay — tap to close sidebar */}
        {isMobile && sidebarOpen && (
          <div
            className="absolute inset-0 z-20 bg-black/50"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Sidebar with slide transition */}
        <div className={`${isMobile ? 'absolute inset-y-0 left-0 z-30' : 'relative'} transition-all duration-200 ease-in-out flex-shrink-0 ${sidebarOpen ? 'w-64' : 'w-0'} overflow-x-hidden`}>
          <Sidebar
            tree={tree}
            selectedPath={activePath}
            refreshKey={refreshKey}
            loadingPaths={new Set(
              Object.entries(states)
                .filter(([, v]) => v.status === 'loading' || v.status === 'streaming')
                .map(([k]) => k)
            )}
            readOnly={isMobile || STATIC_MODE}
            onSelect={item => { handleSelect(item); if (isMobile) setSidebarOpen(false) }}
            onCreateFolder={handleCreateFolder}
            onUploadPDF={handleUploadPDF}
            onAddText={folder => setTextModalFolder(folder)}
            onDelete={handleDelete}
            onRename={handleRename}
            onMove={handleMove}
            onOpenTrash={() => setShowTrash(true)}
            trashCount={trashCount}
          />
        </div>

        {/* Main content */}
        <main className="flex-1 overflow-y-auto pb-10">
          {!activePath ? (
            <EmptyMain hasPdfs={tree.length > 0} />
          ) : activeState.status === 'idle' || activeState.status === 'loading' ? (
            isMobile && activeState.status === 'idle' ? (
              <MobileNotCached name={activeName} />
            ) : (
              <GeneratingState
                isLoading={activeState.status === 'loading'}
                name={activeName}
                startedAt={activePath ? (loadStartedAt.current.get(activePath) ?? null) : null}
                onGenerate={() => activePath && loadContent(activePath)}
              />
            )
          ) : activeState.status === 'error' ? (
            <ErrorState
              message={activeState.message}
              onRetry={() => activePath && loadContent(activePath, true)}
            />
          ) : (
            <div className="p-6">
              {/* Breadcrumb */}
              {breadcrumb.length > 0 && (
                <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
                  {breadcrumb.map((part, i) => (
                    <span key={i} className="flex items-center gap-1.5">
                      {i > 0 && <span className="text-slate-600 text-xs">/</span>}
                      <span className="text-xs text-slate-500 font-medium">{part}</span>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-start justify-between mb-5 gap-3">
                <div className="flex items-center gap-1 min-w-0 flex-1">
                  {(prevFile || nextFile) && (
                    <button
                      onClick={() => prevFile && handleSelect(prevFile)}
                      title={prevFile ? prevFile.name.replace(/\.(pdf|txt)$/i, '') : ''}
                      disabled={!prevFile}
                      className="flex-shrink-0 p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors disabled:opacity-20 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft size={18} />
                    </button>
                  )}
                  <h2 className="text-2xl font-bold text-white break-words min-w-0" title={activeName}>{activeName}</h2>
                  {(prevFile || nextFile) && (
                    <button
                      onClick={() => nextFile && handleSelect(nextFile)}
                      title={nextFile ? nextFile.name.replace(/\.(pdf|txt)$/i, '') : ''}
                      disabled={!nextFile}
                      className="flex-shrink-0 p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors disabled:opacity-20 disabled:cursor-not-allowed"
                    >
                      <ChevronRight size={18} />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-3 flex-shrink-0">
                  {activeState.status === 'loaded' && activeState.generatedIn != null && (
                    <span className="text-xs text-slate-500">Generated in {activeState.generatedIn}s</span>
                  )}
                  {activeState.status === 'streaming' && (
                    <span className="flex items-center gap-1.5 text-xs text-amber-400">
                      <Loader2 size={11} className="animate-spin" /> Generating tabs…
                    </span>
                  )}
                  {!STATIC_MODE && (activeState.status === 'loaded' || activeState.status === 'streaming') && (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleRegenMissing}
                        disabled={regenMissingLoading}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-sm text-amber-400 hover:text-amber-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        title={activeState.status === 'streaming' ? 'Stop current generation and fix only missing tabs' : 'Regenerate only tabs with missing content'}
                      >
                        <RefreshCw size={13} className={regenMissingLoading ? 'animate-spin' : ''} />
                        {regenMissingLoading ? 'Fixing…' : 'Fix Missing'}
                      </button>
                      {activeState.status !== 'streaming' && (
                        <button
                          onClick={handleRegenerate}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm text-slate-300 hover:text-white transition-colors"
                          title="Delete cache and regenerate all tabs from scratch"
                        >
                          <RefreshCw size={13} /> Regen All
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <LearningWidget
                content={(activeState.status === 'streaming' ? activeState.content : activeState.content) as LearningContent}
                title={activeName}
                itemPath={activePath!}
                autoBlog={null}
                staticMode={STATIC_MODE}
                isStreaming={activeState.status === 'streaming'}
                onContentUpdate={updated => {
                  if (activePath) setStates(prev => ({ ...prev, [activePath]: { status: 'loaded', content: updated } }))
                }}
              />
            </div>
          )}
        </main>
      </div>

      {/* Text modal */}
      {textModalFolder !== null && (
        <AddTextModal
          folderPath={textModalFolder}
          onAdd={handleAddText}
          onClose={() => setTextModalFolder(null)}
        />
      )}

      {/* Search modal */}
      {showSearch && (
        <SearchModal
          onClose={() => setShowSearch(false)}
          onSelect={(path, type) => {
            if (type === 'file') setActivePath(path)
          }}
        />
      )}

      {/* Trash panel */}
      {showTrash && (
        <TrashPanel
          onClose={() => setShowTrash(false)}
          onRestored={() => { refreshTree(); bump(); setShowTrash(false); setTrashCount(c => Math.max(0, c - 1)) }}
          onCountChange={setTrashCount}
        />
      )}

      {/* Trash expiry notifications — shown once per day per item */}
      {trashNotifications.length > 0 && !showTrash && (
        <TrashNotificationModal
          items={trashNotifications}
          onDismissAll={() => setTrashNotifications([])}
          onRestored={() => { refreshTree(); bump(); setTrashNotifications([]) }}
        />
      )}


      {/* Trash toast — appears after deleting */}
      {trashToast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-3 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl text-sm text-slate-200 animate-in fade-in slide-in-from-bottom-2">
          <Trash2 size={14} className="text-slate-400 flex-shrink-0" />
          <span className="truncate max-w-xs">
            <span className="font-medium">"{trashToast.name}"</span> moved to trash
          </span>
          <button
            onClick={() => { setShowTrash(true); setTrashToast(null) }}
            className="text-amber-400 hover:text-amber-300 font-medium flex-shrink-0 ml-1"
          >
            Open trash
          </button>
          <button onClick={() => setTrashToast(null)} className="text-slate-600 hover:text-slate-400 flex-shrink-0">
            <X size={13} />
          </button>
        </div>
      )}

      {/* Drop overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 bg-amber-500/10 border-4 border-dashed border-amber-400 pointer-events-none flex items-center justify-center">
          <div className="bg-slate-900/90 rounded-2xl px-10 py-8 text-center">
            <p className="text-amber-300 text-xl font-bold">Drop PDF to add to root</p>
          </div>
        </div>
      )}
    </div>
  )
}

function EmptyMain({ hasPdfs }: { hasPdfs: boolean }) {
  return (
    <div className="flex items-center justify-center h-full text-center">
      <div>
        <Brain className="mx-auto text-slate-700 mb-3" size={40} />
        <p className="text-slate-500 text-sm">
          {hasPdfs ? 'Select a file from the sidebar to study' : 'Add a folder or PDF using the sidebar'}
        </p>
      </div>
    </div>
  )
}

function GeneratingState({ isLoading, name, startedAt, onGenerate }: {
  isLoading: boolean; name: string; startedAt: number | null; onGenerate: () => void
}) {
  // Derive elapsed from the app-level startedAt timestamp so switching files doesn't reset it
  const [, tick] = useState(0)
  useEffect(() => {
    if (!isLoading) return
    const id = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(id)
  }, [isLoading])

  const elapsed = isLoading && startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0
  const fmt = (s: number) => s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`

  const hint =
    elapsed < 30  ? 'Extracting text…' :
    elapsed < 90  ? 'Building flashcards & quiz…' :
    elapsed < 180 ? 'Writing memory palace & story…' :
    elapsed < 300 ? 'Generating visual map & mnemonics…' :
                    'Almost there — assembling everything…'

  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-8">
      {isLoading ? (
        <>
          <div className="relative mb-5">
            <div className="w-14 h-14 rounded-full border-4 border-amber-500/20 border-t-amber-500 animate-spin" />
            <Brain className="absolute inset-0 m-auto text-amber-400" size={22} />
          </div>
          <p className="text-white font-semibold mb-2">Generating learning content</p>
          <p className="text-slate-400 text-sm mb-4 max-w-xs">
            <span className="text-slate-300">{name}</span>
            <br />Usually takes <strong className="text-amber-400">2–5 minutes</strong>.
            <br />You can browse other files — this runs in the background.
          </p>
          {elapsed > 0 && (
            <div className="flex flex-col items-center gap-1.5">
              <span className="text-2xl font-mono font-bold text-amber-400">{fmt(elapsed)}</span>
              <span className="text-slate-500 text-xs">{hint}</span>
            </div>
          )}
        </>
      ) : (
        <>
          <Brain className="text-slate-600 mb-4" size={40} />
          <p className="text-slate-300 font-medium mb-1">Ready to generate</p>
          <p className="text-slate-600 text-xs mb-4">~2–5 minutes. Cached instantly after that.</p>
          <button onClick={onGenerate} className="px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-bold text-sm transition-colors">
            Generate
          </button>
        </>
      )}
    </div>
  )
}

function MobileNotCached({ name }: { name: string }) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-8">
      <Smartphone className="text-slate-600 mb-4" size={40} />
      <p className="text-slate-300 font-medium mb-2">{name}</p>
      <p className="text-slate-500 text-sm max-w-xs">
        This file hasn't been generated yet.<br />
        Open Study Bot on your desktop to generate it — it'll be available here once cached.
      </p>
    </div>
  )
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-8">
      <p className="text-3xl mb-3">⚠️</p>
      <p className="text-slate-300 font-medium mb-2">Generation failed</p>
      <p className="text-slate-500 text-sm mb-5 max-w-sm">{message}</p>
      <button onClick={onRetry} className="px-5 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-sm font-medium transition-colors">
        Try Again
      </button>
    </div>
  )
}
