import { useState } from 'react'
import type { Story } from '../../types'
import { Zap } from 'lucide-react'

export function StoryTab({ story }: { story: Story }) {
  const [activeAct, setActiveAct] = useState(0)
  const act = story.acts[activeAct]

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-6">
        <h2 className="text-xl font-bold text-white">{story.title}</h2>
        <p className="text-slate-500 text-sm mt-0.5">
          A narrative encoding every key concept
        </p>
      </div>

      {/* Act selector */}
      <div className="flex gap-2 mb-6 overflow-x-auto scrollbar-hide">
        {story.acts.map((a, i) => (
          <button
            key={i}
            onClick={() => setActiveAct(i)}
            className={`flex-shrink-0 flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeAct === i
                ? 'bg-amber-500/15 text-amber-400 border border-amber-500/25'
                : 'bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {a.is_twist && <Zap size={12} className="text-yellow-400" />}
            Act {a.number}
          </button>
        ))}
      </div>

      {/* Act body */}
      {act && (
        <div
          className={`rounded-xl p-6 ${
            act.is_twist
              ? 'bg-yellow-500/8 border border-yellow-500/20'
              : 'bg-slate-800'
          }`}
        >
          <div className="flex items-center gap-2 mb-4">
            {act.is_twist && (
              <Zap className="text-yellow-400 flex-shrink-0" size={16} />
            )}
            <h3
              className={`text-lg font-bold ${
                act.is_twist ? 'text-yellow-300' : 'text-white'
              }`}
            >
              {act.is_twist ? 'TWIST — ' : ''}
              {act.title}
            </h3>
          </div>

          <p className="text-slate-300 leading-relaxed whitespace-pre-line">
            {act.narrative}
          </p>

          {act.concepts_encoded.length > 0 && (
            <div className="mt-5 pt-4 border-t border-slate-700">
              <p className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-2">
                Concepts in this act
              </p>
              <div className="flex flex-wrap gap-2">
                {act.concepts_encoded.map((c, i) => (
                  <span
                    key={i}
                    className="px-2.5 py-1 bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs rounded-full"
                  >
                    {c}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Progress bar */}
      <div className="flex gap-1.5 mt-4">
        {story.acts.map((_, i) => (
          <button
            key={i}
            onClick={() => setActiveAct(i)}
            className={`flex-1 h-1.5 rounded-full transition-all ${
              i === activeAct ? 'bg-amber-400' : 'bg-slate-700 hover:bg-slate-600'
            }`}
          />
        ))}
      </div>
    </div>
  )
}
