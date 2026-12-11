import { useState, useEffect, useRef } from 'react'
import type { QuizQuestion } from '../../types'
import type { LearningContent } from '../../types'
import type { MoreSource } from '../../api'
import { CheckCircle2, XCircle, RefreshCw, Plus, Loader2, ChevronDown } from 'lucide-react'

function shuffled<T>(arr: T[]): T[] {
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

const COUNTS = [3, 5, 10, 15]
const INITIAL_COUNT = 10

function questionsForSource(content: LearningContent, source: MoreSource): QuizQuestion[] {
  if (source === 'general') return content.quiz ?? []
  return content.quiz_sources?.[source] ?? []
}

interface Props {
  content: LearningContent
  itemPath: string
  onGenerateMore: (count: number, source: MoreSource) => Promise<void>
  isGenerating: boolean
  staticMode?: boolean
}

export function QuizTab({ content, itemPath: _itemPath, onGenerateMore, isGenerating, staticMode }: Props) {
  const [source, setSource] = useState<MoreSource>('general')
  const [deck, setDeck] = useState<QuizQuestion[]>(() => shuffled(content.quiz ?? []))
  const [idx, setIdx] = useState(0)
  const [selected, setSelected] = useState<number | null>(null)
  const [score, setScore] = useState(0)
  const [done, setDone] = useState(false)
  const [count, setCount] = useState(5)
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

  // When content updates (new questions added), refresh deck for active source
  useEffect(() => {
    const fresh = questionsForSource(content, source)
    setDeck(shuffled(fresh))
    setIdx(0); setSelected(null); setScore(0); setDone(false)
  }, [content, source])

  const handleSelectSource = async (s: MoreSource) => {
    setShowSourceMenu(false)
    setSource(s)
    const existing = questionsForSource(content, s)
    if (existing.length === 0) {
      setGenError(null)
      try {
        await onGenerateMore(INITIAL_COUNT, s)
      } catch (e) {
        setGenError(String(e))
      }
    }
  }

  const current = deck[idx]

  const pick = (i: number) => {
    if (selected !== null || !current) return
    setSelected(i)
    if (i === current.correct) setScore(s => s + 1)
  }

  const next = () => {
    if (idx === deck.length - 1) { setDone(true) }
    else { setIdx(i => i + 1); setSelected(null) }
  }

  const reset = () => {
    setDeck(shuffled(questionsForSource(content, source)))
    setIdx(0); setSelected(null); setScore(0); setDone(false)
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

  const toolbar = (dropUp = false) => (
    <div ref={toolbarRef} className="mb-5 pb-5 border-b border-slate-800">
      <p className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-3">Source</p>
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative">
          <button onClick={() => { setShowSourceMenu(v => !v); setShowCountMenu(false) }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm text-slate-300 transition-colors">
            {sourceLabel} <ChevronDown size={13} />
          </button>
          {showSourceMenu && (
            <div className={`absolute ${dropUp ? 'bottom-full mb-1' : 'top-full mt-1'} left-0 z-20 bg-slate-800 border border-slate-700 rounded-xl shadow-xl py-1 min-w-[160px]`}>
              {SOURCES.map(s => {
                const existing = questionsForSource(content, s.value)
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
              <button onClick={() => { setShowCountMenu(v => !v); setShowSourceMenu(false) }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm text-slate-300 transition-colors">
                +{count} Qs <ChevronDown size={13} />
              </button>
              {showCountMenu && (
                <div className={`absolute ${dropUp ? 'bottom-full mb-1' : 'top-full mt-1'} left-0 z-20 bg-slate-800 border border-slate-700 rounded-xl shadow-xl py-1 min-w-[100px]`}>
                  {COUNTS.map(n => (
                    <button key={n} onClick={() => { setCount(n); setShowCountMenu(false) }}
                      className={`w-full text-left px-3 py-2 text-sm transition-colors ${count === n ? 'text-amber-400 bg-amber-500/10' : 'text-slate-300 hover:bg-slate-700'}`}>
                      +{n} Qs
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button onClick={handleGenerateMore} disabled={isGenerating}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-black font-semibold text-sm transition-colors">
              {isGenerating ? <><Loader2 size={14} className="animate-spin" /> Adding…</> : <><Plus size={14} /> Add Questions</>}
            </button>
          </>
        )}
      </div>
      {genError && <p className="text-red-400 text-xs mt-2">{genError}</p>}
    </div>
  )

  // Generating / empty states
  if (isGenerating && deck.length === 0) {
    return (
      <div className="max-w-2xl mx-auto">
        {toolbar()}
        <div className="flex flex-col items-center justify-center h-52 gap-3">
          <Loader2 size={28} className="animate-spin text-amber-400" />
          <p className="text-slate-400 text-sm">Generating {sourceLabel} questions…</p>
        </div>
      </div>
    )
  }

  if (!isGenerating && deck.length === 0) {
    return (
      <div className="max-w-2xl mx-auto">
        {toolbar()}
        <div className="flex flex-col items-center justify-center h-52 gap-3 text-center">
          <p className="text-slate-500 text-sm">No questions yet for <span className="text-slate-300">{sourceLabel}</span>.</p>
          {!staticMode && (
            <button onClick={handleGenerateMore}
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-semibold text-sm transition-colors">
              Generate {INITIAL_COUNT} questions
            </button>
          )}
        </div>
      </div>
    )
  }

  if (done) {
    const pct = Math.round((score / deck.length) * 100)
    const grade = pct >= 90 ? 'text-emerald-400' : pct >= 70 ? 'text-amber-400' : 'text-red-400'
    return (
      <div className="max-w-2xl mx-auto">
        {toolbar(true)}
        <div className="text-center py-10">
          <div className={`text-7xl font-black mb-2 ${grade}`}>{pct}%</div>
          <p className="text-white text-xl font-semibold mb-1">{score} / {deck.length} correct</p>
          <p className="text-slate-500 mb-8">{pct >= 90 ? 'Outstanding!' : pct >= 70 ? 'Good work!' : 'Keep studying!'}</p>
          <button onClick={reset} className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-bold transition-colors">
            <RefreshCw size={16} /> Try Again
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto">
      {toolbar()}

      <div className="flex items-center justify-between mb-4">
        <span className="text-slate-500 text-sm">Question {idx + 1} of {deck.length}</span>
        <span className="text-sm font-medium px-3 py-1 rounded-full bg-slate-800 text-slate-300">{score}/{idx} correct</span>
      </div>

      <div className="w-full bg-slate-800 rounded-full h-1 mb-5">
        <div className="bg-amber-400 h-1 rounded-full transition-all duration-300" style={{ width: `${(idx / deck.length) * 100}%` }} />
      </div>

      <div className="bg-slate-800 rounded-xl p-5 mb-4">
        <p className="text-white font-medium text-lg leading-relaxed">{current.question}</p>
      </div>

      <div className="space-y-2.5 mb-5">
        {current.options.map((opt, i) => {
          let base = 'w-full text-left p-4 rounded-xl border transition-all flex items-start gap-3 '
          if (selected === null) base += 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white cursor-pointer'
          else if (i === current.correct) base += 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300 cursor-default'
          else if (i === selected) base += 'bg-red-500/10 border-red-500/40 text-red-300 cursor-default'
          else base += 'bg-slate-800/40 border-slate-700/40 text-slate-600 cursor-default'
          return (
            <button key={i} onClick={() => pick(i)} className={base}>
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-slate-700 flex items-center justify-center text-xs font-bold text-slate-400">
                {String.fromCharCode(65 + i)}
              </span>
              <span className="flex-1 leading-relaxed">{opt}</span>
              {selected !== null && i === current.correct && <CheckCircle2 className="text-emerald-400 flex-shrink-0 self-center" size={18} />}
              {selected !== null && i === selected && i !== current.correct && <XCircle className="text-red-400 flex-shrink-0 self-center" size={18} />}
            </button>
          )
        })}
      </div>

      {selected !== null && (
        <div className="bg-slate-800 border-l-4 border-amber-500 rounded-r-xl p-4 mb-4">
          <p className="text-xs text-amber-500 uppercase tracking-widest font-semibold mb-1.5">Explanation</p>
          <p className="text-slate-300 text-sm leading-relaxed">{current.explanation}</p>
        </div>
      )}

      {selected !== null && (
        <button onClick={next} className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-bold transition-colors">
          {idx === deck.length - 1 ? 'See Results →' : 'Next Question →'}
        </button>
      )}
    </div>
  )
}
