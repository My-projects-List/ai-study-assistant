import { useState } from 'react'
import type { VisualMap } from '../../types'

type View = 'concepts' | 'comparison' | 'decision'

const colors: Record<string, { bg: string; text: string; border: string; dot: string }> = {
  amber:  { bg: 'bg-amber-500/10',  text: 'text-amber-400',  border: 'border-amber-500/20',  dot: 'bg-amber-400'  },
  blue:   { bg: 'bg-blue-500/10',   text: 'text-blue-400',   border: 'border-blue-500/20',   dot: 'bg-blue-400'   },
  green:  { bg: 'bg-emerald-500/10',text: 'text-emerald-400',border: 'border-emerald-500/20',dot: 'bg-emerald-400'},
  purple: { bg: 'bg-purple-500/10', text: 'text-purple-400', border: 'border-purple-500/20', dot: 'bg-purple-400' },
}

function colorOf(name: string) {
  return colors[name] ?? colors.amber
}

export function VisualMapTab({ data }: { data: VisualMap }) {
  const [view, setView] = useState<View>('concepts')
  const table = data.comparison_table

  return (
    <div className="max-w-4xl mx-auto">
      {/* View selector */}
      <div className="flex gap-2 mb-6">
        {(
          [
            { id: 'concepts' as View, label: 'Key Concepts' },
            { id: 'comparison' as View, label: 'Comparison' },
            { id: 'decision' as View, label: 'Decision Guide' },
          ] as const
        ).map(v => (
          <button
            key={v.id}
            onClick={() => setView(v.id)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              view === v.id
                ? 'bg-amber-500/15 text-amber-400 border border-amber-500/25'
                : 'bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {v.label}
          </button>
        ))}
      </div>

      {/* Key Concepts */}
      {view === 'concepts' && (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {data.key_concepts.map((kc, i) => {
            const c = colorOf(kc.color)
            return (
              <div key={i} className={`${c.bg} border ${c.border} rounded-xl p-4`}>
                <div className={`${c.text} font-bold mb-2`}>{kc.concept}</div>
                <p className="text-slate-400 text-sm leading-relaxed">
                  {kc.description}
                </p>
              </div>
            )
          })}
        </div>
      )}

      {/* Comparison Table */}
      {view === 'comparison' && (
        <div>
          <h3 className="font-semibold text-white mb-3">{table.title}</h3>
          <div className="overflow-x-auto rounded-xl border border-slate-700">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700">
                  {table.headers.map((h, i) => (
                    <th
                      key={i}
                      className={`text-left p-4 font-semibold ${
                        i === 0
                          ? 'text-slate-400 w-40'
                          : i === 1
                          ? 'text-amber-400'
                          : 'text-blue-400'
                      }`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, i) => (
                  <tr
                    key={i}
                    className="border-b border-slate-800/70 hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="p-4 text-slate-400 font-medium">{row.aspect}</td>
                    {row.values.map((val, vi) => (
                      <td key={vi} className={`p-4 ${row.winner === vi ? 'text-white font-semibold' : 'text-slate-500'}`}>
                        <div className="flex items-center gap-2">
                          {row.winner === vi && (
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-shrink-0" />
                          )}
                          <span>{val}</span>
                        </div>
                        {row.winner === vi && row.winner_note && (
                          <p className="text-xs text-slate-500 mt-0.5 ml-3.5">{row.winner_note}</p>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-600 mt-2">
            Green dot = winner for that row
          </p>
        </div>
      )}

      {/* Decision Grid */}
      {view === 'decision' && (
        <div className="space-y-3">
          {data.decision_grid.map((item, i) => {
            const c = colorOf(item.color)
            return (
              <div key={i} className={`${c.bg} border ${c.border} rounded-xl p-4`}>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1">
                    <p className="text-slate-200 font-medium text-sm">{item.scenario}</p>
                    <p className="text-slate-500 text-xs mt-1">{item.reason}</p>
                  </div>
                  <div
                    className={`flex-shrink-0 px-3 py-1.5 rounded-lg ${c.bg} border ${c.border} ${c.text} font-bold text-sm`}
                  >
                    {item.recommendation}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
