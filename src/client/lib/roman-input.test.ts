import { describe, expect, it } from "vitest";
import { romanEdit } from "./roman-input";

describe("native romaji input", () => {
  it("accepts individual software keyboard characters, including long vowels", () => {
    for (const key of ["a", "Z", "-", "'"]) {
      expect(romanEdit(key, "insertText", false)).toEqual({ key: key.toLowerCase(), prefix: "", warn: false });
    }
    expect(romanEdit("n", "", false).key).toBe("n");
  });

  it("counts the new letter only in a composing Latin prefix and ignores its repeated commit", () => {
    let prefix = "";
    let typed = "";
    for (const value of ["h", "ha", "had", "hado", "hadou"]) {
      const edit = romanEdit(value, "insertCompositionText", true, prefix);
      prefix = edit.prefix;
      typed += edit.key;
    }
    expect(typed).toBe("hadou");
    expect(romanEdit("hadou", "insertText", false, prefix)).toEqual({ key: "", prefix: "", warn: false });
    expect(romanEdit("u", "insertFromComposition", false).key).toBe("");
  });

  it("accepts individual full-width digits without allowing conversions or bulk input", () => {
    expect(romanEdit("１", "insertText", false)).toEqual({ key: "1", prefix: "", warn: false });
    expect(romanEdit("９０", "insertCompositionText", true, "9").key).toBe("0");
    expect(romanEdit("９０", "insertText", false).key).toBe("");
    expect(romanEdit("１", "insertFromPaste", false).key).toBe("");
    expect(romanEdit("１つ", "insertText", false).warn).toBe(true);
  });

  it("forwards printable mistakes, but never counts a control character", () => {
    for (const key of [" ", "5", "!"]) {
      expect(romanEdit(key, "insertText", false).key).toBe(key);
    }
    expect(romanEdit("\n", "insertText", false).key).toBe("");
  });

  it("does not treat conversion, edit commands, pastes, or predictions as keystrokes", () => {
    for (const type of ["insertFromPaste", "insertFromDrop", "insertReplacementText", "deleteContentBackward", "historyUndo"]) {
      expect(romanEdit("a", type, false).key).toBe("");
    }
    expect(romanEdit("かな", "insertCompositionText", true)).toMatchObject({ key: "", warn: true });
    expect(romanEdit("波", "insertText", false)).toMatchObject({ key: "", warn: true });
    expect(romanEdit("hadou", "insertText", false).key).toBe("");
    expect(romanEdit("z", "insertCompositionText", true, "a").key).toBe("");
  });
});
