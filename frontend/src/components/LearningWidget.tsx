import { useState, useRef, useEffect, Component } from 'react'
import type { ReactNode } from 'react'

class TabErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null }
  static getDerivedStateFromError(e: Error) { return { error: e.message } }
  render() {
    if (this.state.error) return (
      <div className="p-6 text-sm text-red-400 bg-red-500/10 rounded-xl">
        <p className="font-semibold mb-1">Failed to render this tab</p>
        <p className="text-red-300/70">{this.state.error}</p>
        <p className="mt-2 text-slate-400">Try regenerating this note.</p>
      </div>
    )
    return this.props.children
  }
}
import type { LearningContent } from '../types'
import type { MoreSource, RegenerateTab } from '../api'
import { moreFlashcards, moreQuiz, regenerateTab } from '../api'
import { RefreshCw } from 'lucide-react'
import { MemoryPalaceTab } from './tabs/MemoryPalaceTab'
import { FlashcardsTab } from './tabs/FlashcardsTab'
import { MnemonicsTab } from './tabs/MnemonicsTab'
import { StoryTab } from './tabs/StoryTab'
import { VisualMapTab } from './tabs/VisualMapTab'
import { QuizTab } from './tabs/QuizTab'
import { CheatSheetTab } from './tabs/CheatSheetTab'
import { BlogTab } from './tabs/BlogTab'
import { AskAITab } from './tabs/AskAITab'
import { SourceTab } from './tabs/SourceTab'
import type { AutoBlog } from '../api'

const ALL_TABS = [
  { id: 'cheatsheet', label: '⚡ Cheat Sheet',     staticOk: true  },
  { id: 'flashcards', label: '🃏 Flashcards',       staticOk: true  },
  { id: 'quiz',       label: '✅ Quiz',             staticOk: true  },
  { id: 'visual',     label: '📊 Visual Map',       staticOk: true  },
  { id: 'story',      label: '📖 Story',            staticOk: true  },
  { id: 'mnemonics',  label: '🧠 Mnemonics',        staticOk: true  },
  { id: 'memory',     label: '🏛️ Memory Palace',   staticOk: true  },
  { id: 'askai',      label: '💬 Ask AI',           staticOk: false },
  { id: 'blog',       label: '✍️ Blog / LinkedIn', staticOk: false },
  { id: 'source',     label: '📄 Source',           staticOk: false },
] as const

type TabId = (typeof ALL_TABS)[number]['id']

interface Props {
  content: LearningContent
  title: string
  itemPath: string
  autoBlog: (AutoBlog & { status: 'loading' | 'ready' | 'error' }) | null
  staticMode?: boolean
  isStreaming?: boolean
  onContentUpdate: (updated: LearningContent) => void
}

// Which cache field is null/empty for each tab?
function tabIsMissing(content: LearningContent, tabId: string): boolean {
  if (tabId === 'cheatsheet') return !content.cheat_sheet
  if (tabId === 'flashcards') return !content.flashcards?.length
  if (tabId === 'quiz')       return !content.quiz?.length
  if (tabId === 'visual')     return !content.visual_map
  if (tabId === 'story')      return !content.story
  if (tabId === 'mnemonics')  return !content.mnemonics?.length
  if (tabId === 'memory')     return !content.memory_palace
  return false
}

function SkeletonLines({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3 animate-pulse">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="h-4 bg-slate-800 rounded" style={{ width: `${75 + (i % 3) * 10}%` }} />
      ))}
    </div>
  )
}

