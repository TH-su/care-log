// 設定画面の「音声入力の言い換え表」（2026-11-28 代表者「推奨どおり、言い換え表の編集画面を作って」）。
// 音声入力で出やすい書き方を、記録で使う書き方に直す表（1行に「認識で出る語=記録で使う語」）を、
// 事務・管理者が画面から直す。保存先は app_settings の voice_terms（施設ごと・全端末に効く）。
// - 現場のログインには見るだけ（直す欄・保存のボタンを出さない）
// - 読めない行は行の番号と理由を出し、直すまで保存させない
// - 「試す」は入れた文に今の表（既定＋この欄）を当てた結果を見せるだけ（どこにも保存しない）
// - ほかの端末が先に保存していたら上書きしない（db.ts の saveVoiceTerms が断る）
// - 保存していない直しがある間に画面を離れようとしたら確かめる（leaveGuard）
// - 表に実名・病名を書かない旨を画面に出す（音声入力の全端末に配られるため）

import { useEffect, useMemo, useRef, useState } from 'react'
import { canEditTargets, fetchMyRole, fetchVoiceTermsRow, saveVoiceTerms, subscribeMyRole, VOICE_TERMS_TEXT_MAX } from '../lib/db'
import type { MyRole } from '../lib/db'
import { registerUnsaved } from '../lib/leaveGuard'
import { checkVoiceTerms, DEFAULT_VOICE_TERMS, mergeVoiceTerms, tidyDictation } from '../lib/voiceText'
import { ErrorBlock, LoadingBlock, SectionCard } from './ui'

