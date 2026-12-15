import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AlertCircle, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/journey/ProgressBar";
import { QuestionCard } from "@/components/journey/QuestionCard";
import { EraCardReveal } from "@/components/journey/EraCardReveal";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { MasterPosterModal } from "@/components/results/MasterPosterModal";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { analyzeUserJourney } from "@/lib/ai/pipeline";
import { resolveSongMood, songMoodKey } from "@/lib/ai/enrichSongMood";
import { buildPosterModel } from "@/lib/ai/posterModel";
import type { EmotionProfile, MusicProfile, PersonalityProfile } from "@/lib/ai/types";
import { deterministicPoeticAnalysis } from "@/lib/llm/poetic-analyzer";
import { questions } from "@/lib/questions";
import { planEncountersWrite, reconcileSongsMirror, type EncounterMap } from "@/lib/encounters";
import { saveJourney } from "@/lib/journey-storage";
import { resetJourneySession } from "@/lib/reset-session";
import { buildLifeCards } from "@/lib/soundmap/lifeCards";
import { useSession } from "@/lib/supabase/use-session";
import { useCollectionSync } from "@/lib/supabase/use-collection-sync";
import { useProfile } from "@/lib/supabase/use-profile";
import { birthYearStore } from "@/lib/supabase/birth-year-store";
import { BirthYearPrompt } from "@/components/auth/BirthYearPrompt";
import { GoogleLinkButton } from "@/components/auth/GoogleLinkButton";
import { resolveJourneyForUser, saveRemoteJourney } from "@/lib/supabase/journey-remote";
import { searchSongs, suggestSongs } from "@/lib/song/searchSong.server";
import { verifySongArtwork, songCacheKey } from "@/lib/song/artworkVerify";
import { collectUnverifiedManualSongs, songVerifyKey } from "@/lib/song/enrich-songs";
import { spotifySuggestSongs } from "@/lib/song/spotify.server";
import type { Song } from "@/lib/song/types";

const VERIFICATION_DEBOUNCE_MS = 300;
const SUGGESTION_DEBOUNCE_MS = 300;

// Fallback personality when the journey has no answers yet — poster derived via
// buildPosterModel so the required visual: PosterVisual field (added in
// c9fb515) can never drift out of sync in hand-written literals.
const FALLBACK_EMOTIONS: EmotionProfile = {
  dominantEmotion: "nostalgia",
  secondaryEmotions: [],
  intensity: 0.5,
};
const FALLBACK_MUSIC: MusicProfile = {
  primaryGenres: [],
  secondaryGenres: [],
  mood: "melancholic",
  listeningStyle: "slow",
};

const FALLBACK_PROFILE: PersonalityProfile = {
  archetype: "the dreamer",
  title: "Untitled Journey",
  description: "",
  emotionalProfile: [],
  traits: [],
  musicProfile: "",
  recommendedGenres: [],
  confidence: 0,
  scores: {
    introspection: 0.5,
    nostalgia: 0.5,
    energy: 0.5,
    melancholy: 0.5,
    hope: 0.5,
    rebellion: 0.5,
    connection: 0.5,
  },
  emotions: FALLBACK_EMOTIONS,
  music: FALLBACK_MUSIC,
  poeticSummary: "",
  poster: buildPosterModel("the dreamer", "Untitled Journey", FALLBACK_EMOTIONS, FALLBACK_MUSIC),
};

export const Route = createFileRoute("/journey")({
  // `?fresh` marks a clean-restart entry (landing CTA, results "Start Over"):
  // the restore effect wipes the previous session instead of resuming it.
  validateSearch: (search: Record<string, unknown>) => ({
    fresh:
      search.fresh === true || search.fresh === "1" || search.fresh === "true" ? true : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Your Journey — SoundMap" },
      {
        name: "description",
        content:
          "Build your personal SoundMap by answering 8 meaningful questions about the music that shaped your life.",
      },
      {
        property: "og:title",
        content: "Your Journey — SoundMap",
      },
      {
        property: "og:description",
        content:
          "Build your personal SoundMap by answering 8 meaningful questions about the music that shaped your life.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      {
        name: "twitter:title",
        content: "Your Journey — SoundMap",
      },
      {
        name: "twitter:description",
        content:
          "Build your personal SoundMap by answering 8 meaningful questions about the music that shaped your life.",
      },
    ],
  }),
  component: JourneyPage,
});

