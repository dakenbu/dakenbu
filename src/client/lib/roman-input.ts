// A real text field receives input even when a phone emits no printable
// keydown. Some keyboards send the whole composing Latin prefix on each edit.
export function romanEdit(value: string, inputType: string, composing: boolean, prefix = "") {
  const allowed = !inputType || inputType === "insertText" || inputType === "insertCompositionText";
  // Printable mistakes (e.g. a space or number) count just as they do for
  // the hardware key handler. IME conversions are not typing attempts.
  const printable = /^[\x20-\x7e]*$/.test(value);
  const appended = value.startsWith(prefix) ? value.slice(prefix.length) : "";
  return {
    key: allowed && printable && appended.length === 1 ? appended.toLowerCase() : "",
    prefix: composing ? value : "",
    warn: allowed && /[^\x00-\x7F]/.test(value),
  };
}
