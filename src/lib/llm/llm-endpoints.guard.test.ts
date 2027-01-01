/**
 * Contract tests for the four LLM server functions.
 *
 * Unlike a pure mock of the guard, these run the real guard and stub only the
 * two external boundaries: session verification (`resolveCaller`) and the
 * durable quota RPCs. That way the endpoint tests prove the whole chain —
 * admission → one shared claim → provider — and not just that a mock returned
 * null.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const quota = vi.hoisted(() => ({ reserve: vi.fn(), release: vi.fn() }));
const callerMod = vi.hoisted(() => ({ resolveCaller: vi.fn() }));
const providers = vi.hoisted(() => ({ runRole: vi.fn(), callOpenRouter: vi.fn() }));

vi.mock("@/lib/security/quota.server", () => ({
  reserveLlmQuota: quota.reserve,
  releaseLlmQuota: quota.release,
}));
vi.mock("@/lib/security/caller.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/caller.server")>();
  return { ...actual, resolveCaller: callerMod.resolveCaller };
});
vi.mock("@/lib/llm/orchestra", () => ({ runRole: providers.runRole }));
vi.mock("@/lib/openrouter.server", () => ({ callOpenRouter: providers.callOpenRouter }));

import { runEntryInsight, runPoeticAnalysis } from "./generateAnalysis.server";
import { runStory } from "./generateStory.server";
import { runMoodInference } from "@/lib/ai/moodInference.server";
import { __clearLlmInflight } from "@/lib/security/llm-guard.server";
import { __resetRateLimits } from "@/lib/security/rate-limit.server";
import type { PersonalityProfile } from "@/lib/ai/types";

const TOKEN = "header.payload.signature";
const USER_ID = "user-1";
const CLAIM = 17;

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

function signIn(userId = USER_ID) {
  callerMod.resolveCaller.mockResolvedValue({
    userId,
    isAnonymous: false,
    supabase: {},
  });
}

describe("LLM endpoints — authorization gate", () => {
  beforeEach(() => {
    __resetRateLimits();
    __clearLlmInflight();
    quota.reserve.mockReset().mockResolvedValue({ outcome: "reserved", claim: CLAIM });
    quota.release.mockReset().mockResolvedValue(true);
    callerMod.resolveCaller.mockReset();
    providers.runRole.mockReset();
    providers.callOpenRouter.mockReset();
  });

  it("story: denies without an authorized caller, spends no claim, calls no provider", async () => {
    callerMod.resolveCaller.mockResolvedValue(null);
    await expect(runStory({ profile, songs, accessToken: TOKEN })).resolves.toEqual({
      story: null,
    });
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(providers.runRole).not.toHaveBeenCalled();
  });

  it("story: an unreachable durable quota authorizes no provider call", async () => {
    signIn();
    quota.reserve.mockResolvedValue({ outcome: "unavailable" });
    await expect(runStory({ profile, songs, accessToken: TOKEN })).resolves.toEqual({
      story: null,
    });
    expect(quota.reserve).toHaveBeenCalledOnce();
    expect(providers.runRole).not.toHaveBeenCalled();
  });

  it("story: calls the provider once for an authorized caller", async () => {
    signIn();
    providers.runRole.mockResolvedValue("A life in sound.");
    await expect(runStory({ profile, songs, accessToken: TOKEN })).resolves.toEqual({
      story: "A life in sound.",
    });
    expect(quota.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "story",
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
    expect(providers.runRole).toHaveBeenCalledOnce();
  });

  it("story: refunds the claim when the provider answers nothing", async () => {
    signIn();
    providers.runRole.mockResolvedValue(null);
    await expect(runStory({ profile, songs, accessToken: TOKEN })).resolves.toEqual({
      story: null,
    });
    expect(quota.release).toHaveBeenCalledWith(USER_ID, CLAIM);
  });

  it("story: caps the song list before building a prompt", async () => {
    signIn();
    providers.runRole.mockResolvedValue("ok");
    const many = Array.from({ length: 40 }, (_v, i) => `Song ${i}`);
    await runStory({ profile, songs: many, accessToken: TOKEN });
    const prompt = providers.runRole.mock.calls[0][1] as string;
    expect(prompt).toContain("Song 11");
    expect(prompt).not.toContain("Song 12");
  });

  it("story: rejects an oversized profile prompt before reserving quota", async () => {
    signIn();
    const oversized = { ...profile, title: "x".repeat(20_000) };
    await expect(runStory({ profile: oversized, songs, accessToken: TOKEN })).resolves.toEqual({
      story: null,
    });
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(providers.runRole).not.toHaveBeenCalled();
  });

  it("story: concurrent identical requests share one claim and one provider call", async () => {
    signIn();
    let settle!: (value: string) => void;
    const gate = new Promise<string>((resolve) => (settle = resolve));
    providers.runRole.mockImplementation(() => gate);

    const first = runStory({ profile, songs, accessToken: TOKEN });
    const second = runStory({ profile, songs, accessToken: TOKEN });
    await vi.waitFor(() => expect(providers.runRole).toHaveBeenCalledOnce());
    settle("shared narrative");

    await expect(Promise.all([first, second])).resolves.toEqual([
      { story: "shared narrative" },
      { story: "shared narrative" },
    ]);
    expect(quota.reserve).toHaveBeenCalledOnce();
    expect(providers.runRole).toHaveBeenCalledOnce();
  });

  it("analysis: denies without an authorized caller and calls no provider", async () => {
    callerMod.resolveCaller.mockResolvedValue(null);
    await expect(runPoeticAnalysis({ profile, songs, accessToken: TOKEN })).resolves.toEqual({
      analysis: null,
    });
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(providers.callOpenRouter).not.toHaveBeenCalled();
  });

  it("analysis: calls the provider once for an authorized caller", async () => {
    signIn();
    providers.callOpenRouter.mockResolvedValue("{}");
    await runPoeticAnalysis({ profile, songs, accessToken: TOKEN });
    expect(quota.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "analysis",
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
    expect(providers.callOpenRouter).toHaveBeenCalledOnce();
  });

  it("analysis: rejects an oversized profile prompt before reserving quota", async () => {
    signIn();
    const oversized = { ...profile, title: "x".repeat(20_000) };
    await expect(
      runPoeticAnalysis({ profile: oversized, songs, accessToken: TOKEN }),
    ).resolves.toEqual({ analysis: null });
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(providers.callOpenRouter).not.toHaveBeenCalled();
  });

  it("analysis: refunds the claim when the provider answers nothing", async () => {
    signIn();
    providers.callOpenRouter.mockResolvedValue(null);
    await expect(runPoeticAnalysis({ profile, songs, accessToken: TOKEN })).resolves.toEqual({
      analysis: null,
    });
    expect(quota.release).toHaveBeenCalledWith(USER_ID, CLAIM);
  });

  it("insight: denies without an authorized caller", async () => {
    callerMod.resolveCaller.mockResolvedValue(null);
    await expect(runEntryInsight({ songTitle: "Fragile", note: "rainy night" })).resolves.toEqual({
      insight: null,
    });
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(providers.callOpenRouter).not.toHaveBeenCalled();
  });

  it("insight: normalizes the note and returns the first prose line", async () => {
    signIn();
    providers.callOpenRouter.mockResolvedValue("\n  A rainy-night line.  \nsecond");
    await expect(
      runEntryInsight({
        songTitle: "  Fragile  ",
        note: "  rainy\u0000 night ",
        accessToken: TOKEN,
      }),
    ).resolves.toEqual({ insight: "A rainy-night line." });
    expect(quota.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "insight",
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
  });

  it("mood: denies without an authorized caller", async () => {
    callerMod.resolveCaller.mockResolvedValue(null);
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock", accessToken: TOKEN }),
    ).resolves.toEqual({ mood: null });
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(providers.callOpenRouter).not.toHaveBeenCalled();
  });

  it("mood: returns the parsed mood for an authorized caller", async () => {
    signIn();
    providers.callOpenRouter.mockResolvedValue('{"mood":"Dreamy"}');
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock", accessToken: TOKEN }),
    ).resolves.toEqual({ mood: "Dreamy" });
    expect(quota.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "mood",
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
  });

  it("mood: refuses an out-of-set mood without refunding a billed call", async () => {
    signIn();
    providers.callOpenRouter.mockResolvedValue('{"mood":"Furious"}');
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock", accessToken: TOKEN }),
    ).resolves.toEqual({ mood: null });
    expect(quota.release).not.toHaveBeenCalled();
  });

  it("mood: refunds when the provider answers nothing", async () => {
    signIn();
    providers.callOpenRouter.mockResolvedValue(null);
    await expect(
      runMoodInference({ title: "Fragile", artist: "Sting", genre: "rock", accessToken: TOKEN }),
    ).resolves.toEqual({ mood: null });
    expect(quota.release).toHaveBeenCalledWith(USER_ID, CLAIM);
  });
});
