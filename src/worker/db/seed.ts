import { eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { PRESET_PACKS } from "../../shared/presets";
import * as schema from "./schema";

/**
 * Ensures all built-in preset word packs AND all of their words exist in D1.
 * Safe to run repeatedly: newly added preset words are inserted without touching
 * existing word IDs or user score history.
 */
export async function ensurePresetPacksSeeded(db: DrizzleD1Database<typeof schema>): Promise<void> {
  const now = Date.now();

  for (const preset of PRESET_PACKS) {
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
      .onConflictDoUpdate({
        target: schema.wordPacks.id,
        set: {
          title: preset.title,
          description: preset.description,
        },
      });

    const existingWords = await db
      .select({ id: schema.words.id })
      .from(schema.words)
      .where(eq(schema.words.packId, preset.id));

    if (existingWords.length >= preset.words.length) {
      continue;
    }

    const existingWordIds = new Set(existingWords.map((w) => w.id));
    const missingRows = preset.words
      .map((w, idx) => ({
        id: `${preset.id}-w-${idx + 1}`,
        packId: preset.id,
        display: w.display,
        reading: w.reading,
        hint: w.hint ?? null,
        sortOrder: idx,
      }))
      .filter((row) => !existingWordIds.has(row.id));

    // Insert in batches to stay well within D1 bind-parameter limits
    const chunkSize = 15;
    for (let i = 0; i < missingRows.length; i += chunkSize) {
      await db
        .insert(schema.words)
        .values(missingRows.slice(i, i + chunkSize))
        .onConflictDoNothing();
    }
  }
}
