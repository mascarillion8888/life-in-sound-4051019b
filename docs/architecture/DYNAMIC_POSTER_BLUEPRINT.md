# Dynamic Poster Engine — Blueprint (Design-only)

> Status: DESIGN / DOCS-ONLY. No runtime code, assets, migrations, provider calls, or configuration changes.
> Goal: preserve the premium cinematic poster quality of the visual references while minimizing per-user generation cost.
> Base: main at a49ec35184e940fee30ea4496a98d4651e65df7a. Existing poster systems remain intact.

## 1. Design principle

The output should feel like a curated, collectible artwork, not a web UI screenshot. AI does not render the complete poster. A deterministic renderer controls text, layout, charts, frames, cards, and export; AI is reserved for optional narrative analysis and (only in a later, explicitly gated phase) a single textless hero image.

## 2. Proposed pipeline

Song selections and permitted life-context inputs
→ Music DNA (existing system; do not redefine here)
→ VisualProfile (derived art-direction profile, not personality/diagnosis)
→ Composition Blueprint (deterministic layout variant and region geometry)
→ Asset Resolver (approved assets, focal points, fallback trace)
→ Poster Draw Plan (existing pure draw-plan layer)
→ Canvas renderer (existing PNG renderer)
→ Preview/export.

## 3. VisualProfile (proposal)

A derived object, separate from Song and Music DNA:
- dominant and secondary mood signals (only grounded signals; absent data stays absent)
- genre family and era direction
- environment / scene family
- composition preset
- lighting direction and contrast family
- palette tokens
- texture/material tokens
- asset-family selectors
- variation constraints and safe areas

No clinical or personality inference. No invented signal to fill gaps. The profile is a visual art-direction contract.

## 4. Composition presets

Use a small number of authored layout presets, not a combinatorial template matrix:
- **Journey / cinematic map**: central road or scene, chapter panels, emotional timeline, playlist, closing narrative.
- **Editorial / chapter-led**: asymmetric columns, one focal scene, stacked chapter panels and compact playlist.
- **Compact**: reduced chapter count or short content, preserving hierarchy and whitespace.

Preset selection is deterministic from content volume and validated profile signals. Text length must not silently change geometry; text is budgeted and safely wrapped/truncated according to existing layout rules.

## 5. Layering order

1. Background base and atmosphere.
2. Main textless hero/backdrop (library asset in Phase 0).
3. Environmental depth elements and approved ornaments.
4. Panels, frames, chapter cards, artwork crops.
5. Scrims/gradients for legibility.
6. Typography and narrative.
7. Timeline/chart, playlist, legend, footer and decorative details.

All rendered text is drawn by code. Never ask image models to render words, song titles, logos, album covers, or recognizable band likenesses.

## 6. Asset strategy — cost-first

**Phase 0 (no runtime image generation):**
- Curate and produce a limited, reusable library of high-quality textless assets.
- Start with one benchmark: 1980s × Rock × one poster composition.
- Make assets reusable across moods through composition/lighting/palette overlays only where quality remains acceptable; avoid a full era × genre × mood Cartesian asset grid.
- Asset metadata should include: stable id, source/license note, aspect ratio, focal point, scene family, palette tags, mood tags, era tags, safe crop notes, version.
- Reuse/cache approved assets. Missing selections resolve through explicit fallback trace.

**Phase 1 (future, gated):**
- Optional single textless hero generation, provider-neutral adapter, user auth, per-user quota, bounded concurrency/single-flight, cache, moderation and privacy minimization must be implemented and verified first.
- User notes are not sent to image providers.
- Do not implement or call a provider in this blueprint task.

## 7. Quality criteria

- Strong focal point and deliberate negative space for typography.
- Consistent cinematic palette and lighting across all poster regions.
- Panels/cards feel physically and stylistically part of one world.
- Text contrast and legibility at both screen preview and print size.
- No model-rendered text, logos, album covers, or direct artist likenesses.
- Deterministic output for the same profile, content, asset registry and renderer version.
- Responsive preview may scale; exported master dimensions remain fixed.

## 8. Cost architecture

Default marginal visual cost in Phase 0: no image-provider call per poster. Cost is controlled by:
- asset reuse and local registry
- deterministic composition
- generated narrative cached by stable inputs/version
- render cache keyed by poster/style version and content fingerprint
- no image generation for individual song cards or each song

Cache invalidation requires explicit poster style/asset registry version changes.

## 9. Existing code — reuse, do not replace

Candidate surfaces to integrate after a code audit:
- `src/lib/soundmap/poeticPoster.ts` — existing long-form poster renderer
- `src/lib/soundmap/posterTheme.ts` / `dynamicThemes.ts` — existing themes
- `src/lib/soundmap/lifeCards.ts` / `artworkHarmonize.ts` — existing cards/artwork handling
- `src/lib/visual/visualResolver.ts` / `backdropRegistry.ts` / `assetRegistry.ts` — existing resolver/registry
- `src/lib/poster/posterLayout.ts` / `posterDrawPlan.ts` / `posterCanvas.ts` — new deterministic layout/draw/export primitives already present
- `MasterPosterSheet.tsx` / `MasterPosterCanvas.tsx` — existing DOM poster surface

This list is an integration map, not authorization to change these files. Avoid creating a second competing poster engine.

## 10. Benchmark acceptance — first milestone

**1980s × Rock × 9 moods** is the initial benchmark, but start by validating one master composition and one sample profile. Acceptance:
- one preview and one high-resolution export are compositionally consistent
- typography is sharp and error-free
- same inputs produce the same layout and asset selection
- asset selection/fallback trace is inspectable
- export does not depend on a runtime image-generation call
- no regressions in typecheck, tests and lint

Only after this benchmark is approved should the asset set and supported genre/era combinations expand.

## 11. Scope of the next implementation step

Next, inspect the current long-form poster data/layout/render flow and existing draw-plan API in detail; produce an integration mapping and a minimal test plan. No runtime code changes until that mapping is reviewed.
