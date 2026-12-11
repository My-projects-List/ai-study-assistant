import { useState, useEffect, useRef } from 'react'
import type { Flashcard } from '../../types'
import type { LearningContent } from '../../types'
import type { MoreSource } from '../../api'
import { ChevronLeft, ChevronRight, Shuffle, RotateCcw, Plus, Loader2, ChevronDown } from 'lucide-react'

function shuffle<T>(arr: T[]): T[] {
  return [...arr].sort(() => Math.random() - 0.5)
}

const SOURCES: { value: MoreSource; label: string }[] = [
  { value: 'general',       label: 'General' },
  { value: 'memory_palace', label: 'Memory Palace' },
  { value: 'visual_map',    label: 'Visual Map' },
  { value: 'story',         label: 'Story' },
  { value: 'mnemonics',     label: 'Mnemonics' },
  { value: 'cheat_sheet',   label: 'Cheat Sheet' },
]

const COUNTS = [3, 6, 10, 15]
const INITIAL_COUNT = 10

function cardsForSource(content: LearningContent, source: MoreSource): Flashcard[] {
  if (source === 'general') return content.flashcards ?? []
  return content.flashcards_sources?.[source] ?? []
}

interface Props {
  content: LearningContent
  itemPath: string
  onGenerateMore: (count: number, source: MoreSource) => Promise<void>
  isGenerating: boolean
  staticMode?: boolean
}

