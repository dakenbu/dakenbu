// Keep the board code easy to read aloud. In particular, omit 0/o and 1/i/l.
export const ROOM_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const ROOM_CODE_LENGTH = 3;
export const WRONG_ENTRY = "部屋番号と合言葉を確認してください。すでに終了した場合も入れません。";
export const INVALID_PHRASE = "合言葉は3〜32文字で入力してください。";

// The director can get a refusal after the lobby has already changed.
// Use the same conditions when deciding whether to keep it on screen.
export const LOBBY_BLOCKERS = {
  elsewhere: "自分の席をこのタブに移すか、外してからスタートしてください。",
  preparing: "自分の準備を待つか、待機を取り消してください。",
  tooFew: "準備OKの人が2人必要です。",
  occupied: "待機中の人がいるため変更できません。",
} as const;

export function roomCode(input: string) {
  return input.trim().replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[A-Z]/g, c => c.toLowerCase());
}

export function validRoomCode(value: string) {
  return value.length === ROOM_CODE_LENGTH && [...value].every(c => ROOM_ALPHABET.includes(c));
}

export function roomPhrase(input: string) {
  return input.trim().normalize("NFC");
}

export function validPhrase(value: string) {
  const length = [...value].length;
  return length >= 3 && length <= 32 && !/[\r\n\u0000-\u001f\u007f\ud800-\udfff]/u.test(value);
}

export function validLiveName(value: string) {
  return !!value && [...value].length <= 24 && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value);
}

export type Invitation = "number" | "link";

// One-shot, temporary-room socket messages only. Never part of a snapshot.
export interface RevealPhrase {
  type: "revealPhrase";
  id: string;
  requestId: string;
}
export type PhraseReply =
  | { type: "phraseRevealed"; id: string; requestId: string; phrase: string; remainingMs: number }
  | { type: "phraseUnavailable"; id: string; requestId: string };
export const PHRASE_INTERVAL = 1000;

export type EntryRoute = "number" | "passcode" | "link";
export interface Admission {
  id: string;
  guest: string;
  now: number;
  expiresAt: number;
}
export type EntryCheck = (Admission & { availability: "open" | "full" | "playing" })
  | { id: string; availability: "closed" };
export interface Creation extends Admission {
  host: string;
  code?: string;
}
