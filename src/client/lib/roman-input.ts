function digitsToAscii(text: string) {
  return text.replace(/[０-９]/g, digit => digit.normalize("NFKC"));
}

// The page and the focused input must agree on when Escape belongs to the
// IME. Some browsers use keyCode 229 on the boundaries of composition.
export function typingKey(event: KeyboardEvent, playing: boolean, allowFullWidthDigits = false) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return "ignore";
  if (event.isComposing || event.key === "Process" || event.keyCode === 229) return playing ? "ime" : "ignore";
  if (!playing) {
    return !event.repeat && !event.shiftKey && (event.key === " " || event.key === "Enter") ? "start" : "ignore";
  }
  if (event.key === "Escape") return event.repeat || event.shiftKey ? "ignore" : "abort";
  if (!allowFullWidthDigits && /^[０-９]$/.test(event.key)) return "ime";
  return event.key.length === 1 ? "type" : "ignore";
}

// A real text field receives input even when a phone emits no printable
// keydown. Some keyboards send the whole composing Latin prefix on each edit.
export function romanEdit(value: string, inputType: string, composing: boolean, prefix = "") {
  const allowed = !inputType || inputType === "insertText" || inputType === "insertCompositionText";
  // Printable mistakes (e.g. a space or number) count just as they do for
  // the hardware key handler. IME conversions are not typing attempts.
  // Normalize digits alone, leaving conversions and other full-width text to the IME guard.
  value = digitsToAscii(value);
  prefix = digitsToAscii(prefix);
  const printable = /^[\x20-\x7e]*$/.test(value);
  const appended = value.startsWith(prefix) ? value.slice(prefix.length) : "";
  return {
    key: allowed && printable && appended.length === 1 ? appended.toLowerCase() : "",
    prefix: composing ? value : "",
    warn: allowed && /[^\x00-\x7F]/.test(value),
  };
}
