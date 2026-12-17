import type { Cheer } from "./training-cheers.ts";

export interface CheerVoice {
  id: string;
  name: string;
  clips: Map<string, string>;
}

function voiceGroup(name: string) {
  if (name.startsWith("男性")) return 0;
  if (name.startsWith("女性")) return 1;
  return 2;
}

const byName = new Intl.Collator("ja", { numeric: true });

// Only index files that match a line in the script. A voice can be recorded in stages.
export function collectVoices(lines: Cheer[], names: Record<string, string>, files: Record<string, string>) {
  const voices: CheerVoice[] = [];
  for (const path of Object.keys(names).sort()) {
    const id = path.split("/").at(-2);
    const name = names[path].trim();
    if (!id || !/^[a-z0-9][a-z0-9_-]*$/.test(id) || !name) continue;
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    const clips = new Map<string, string>();
    for (const line of lines) {
      const src = files[folder + line.id + ".mp3"] ?? files[folder + line.id + ".wav"];
      if (src) clips.set(line.id, src);
    }
    if (clips.size) voices.push({ id, name, clips });
  }
  return voices.sort((a, b) => voiceGroup(a.name) - voiceGroup(b.name) || byName.compare(a.name, b.name));
}
