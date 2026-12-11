import { useState, useEffect, useRef } from 'react'
import { Search, X, FileText, Folder, FolderOpen, AlertTriangle, CheckCircle, ChevronRight } from 'lucide-react'
import { searchFiles, getLibraryOverview, getChildren } from '../api'
import type { SearchResult, LibraryFolder } from '../api'

interface NodeProps {
  node: LibraryFolder
  depth: number
  onSelect: (path: string, type: 'file' | 'folder') => void
  onClose: () => void
}

function LibraryNode({ node, depth, onSelect, onClose }: NodeProps) {
  const [open, setOpen] = useState(depth === 0)
  const hasChildren = node.children.length > 0
  const pct = node.total > 0 ? Math.round((node.cached / node.total) * 100) : 0
  const done = node.cached === node.total && node.total > 0

  const openFirstFile = async () => {
    const items = await getChildren(node.path)
    const first = items.find(i => i.type !== 'folder')
    if (first) { onSelect(first.path, 'file'); onClose() }
  }

  const handleClick = () => {
    if (hasChildren) setOpen(o => !o)
    else openFirstFile()
  }

  return (
    <div>
      <div
        className={`flex items-center gap-2 px-3 py-2 hover:bg-slate-800/50 transition-colors cursor-pointer select-none ${node.duplicate ? 'bg-amber-500/5' : ''}`}
        style={{ paddingLeft: `${12 + depth * 16}px` }}
        onClick={handleClick}
      >
        {hasChildren ? (
          <ChevronRight size={13} className={`text-slate-500 flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        ) : (
          <span className="w-[13px] flex-shrink-0" />
        )}
        {open && hasChildren
          ? <FolderOpen size={14} className={node.duplicate ? 'text-amber-400 flex-shrink-0' : 'text-amber-300/70 flex-shrink-0'} />
          : <Folder size={14} className={node.duplicate ? 'text-amber-400 flex-shrink-0' : 'text-slate-500 flex-shrink-0'} />}
        <span className={`flex-1 text-sm truncate ${node.duplicate ? 'text-amber-300 font-medium' : 'text-slate-200'}`}>
          {node.name}
        </span>
        {node.duplicate && <AlertTriangle size={11} className="text-amber-500 flex-shrink-0" />}
        <span className="text-xs text-slate-600 flex-shrink-0 ml-1">{node.cached}/{node.total}</span>
        {done
          ? <CheckCircle size={12} className="text-emerald-500 flex-shrink-0" />
          : <span className="text-xs text-slate-600 w-8 text-right flex-shrink-0">{pct}%</span>}
      </div>
      {open && hasChildren && node.children.map(child => (
        <LibraryNode key={child.path} node={child} depth={depth + 1} onSelect={onSelect} onClose={onClose} />
      ))}
    </div>
  )
}

interface Props {
  onClose: () => void
  onSelect: (path: string, type: 'file' | 'folder') => void
}

type Tab = 'search' | 'library'

export function SearchModal({ onClose, onSelect }: Props) {
  const [tab, setTab] = useState<Tab>('search')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [library, setLibrary] = useState<LibraryFolder[]>([])
  const [loading, setLoading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => { inputRef.current?.focus() }, [])

  useEffect(() => {
    if (tab === 'library' && library.length === 0) {
      setLoading(true)
      getLibraryOverview().then(d => { setLibrary(d); setLoading(false) })
    }
  }, [tab])

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (query.length < 2) { setResults([]); return }
    debounceRef.current = setTimeout(async () => {
      setLoading(true)
      const r = await searchFiles(query)
      setResults(r)
      setLoading(false)
    }, 250)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [query])

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose()
  }

  const countDuplicates = (nodes: LibraryFolder[]): number => {
    let n = 0
    for (const f of nodes) {
      if (f.duplicate) n++
      n += countDuplicates(f.children)
    }
    return n
  }
  const duplicates = countDuplicates(library)

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-[620px] max-h-[70vh] flex flex-col"
        onClick={e => e.stopPropagation()}
        onKeyDown={handleKey}
      >
        {/* Tabs */}
        <div className="flex border-b border-slate-800">
          {(['search', 'library'] as Tab[]).map(t => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`flex-1 py-3 text-sm font-medium transition-colors ${tab === t ? 'text-slate-200 border-b-2 border-violet-500' : 'text-slate-500 hover:text-slate-300'}`}
            >
              {t === 'search' ? '🔍 Search' : '📚 Library Overview'}
            </button>
          ))}
          <button onClick={onClose} className="px-4 text-slate-500 hover:text-slate-300">
            <X size={16} />
          </button>
        </div>

        {tab === 'search' && (
          <>
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-800">
              <Search size={16} className="text-slate-500 flex-shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search files and folders…"
                className="flex-1 bg-transparent text-slate-200 placeholder-slate-600 outline-none text-sm"
              />
              {query && <button onClick={() => setQuery('')} className="text-slate-600 hover:text-slate-400"><X size={14} /></button>}
            </div>
            <div className="flex-1 overflow-y-auto">
              {loading && <p className="text-center text-slate-600 text-sm py-8">Searching…</p>}
              {!loading && query.length >= 2 && results.length === 0 && (
                <p className="text-center text-slate-600 text-sm py-8">No results for "{query}"</p>
              )}
              {!loading && query.length < 2 && (
                <p className="text-center text-slate-700 text-sm py-8">Type at least 2 characters to search</p>
              )}
              {results.map(r => (
                <button
                  key={r.path}
                  onClick={() => { onSelect(r.path, r.type === 'folder' ? 'folder' : 'file'); onClose() }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-slate-800/60 transition-colors text-left border-b border-slate-800/30 last:border-0"
                >
                  {r.type === 'folder'
                    ? <Folder size={14} className="text-amber-400 flex-shrink-0" />
                    : <FileText size={14} className="text-slate-400 flex-shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-slate-200 truncate">{r.name}</p>
                    {r.parent && <p className="text-xs text-slate-600 truncate">{r.parent}</p>}
                  </div>
                  {r.cached === true && <span className="text-xs text-emerald-500 flex-shrink-0">✓</span>}
                </button>
              ))}
            </div>
          </>
        )}

        {tab === 'library' && (
          <div className="flex-1 overflow-y-auto py-2">
            {loading && <p className="text-center text-slate-600 text-sm py-8">Loading…</p>}
            {!loading && duplicates > 0 && (
              <div className="mx-4 mb-2 mt-1 flex items-start gap-2 px-3 py-2.5 bg-amber-500/10 border border-amber-500/20 rounded-xl">
                <AlertTriangle size={13} className="text-amber-400 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-slate-300">
                  <span className="text-amber-300 font-semibold">{duplicates} duplicate name{duplicates > 1 ? 's' : ''} found</span>
                  {' — '}highlighted below.
                </p>
              </div>
            )}
            {!loading && library.map(f => (
              <LibraryNode key={f.path} node={f} depth={0} onSelect={onSelect} onClose={onClose} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
