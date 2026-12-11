import type { CheatSheet } from '../../types'
import { Zap, Hash, Lightbulb } from 'lucide-react'

export function CheatSheetTab({ data }: { data: CheatSheet }) {
  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {/* One-line summary */}
      <div className="bg-amber-500/10 border border-amber-500/25 rounded-xl p-5">
        <p className="text-amber-200 font-semibold text-lg leading-relaxed">
          {data.one_sentence_summary}
        </p>
      </div>

      {/* Must-remember bullets */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <Zap className="text-amber-400" size={16} />
          <h3 className="text-xs font-bold uppercase tracking-widest text-slate-400">
            Must Remember
          </h3>
        </div>
        <ul className="space-y-2">
          {data.bullets.map((b, i) => (
            <li
              key={i}
              className={`flex items-start gap-3 px-4 py-3 rounded-lg ${
                b.emphasis
                  ? 'bg-slate-800 border-l-2 border-amber-500'
                  : 'bg-slate-800/50'
              }`}
            >
              <span className="text-amber-500 font-bold text-sm flex-shrink-0 mt-0.5">
                {i + 1}.
              </span>
              <span
                className={b.emphasis ? 'text-white font-medium' : 'text-slate-300'}
              >
                {b.text}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {/* Key numbers */}
      {data.numbers_to_remember?.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-3">
            <Hash className="text-blue-400" size={16} />
            <h3 className="text-xs font-bold uppercase tracking-widest text-slate-400">
              Key Numbers
            </h3>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {data.numbers_to_remember.map((n, i) => (
              <div
                key={i}
                className="bg-blue-500/10 border border-blue-500/20 rounded-lg p-3 text-sm text-blue-300"
              >
                {n}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Mental model */}
      {data.mental_model && (
        <div>
          <div className="flex items-center gap-2 mb-3">
            <Lightbulb className="text-emerald-400" size={16} />
            <h3 className="text-xs font-bold uppercase tracking-widest text-slate-400">
              Mental Model
            </h3>
          </div>
          <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-4 text-emerald-300 leading-relaxed">
            {data.mental_model}
          </div>
        </div>
      )}
    </div>
  )
}
