/**
 * Life Poster — single source of truth for fonts (A3).
 *
 * The canvas renderer and the text measurer MUST agree on the exact font string,
 * otherwise wrapping is computed with different metrics than the ones drawn.
 * Everything font-related therefore lives here; `posterDrawPlan.ts` re-exports
 * `FontToken` / `POSTER_FONT_TOKENS` so existing imports keep working.
 */

/** Font tokens (family/weight/style). The canvas layer maps these to px sizes. */
export type FontToken = "display" | "title" | "body" | "label" | "lore";

export const POSTER_FONT_TOKENS: Record<
  FontToken,
  { family: string; weight: number; italic: boolean }
> = {
  display: { family: "Cinzel, Georgia, serif", weight: 700, italic: false },
  title: { family: "Cinzel, Georgia, serif", weight: 600, italic: false },
  body: { family: "Inter, 'Helvetica Neue', sans-serif", weight: 500, italic: false },
  label: { family: "Inter, 'Helvetica Neue', sans-serif", weight: 600, italic: false },
  lore: { family: "Inter, 'Helvetica Neue', sans-serif", weight: 400, italic: true },
};

/** Default px sizes (2048×3072 master). Unchanged from the pre-A3 renderer. */
export const POSTER_FONT_PX: Record<FontToken, number> = {
  display: 128,
  title: 54,
  body: 38,
  label: 34,
  lore: 32,
};

/**
 * A3 — portal-grid sizes. The 396 px portal column cannot hold a 54 px song
 * title on two lines comfortably, so the song drops to 44 px there. Every other
 * token keeps its default size.
 */
export const POSTER_PORTAL_FONT_PX: Record<FontToken, number> = {
  ...POSTER_FONT_PX,
  title: 44,
};

/** Index numerals (portal order) are a touch smaller than a label. */
export const POSTER_ORDINAL_FONT_PX = 28;

export function fontPxFor(font: FontToken, variant: "default" | "portal" = "default"): number {
  const table = variant === "portal" ? POSTER_PORTAL_FONT_PX : POSTER_FONT_PX;
  return table[font] ?? 36;
}

/** CSS font shorthand identical to what `ctx.font` receives. */
export function fontStringFor(font: FontToken, sizePx: number): string {
  const token = POSTER_FONT_TOKENS[font] ?? POSTER_FONT_TOKENS.body;
  const italic = token.italic ? "italic " : "";
  return `${italic}${token.weight} ${sizePx}px ${token.family}`;
}
