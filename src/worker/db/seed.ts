import { eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { PRESET_PACKS } from "../../shared/presets";
import * as schema from "./schema";

/**
 * Ensures the 3 built-in preset word packs exist in D1 (idempotent).
 */
export async function ensurePresetPacksSeeded(db: DrizzleD1Database<typeof schema>): Promise<void> {
  const existing = await db
    .select({ id: schema.wordPacks.id })
    .from(schema.wordPacks)
    .where(eq(schema.wordPacks.visibility, "preset"));

  const existingIds = new Set(existing.map((r) => r.id));
  const now = Date.now();

  for (const preset of PRESET_PACKS) {
    if (existingIds.has(preset.id)) continue;

    await db
      .insert(schema.wordPacks)
      .values({
        id: preset.id,
        roomId: null,
        title: preset.title,
        description: preset.description,
        visibility: "preset",
        isActive: 1,
        createdAt: now,
      })
      .onConflictDoNothing();

    const wordRows = preset.words.map((w, idx) => ({
      id: `${preset.id}-w-${idx + 1}`,
      packId: preset.id,
      display: w.display,
      reading: w.reading,
      hint: w.hint ?? null,
      sortOrder: idx,
    }));

    // Insert in batches to stay well within D1 bind-parameter limits
    const chunkSize = 15;
    for (let i = 0; i < wordRows.length; i += chunkSize) {
      await db
        .insert(schema.words)
        .values(wordRows.slice(i, i + chunkSize))
        .onConflictDoNothing();
    }
  }
}
