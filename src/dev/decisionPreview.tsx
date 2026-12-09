// 「指示・決定事項」の窓・縦長のボタン・分類の窓の印・自由な色の見本（decision-preview.html から開く。npx vite で開いて見るだけ・公開物に入らない）。
// ・架空データだけ（利用者は「架空利用者」、職員は「架空職員」）。保存は見本のメモリだけ（DB に送らない）
// ・今日は端末の今日。?mode=dark で暗い配色・?open=1 で窓を開いた状態から・?open=office で事務連絡の窓を開いた状態から（0072）
// ・db.ts の関数は呼ばない（DecisionDialog に架空の load・save を渡す）

import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../index.css'
import '../styles/sheet.css'
import { DecisionDialog, DecisionRailButton, DecisionToggle, OfficeRailButton, OfficeToggle } from '../components/DecisionBoard'
import { ColorPicker, SheetCell } from '../components/sheet'
import { COLOR_HEX_CLASS, colorHexStyle } from '../lib/noteColor'
import { addDays, todayIso } from '../lib/format'
import { noteRowHex } from '../lib/decision'
import type { Note, NoteColor } from '../lib/types'

const params = new URLSearchParams(location.search)
if (params.get('mode') === 'dark') document.documentElement.dataset.mode = 'dark'

const T = todayIso()
const base = (id: number, ago: number, body: string, extra: Partial<Note> = {}): Note => ({
  id,
  note_on: addDays(T, -ago),
  shift: 'day',
  facility: null,
  category: null,
  resident_id: id % 3 === 0 ? null : id,
  role_tags: [],
  importance: 'normal',
  body,
  occurred_at: null,
  ongoing: false,
  ended_at: null,
  reporter_id: (id % 4) + 1,
  color: null,
  after16: false,
  decision: true,
  decision_keep: false,
  rev: 1,
  ...extra,
})
let store: Note[] = [
  base(1, 0, '架空の指示: 夕食後の服薬は看護師が確認してから配る（今週いっぱい）'),
  base(2, 0, '架空の決定: 入浴の順番を変更。午前は2階から', { shift: 'night' }),
  base(3, 2, '架空の連絡: 全体へ。消耗品の発注は金曜日にまとめる'),
  base(4, 5, '架空の指示: 水分は1日1200mlを目安に記録する（主治医の指示・架空）', { after16: true }),
  base(5, 12, '架空の決定: 面会は予約制のまま続ける（保護した分）', { decision_keep: true }),
  base(6, 20, '印の無い行（窓には出ない）', { decision: false }),
  base(7, 40, '架空の事務連絡: 年末年始の面会の受付時間は事務所に掲示のとおり', { decision: false, office_notice: true }),
  base(8, 90, '架空の事務連絡: 制服の貸し出しは事務所で受け付ける', { decision: false, office_notice: true }),
]

