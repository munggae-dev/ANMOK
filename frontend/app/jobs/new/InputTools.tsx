"use client";

import { useEffect, useRef, useState } from "react";
import { isDemoMode } from "@/lib/demo-mode";
import { charCount, type VariantFields, type VariantSide } from "@/lib/new-job-form";
import { parseVariantPaste } from "@/lib/variant-paste";
import styles from "./new-job.module.css";

const paths = {
  swap: "M3 8h17l-4-4M21 16H4l4 4",
  photo: "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM2 16l5-5 5 5 4-4 6 6M15 9a1.5 1.5 0 1 0-3 0 1.5 1.5 0 1 0 3 0Z",
  close: "M6 6l12 12M18 6 6 18",
  clipboard: "M9 5H6a2 2 0 0 0-2 2v13h16V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8M8 16h5",
  example: "m10 4 2.4 5.6L18 12l-5.6 2.4L10 20l-2.4-5.6L2 12l5.6-2.4L10 4ZM19 2v5m-2.5-2.5h5M19 17v5m-2.5-2.5h5",
  save: "M5 3h11l4 4v14H4V3h1ZM8 3v6h8V3M8 21v-8h8v8",
  reset: "M4 5v5h5M4 10a8.5 8.5 0 1 1 1 7",
  right: "M3 12h18m-7-7 7 7-7 7",
  down: "m6 9 6 6 6-6",
  settings: "M3 6h4m4 0h10M3 18h10m4 0h4M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  people: "M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1M17 5a3.5 3.5 0 0 1 0 7m2 3a5 5 0 0 1 3 5v1",
  check: "m4 12 5 5L20 6",
};

