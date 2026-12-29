# HANDOFF.md — Şu An Neredeyiz

> **ÜZERİNE YAZILIR, EKLENMEZ.** Bu dosya anlık durumun tek fotoğrafıdır; her
> oturum başında baştan sona okunur. Kural: **git'e güven, dosyaya değil.**
> Son güncelleme: **2026-12-29** (OpenHands, P0 güvenlik uygulaması).

---

## 1. Doğrulanabilir gerçek

| Alan                        | Değer                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| Çalışılan dal               | `fix/p0-generation-security`                                                                        |
| Dal HEAD (bu commit öncesi) | `4af5f02` — `origin/fix/p0-generation-security` ile eşit                                            |
| `main` / `origin/main`      | `caff179` ("Simplify README with project title")                                                    |
| Dal topolojisi              | Dal `main`'in önünde 24, arkasında 8 commit; merge-base `ea1066a`. **Hedef `main`'in atası DEĞİL.** |
| Uzakta bekleyen ilgisiz dal | `origin/phase-1/generation-security` @ `8991f3a` (PR #11, merge edilmedi)                           |
| Vitest                      | **113 dosya geçti + 1 atlandı**; **1726 test geçti / 2 atlandı**                                    |
| `tsc --noEmit`              | 0 hata                                                                                              |
| `npm run lint`              | 0 hata (eski 28 prettier borcu bu turda kapandı)                                                    |
| `npm run build`             | Temiz                                                                                               |
| `npm run check:bundle`      | OK — istemci paketinde sunucu anahtarı yok                                                          |
| Çalışma ağacı               | Bu commit ile birlikte temiz                                                                        |
| Bu turdaki commit'ler       | `4ba0073` guard katmanı, `870a649` uç kapıları, `5ec3649` istemci oturumu, `a6e84e7` testler        |

Doğrulama komutları:

```bash
git rev-parse --abbrev-ref HEAD && git log --oneline -1
npx tsc --noEmit
npm run lint
npx vitest run
npm run build && npm run check:bundle
```

**Veritabanı durumu:** `supabase/migrations/0008_generation_guard.sql` repoda
VAR ama **Supabase projesine UYGULANMADI**. Uygulanana kadar kod, "kota
fonksiyonu yok" durumunu güvenli biçimde karşılar (bkz. §2/§3).

---

## 2. Son biten iş — P0 güvenlik ve doğruluk düzeltmeleri

**Neden:** Üretim yapan dört LLM uç noktası (`analysis`, `story`, `mood`,
`insight`) ve iki kart uç noktası (`generateCard`, `generateCardArtwork`)
oturum doğrulaması yapmadan sağlayıcı çağırıyordu; kart rotası istemciden
`promptOverride` / `sceneOverride` kabul ediyordu (proje anahtarıyla genel amaçlı
görsel üretimi). Ayrıca kota fonksiyonu idempotent olduğu için **aynı istek
tekrar oynatılarak** aynı rezervasyonla sınırsız ücretli çağrı açılabiliyor,
istemci önbellekleri kullanıcıya göre ayrılmıyor ve her kart kendi anonim
oturumunu açmaya çalışıyordu.

**Nasıl (dosya bazında):**

- **YENİ `src/lib/security/caller.server.ts`** — tek kimlik yolu:
  `resolveCaller(token)` Supabase `getUser(token)` ile oturumu _sunucuda_
  doğrular (`getSession` DEĞİL), `userId` + `isAnonymous` döner; hatalı/eksik/
  aşırı uzun token → `null` (fail-closed). Ayrıca `normalizeText`,
  `normalizeTrackKey`, `normalizeInt`, `sha256Hex` yardımcıları.
- **YENİ `src/lib/security/rate-limit.server.ts`** — süreç-içi kayan pencere
  (2000 anahtar sınırı); çok örnekli dağıtımda yalnız patlama kontrolü.
- **YENİ `src/lib/security/quota.server.ts`** — `reserve_card_generation`,
  `release_card_generation`, `reserve_llm_call`, `release_llm_call` RPC
  sarmalayıcıları; sonuç `reserved | denied | unavailable`.
- **YENİ `src/lib/security/llm-guard.server.ts`** — dört LLM ucunun ortak
  kapısı: oturum → kullanıcı başına dakika penceresi → anonim için IP penceresi
  → kalıcı günlük kota; ayrıca **uçuştaki aynı isteği tekilleştirme**
  (`dedupeLlmCall`, kullanıcı+uç+parmak izi anahtarı) ve `releaseLlmCall` iadesi.
  Kota fonksiyonu yoksa (migration uygulanmadıysa) **degraded mod**: daha sıkı
  süreç-içi pencere — ürün sessizce kapanmaz, sınırsız da kalmaz.
- **YENİ `src/lib/security/request-ip.server.ts`** — `getRequestIP` sarmalayıcısı
  (istek bağlamı yoksa `null` → IP kapısı devre dışı).
- **YENİ `src/lib/supabase/session.ts`** — istemcide **tek uçuşlu** oturum
  çözümü (`ensureClientSession`, `getAccessToken`, `resetClientSession`).
  Anonim giriş artık sekiz kart için sekiz kez değil, **bir kez** yapılır.
- **YENİ `supabase/migrations/0008_generation_guard.sql`** — rezervasyonlar
  **tek kullanımlık** (`ON CONFLICT DO NOTHING` → tekrar oynatma reddedilir),
  `release_*` ile iade, `llm_call_reservations` tablosu (RLS açık, istemciye
  hiçbir yetki yok), anonim/kalıcı limitleri **JWT `is_anonymous` iddiasından**
  okunur (istemci girdisinden değil), kullanıcı başına `pg_advisory_xact_lock`.
- **`src/lib/art/generation-security.server.ts`** — `authorizeCardGeneration`
  artık `{ caller, userId, reservationKey }` döner; rezervasyon anahtarı
  `trackKey:sha256(trackKey::prompt)` (ham metin DB'ye gitmez); burst + IP
  penceresi; `refundGeneration` ile iade.
- **`src/lib/art/cardArtwork.server.ts`** — `promptOverride` / `sceneOverride` /
  `aesthetic` **kaldırıldı**; brief sunucuda `deriveArtworkBrief` ile doğrulanmış
  alanlardan üretilir (kullanıcı notu **görsel istemine girmez**). Sunucu belleği
  sınırlı LRU (12 kayıt / 24M karakter), yalnız kullanıcı kapsamlı anahtarla
  yazılır; akış: doğrula → oturum → sıcak önbellek → tek kullanımlık rezervasyon
  → sağlayıcı → başarısızsa **iade**.
- **`src/lib/art/generateCard.server.ts`** — aynı kapı; ayrıca **tekrar oynatma
  koruması**: bu karşılaşma için kayıtlı kart varsa sağlayıcı çağrılmadan satırdan
  döner (ikinci LLM çağrısı ve mükerrer satır yok). Sağlayıcı hiçbir şey
  üretmediyse rezervasyon iade edilir. Lore çağrısına 20 sn kesin süre.
- **`src/lib/llm/{generateStory,generateAnalysis}.server.ts`,
  `src/lib/ai/moodInference.server.ts`** — dört uç artık `accessToken` ister,
  girdileri normalize edip sınırlar (≤12 şarkı, alan uzunlukları), guard'dan
  geçmeden sağlayıcıya gitmez; uç gövdeleri test edilebilirlik için
  `runStory` / `runPoeticAnalysis` / `runEntryInsight` / `runMoodInference`
  olarak dışa açıldı.
- **`src/lib/art/useCardArtwork.ts`, `useCardLore.ts`** — önbellekler **kullanıcı
  kapsamlı** (kimlik değişince eski kullanıcının bellek girdileri silinir),
  uçuştaki istek tekilleştirilir, **kimlik çözülmeden istek atılmaz** (yanlış
  kapsamda kota harcanmasın), oturum tokenı istemciden gönderilir.
- **Çağrı yerleri:** `src/routes/results.tsx`, `src/components/feed/LifeFeedSection.tsx`,
  `src/lib/ai/moodInference.ts` — token `getAccessToken()` ile eklenir.
- **Testler:** +66 test (1726'ya çıktı). Yeni dosyalar:
  `src/lib/security/{caller,rate-limit,llm-guard}.server.test.ts`,
  `src/lib/llm/llm-endpoints.guard.test.ts`,
  `src/lib/art/useCardLore.session.test.tsx`; `generation-security.server.test.ts`
  tek kullanımlık/iade sözleşmesine göre yeniden yazıldı.

---

## 3. Açık/bekleyen tek şey + sıradaki çalıştırılabilir adım

**Tek açık iş: migration 0008'in uygulanması.** Uygulanana kadar:

- LLM uçları **degraded modda** çalışır (kalıcı günlük kota yok, süreç-içi
  sıkı pencere var; özellik kapanmaz).
- Kart üretimi **fail-closed**: `reserve_card_generation` bulunamadığı için
  `{ image: null }` döner ve UI gotik yer tutucuda kalır.

Sıradaki adım (sahip onayıyla):

1. `supabase/migrations/0008_generation_guard.sql` dosyasını projeye uygula
   (`supabase db push` veya SQL editor).
2. Uygulandıktan sonra duman testi: bir kart üret (görsel gelmeli), aynı isteği
   tekrar oynat (ikinci kez ücretli çağrı olmamalı), 24 saatte 6 anonim kart
   sınırını doğrula.
3. Dalı uzakla paylaş: `git push origin fix/p0-generation-security` ve PR aç
   (bu oturumda **push edilmedi** — açık yetki yok).

---

## 4. Olası sonuçlar

**A — Migration uygulanır, her şey beklendiği gibi:** Kartlar üretilir, tekrar
oynatma reddedilir, günlük limitler DB'de tutulur. PR merge edilebilir.

**B — Migration uygulanmaz:** LLM uçları degraded modda (sıkı yerel pencere),
kart üretimi fail-closed (yer tutucu). Güvenlik açığı YOK; yalnız görsel üretimi
kapalı. Bu durumda ya migration uygulanır ya da bilinçli olarak özellik kapalı
bırakılır.

**C — Migration uygulandı ama `release_*` fonksiyonları eksik kalırsa:** iade
sessizce başarısız olur (best effort); kota bir tık daha hızlı tükenir, güvenlik
etkilenmez. Kontrol: `select proname from pg_proc where proname like 'release_%';`

---

## 5. Bu oturumda öğrenilen kritik bilgi

- Eski `reserve_card_generation` **idempotentti**: aynı `track_key` için tekrar
  `true` dönüyordu → tek rezervasyonla sınırsız ücretli çağrı. Doğru tasarım
  **tek kullanımlık rezervasyon + açık iade**; üretim başarısızsa para/limit
  yanmasın diye `release_*` şart.
- Anonim Supabase kimlikleri **ücretsiz üretilebilir**; yalnız kullanıcı başına
  limit yetmez. IP penceresi olmadan Sybil döngüsü limitleri anlamsız kılar.
- İstemciden gelen prompt metni = proje anahtarıyla genel amaçlı üretim. Brief
  sunucuda türetilmeli; kota anahtarlarına ham metin değil **özet (sha256)**
  yazılmalı.
- Hook'lar kimliği çözmeden istek atarsa **iki kez** çağrı yapılır (bir
  "anonymous", bir gerçek kullanıcı kapsamında) → kota iki kat harcanır. Bu yüzden
  `sessionReady` kapısı var.
- `AbortSignal.timeout` + sağlayıcı `signal` desteği, asılı kalan çağrıların
  kartı kilitlemesini engelliyor (lore 20 sn, analysis 25 sn, insight/mood 8 sn).
- `getRequestIP` yalnız istek bağlamında çalışır; birim testlerinde `null` döner,
  bu yüzden IP kapısı testlerde mock'lanmalı.

---

## 6. Yapılmaması gerekenler

- **Push edilmiş geçmişi yeniden yazma** (force-push / rebase / amend / squash).
  Bu dal Lovable'a bağlı; geçmiş yeniden yazılırsa kullanıcı proje geçmişini
  kaybeder (AGENTS.md).
- `promptOverride` / `sceneOverride` / `aesthetic` alanlarını **geri getirme** —
  P0 açığının kendisiydi.
- Kart/LLM uçlarında `getSession()` ile yetkilendirme yapma; yalnız
  `getUser(token)` sunucu doğrulaması geçerli.
- Kota anahtarlarına ham kullanıcı metni (not/şarkı adı/prompt) yazma.
- `0008` uygulanmadan kart üretiminin "çalışmıyor" diye düşünülüp fail-closed
  kapısının gevşetilmesi — sıra: önce migration.
- `main`'e doğrudan commit/push; iş bu dalda ilerler (dal topolojisi kuralı,
  STATE.md §Dal Topolojisi).

---

## 7. Devir kaydı (son 5 satır)

1. Salt-okunur kurtarma raporu + `fix/p0-generation-security` dalının
   oluşturulması (fetch/pull/merge yok).
2. P0 denetim bulgularının uygulanması: kimlik yardımcısı, hız/kota kapıları,
   dört LLM ucu + iki kart ucu, tek kullanımlık rezervasyon + iade.
3. İstemci tarafı: tek uçuşlu oturum, kullanıcı kapsamlı önbellekler, uçuşta
   tekilleştirme, token aktarımı.
4. Migration `0008_generation_guard.sql` yazıldı (uygulanmadı) + +66 test.
5. Kapılar: `tsc` 0, `lint` 0, Vitest 1726/2, build + `check:bundle` temiz.
   **Push edilmedi.**
