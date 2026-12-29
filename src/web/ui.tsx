import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ShelfItem } from "./api.ts";
import { t } from "./i18n.ts";

const PATHS = {
  shelf: "M5 4v16M10 4v16M14 5l5 14", chip: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18M9 15a4 4 0 0 1 0-6M15 9a4 4 0 0 1 0 6", gear: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4M9 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4",
  ok: "M20 7L10 17l-5-5", plus: "M12 5v14M5 12h14", minus: "M5 12h14", down: "M6 9l6 6 6-6", up: "M6 15l6-6 6 6", next: "M9 5l7 7-7 7", back: "M15 5l-7 7 7 7", print: "M7 9V4h10v5M7 17H4v-7h16v7h-3M7 14h10v6H7z", undo: "M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3",
  play: "M8 5l11 7l-11 7z", pause: "M8 5v14M16 5v14", list: "M5 7h14M5 12h14M5 17h9", skip: "M6 5l9 7l-9 7zM19 5v14", prev: "M18 5l-9 7l9 7zM5 5v14", grip: "M6 10h12M6 14h12", note: "M9 18V6l10-2v12M9 18a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0M19 16a2.500 2.500 0 1 1-5 0a2.500 2.500 0 0 1 5 0", stop: "M7 7h10v10H7z",
  help: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 16.5h.01",
  find: "M11 5a6 6 0 1 0 0 12a6 6 0 0 0 0-12M16 16l4 4", warn: "M12 4l9 16H3zM12 10v4M12 17h.01", lock: "M7 11h10v9H7zM8 11V8a4 4 0 0 1 8 0v3", close: "M6 6l12 12M18 6L6 18", box: "M7 8h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2M8 8V5M16 8V5M10 14h4",
};
export const Icon = ({ name, size = 24 }: { name: keyof typeof PATHS; size?: number }) => <svg class="icon" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"><path d={PATHS[name]} /></svg>;

export const go = (path: string) => { location.hash = path; };
export const Panel = ({ title, children }: { title?: string; children: ComponentChildren }) => <section class="panel">{title && <h2 style="margin-bottom:14px">{title}</h2>}{children}</section>;
export const Button = ({ kind = "main", icon, full, onClick, disabled, children, submit }: { kind?: string; icon?: keyof typeof PATHS; full?: boolean; onClick?: () => unknown; disabled?: boolean; children: ComponentChildren; submit?: boolean }) =>
  <button type={submit ? "submit" : "button"} class={`btn ${kind}${full ? " full" : ""}`} onClick={() => onClick?.()} disabled={disabled}>{icon && <Icon name={icon} size={22} />}{children}</button>;
export const Pill = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ComponentChildren }) => <button type="button" class="pill" aria-pressed={on} onClick={onClick}>{children}</button>;
export const Switch = ({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void }) =>
  <button type="button" role="switch" aria-checked={on} class="switch" onClick={() => onChange(!on)}><span class="grow"><b>{label}</b>{hint && <span class="small muted">{hint}</span>}</span><span class="track" /></button>;
export const Field = ({ label, value, onInput, type = "text", placeholder }: { label: string; value: string; onInput: (value: string) => void; type?: "text" | "password" | "url"; placeholder?: string }) =>
  <label class="field">{label}<input {...({ type } as { type: "text" })} value={value} placeholder={placeholder} autocomplete={type === "password" ? "new-password" : "off"} onInput={(event) => onInput(event.currentTarget.value)} /></label>;
export const Search = ({ label, value, onInput }: { label: string; value: string; onInput: (value: string) => void }) =>
  <label class="search"><Icon name="find" size={22} /><input type="search" aria-label={label} placeholder={label} value={value} onInput={(event) => onInput(event.currentTarget.value)} /></label>;
