/**
 * A1 — deterministic poster textures (pure primitives).
 *
 * The draw plan only carries a semantic token + a seed; the canvas layer turns
 * that into pixels. Keeping the spec pure means the plan stays snapshot-testable
 * and the same model always produces the same texture, on any machine.
 *
 * No OffscreenCanvas cache in A1 (owner-approved): the first implementation is
 * simple and deterministic, with hard operation caps so a 2048×3072 render
 * stays cheap.
 */

export type PosterTextureToken = "grain" | "paper" | "vignette" | "hatch";

export const POSTER_TEXTURE_TOKENS: readonly PosterTextureToken[] = [
  "grain",
  "paper",
  "vignette",
  "hatch",
] as const;

/** Hard upper bound on draw operations per texture (perf guard, not a style knob). */
export const TEXTURE_OP_LIMITS: Record<PosterTextureToken, number> = {
  grain: 900,
  paper: 700,
  vignette: 1,
  hatch: 90,
};

/** FNV-1a 32-bit — stable across engines, so seeds never drift. */
export function textureSeed(...parts: Array<string | number>): number {
  const input = parts.join("|");
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** mulberry32 — small, fast, deterministic PRNG in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Op count for a texture over a box — capped, so huge canvases stay bounded. */
export function textureOpCount(token: PosterTextureToken, width: number, height: number): number {
  const area = Math.max(0, width) * Math.max(0, height);
  if (token === "vignette") return 1;
  if (token === "hatch") {
    return Math.max(1, Math.min(TEXTURE_OP_LIMITS.hatch, Math.floor(width / 24)));
  }
  return Math.max(1, Math.min(TEXTURE_OP_LIMITS[token], Math.floor(area / 9000)));
}