function MissingTab({ label, tabId, onRegen, isRegening, isStreaming }: {
  label: string
  tabId: string
  onRegen?: (tab: RegenerateTab) => void
  isRegening?: boolean
  isStreaming?: boolean
}) {
  if (isStreaming) {
    return (
      <div className="space-y-6 pt-2">
        <SkeletonLines count={3} />
        <SkeletonLines count={5} />
        <SkeletonLines count={4} />
        <div className="flex items-center gap-2 text-xs text-amber-400/60 mt-4">
          <RefreshCw size={10} className="animate-spin" />
          Generating {label}…
        </div>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-16 text-center">
      <div className="text-slate-500 text-sm">{label} content wasn't generated.</div>
      {onRegen && (
        <button
          onClick={() => onRegen(tabId as RegenerateTab)}
          disabled={isRegening}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-400 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <RefreshCw size={13} className={isRegening ? 'animate-spin' : ''} />
          {isRegening ? 'Regenerating…' : `Regenerate ${label}`}
        </button>
      )}
    </div>
  )
}

export function LearningWidget({ content, title, itemPath, autoBlog, staticMode, isStreaming, onContentUpdate }: Props) {
  const TABS = staticMode ? ALL_TABS.filter(t => t.staticOk) : ALL_TABS
  const [active, setActive] = useState<TabId>(() => {
    const saved = localStorage.getItem('activeTab') as TabId | null
    return saved && ALL_TABS.some(t => t.id === saved) ? saved : 'cheatsheet'
  })
  const handleSetActive = (tab: TabId) => {
    localStorage.setItem('activeTab', tab)
    setActive(tab)
  }
  // Use counters so concurrent generations keep spinner visible until ALL finish
  const [fcCount, setFcCount] = useState(0)
  const [quizCount, setQuizCount] = useState(0)
  const [regenTab, setRegenTab] = useState<string | null>(null)
  // Ref always holds latest content to avoid stale closures in async handlers
  const contentRef = useRef(content)
  useEffect(() => { contentRef.current = content }, [content])

  const handleRegenTab = async (tabId: RegenerateTab) => {
    setRegenTab(tabId)
    try {
      const updated = await regenerateTab(itemPath, tabId)
      onContentUpdate(updated)
    } catch (e) {
      alert(`Regeneration failed: ${e}`)
    } finally {
      setRegenTab(null)
    }
  }

  const handleMoreFlashcards = async (count: number, source: MoreSource) => {
    setFcCount(n => n + 1)
    try {
      const newCards = await moreFlashcards(itemPath, count, source)
      const cur = contentRef.current
      if (source === 'general') {
        onContentUpdate({ ...cur, flashcards: [...(cur.flashcards ?? []), ...newCards] })
      } else {
        const prev = cur.flashcards_sources?.[source] ?? []
        onContentUpdate({
          ...cur,
          flashcards_sources: { ...cur.flashcards_sources, [source]: [...prev, ...newCards] },
        })
      }
    } finally {
      setFcCount(n => n - 1)
    }
  }

  const handleMoreQuiz = async (count: number, source: MoreSource) => {
    setQuizCount(n => n + 1)
    try {
      const newQs = await moreQuiz(itemPath, count, source)
      const cur = contentRef.current
      if (source === 'general') {
        onContentUpdate({ ...cur, quiz: [...(cur.quiz ?? []), ...newQs] })
      } else {
        const prev = cur.quiz_sources?.[source] ?? []
        onContentUpdate({
          ...cur,
          quiz_sources: { ...cur.quiz_sources, [source]: [...prev, ...newQs] },
        })
      }
    } finally {
      setQuizCount(n => n - 1)
    }
  }

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
      {/* Sub-tab bar */}
      <div className="border-b border-slate-800">
        <div className="flex overflow-x-auto scrollbar-hide">
          {TABS.map(tab => {
            const missing = !staticMode && tabIsMissing(content, tab.id) && !['askai','blog'].includes(tab.id)
            const isRegening = regenTab === tab.id
            return (
              <button
                key={tab.id}
                onClick={() => handleSetActive(tab.id)}
                className={`
                  relative flex-shrink-0 px-5 py-3.5 text-sm font-medium transition-all border-b-2
                  ${active === tab.id
                    ? 'border-amber-400 text-amber-400 bg-amber-400/5'
                    : 'border-transparent text-slate-500 hover:text-slate-300 hover:border-slate-600'}
                `}
              >
                {tab.label}
                {missing && (
                  <span className="ml-1.5 inline-block w-1.5 h-1.5 rounded-full bg-orange-400 align-middle" title="Tab content missing" />
                )}
                {isRegening && (
                  <span className="ml-1.5 inline-block"><RefreshCw size={10} className="inline animate-spin text-amber-400" /></span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Content */}
      <div className="p-6 min-h-[540px]">
      <TabErrorBoundary>
        {active === 'cheatsheet' && (
          content.cheat_sheet
            ? <CheatSheetTab data={content.cheat_sheet} />
            : <MissingTab label="Cheat Sheet" tabId="cheatsheet" isStreaming={isStreaming} onRegen={!staticMode && !isStreaming ? handleRegenTab : undefined} isRegening={regenTab ==='cheatsheet'} />
        )}
        {active === 'flashcards' && (content.flashcards?.length
          ? <FlashcardsTab content={content} itemPath={itemPath} onGenerateMore={handleMoreFlashcards} isGenerating={fcCount > 0} staticMode={staticMode} />
          : <MissingTab label="Flashcards" tabId="flashcards" isStreaming={isStreaming} onRegen={!staticMode && !isStreaming ? handleRegenTab : undefined} isRegening={regenTab ==='flashcards'} />
        )}
        {active === 'quiz' && (content.quiz?.length
          ? <QuizTab content={content} itemPath={itemPath} onGenerateMore={handleMoreQuiz} isGenerating={quizCount > 0} staticMode={staticMode} />
          : <MissingTab label="Quiz" tabId="quiz" isStreaming={isStreaming} onRegen={!staticMode && !isStreaming ? handleRegenTab : undefined} isRegening={regenTab ==='quiz'} />
        )}
        {active === 'visual'    && (content.visual_map
          ? <VisualMapTab data={content.visual_map} />
          : <MissingTab label="Visual Map" tabId="visual" isStreaming={isStreaming} onRegen={!staticMode && !isStreaming ? handleRegenTab : undefined} isRegening={regenTab ==='visual'} />
        )}
        {active === 'story'     && (content.story
          ? <StoryTab story={content.story} />
          : <MissingTab label="Story" tabId="story" isStreaming={isStreaming} onRegen={!staticMode && !isStreaming ? handleRegenTab : undefined} isRegening={regenTab ==='story'} />
        )}
        {active === 'mnemonics' && (content.mnemonics?.length
          ? <MnemonicsTab mnemonics={content.mnemonics} />
          : <MissingTab label="Mnemonics" tabId="mnemonics" isStreaming={isStreaming} onRegen={!staticMode && !isStreaming ? handleRegenTab : undefined} isRegening={regenTab ==='mnemonics'} />
        )}
        {active === 'memory'    && (content.memory_palace
          ? <MemoryPalaceTab data={content.memory_palace} />
          : <MissingTab label="Memory Palace" tabId="memory" isStreaming={isStreaming} onRegen={!staticMode && !isStreaming ? handleRegenTab : undefined} isRegening={regenTab ==='memory'} />
        )}
        {active === 'askai'     && <AskAITab itemPath={itemPath} title={title} />}
        {active === 'blog'      && <BlogTab content={content} title={title} itemPath={itemPath} autoBlog={autoBlog} />}
        {active === 'source'    && <SourceTab itemPath={itemPath} />}
      </TabErrorBoundary>
      </div>
    </div>
  )
}
