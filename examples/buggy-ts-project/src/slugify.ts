export function slugify(value: string): string {
  // Deliberately buggy: punctuation is left in the slug for the S11 repair exercise.
  return value.trim().toLowerCase().replace(/\s+/gu, "-");
}
