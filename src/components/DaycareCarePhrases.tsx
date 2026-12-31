// デイの個別記録の「登録した言葉」の欄（2026-12-31 本人指示・0079）。
//
// ・押すと、登録した文がそのまま個別記録の文に入る。〔＋ 言葉を登録〕で、ボタンの言葉と出る文（3通りまで）を足す
// ・〔登録を直す〕で一覧を開き、直す・外す。直しても、書き終えた個別記録の文は変わらない（文そのものを残しているため）
// ・書きかけの登録は画面（親）が項目ごとに持つ＝ほかの項目・ほかの方を開いても消えない。端末に残さない
// 個人情報: 登録した言葉は全員の画面に出るので、氏名やその方だけの事を書かないよう欄の下に書く
import { useState } from 'react'
import { CARE_KIND_LABEL, CARE_LABEL_MAX, CARE_PHRASE_MAX, CARE_PHRASE_WAYS, phrasePick } from '../lib/daycareCareText'
import type { CareKind, CarePhrase } from '../lib/daycareCareText'

/** 書きかけの登録（base＝直している行。null＝新しく足す） */
export interface PhraseForm {
  base: CarePhrase | null
  label: string
  texts: string[]
  /** いつもと違う事の欄から作った時の元の文（登録できたら、その欄を空にして言葉に置き換える） */
  from: string | null
}
export const emptyPhraseForm = (text = ''): PhraseForm => ({ base: null, label: '', texts: [text], from: text === '' ? null : text })
export function isPhraseFormDirty(f: PhraseForm): boolean {
  const texts = f.texts.filter((t) => t.trim() !== '')
  if (f.base === null) return f.label.trim() !== '' || texts.length > 0
  return f.label !== f.base.label || JSON.stringify(texts) !== JSON.stringify(f.base.texts)
}

const BTN = 'inline-flex min-h-tap items-center justify-center rounded border border-border-strong bg-surface px-3 text-base text-ink disabled:border-border disabled:text-ink3'
const BTN_LINE = 'inline-flex min-h-tap items-center justify-center rounded border border-primary bg-surface px-3 text-base font-bold text-primary disabled:border-border disabled:text-ink3'
const FIELD = 'block w-full scroll-mb-64 rounded border border-border-strong bg-surface p-2 text-base text-ink'

export interface DaycareCarePhrasesProps {
  id: string
  kind: CareKind
  /** この項目の登録した言葉（null＝読めない） */
  phrases: readonly CarePhrase[] | null
  picks: readonly string[]
  canPress: boolean
  canRegister: boolean
  form: PhraseForm | null
  error: string | null
  busy: boolean
  onPress: (pick: string) => void
  onForm: (f: PhraseForm | null) => void
  onSave: () => void
  onRemove: (p: CarePhrase) => void
}