export function Icon({ name, size = 17 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

type Example = { a: string; b: string; context?: string };
const examples = [
  { label: "구독 안내", a: "첫 달 무료로 체험하고 결정하세요", b: "지금 결제하면 구독료 10% 할인", context: "직장인을 위한 생산성 도구의 구독 안내 문구 A/B 평가" },
  { label: "회원 가입", a: "무료로 시작하기", b: "이메일로 10초 만에 가입하기", context: "처음 방문한 사용자를 위한 회원 가입 버튼" },
  { label: "장바구니 알림", a: "장바구니에 담아둔 상품을 잊으셨나요?", b: "담아둔 상품을 오늘 주문하면 내일 도착해요", context: "상품을 담고 구매하지 않은 고객에게 보내는 앱 알림" },
];

export function InputTools({ onApply, hasText, disabled }: {
  onApply: (pair: Example) => void; hasText: boolean; disabled: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"paste" | "examples">("paste");
  const [text, setText] = useState("");
  const [example, setExample] = useState(0);
  const pair = mode === "paste" ? parseVariantPaste(text) : examples[example];
  const invalid = !pair ? "두 안을 구분할 수 없어요. A와 B를 한 줄씩 입력해 주세요."
    : pair.a === pair.b ? "두 문구가 같아요. 다른 문구로 바꿔 주세요."
    : Math.max(charCount(pair.a), charCount(pair.b)) > 2000 ? "각 문구는 2,000자 이내로 입력하세요." : "";

  function open(next: typeof mode) {
    setMode(next);
    setText("");
    setExample(0);
    dialog.current?.showModal();
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>(next === "paste" ? "textarea" : "[aria-pressed=true]")?.focus());
  }

  const paste = mode === "paste";
  return (
    <>
      <div className={styles.tools}>
        <button type="button" disabled={disabled} onClick={() => open("examples")}><Icon name="example" />예시 보기</button>
        <button type="button" disabled={disabled} onClick={() => open("paste")}><Icon name="clipboard" />한 번에 붙여넣기</button>
      </div>
      <dialog className={styles.dialog} ref={dialog} aria-labelledby="fill-heading"
        onClick={event => { if (event.target === dialog.current) dialog.current?.close(); }}>
        <div className={styles.dialogBody}>
          <header>
            <h2 id="fill-heading">{paste ? "두 문구 한 번에 붙여넣기" : "예시로 시작하기"}</h2>
            <button type="button" onClick={() => dialog.current?.close()} aria-label="닫기"><Icon name="close" size={21} /></button>
          </header>
          {paste ? (
            <>
              <p id="paste-hint">문구 두 줄이나 표의 두 칸을 붙여넣으세요. 여러 줄로 된 문구는 빈 줄로 구분하세요.</p>
              <textarea id="paste-both" rows={5} value={text} aria-label="두 문구 붙여넣기" aria-describedby="paste-hint"
                placeholder={"A. 첫 달 무료로 체험하고 결정하세요\nB. 지금 결제하면 구독료 10% 할인"}
                onChange={event => setText(event.target.value)} />
            </>
          ) : (
            <div className={styles.choices} role="group" aria-label="예시 종류">
              {examples.map((item, index) => <button key={item.label} type="button" aria-pressed={index === example}
                onClick={() => setExample(index)}>{item.label}</button>)}
            </div>
          )}
          {pair && (
            <div className={styles.sample}>
              {(["a", "b"] as const).map(side => <div key={side}><b>{side.toUpperCase()}</b><span>{pair[side]}</span></div>)}
              {!paste && <p>{examples[example].context}</p>}
            </div>
          )}
          {invalid && text.trim() ? <p className={styles.danger} role="alert">{invalid}</p>
            : hasText && <p>적용하면 기존 문구{paste ? "를" : "와 상황 설명을"} 바꿉니다.{!isDemoMode() && " 이미지는 유지됩니다."}</p>}
          <footer>
            <button type="button" className={styles.ghost} onClick={() => dialog.current?.close()}>취소</button>
            <button type="button" disabled={!!invalid || disabled} onClick={() => {
              if (pair && !invalid) { dialog.current?.close(); onApply(pair); }
            }}>{paste ? "두 안에 적용" : "예시 적용"}</button>
          </footer>
        </div>
      </dialog>
    </>
  );
}

type VariantProps = {
  side: VariantSide;
  variant: VariantFields;
  preview: string | null;
  busy: boolean;
  disabled: boolean;
  error?: string;
  onText: (value: string) => void;
  onImage: (file: File | string) => void;
};

export function VariantEditor({ side, variant, preview, busy, disabled, error, onText, onImage }: VariantProps) {
  const [expanded, setExpanded] = useState(false);
  const [broken, setBroken] = useState(false);
  const [dragging, setDragging] = useState(false);
  const label = side.toUpperCase();
  const demo = isDemoMode();
  const attached = !demo && !!(variant.image_asset_ref || variant.image_url || preview || busy);
  const shown = !demo && (expanded || attached);
  const id = "v" + side;
  const count = charCount(variant.text);
  useEffect(() => setBroken(false), [preview]);
  function upload(file?: File) {
    if (demo || !file || disabled) return;
    setExpanded(true);
    onImage(file);
  }
  return (
    <div className={styles.editor} data-side={side} data-dragging={dragging} data-error={!!error}
      onDragOver={event => {
        if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(!demo && !disabled); }
      }}
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
      onDrop={event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDragging(false);
        upload(event.dataTransfer.files[0]);
      }}>
      <label htmlFor={id + "-text"}>
        <span>{label}</span>{side === "a" ? "기준안" : "비교안"}
      </label>
      <textarea id={id + "-text"} rows={4} value={variant.text} aria-invalid={!!error}
        aria-label={label + "안 문구"} aria-describedby={error ? id + "-error" : id + "-count"}
        onChange={event => onText(event.target.value)}
        onPaste={event => {
          const file = event.clipboardData.files[0];
          if (file?.type.startsWith("image/")) { event.preventDefault(); upload(file); }
        }}
        placeholder={attached ? "이미지와 함께 보여줄 문구 (선택)" : side === "a" ? "예) 첫 달 무료로 체험해 보세요" : "예) 지금 시작하면 구독료 10% 할인"} />
      <div className={styles.editorBottom}>
        {!demo && <button type="button" disabled={disabled} aria-expanded={shown} aria-controls={id + "-image"}
          aria-label={label + "안 " + (attached ? "이미지 삭제" : shown ? "이미지 닫기" : "이미지 추가")}
          onClick={() => {
            if (attached) onImage("");
            setExpanded(!shown);
          }}>
          <Icon name={shown ? "close" : "photo"} />{attached ? "이미지 삭제" : shown ? "닫기" : "이미지 추가"}
        </button>}
        <span id={id + "-count"} className={count > 2000 ? styles.danger : ""}>{count.toLocaleString("ko-KR")} / 2,000</span>
      </div>
      <div id={id + "-image"} hidden={!shown} className={styles.attachment}>
        {shown && <>
          <div>
            <input type="file" id={id + "-img-file"} disabled={disabled} hidden
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={e => { upload(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
            <button type="button" className={styles.ghost} disabled={disabled}
              onClick={() => document.getElementById(id + "-img-file")?.click()}>파일 선택</button>
            <input type="url" inputMode="url" disabled={disabled} id={id + "-img-url"} value={variant.image_url}
              placeholder="또는 이미지 URL" onChange={e => onImage(e.target.value)}
              aria-label={label + "안 이미지 URL"} autoComplete="off" />
          </div>
          <small>{busy ? "업로드 중…" : variant.image_asset_ref ? "파일 첨부됨" : "PNG, JPG, WebP, GIF · 최대 2MB"}</small>
          {preview && !broken && (
            // eslint-disable-next-line @next/next/no-img-element
            <img alt={label + "안 첨부 이미지"} src={preview} referrerPolicy="no-referrer" onError={() => setBroken(true)} />
          )}
          {broken && <small>미리보기를 불러올 수 없습니다.</small>}
        </>}
      </div>
      {error && <p id={id + "-error"} className={styles.danger}>{error}</p>}
    </div>
  );
}
