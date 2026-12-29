/**
 * Contract tests for the four LLM server functions.
 *
 * They prove the P0 fix at the endpoint boundary: without an authorized caller
 * no provider is called, an authorized caller gets exactly one provider call
 * (deduplicated), and a provider that answers nothing refunds the quota claim.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const guard = vi.hoisted(() => ({ authorize: vi.fn(), release: vi.fn() }));
const providers = vi.hoisted(() => ({ runRole: vi.fn(), callOpenRouter: vi.fn() }));

vi.mock("@/lib/security/llm-guard.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/llm-guard.server")>();
  return { ...actual, authorizeLlmCall: guard.authorize, releaseLlmCall: guard.release };
});
vi.mock("@/lib/llm/orchestra", () => ({ runRole: providers.runRole }));
vi.mock("@/lib/openrouter.server", () => ({ callOpenRouter: providers.callOpenRouter }));

import { runEntryInsight, runPoeticAnalysis } from "./generateAnalysis.server";
import { runStory } from "./generateStory.server";
import { runMoodInference } from "@/lib/ai/moodInference.server";
import { __clearLlmInflight } from "@/lib/security/llm-guard.server";
import type { PersonalityProfile } from "@/lib/ai/types";

const grant = {
  caller: { userId: "user-1", isAnonymous: false, supabase: {} },
  bucket: "story",
  identity: "digest",
  degraded: false,
} as never;

const profile = {
  archetype: "Explorer",
  title: "The Explorer",
  description: "Curious",
  emotionalProfile: ["nostalgia", "wonder"],
  traits: ["curious", "reflective"],
  musicProfile: "Eclectic",
  recommendedGenres: ["rock", "jazz"],
  confidence: 0.8,
  scores: {},
  emotions: {
    dominantEmotion: "nostalgia",
    secondaryEmotions: ["wonder"],
    intensity: 0.7,
  },
  music: { mood: "reflective", listeningStyle: "deep" },
  poeticSummary: "A life in sound.",
  poster: { headline: "A Life in Sound", subheadline: "Eight songs", keywords: ["nostalgia"] },
} as unknown as PersonalityProfile;
const songs = ["Fragile", "So What", "Redemption Song"];

describe("LLM endpoints — authorization gate", () => {
  beforeEach(() => {
    __clearLlmInflight();
    guard.authorize.mockReset();
    guard.release.mockReset();
    providers.runRole.mockReset();
    providers.callOpenRouter.mockReset();
  });

  it("story: denies without an authorized caller and never calls the provider", async () => {
    guard.authorize.mockResolvedValue(null);
    await expect(runStory({ profile, songs, accessToken: null })).resolves.toEqual({ story: null });
    expect(providers.runRole).not.toHaveBeenCalled();
  });

  it("story: calls the provider once for an authorized caller", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.runRole.mockResolvedValue("A life in sound.");
    await expect(runStory({ profile, songs, accessToken: "t" })).resolves.toEqual({
      story: "A life in sound.",
    });
    expect(guard.authorize).toHaveBeenCalledWith("t", "story", expect.any(String));
    expect(providers.runRole).toHaveBeenCalledOnce();
  });

  it("story: refunds the claim when the provider answers nothing", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.runRole.mockResolvedValue(null);
    await expect(runStory({ profile, songs, accessToken: "t" })).resolves.toEqual({ story: null });
    expect(guard.release).toHaveBeenCalledWith(grant);
  });

  it("story: caps the song list before building a prompt", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.runRole.mockResolvedValue("ok");
    const many = Array.from({ length: 40 }, (_v, i) => `Song ${i}`);
    await runStory({ profile, songs: many, accessToken: "t" });
    const prompt = providers.runRole.mock.calls[0][1] as string;
    expect(prompt).toContain("Song 11");
    expect(prompt).not.toContain("Song 12");
  });

  it("story: shares one provider call between concurrent identical requests", async () => {
    guard.authorize.mockResolvedValue(grant);
    let resolve: ((value: string) => void) | undefined;
    providers.runRole.mockImplementation(() => new Promise<string>((done) => (resolve = done)));
    const first = runStory({ profile, songs, accessToken: "t" });
    const second = runStory({ profile, songs, accessToken: "t" });
    await vi.waitFor(() => expect(providers.runRole).toHaveBeenCalledOnce());
    resolve?.("shared narrative");
    await expect(Promise.all([first, second])).resolves.toEqual([
      { story: "shared narrative" },
      { story: "shared narrative" },
    ]);
    expect(providers.runRole).toHaveBeenCalledOnce();
  });

  it("analysis: denies without an authorized caller and never calls the provider", async () => {
    guard.authorize.mockResolvedValue(null);
    await expect(runPoeticAnalysis({ profile, songs })).resolves.toEqual({ analysis: null });
    expect(providers.callOpenRouter).not.toHaveBeenCalled();
  });

  it("analysis: calls the provider once for an authorized caller", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.callOpenRouter.mockResolvedValue("{}");
    await runPoeticAnalysis({ profile, songs, accessToken: "t" });
    expect(guard.authorize).toHaveBeenCalledWith("t", "analysis", expect.any(String));
    expect(providers.callOpenRouter).toHaveBeenCalledOnce();
  });

  it("analysis: refunds the claim when the provider answers nothing", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.callOpenRouter.mockResolvedValue(null);
    await expect(runPoeticAnalysis({ profile, songs, accessToken: "t" })).resolves.toEqual({
      analysis: null,
    });
    expect(guard.release).toHaveBeenCalledWith(grant);
  });

  it("insight: denies without an authorized caller", async () => {
    guard.authorize.mockResolvedValue(null);
    await expect(runEntryInsight({ songTitle: "Fragile", note: "rainy night" })).resolves.toEqual({
      insight: null,
    });
    expect(providers.callOpenRouter).not.toHaveBeenCalled();
  });

  it("insight: normalizes the note and returns the first prose line", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.callOpenRouter.mockResolvedValue("\n  A rainy-night line.  \nsecond");
    await expect(
      runEntryInsight({ songTitle: "  Fragile  ", note: "  rainy\u0000 night ", accessToken: "t" }),
    ).resolves.toEqual({ insight: "A rainy-night line." });
    expect(guard.authorize).toHaveBeenCalledWith(
      "t",
      "insight",
      expect.stringContaining("rainy night"),
    );
  });

  it("mood: denies without an authorized caller", async () => {
    guard.authorize.mockResolvedValue(null);
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock" }),
    ).resolves.toEqual({ mood: null });
    expect(providers.callOpenRouter).not.toHaveBeenCalled();
  });

  it("mood: returns the parsed mood for an authorized caller", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.callOpenRouter.mockResolvedValue('{"mood":"Dreamy"}');
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock", accessToken: "t" }),
    ).resolves.toEqual({ mood: "Dreamy" });
    expect(guard.authorize).toHaveBeenCalledWith("t", "mood", "Fragile|Sting|rock");
  });

  it("mood: refuses an out-of-set mood and refunds", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.callOpenRouter.mockResolvedValue('{"mood":"Furious"}');
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock", accessToken: "t" }),
    ).resolves.toEqual({ mood: null });
    expect(guard.release).not.toHaveBeenCalled();
  });

  it("mood: refunds when the provider answers nothing", async () => {
    guard.authorize.mockResolvedValue(grant);
    providers.callOpenRouter.mockResolvedValue(null);
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock", accessToken: "t" }),
    ).resolves.toEqual({
      mood: null,
    });
    expect(guard.release).toHaveBeenCalledWith(grant);
  });
});