function App() {
  const [open, setOpen] = useState(params.get('open') === '1')
  const [mark, setMark] = useState(false)
  const [officeOpen, setOfficeOpen] = useState(params.get('open') === 'office')
  const [offMark, setOffMark] = useState(params.get('mark') === 'office')
  const [color, setColor] = useState<NoteColor | null>(null)
  const [hex, setHex] = useState<string | null>('#c6ebba')
  const [late, setLate] = useState('架空の夕方の**大事な**申し送り（__要確認__）')
  const [jumped, setJumped] = useState('')
  // 行の地は日報と同じ決め方（指示・決定事項＝黄色・事務連絡＝薄い緑・それ以外は選んだ色）
  const rowStyle = colorHexStyle(noteRowHex({ decision: mark, office_notice: offMark, color_hex: hex }))
  return (
    <main className="min-h-screen bg-bg p-4 text-ink">
      <h1 className="mb-2 text-lg font-bold">指示・決定事項と自由な色の見本（架空データ）</h1>
      <div className="dsheet-stack space-y-1">
        <p data-presence-empty="" className="truncate text-sm" />
        <div className="dsheet-frame-wrap">
          <DecisionRailButton onOpen={() => setOpen(true)} />
          <OfficeRailButton onOpen={() => setOfficeOpen(true)} />
          <div className="dsheet-frame flex-1 rounded border border-border-strong bg-surface p-3" style={{ minHeight: 420 }}>
            <p className="mb-2 text-base">（ここに日報の表が入る。左の黄色いボタンは表をスクロールしても同じ位置に残る）</p>
            <div className={`flex items-center gap-gap border border-border p-1 ${COLOR_HEX_CLASS}`} style={rowStyle ?? undefined}>
              <span className="flex-1 text-base text-ink">架空利用者01　架空の申し送り本文（自由な色の行）</span>
              <span className="text-sm text-ink2">架空職員</span>
              <ColorPicker
                value={color}
                hex={hex}
                onPickHex={(h) => {
                  setHex(h)
                  setColor(null)
                }}
                onChange={(c) => {
                  setColor(c)
                  setHex(null)
                }}
                ariaLabel="この行の色"
              />
            </div>
            <div className={`dsheet-night-body mt-2 border border-border p-1 ${COLOR_HEX_CLASS}`} style={colorHexStyle('#123456') ?? undefined}>
              夜勤の赤字の本文（濃い自由な色の地）
            </div>
            <div className="mt-4 space-y-3">
              <DecisionToggle value={mark} disabled={false} onChange={setMark} />
              <OfficeToggle value={offMark} disabled={false} onChange={setOffMark} />
            </div>
          </div>
        </div>
      </div>
      <p data-testid="jumped">{jumped === '' ? '' : `〔リンク〕で移る先: ${jumped}`}</p>
      {/* 16時以降の欄の水色の帯と、Enter だけで改行するセル（架空の文） */}
      <section aria-label="16時以降の欄の見本" className="mt-4 border border-border-strong">
        <div className="dsheet-note-title dsheet-title-note dsheet-title-late flex items-center gap-1 px-1 font-bold">日勤申し送り（16時以降）</div>
        {[0, 1].map((i) => (
          <div key={i} className={i ? 'sheet-alt' : ''}>
            <SheetCell
              value={i ? '架空の申し送り（2行目の見本）' : late}
              onCommit={(v) => setLate(v)}
              width="100%"
              align="left"
              multiline
              placeholder="内容"
              ariaLabel={`16時以降の見本${i + 1}`}
              as="div"
              tone="row"
              rich={i === 0}
            />
          </div>
        ))}
      </section>
      <DecisionDialog
        open={open}
        onClose={() => setOpen(false)}
        targetLabel={(id) => (id === null ? 'スタッフへ（全体）' : `架空利用者${String(id).padStart(2, '0')}`)}
        onPickDay={() => undefined}
        onJumpNote={(n) => setJumped(`${n.note_on}・${n.id}`)}
        onPast={() => setJumped('過去分')}
        load={async () => store}
        save={async (target, edits) => {
          const id = (target as { id: number }).id
          const v = (edits as Record<string, { value: unknown }>).decision_keep?.value === true
          store = store.map((n) => (n.id === id ? { ...n, decision_keep: v } : n))
          return { status: 'applied', row: store.find((n) => n.id === id) ?? null, applied: ['decision_keep'], settled: [], conflicts: [] }
        }}
      />
      <DecisionDialog
        kind="office"
        open={officeOpen}
        onClose={() => setOfficeOpen(false)}
        targetLabel={(id) => (id === null ? 'スタッフへ（全体）' : `架空利用者${String(id).padStart(2, '0')}`)}
        onPickDay={() => undefined}
        onJumpNote={(n) => setJumped(`${n.note_on}・${n.id}`)}
        onPast={() => setJumped('過去分')}
        load={async () => store}
        save={async (target, edits) => {
          const id = (target as { id: number }).id
          const v = (edits as Record<string, { value: unknown }>).office_notice?.value === true
          store = store.map((n) => (n.id === id ? { ...n, office_notice: v } : n))
          return { status: 'applied', row: store.find((n) => n.id === id) ?? null, applied: ['office_notice'], settled: [], conflicts: [] }
        }}
      />
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
