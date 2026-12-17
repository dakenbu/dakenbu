// A solo pass covers both cases. Never replace it with a guided review.
export function coversPass(stored: boolean | undefined, guided: boolean) {
  return stored === false || (stored === true && guided);
}
