export interface MemoryRoom {
  name: string
  concepts: string[]
  anchor: string
  absurd_element: string
}

export interface MemoryPalace {
  location: string
  rooms: MemoryRoom[]
}

export interface Flashcard {
  front: string
  back: string
  tag: string
}

export interface Mnemonic {
  type: 'acronym' | 'phrase'
  acronym?: string
  expansion?: string
  phrase?: string
  for_concept: string
}

export interface StoryAct {
  number: number
  title: string
  narrative: string
  concepts_encoded: string[]
  is_twist: boolean
}

export interface Story {
  title: string
  acts: StoryAct[]
}

export interface ComparisonRow {
  aspect: string
  values: string[]
  winner: number
  winner_note?: string
}

export interface ComparisonTable {
  title: string
  headers: string[]
  rows: ComparisonRow[]
}

export interface DecisionItem {
  scenario: string
  recommendation: string
  reason: string
  color: string
}

export interface KeyConcept {
  concept: string
  description: string
  color: string
}

export interface VisualMap {
  comparison_table: ComparisonTable
  decision_grid: DecisionItem[]
  key_concepts: KeyConcept[]
}

export interface QuizQuestion {
  question: string
  options: string[]
  correct: number
  explanation: string
}

export interface CheatSheetBullet {
  text: string
  emphasis: boolean
}

export interface CheatSheet {
  one_sentence_summary: string
  bullets: CheatSheetBullet[]
  numbers_to_remember: string[]
  mental_model: string
}

export interface LearningContent {
  memory_palace: MemoryPalace | null
  flashcards: Flashcard[] | null
  mnemonics: Mnemonic[] | null
  story: Story | null
  visual_map: VisualMap | null
  quiz: QuizQuestion[] | null
  cheat_sheet: CheatSheet | null
  flashcards_sources?: Record<string, Flashcard[]>
  quiz_sources?: Record<string, QuizQuestion[]>
}

export interface PDFInfo {
  name: string
  stem: string
  cached: boolean
}

export interface TreeItem {
  type: 'folder' | 'pdf' | 'text'
  name: string
  path: string
  cached?: boolean
  children?: TreeItem[]
}