export function VoiceTermsEditor() {
  const [role, setRole] = useState<MyRole | null | undefined>(undefined)
  const [row, setRow] = useState<{ value: string; updatedAt: string | null } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [sample, setSample] = useState('')

  useEffect(() => {
    let alive = true
    const load = () => {
      fetchMyRole().then((r) => {
        if (alive) setRole(r)
      })
    }
    load()
    const off = subscribeMyRole(load)
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    setLoadError(null)
    fetchVoiceTermsRow()
      .then((r) => {
        if (!alive) return
        setRow(r)
        setText(r.value)
      })
      .catch((e) => {
        if (alive) setLoadError(e instanceof Error && e.message ? e.message : '言い換え表を読み込めませんでした。')
      })
    return () => {
      alive = false
    }
  }, [reload])

  const canEdit = canEditTargets(role)
  const dirty = row !== null && text !== row.value
  const dirtyRef = useRef(false)
  dirtyRef.current = canEdit && dirty
  useEffect(() => registerUnsaved(() => dirtyRef.current), [])

  const checked = useMemo(() => checkVoiceTerms(text), [text])
  const tooLong = text.length > VOICE_TERMS_TEXT_MAX
  const tried = useMemo(
    () => (sample.trim() === '' ? '' : tidyDictation(sample, mergeVoiceTerms(DEFAULT_VOICE_TERMS, checked.terms))),
    [sample, checked.terms],
  )

  async function save() {
    if (row === null) return
    setBusy(true)
    setMsg(null)
    try {
      const saved = await saveVoiceTerms(text, row.updatedAt)
      setRow(saved)
      setText(saved.value)
      setMsg({ tone: 'ok', text: `保存しました（${checked.terms.length}件）。次に音声入力の画面を開いた時から効きます。` })
    } catch (e) {
      setMsg({ tone: 'err', text: e instanceof Error && e.message ? e.message : '保存できませんでした。' })
    } finally {
      setBusy(false)
    }
  }

  function reread() {
    setMsg(null)
    setRow(null)
    setReload((n) => n + 1)
  }

  return (
    <SectionCard title="音声入力の言い換え表">
      <p className="text-base text-ink2">
        音声入力で出やすい書き方を、記録で使う書き方に直す表です。1行に「認識で出る語=記録で使う語」と書きます（例：体変換=体位変換）。
        全部の端末の音声入力に効きます。
      </p>
      <p className="mt-1 text-sm text-ink2">
        ひらがなの短い語（「ごえん」など）は、ほかの言葉の中（「ご遠慮」）にも当たるので避けてください。入居者・職員の名前や病名は書かないでください。
      </p>

      <details className="mt-3 rounded border border-border bg-surface2 px-3 py-2">
        <summary className="min-h-tap cursor-pointer py-2 text-base text-ink">はじめから入っている言い換え（{DEFAULT_VOICE_TERMS.length}件）</summary>
        <ul className="mt-1 space-y-1 text-base text-ink">
          {DEFAULT_VOICE_TERMS.map((t) => (
            <li key={t.from}>
              {t.from} → {t.to}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-sm text-ink2">下の表に同じ語を書くと、下の表の方を使います。</p>
      </details>

      {loadError !== null ? (
        <div className="mt-3">
          <ErrorBlock message={loadError} onRetry={reread} />
        </div>
      ) : row === null ? (
        <div className="mt-3">
          <LoadingBlock />
        </div>
      ) : (
        <div className="mt-3">
          <label htmlFor="voice-terms-text" className="text-base font-bold text-ink">
            この施設の言い換え（{checked.terms.length}件）
          </label>
          <textarea
            id="voice-terms-text"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setMsg(null)
            }}
            readOnly={!canEdit}
            rows={8}
            spellCheck={false}
            aria-describedby="voice-terms-problems"
            className="mt-1 w-full rounded-md border border-border bg-surface p-3 font-mono text-base text-ink read-only:bg-surface2"
          />
          {!canEdit && role !== undefined && (
            <p className="mt-1 text-sm text-ink2">直せるのは事務所・管理者のログインだけです。</p>
          )}
          <div id="voice-terms-problems" aria-live="polite">
            {tooLong && (
              <p role="alert" className="mt-2 rounded border border-danger bg-danger-bg px-3 py-2 text-sm text-ink">
                表が長すぎます（{VOICE_TERMS_TEXT_MAX.toLocaleString()}字まで）。行を減らしてください。
              </p>
            )}
            {checked.problems.length > 0 && (
              <div className="mt-2 rounded border border-warn bg-warn-bg px-3 py-2 text-sm text-ink">
                <p className="font-bold">読めない行があります（直すまで保存できません）</p>
                <ul className="mt-1 space-y-1">
                  {checked.problems.slice(0, 20).map((p) => (
                    <li key={`${p.line}-${p.reason}`}>
                      {p.line}行目：{p.reason}
                    </li>
                  ))}
                  {checked.problems.length > 20 && <li>ほか {checked.problems.length - 20} 件</li>}
                </ul>
              </div>
            )}
          </div>

          {canEdit && (
            <div className="mt-3 flex flex-wrap items-center gap-gap">
              <button
                type="button"
                onClick={() => void save()}
                disabled={busy || !dirty || checked.problems.length > 0 || tooLong}
                className="min-h-tap rounded border border-primary bg-primary px-4 text-base font-bold text-primary-ink disabled:border-border disabled:bg-surface2 disabled:text-ink3"
              >
                {busy ? '保存しています…' : '保存する'}
              </button>
              <button
                type="button"
                onClick={reread}
                disabled={busy}
                className="min-h-tap rounded border border-border bg-surface px-4 text-base text-ink disabled:bg-surface2 disabled:text-ink3"
              >
                読み直す
              </button>
              {dirty && <span className="text-sm text-ink2">保存していない直しがあります。</span>}
            </div>
          )}
          {msg !== null && (
            <p
              role={msg.tone === 'err' ? 'alert' : 'status'}
              className={`mt-2 rounded border px-3 py-2 text-sm text-ink ${msg.tone === 'err' ? 'border-danger bg-danger-bg' : 'border-border bg-surface2'}`}
            >
              {msg.text}
            </p>
          )}

          <div className="mt-4">
            <label htmlFor="voice-terms-try" className="text-base font-bold text-ink">
              試す（入れた文に今の表を当てた結果を見るだけ・保存しません）
            </label>
            <input
              id="voice-terms-try"
              type="text"
              value={sample}
              onChange={(e) => setSample(e.target.value)}
              placeholder="例：体変換を実施 句点"
              className="mt-1 min-h-tap w-full rounded-md border border-border bg-surface px-3 text-base text-ink"
            />
            {tried !== '' && (
              <p className="mt-2 whitespace-pre-wrap rounded border border-border bg-surface2 px-3 py-2 text-base text-ink">
                <span className="sr-only">結果：</span>
                → {tried}
              </p>
            )}
          </div>
        </div>
      )}
    </SectionCard>
  )
}