export const Select = ({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (value: string) => void }) =>
  <label class="pill select" data-on={value !== ""}><select aria-label={label} value={value} onChange={(event) => onChange(event.currentTarget.value)}>{options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select><Icon name="down" size={20} /></label>;
export const Alert = ({ children }: { children: ComponentChildren }) => <div class="alert" role="alert"><Icon name="warn" size={26} /><span class="grow">{children}</span></div>;
export const Stepper = ({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) =>
  <div class="row"><b class="grow" style="font-weight:600">{label}</b><button type="button" class="round" aria-label={t("add.less")} disabled={value <= 1} onClick={() => onChange(value - 1)}><Icon name="minus" /></button><output class="display" style="font-size:26px;min-width:24px;text-align:center">{value}</output><button type="button" class="round" aria-label={t("add.moreEpisodes")} disabled={value >= 9} onClick={() => onChange(value + 1)}><Icon name="plus" /></button></div>;

export const Say = ({ title, text, children }: { title: string; text?: string; children?: ComponentChildren }) =>
  <div class="say"><img src="/assets/logo/logo-on-dark.svg" alt="" /><div class="bubble"><h1>{title}</h1>{text && <p>{text}</p>}{children && <div class="actions">{children}</div>}</div></div>;

/** One step up, named after where it leads. */
export const Back = ({ to, children }: { to: string | (() => void); children: ComponentChildren }) => <button type="button" class="backlink" onClick={() => (typeof to === "string" ? go(to) : to())}><Icon name="back" size={20} />{children}</button>;

/** The box keeps what it has loaded once. Only this makes it ask for something new. */
export const Reload = ({ more = true }: { more?: boolean }) => <ol class="steps">{[1, 2, 3].map((n) => <li key={n}>{t(`reload.${n}`)}</li>)}{more && <li class="plain"><a href="#/help">{t("help.open")}</a></li>}</ol>;

/** A picture that falls back to a plain coloured tile with the first letters. */
export function Cover({ src, name, now }: { src: string | null; name: string; /** Load at once: hidden pictures on a sheet to print never come into view. */ now?: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  return !src || broken ? <span class="cover blank" aria-hidden="true">{name.trim().slice(0, 2)}</span> : <img class="cover" src={src} alt="" loading={now ? "eager" : "lazy"} decoding="sync" referrerpolicy="no-referrer" onError={() => setBroken(true)} />;
}
export const bookCover = (id: string, width = 300) => `/api/cover/${id}?width=${width}`;
export const itemCover = (item: ShelfItem, width = 300) => { const id = item.cover ?? item.parts[0]?.bookId; return id ? bookCover(id, width) : null; };
export { nameOf as itemName } from "../server/stories.ts";
/** Address of the sheet for these stories. File names may contain anything. */
export const labelsOf = (ids: string[]) => `/labels/${ids.map(encodeURIComponent).join(",")}`;
export const chipPicture = (picture: string) => (!picture || picture.includes("img_unknown") ? null : picture.startsWith("/library/") ? `/api/picture?path=${encodeURIComponent(picture)}` : /^https:\/\//.test(picture) ? picture : null);

/** The full figure. `mood` decides whether it waits, refuses, is happy or says hello. */
export function Gator({ mood }: { mood: "wait" | "no" | "joy" | "hello" }) {
  if (mood === "joy" || mood === "hello") return <div class={`gator ${mood === "joy" ? "hop" : "breathe"}`}><img src={`/assets/mascot/${mood === "joy" ? "joy" : "wave"}.png`} alt="" /></div>;
  return <div class={`gator ${mood === "wait" ? "breathe" : "shake"}`} key={mood}><img src="/assets/mascot/chip.png" alt="" /><svg aria-hidden="true" viewBox="0 0 900 900">
    {mood === "wait" && <circle class="ring" cx="673" cy="513" r="60" fill="none" stroke="#F3E8C0" stroke-width="9" />}
    <g class="lids"><ellipse cx="417" cy="272" rx="26" ry="29" fill="#768D54" /><ellipse cx="531" cy="267" rx="22" ry="27" fill="#768D54" /><path d="M395 272q22 18 44 0M513 268q18 14 36 0" fill="none" stroke="#1C281C" stroke-width="11" stroke-linecap="round" /></g></svg></div>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onClose={onClose} aria-label={title} onClick={(event) => { if (event.target === ref.current) ref.current?.close(); }}>
    <div class="row" style="margin-bottom:14px"><h2 class="grow">{title}</h2><button type="button" class="round" aria-label={t("close")} onClick={() => ref.current?.close()}><Icon name="close" /></button></div>{children}</dialog>;
}
