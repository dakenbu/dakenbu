import choices from "../../../data/classics/ogura-story-17/choices.json";
import manuscript from "../../../data/classics/ogura-story-17/manuscript.json";
import scenes from "../../../data/classics/ogura-story-17/scenes.json";
import { createWordEngine, type WordEngine } from "../../shared/word-typing";

export const { title, references } = manuscript;
export const { author, credit, notes } = choices;
export const segments = manuscript.segments.map((segment, index) => ({
  ...segment, phrases: choices.phrases.find(item => item.number === index + 1),
}));
export const firstVerse = segments.length - 5;

function amount(name: string, roles: string) {
  const count = segments.reduce((sum, { reading }, i) =>
    sum + (roles[i] === "r" ? 0 : [...reading].length), 0);
  return { name, roles, count };
}

export const amounts = [
  amount("短め", choices.shortRoles),
  amount("ふつう", choices.roles),
  amount("全文", choices.roles.replaceAll("r", "t")),
];

// Only the reader owns the mutable engine. Each key returns a snapshot for React,
// so a burst of keys can cross into the next line before a render.
export function createStoryReader() {
  let engine: WordEngine | undefined;
  let roles = choices.roles;
  let page = show(-1);

  function show(index: number, pause = false) {
    const number = index + 1;
    const scene = scenes.find(cue => cue.from <= number && number <= cue.to);
    engine = !pause && (roles[index] === "t" || roles[index] === "v")
      ? createWordEngine(segments[index], { digits: true }) : undefined;
    return {
      index, pause, scene, guide: engine?.getDisplayState(), missed: false,
      frame: scene && number > scene.from ? scene.frames - 1 : 0,
    };
  }

  return {
    get page() { return page; },
    advance(selected: typeof amounts[number]) {
      if (engine) return page;
      if (page.index === -1) roles = selected.roles;
      return page = show(page.index === segments.length ? -1 : page.index + 1);
    },
    input(key: string, reduced: boolean) {
      if (!engine) return page;
      const { accepted, wordCompleted } = engine.inputKey(key);
      if (wordCompleted) {
        // Leave the first four verses in place until the reader asks for the last one.
        return page = page.index === segments.length - 2 ? show(page.index, true) : show(page.index + 1);
      }
      const guide = engine.getDisplayState();
      // A change in motion preferences alone must never move the picture.
      const move = page.scene?.from === page.index + 1 && !reduced && guide.kanaIndex !== page.guide?.kanaIndex;
      return page = { ...page, guide, missed: !accepted, frame: move ? guide.kanaIndex : page.frame };
    },
  };
}