export function DaycareCarePhrases({ id, kind, phrases, picks, canPress, canRegister, form, error, busy, onPress, onForm, onSave, onRemove }: DaycareCarePhrasesProps) {
  const [manage, setManage] = useState(false)
  const list = phrases ?? []
  const title = `${CARE_KIND_LABEL[kind]}の登録した言葉`
  return (
    <div className="space-y-2 lg:col-span-2">
      <div role="group" aria-label={title} className="flex items-start gap-gap">
        <span className="flex min-h-tap w-20 shrink-0 items-center text-sm font-bold text-ink2">登録済み</span>
        <div className="flex min-w-0 flex-1 flex-wrap gap-gap">
          {phrases === null ? <p className="flex min-h-tap items-center text-sm text-ink2">登録した言葉を読み込めませんでした（ほかの言葉で書けます）。</p> : null}
          {list.map((p) => {
            const on = picks.includes(phrasePick(p.id))
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={on}
                disabled={!canPress}
                onClick={() => onPress(phrasePick(p.id))}
                className={`inline-flex min-h-tap min-w-tap items-center justify-center rounded px-3 text-base text-ink disabled:text-ink3 ${on ? 'border-2 border-primary bg-accent-bg font-bold' : 'border border-border-strong bg-surface'}`}
              >
                {on ? <span aria-hidden="true">✓ </span> : null}
                {p.label}
              </button>
            )
          })}
          {phrases !== null && form === null ? (
            <button type="button" disabled={!canRegister} onClick={() => onForm(emptyPhraseForm())} className={BTN_LINE}>
              ＋ 言葉を登録
            </button>
          ) : null}
          {list.length > 0 && form === null ? (
            <button type="button" aria-expanded={manage} disabled={!canRegister} onClick={() => setManage(!manage)} className={BTN}>
              {manage ? '一覧を閉じる' : '登録を直す'}
            </button>
          ) : null}
        </div>
      </div>

      {manage && form === null && list.length > 0 ? (
        <ul aria-label={`${title}の一覧`} className="divide-y divide-border rounded border border-border bg-surface">
          {list.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-gap p-2">
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-base font-bold text-ink">{p.label}</p>
                {p.texts.map((t) => (
                  <p key={t} className="text-sm text-ink2">
                    {t}
                  </p>
                ))}
              </div>
              <button type="button" disabled={!canRegister} onClick={() => onForm({ base: p, label: p.label, texts: [...p.texts], from: null })} className={BTN} aria-label={`「${p.label}」を直す`}>
                直す
              </button>
              <button type="button" disabled={!canRegister} onClick={() => onRemove(p)} className={BTN} aria-label={`「${p.label}」を登録から外す`}>
                外す
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {form !== null ? (
        <div role="group" aria-label={form.base === null ? '言葉を登録' : '登録した言葉を直す'} className="space-y-2 rounded border border-primary bg-surface2 p-3">
          <p className="text-base font-bold text-ink">{form.base === null ? `${CARE_KIND_LABEL[kind]}に言葉を登録` : `「${form.base.label}」を直す`}</p>
          <div>
            <label htmlFor={`${id}-pl`} className="block text-sm font-bold text-ink2">
              ボタンの言葉（{CARE_LABEL_MAX}字まで）
            </label>
            <input id={`${id}-pl`} type="text" autoFocus autoComplete="off" value={form.label} maxLength={CARE_LABEL_MAX} disabled={busy} onChange={(e) => onForm({ ...form, label: e.target.value })} className={`${FIELD} min-h-tap`} />
          </div>
          {form.texts.map((t, i) => (
            <div key={i}>
              <label htmlFor={`${id}-pt${i}`} className="block text-sm font-bold text-ink2">
                {i === 0 ? `押した時に出る文（${CARE_PHRASE_MAX}字まで）` : `別の言い方 ${i}（空でもよい）`}
              </label>
              <textarea
                id={`${id}-pt${i}`}
                value={t}
                rows={2}
                maxLength={CARE_PHRASE_MAX}
                disabled={busy}
                onChange={(e) => onForm({ ...form, texts: form.texts.map((x, k) => (k === i ? e.target.value : x)) })}
                className={FIELD}
              />
            </div>
          ))}
          <p className="text-sm text-ink2">全員の画面に出ます。氏名や、その方だけの事は書かないでください。文の終わりの「。」は自動で付きます。</p>
          {error !== null ? (
            <p role="alert" className="text-base text-danger">
              <span aria-hidden="true">▲ </span>
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-gap">
            <button type="button" disabled={busy || !canRegister} onClick={onSave} className={BTN_LINE}>
              {busy ? '登録しています…' : form.base === null ? '登録する' : '直した内容で登録する'}
            </button>
            {form.texts.length < CARE_PHRASE_WAYS ? (
              <button type="button" disabled={busy} onClick={() => onForm({ ...form, texts: [...form.texts, ''] })} className={BTN}>
                ＋ 別の言い方を足す
              </button>
            ) : null}
            <button type="button" disabled={busy} onClick={() => onForm(null)} className={BTN}>
              やめる
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
