import { describe, expect, it } from "vitest";
import { romanEdit, typingKey } from "./roman-input";

describe("typing shortcuts", () => {
  const key = (key: string, props: Partial<KeyboardEvent> = {}) => ({ key, ...props }) as KeyboardEvent;

  it("leaves conversion, shortcuts and handled keys alone before and during play", () => {
    for (const name of ["Enter", " ", "Escape"]) {
      for (const props of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { defaultPrevented: true }]) {
        expect(typingKey(key(name, props), false)).toBe("ignore");
        expect(typingKey(key(name, props), true)).toBe("ignore");
      }
      for (const props of [{ isComposing: true }, { keyCode: 229 }]) {
        expect(typingKey(key(name, props), false)).toBe("ignore");
        expect(typingKey(key(name, props), true)).toBe("ime");
      }
    }
    expect(typingKey(key("Process"), true)).toBe("ime");
    expect(typingKey(key("１"), true)).toBe("ime");
    expect(typingKey(key("１"), true, true)).toBe("type");
    expect(typingKey(key("１", { isComposing: true }), true, true)).toBe("ime");
    expect(typingKey(key("Escape", { repeat: true }), true)).toBe("ignore");
    expect(typingKey(key(" ", { shiftKey: true }), false)).toBe("ignore");
  });

  it("keeps ordinary start, abort, space and printable keys working", () => {
    for (const name of ["Enter", " "]) {
      expect(typingKey(key(name), false)).toBe("start");
      expect(typingKey(key(name, { repeat: true }), false)).toBe("ignore");
    }
    expect(typingKey(key("Escape"), true)).toBe("abort");
    expect(typingKey(key(" "), true)).toBe("type");
    expect(typingKey(key("Q", { shiftKey: true }), true)).toBe("type");
  });
});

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
    expect(romanEdit("１", "insertText", false, "", true)).toEqual({ key: "1", prefix: "", warn: false });
    expect(romanEdit("９０", "insertText", false, "9", true).key).toBe("0");
    expect(romanEdit("９０", "insertText", false, "", true).key).toBe("");
    expect(romanEdit("１", "insertFromPaste", false, "", true).key).toBe("");
    expect(romanEdit("１つ", "insertText", false, "", true).warn).toBe(true);
    for (const digits of [true, false]) {
      expect(romanEdit("１", "insertCompositionText", true, "", digits)).toMatchObject({ key: "", warn: true });
    }
    expect(romanEdit("１", "insertText", false)).toMatchObject({ key: "", warn: true });
    expect(romanEdit("１", "insertText", false, "１", true).key).toBe("1");
    expect(romanEdit("１", "insertFromComposition", false, "１", true).key).toBe("1");
    expect(romanEdit("１", "insertFromComposition", false, "", true).key).toBe("1");
    expect(romanEdit("１１", "insertFromComposition", false, "", true).key).toBe("");
    expect(romanEdit("１", "insertFromComposition", false, "１", false).key).toBe("");
    expect(romanEdit("１", "insertFromComposition", false, "いち", true).key).toBe("");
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