export function FlashcardsTab({ content, itemPath: _itemPath, onGenerateMore, isGenerating, staticMode }: Props) {
  const [source, setSource] = useState<MoreSource>('general')
  const [deck, setDeck] = useState<Flashcard[]>(content.flashcards ?? [])
  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [count, setCount] = useState(6)
  const [showSourceMenu, setShowSourceMenu] = useState(false)
  const [showCountMenu, setShowCountMenu] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setShowSourceMenu(false)
        setShowCountMenu(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // Sync deck when content updates or source changes
  useEffect(() => {
    const fresh = cardsForSource(content, source)
    setDeck(fresh)
    setIndex(0)
    setFlipped(false)
  }, [content, source])

  const handleSelectSource = async (s: MoreSource) => {
    setShowSourceMenu(false)
    setSource(s)
    const existing = cardsForSource(content, s)
    if (existing.length === 0) {
      setGenError(null)
      try {
        await onGenerateMore(INITIAL_COUNT, s)
      } catch (e) {
        setGenError(String(e))
      }
    }
  }

  const handleGenerateMore = async () => {
    setGenError(null)
    try {
      await onGenerateMore(count, source)
    } catch (e) {
      setGenError(String(e))
    }
  }

  const sourceLabel = SOURCES.find(s => s.value === source)?.label ?? 'General'

  const toolbar = () => (
    <div ref={toolbarRef} className="mb-5 pb-5 border-b border-slate-800">
      <p className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-3">Source</p>
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative">
          <button
            onClick={() => { setShowSourceMenu(v => !v); setShowCountMenu(false) }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm text-slate-300 transition-colors"
          >
            {sourceLabel} <ChevronDown size={13} />
          </button>
          {showSourceMenu && (
            <div className="absolute top-full left-0 mt-1 z-20 bg-slate-800 border border-slate-700 rounded-xl shadow-xl py-1 min-w-[160px]">
              {SOURCES.map(s => {
                const existing = cardsForSource(content, s.value)
                return (
                  <button key={s.value} onClick={() => handleSelectSource(s.value)}
                    className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between gap-3 ${source === s.value ? 'text-amber-400 bg-amber-500/10' : 'text-slate-300 hover:bg-slate-700'}`}>
                    <span>{s.label}</span>
                    {existing.length > 0
                      ? <span className="text-xs text-slate-500">{existing.length}</span>
                      : s.value !== 'general' && <span className="text-xs text-slate-600">{staticMode ? 'none' : '+generate'}</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {!staticMode && (
          <>
            <div className="relative">
              <button
                onClick={() => { setShowCountMenu(v => !v); setShowSourceMenu(false) }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm text-slate-300 transition-colors"
              >
                +{count} cards <ChevronDown size={13} />
              </button>
              {showCountMenu && (
                <div className="absolute top-full left-0 mt-1 z-20 bg-slate-800 border border-slate-700 rounded-xl shadow-xl py-1 min-w-[100px]">
                  {COUNTS.map(n => (
                    <button key={n} onClick={() => { setCount(n); setShowCountMenu(false) }}
                      className={`w-full text-left px-3 py-2 text-sm transition-colors ${count === n ? 'text-amber-400 bg-amber-500/10' : 'text-slate-300 hover:bg-slate-700'}`}>
                      +{n} cards
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              onClick={handleGenerateMore}
              disabled={isGenerating}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-black font-semibold text-sm transition-colors"
            >
              {isGenerating ? <><Loader2 size={14} className="animate-spin" /> Generating…</> : <><Plus size={14} /> Add Cards</>}
            </button>
          </>
        )}
      </div>
      {genError && <p className="text-red-400 text-xs mt-2">{genError}</p>}
    </div>
  )

  // Generating with no cards yet
  if (isGenerating && deck.length === 0) {
    return (
      <div className="max-w-lg mx-auto">
        {toolbar()}
        <div className="flex flex-col items-center justify-center h-52 gap-3">
          <Loader2 size={28} className="animate-spin text-amber-400" />
          <p className="text-slate-400 text-sm">Generating {sourceLabel} cards…</p>
        </div>
      </div>
    )
  }

  // Empty state (not generating)
  if (!isGenerating && deck.length === 0) {
    return (
      <div className="max-w-lg mx-auto">
        {toolbar()}
        <div className="flex flex-col items-center justify-center h-52 gap-3 text-center">
          <p className="text-slate-500 text-sm">No cards yet for <span className="text-slate-300">{sourceLabel}</span>.</p>
          {!staticMode && (
            <button onClick={handleGenerateMore}
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-semibold text-sm transition-colors">
              Generate {INITIAL_COUNT} cards
            </button>
          )}
        </div>
      </div>
    )
  }

  const card = deck[index]

  return (
    <div className="max-w-lg mx-auto">
      {toolbar()}

      {/* Card controls */}
      <div className="flex items-center justify-between mb-5">
        <span className="text-slate-500 text-sm">{index + 1} / {deck.length}</span>
        <div className="flex items-center gap-2">
          <button
            onClick={() => { setFlipped(false); setTimeout(() => { setDeck(shuffle(deck)); setIndex(0) }, 120) }}
            className="p-2 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors" title="Shuffle">
            <Shuffle size={15} />
          </button>
          <button
            onClick={() => { setFlipped(false); setDeck(cardsForSource(content, source)); setIndex(0) }}
            className="p-2 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors" title="Reset order">
            <RotateCcw size={15} />
          </button>
          <span className="px-2.5 py-1 rounded-full bg-slate-800 text-slate-400 text-xs">{card?.tag}</span>
        </div>
      </div>

      <div className="flashcard-container h-60 cursor-pointer select-none" onClick={() => setFlipped(f => !f)}>
        <div className={`flashcard-inner h-full ${flipped ? 'flipped' : ''}`}>
          <div className="flashcard-face rounded-2xl bg-slate-800 border border-slate-700 flex flex-col items-center justify-center p-8 text-center">
            <p className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-4">Question</p>
            <p className="text-white text-xl font-medium leading-relaxed">{card?.front}</p>
            <p className="text-slate-600 text-xs mt-5">Click to flip</p>
          </div>
          <div className="flashcard-face flashcard-back rounded-2xl bg-amber-500/10 border border-amber-500/25 flex flex-col items-center justify-center p-8 text-center">
            <p className="text-xs text-amber-500 uppercase tracking-widest font-semibold mb-4">Answer</p>
            <p className="text-amber-200 text-xl font-medium leading-relaxed">{card?.back}</p>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between mt-6">
        <button
          onClick={() => { setFlipped(false); setTimeout(() => setIndex(i => Math.max(0, i - 1)), 120) }}
          disabled={index === 0}
          className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors text-sm">
          <ChevronLeft size={16} /> Prev
        </button>
        <div className="flex gap-1.5 overflow-hidden max-w-[200px]">
          {deck.map((_, i) => (
            <button key={i} onClick={() => { setFlipped(false); setIndex(i) }}
              className={`rounded-full transition-all flex-shrink-0 ${i === index ? 'w-5 h-2 bg-amber-400' : 'w-2 h-2 bg-slate-600 hover:bg-slate-500'}`} />
          ))}
        </div>
        <button
          onClick={() => { setFlipped(false); setTimeout(() => setIndex(i => Math.min(deck.length - 1, i + 1)), 120) }}
          disabled={index === deck.length - 1}
          className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors text-sm">
          Next <ChevronRight size={16} />
        </button>
      </div>
    </div>
  )
}