function JourneyPage() {
  const total = questions.length;
  const navigate = useNavigate();
  const session = useSession();
  useCollectionSync(session);
  const { t } = useLanguage();
  const [current, setCurrent] = useState(1);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  // Structured Song objects chosen for each question, kept in component state
  // for the QuestionCard display. Only the title string is persisted to the
  // existing answers store (Supabase/localStorage); structured metadata lives
  // in memory for this journey session (persistence is a later phase).
  const [songs, setSongs] = useState<Record<number, Song>>({});
  // Free-text draft for the current question's primary text box. Owned here so
  // the Next button can commit it synchronously (no race with input blur).
  const [draft, setDraft] = useState("");
  const [restored, setRestored] = useState(false);
  // Encounter baseline + last persisted songs. Refs (not state) because the
  // encounter map is never rendered and must be readable synchronously by the
  // save effect without triggering extra renders (StrictMode-safe).
  const encountersRef = useRef<EncounterMap | undefined>(undefined);
  const lastSongsRef = useRef<Record<number, Song>>({});
  const lastSaveFingerprintRef = useRef<string | null>(null);
  const [completed, setCompleted] = useState(false);
  // Poster modal — opens after the eighth era card is revealed; closing it
  // routes to /results.
  const [posterOpen, setPosterOpen] = useState(false);
  // Step-by-step era flow: after a song is committed for the current
  // question, the era card is revealed (artwork + autoplay preview) before
  // advancing. Holds the revealed question id, null during the prompt phase.
  const [reveal, setReveal] = useState<number | null>(null);
  // English-only card copy — the era card flow is a full-English experience.
  const lifeCards = buildLifeCards({ locale: "en" });
  // Per-question background verification (iTunes), keyed by the exact text it
  // was run for. Enrichment only — it never blocks, rewrites, or replaces the
  // user's typed text, and no button ever waits on it.
  const [verifications, setVerifications] = useState<
    Record<number, { text: string; status: "checking" | "verified" | "failed"; match: Song | null }>
  >({});
  // Per-question live suggestions (Spotify primary, iTunes fallback), keyed by
  // the text they were fetched for. Display-only: never authoritative, never
  // blocks input.
  const [suggestions, setSuggestions] = useState<Record<number, { text: string; songs: Song[] }>>(
    {},
  );
  // Artwork verification status per question (for QuizCard skeleton/loading states)
  const [artStatus, setArtStatus] = useState<
    Record<number, "idle" | "loading" | "ok" | "notfound">
  >({});
  const question = questions[current - 1];
  const isLast = current === total;
  const { fresh } = Route.useSearch();

  const userId = session.status === "anonymous" && session.user ? session.user.id : null;

  // Birth year (profile): asked once, skippable. Feeds the era year and life
  // stage on every card through birthYearStore.
  const profile = useProfile(userId, session.status !== "loading");
  const [editingBirthYear, setEditingBirthYear] = useState(false);
  const needsBirthYear =
    (restored &&
      !profile.loading &&
      profile.birthYear == null &&
      !profile.skipped &&
      reveal === null) ||
    (editingBirthYear && reveal === null);
  useEffect(() => {
    birthYearStore.set(profile.birthYear);
  }, [profile.birthYear]);

  // Restore progress once the session resolves. Uses the server copy when the
  // user is authenticated (reconciled with the local cache), otherwise the
  // localStorage fallback. A `?fresh` entry skips the restore entirely: the
  // previous journey (local + remote row) is wiped and the journey restarts at
  // Question 1; the Life Feed is cross-journey history and survives. The param
  // is then dropped from the URL so a later F5 restores the new journey.
  useEffect(() => {
    if (session.status === "loading") return;

    let active = true;
    (async () => {
      if (fresh) {
        // Stop the save effect before the async reset so no old state can be
        // written back, then clear both encounter baselines.
        setRestored(false);
        encountersRef.current = undefined;
        lastSongsRef.current = {};
        lastSaveFingerprintRef.current = null;
        await resetJourneySession(userId);
        if (!active) return;
        setCurrent(1);
        setAnswers({});
        setSongs({});
        setDraft("");
        setCompleted(false);
        setReveal(null);
        setVerifications({});
        setSuggestions({});
        lastSaveFingerprintRef.current = JSON.stringify({ current: 1, answers: {}, songs: {} });
        setRestored(true);
        void navigate({ to: "/journey", search: { fresh: undefined }, replace: true });
        return;
      }
      // Remote is the source of truth when authenticated; if it yields nothing
      // at all, fall back to the local cache so a Google round-trip that lands
      // on /journey restores the draft (see resolveJourneyForUser).
      const saved = await resolveJourneyForUser(userId);
      if (!active) return;
      if (saved) {
        const restoredCurrent = Math.min(Math.max(saved.current, 1), total);
        const restoredSongs = saved.songs ?? {};
        // Legacy songs-only record: backfill the stages that already have a
        // song. Missing stages are never invented; the first save persists it.
        const backfill =
          saved.encounters == null
            ? reconcileSongsMirror(restoredSongs, undefined, { backfillLegacy: true })
            : null;
        encountersRef.current = saved.encounters ?? backfill?.encounters;
        lastSongsRef.current = restoredSongs;
        setCurrent(restoredCurrent);
        setAnswers(saved.answers);
        setSongs(restoredSongs);
        // Prefill the draft for the restored question so the text box reflects it.
        const restoredQuestion = questions[restoredCurrent - 1];
        setDraft(saved.answers?.[restoredQuestion.id] ?? "");
        lastSaveFingerprintRef.current = JSON.stringify({
          current: restoredCurrent,
          answers: saved.answers,
          songs: restoredSongs,
          encounters: saved.encounters,
        });
      } else {
        encountersRef.current = undefined;
        lastSongsRef.current = {};
        lastSaveFingerprintRef.current = null;
      }
      setRestored(true);
    })();

    return () => {
      active = false;
    };
  }, [session.status, userId, total, fresh, navigate]);

  // Prefill the draft when navigating between questions so the text box shows
  // the existing answer (if any) and is empty for an unanswered question.
  useEffect(() => {
    setDraft(answers[question.id] ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  // Persist on every change once restoration has run. Server write is async;
  // localStorage write inside saveRemoteJourney is synchronous and immediate.
  useEffect(() => {
    if (!restored || completed) return;

    // Append a mirror identity for stages with no known previous song first,
    // so the 7.4 planner cannot replace a lone existing track just because
    // `songs` has one. Stages with a known previous stay with the planner,
    // which performs the intended replacement.
    const preMirror = reconcileSongsMirror(songs, encountersRef.current, {
      previousSongs: lastSongsRef.current,
    });
    const plan = planEncountersWrite(preMirror.encounters, lastSongsRef.current, songs);
    const mirror = reconcileSongsMirror(songs, plan.encounters);
    const nextSongs = mirror.songs;
    const payload = mirror.encounters
      ? { current, answers, songs: nextSongs, encounters: mirror.encounters }
      : { current, answers, songs: nextSongs };

    // StrictMode runs effects twice with the same state; never write twice.
    const fingerprint = JSON.stringify(payload);
    if (lastSaveFingerprintRef.current === fingerprint) return;
    lastSaveFingerprintRef.current = fingerprint;

    if (userId) {
      void saveRemoteJourney(userId, payload);
    } else {
      saveJourney(payload);
    }

    if (mirror.songs !== songs) setSongs(mirror.songs);
    if (mirror.encounters) encountersRef.current = mirror.encounters;
    lastSongsRef.current = mirror.songs;
  }, [restored, completed, current, answers, songs, userId]);

  // Mood enrichment — in the background, at most once per distinct song. When a
  // committed song arrives without a mood, infer it (client-safe inferMood server
  // fn) and stamp it onto Song.mood so SceneRoom shows the matching mood wallpaper.
  // resolveSongMood dedupes per session; persistence rides the existing songs save
  // above. A later-arriving verified match for the same question is guarded by the
  // identity key rather than clobbered.
  useEffect(() => {
    if (!restored || completed) return;
    for (const [id, song] of Object.entries(songs)) {
      void resolveSongMood(song).then((enriched) => {
        if (enriched.mood === song.mood) return;
        setSongs((prev) => {
          const cur = prev[Number(id)];
          if (!cur || songMoodKey(cur) !== songMoodKey(song)) return prev;
          return { ...prev, [Number(id)]: enriched };
        });
      });
    }
    // Deposit inferred moods in the background; resolveSongMood is stable per
    // session (never re-fires duplicate calls), and `songs` is the only trigger.
  }, [restored, completed, songs]);

  // Background verification pipeline. Fires for the typed draft (debounced)
  // and never blocks the UI: Onayla/Next commit synchronously without waiting
  // for it, `answers` always keeps the raw typed text, and any failure leaves
  // the manual song untouched. Never invents data.
  const runVerification = async (questionId: number, text: string) => {
    setVerifications((prev) => ({
      ...prev,
      [questionId]: { text, status: "checking" as const, match: null },
    }));
    let match: Song | null = null;
    try {
      const out = await searchSongs({ data: { query: text } });
      match = out.results[0] ?? null;
    } catch {
      match = null;
    }
    setVerifications((prev) => {
      // A newer draft superseded this request while it was in flight.
      if (prev[questionId]?.text !== text) return prev;
      return {
        ...prev,
        [questionId]: { text, status: match ? ("verified" as const) : ("failed" as const), match },
      };
    });
    if (match) {
      // Enrich the committed song only if it is still the manual entry for
      // this exact text — never clobber a newer choice.
      setSongs((prev) => {
        const latest = prev[questionId];
        if (!latest || latest.provider !== "manual" || latest.title !== text) return prev;
        return { ...prev, [questionId]: match };
      });
    }
  };

  // Guaranteed per-question verification for committed manual songs — decoupled
  // from the live debounce (which the navigation cancels). Once a manual song
  // is committed it is requested ONCE here, and the verification completes in
  // the background even if the user has already moved to the next question — so
  // a fast first submission still gets its iTunes match / album art (QA Bug 2).
  // Uses the shared verifySongArtwork which caches by song identity across Journey + Results.
  // Stale response protection: uses songCacheKey (hash of title|artist) so a late
  // response for "Fragile - Sting" doesn't apply to "Fragile - Someone Else".
  const verifyRequestedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!restored || completed) return;
    for (const { questionId, song } of collectUnverifiedManualSongs(
      songs,
      verifyRequestedRef.current,
    )) {
      const songKey = songCacheKey(song);
      verifyRequestedRef.current.add(songKey);
      void (async () => {
        setArtStatus((prev) => ({ ...prev, [questionId]: "loading" }));
        const patch = await verifySongArtwork(song);
        if (!patch) {
          setArtStatus((prev) => ({ ...prev, [questionId]: "notfound" }));
          return;
        }
        setArtStatus((prev) => ({ ...prev, [questionId]: "ok" }));
        setSongs((prev) => {
          const latest = prev[questionId];
          // Stale response guard: compare songCacheKey (hash of title|artist)
          if (!latest || latest.provider !== "manual" || songCacheKey(latest) !== songKey)
            return prev;
          return { ...prev, [questionId]: { ...latest, ...patch } };
        });
      })();
    }
  }, [restored, completed, songs]);

  // Debounced live verification: 300ms after the user stops typing, verify the
  // draft in the background (one request per pause, never per keystroke).
  const draftText = draft.trim();
  useEffect(() => {
    if (draftText.length < 2) return;
    const existing = verifications[question.id];
    if (existing && existing.text === draftText) return;
    const timer = setTimeout(() => {
      void runVerification(question.id, draftText);
    }, VERIFICATION_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draftText, question.id, verifications]);

  // Debounced live suggestion: 300ms after the user stops typing, fetch the
  // provider list for the dropdown. Display-only; free-text always wins.
  useEffect(() => {
    if (draftText.length < 3) return;
    const existing = suggestions[question.id];
    if (existing && existing.text === draftText) return;
    const timer = setTimeout(() => {
      void (async () => {
        let songs: Song[] = [];
        try {
          const out = await spotifySuggestSongs({ data: { query: draftText } });
          songs = out.results;
        } catch {
          songs = [];
        }
        if (songs.length === 0) {
          try {
            const out = await suggestSongs({ data: { query: draftText } });
            songs = out.results;
          } catch {
            songs = [];
          }
        }
        if (songs.length > 0) {
          setSuggestions((prev) => {
            if (prev[question.id]?.text === draftText) return prev;
            return { ...prev, [question.id]: { text: draftText, songs } };
          });
        }
      })();
    }, SUGGESTION_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draftText, question.id, suggestions]);

  // Green check: only for an entry the iTunes verification actually matched.
  const selectedSong = songs[question.id];
  const verified =
    verifications[question.id]?.status === "verified" ||
    (selectedSong?.provider === "itunes" && selectedSong?.verified === true);

  const handleDraftChange = (text: string) => {
    setDraft(text);
    // Any edit invalidates stale verification/suggestion state for this question.
    setVerifications((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    setSuggestions((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
  };

  // Use an already-resolved verification for this exact text at commit time,
  // without waiting for anything still in flight.
  const withVerifiedMatch = (questionId: number, manual: Song): Song => {
    const v = verifications[questionId];
    return v && v.text === manual.title && v.match ? v.match : manual;
  };

  const startNewJourney = async () => {
    // A fresh journey must never inherit a previous session's journey state:
    // clears the journey (local + remote). The Life Feed, language preference
    // and auth session deliberately survive.
    setRestored(false);
    encountersRef.current = undefined;
    lastSongsRef.current = {};
    lastSaveFingerprintRef.current = null;
    await resetJourneySession(userId);
    setCompleted(false);
    setAnswers({});
    setSongs({});
    setDraft("");
    setVerifications({});
    setSuggestions({});
    setReveal(null);
    setCurrent(1);
    lastSaveFingerprintRef.current = JSON.stringify({ current: 1, answers: {}, songs: {} });
    setRestored(true);
  };

  const savedProgress = current > 1 || Object.keys(answers).length > 0;

  const isAnswered = Boolean(answers[question.id]);
  const hasPendingDraft = draft.trim().length > 0;
  const unanswered = questions.filter((q) => !answers[q.id]);
  const canFinish = unanswered.length === 0;
  // A typed-but-uncommitted draft for the current question also lets the user
  // advance (Next commits it synchronously). For the last question, a draft
  // only finishes the journey when the current question is the only one left.
  const canAdvance = isLast
    ? canFinish || (hasPendingDraft && unanswered.length === 1 && unanswered[0].id === question.id)
    : isAnswered || hasPendingDraft;
  const [showHint, setShowHint] = useState(false);

  useEffect(() => {
    setShowHint(false);
  }, [current, isAnswered]);

  return (
    <div className="relative min-h-screen overflow-hidden bg-background">
      <div className="pointer-events-none absolute inset-0 glow-gold opacity-60" />
      {needsBirthYear ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-background/95 px-5">
          <div className="flex w-full flex-col items-center gap-6">
            <BirthYearPrompt
              initialValue={profile.birthYear}
              onSave={async (year) => {
                await profile.save(year);
                setEditingBirthYear(false);
              }}
              onSkip={() => {
                if (editingBirthYear) setEditingBirthYear(false);
                else void profile.skip();
              }}
            />
            <GoogleLinkButton session={session} />
          </div>
        </div>
      ) : null}
      <div className="absolute right-5 top-5 z-20 sm:right-6 sm:top-6">
        <div className="flex items-center gap-3">
          {profile.birthYear != null ? (
            <button
              type="button"
              data-testid="change-birth-year"
              onClick={() => setEditingBirthYear(true)}
              className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Change birth year
            </button>
          ) : null}
          <GoogleLinkButton session={session} />
          <LanguageSwitcher />
        </div>
      </div>
      <main className="relative z-10 mx-auto flex min-h-screen max-w-3xl flex-col items-center justify-center px-5 py-16 sm:px-6 md:py-24">
        <div className="w-full max-w-2xl">
          <ProgressBar current={current} total={total} />
        </div>

        <div className="mt-8 w-full max-w-2xl md:mt-12">
          {reveal === question.id ? (
            <EraCardReveal
              card={lifeCards[current - 1]}
              song={songs[question.id] ?? null}
              artStatus={artStatus[question.id] ?? "idle"}
              isLast={isLast}
              onPeriodChange={(period) => {
                // Persist the listener's life-period choice inside the song
                // object so it round-trips (local + remote JSONB) with no
                // migration; the card's own state handles the immediate render.
                setSongs((prev) => {
                  const cur = prev[question.id];
                  if (!cur || cur.period === period) return prev;
                  return { ...prev, [question.id]: { ...cur, period } };
                });
              }}
              onContinue={() => {
                // Unmounting the reveal fades out the preview (audio
                // singleton cleanup), then the journey advances — or, after
                // the eighth era, the Master Poster opens.
                setReveal(null);
                if (isLast) {
                  // Journey finished — keep the answers persisted so /results
                  // can reload them on a direct visit / F5 (history state is
                  // lost on refresh). The user can still wipe progress via
                  // "Start New Journey". We only stop further auto-save by
                  // marking the local component as completed. The Master
                  // Poster modal opens here; closing it routes to /results.
                  setCompleted(true);
                  setPosterOpen(true);
                } else {
                  setCurrent((c) => Math.min(total, c + 1));
                }
              }}
            />
          ) : (
            <QuestionCard
              key={question.id}
              number={current}
              title={question.title}
              description={question.description}
              answer={answers[question.id]}
              selected={songs[question.id] ?? null}
              verified={verified}
              suggestions={suggestions[question.id]?.songs}
              onSelectSuggestion={(song) => {
                setAnswers((prev) => ({ ...prev, [question.id]: song.title }));
                setSongs((prev) => ({ ...prev, [question.id]: song }));
                setDraft("");
                setReveal(question.id);
              }}
              draft={draft}
              onDraftChange={handleDraftChange}
              onChoose={(song) => {
                // answers keeps the raw typed text; the structured song is
                // enriched only when a verification for this exact text has
                // already resolved — committing never waits on it.
                setAnswers((prev) => ({ ...prev, [question.id]: song.title }));
                setSongs((prev) => ({
                  ...prev,
                  [question.id]: withVerifiedMatch(question.id, song),
                }));
                // The era card reveals immediately — artwork scene + preview.
                setReveal(question.id);
              }}
            />
          )}
        </div>

        {reveal === question.id ? null : (
          <div className="mt-8 flex w-full max-w-2xl md:mt-12 flex-col items-stretch gap-4 sm:flex-row sm:items-center sm:justify-between">
            <Button
              variant="outline"
              disabled={current === 1}
              onClick={() => setCurrent((c) => Math.max(1, c - 1))}
              className="h-12 w-full rounded-full px-8 text-base font-medium sm:w-auto"
            >
              <ChevronLeft className="mr-2 h-4 w-4" />
              Previous
            </Button>
            <Button
              onClick={() => {
                if (!canAdvance) {
                  setShowHint(true);
                  return;
                }
                // Commit a pending draft for the current question, then reveal
                // the era card (typing + Next proceeds in one step, no separate
                // "Add to Ritual" needed).
                if (!isAnswered && hasPendingDraft) {
                  const trimmed = draft.trim();
                  setAnswers((prev) => ({ ...prev, [question.id]: trimmed }));
                  setSongs((prev) => ({
                    ...prev,
                    [question.id]: withVerifiedMatch(question.id, {
                      provider: "manual",
                      providerId: crypto.randomUUID(),
                      title: trimmed,
                      artist: "",
                      album: null,
                      artworkUrl: null,
                      releaseYear: null,
                      isrc: null,
                    }),
                  }));
                }
                setReveal(question.id);
              }}
              aria-disabled={!canAdvance}
              className={`h-12 w-full rounded-full px-8 text-base font-semibold sm:w-auto ${
                canAdvance ? "" : "opacity-50"
              }`}
            >
              {isLast ? t.journey.seeResults : t.journey.next}
              <ChevronRight className="ml-2 h-4 w-4" />
            </Button>
          </div>
        )}

        {showHint && !canAdvance ? (
          <p
            role="alert"
            className="mt-6 flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-5 py-2 text-center text-sm font-medium text-primary"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            {isLast
              ? t.journey.missingAnswers(unanswered.map((q) => q.id).join(", "))
              : t.journey.chooseSongHint}
          </p>
        ) : null}

        {savedProgress ? (
          <button
            onClick={startNewJourney}
            className="mt-10 inline-flex items-center gap-2 rounded-full border border-border/60 px-5 py-2 text-sm font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
          >
            <RotateCcw className="h-4 w-4" />
            {t.journey.startNewJourney}
          </button>
        ) : null}
      </main>

      {posterOpen ? (
        <MasterPosterModal
          analysis={deterministicPoeticAnalysis(
            analyzeUserJourney(answers) ?? FALLBACK_PROFILE,
            Object.values(answers),
          )}
          songs={Object.values(songs)}
          feedEntries={[]}
          onClose={() => {
            setPosterOpen(false);
            navigate({ to: "/results", state: { answers } as never });
          }}
          locale={(t.poster.downloadPoster.includes("İndir") ? "tr" : "en") as "tr" | "en"}
        />
      ) : null}
    </div>
  );
}
