# HANDOFF.md — Şu An Neredeyiz

> **ÜZERİNE YAZILIR, EKLENMEZ.** Bu dosya anlık durumun tek fotoğrafıdır; her
> oturum başında baştan sona okunur. Kural: **git'e güven, dosyaya değil.**
> Son güncelleme: **2026-12-29** (OpenHands, P0 güvenlik uygulaması).

---

## 1. Doğrulanabilir gerçek

| Alan                        | Değer                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| Çalışılan dal               | `fix/p0-generation-security`                                                                        |
| Dal HEAD                    | `e069bfb` — `chore: ignore agent-local memory directory`                                            |
| Uzak (upstream)             | `origin/fix/p0-generation-security` @ `4af5f02`; **ahead 6 / behind 0**                             |
| `main` / `origin/main`      | `caff179` ("Simplify README with project title")                                                    |
| Dal topolojisi              | Dal `main`'in önünde 24, arkasında 8 commit; merge-base `ea1066a`. **Hedef `main`'in atası DEĞİL.** |
| Uzakta bekleyen ilgisiz dal | `origin/phase-1/generation-security` @ `8991f3a` (PR #11, merge edilmedi)                           |
| Vitest                      | **117 dosya geçti + 1 atlandı**; **1760 test geçti / 2 atlandı**                                    |
| `tsc --noEmit`              | 0 hata                                                                                              |
| `npm run lint`              | 0 hata (eski 27 prettier borcu bu turda kapandı)                                                    |
| `npm run build`             | Temiz                                                                                               |
| `npm run check:bundle`      | OK — istemci paketinde sunucu anahtarı yok                                                          |
| Çalışma ağacı               | **Kirli (commit edilmedi):** F7+F8+F-D kapanış turu — 6 commit `e069bfb` üstünde çalışma kopyası    |
| Bu turdaki commit'ler       | `4ba0073` guard katmanı, `870a649` uç kapıları, `5ec3649` istemci oturumu, `a6e84e7` testler        |
| Sonraki tur (commit YOK)    | F7 iade RPC'leri (service_role) + F8 fail-closed + F-D paylaşılan pencere + kart handler testleri   |

Doğrulama komutları:

```bash
git rev-parse --abbrev-ref HEAD && git log --oneline -1
npx tsc --noEmit
npm run lint
npx vitest run
npm run build && npm run check:bundle
```

**Veritabanı durumu:** `supabase/migrations/0008_generation_guard.sql` repoda
VAR. **Uygulanma durumu bu ortamdan DOĞRULANAMAZ**: DB bağlantısı yok, yerel
`supabase/.temp` bağlantı durumu yok, repoda uygulanmış migration kaydı yok.
"Uygulanmadı" bir **varsayımdır**, kanıt değil.

> **MIGRATION RİSKİ (P0) — `0008` iki farklı sürümde:**
>
> - **Commit'lenmiş sürüm** (`4ba0073` — `0008`'i ekleyen commit; dal HEAD'i
>   `e069bfb` hâlâ aynı içeriği taşıyor, `git diff 4ba0073 HEAD -- 0008` boş): `release_*`
>   fonksiyonlarını `authenticated`'a açıyor → **F7 açığı bu sürümde DURUYOR.**
>   Bu sürümden migration uygulanırsa istemci kendi kotasını sıfırlayabilir.
> - **Çalışma ağacındaki sürüm** (commit edilmedi): `release_*` yalnız
>   `service_role`e açık, iade talep kimliğine bağlı → F7 düzeltmesi burada.
>
> **Migration uygulanmadan önce üç koşul:**
>
> 1. Düzeltilmiş `0008` sürümü **commit edilmiş** olmalı; dal HEAD'i güvenli
>    sürümü taşımalı. Aksi hâlde `git show HEAD:supabase/migrations/0008…`
>    uygulanır ve açık geri gelir.
> 2. Gerçek uygulama durumu **migration ledger'ından** okunmalı
>    (`supabase migration list` veya
>    `select version from supabase_migrations.schema_migrations`). Dosyanın
>    repoda bulunması "uygulanmadı" demek değildir.
> 3. Eski (açıklı) sürüm daha önce uygulanmışsa, mevcut dosyayı değiştirmek
>    yerine **yeni migration** (0009) stratejisi kurulmalı; aksi hâlde
>    `DROP`/imza değişiklikleri uygulanmış nesnelerle çakışır.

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
  Kalıcı kota alınamazsa (migration uygulanmadıysa / RPC yoksa / DB'ye
  ulaşılamıyorsa) çağrı **reddedilir**: sağlayıcı hiç çağrılmaz, uç `null`
  döner, UI deterministik metne düşer. Yerel sayaçla sağlayıcı açan bir yol
  bırakılmadı (F8).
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

- **Testler:** toplam **1760 test geçti / 2 atlandı** (117 dosya). F7/F8 turunda
  +32, F-D turunda +2 test eklendi. Yedi güvenlik dosyası toplam **74** test:
  `llm-guard` 18, `llm-endpoints.guard` 15, `quota.server` 10,
  `migration-grants` 7, `generation-security` 14, kart handler'ları 5 + 5.
  Yeni dosyalar:
  `src/lib/security/{caller,rate-limit,llm-guard,quota}.server.test.ts`,
  `src/lib/security/migration-grants.test.ts`,
  `src/lib/llm/llm-endpoints.guard.test.ts`,
  `src/lib/art/{cardArtwork,generateCard}.handler.test.ts`,
  `src/lib/art/useCardLore.session.test.tsx`; `generation-security.server.test.ts`
  tek kullanımlık/iade sözleşmesine göre yeniden yazıldı.

### F-D — tek mantıksal istek, tek claim (dedupe + kota yarışı)

Eski hâlde rezervasyon **her istekte** yapılıyor, dedupe ise sonradan yalnız
sağlayıcı çağrısını kapsıyordu: aynı isteğin N eşzamanlı kopyası N kalıcı claim
tüketip 1 sağlayıcı çağrısı yapıyordu. Yeni ayrım:

- **`LlmAdmission`** (`src/lib/security/llm-guard.server.ts`) — oturum doğrulama,
  kullanıcı burst penceresi, anonim IP penceresi ve istek özeti (sha256). Bu
  aşamada **kota claim'i yoktur**.
- **`LlmGrant`** — `LlmAdmission` + `claim`; yalnız kalıcı `reserve_llm_call`
  başarılı olduktan sonra oluşur, iade yalnız bu claim'i adlandırabilir.
- **`dedupeLlmCall(admission, run)`** — rezervasyonu **ve** sağlayıcı çağrısını
  aynı in-flight penceresinde (`userId:bucket:digest`) yönetir. Takipçi istek
  rezervasyon yapmaz, sağlayıcıyı çağırmaz; liderin sonucunu alır.
- Aynı kullanıcı + aynı mantıksal istek eşzamanlı → **1 claim, 1 sağlayıcı
  çağrısı**. Farklı kullanıcılar ve farklı istekler izoledir (anahtar kullanıcı
  kapsamlı).
- Rezervasyon reddedilirse/erişilemezse `run` **hiç** çağrılmaz (F8 korunur).
- Sağlayıcı yolu hata atarsa `dedupeLlmCall` **kendi claim'ini** iade eder ve
  `null` döner; uçların dış `catch`'i yalnız UI güvenliği içindir (çift iade yok:
  iade claim'e bağlı ve idempotent).
- Sınır: dedupe **süreç-içidir**; dağıtık isolate'ler arasında ortak
  single-flight garantisi yoktur. Kalıcı kota yine üst sınırı korur.

---

## 3. Açık/bekleyen tek şey + sıradaki çalıştırılabilir adım

**İki açık iş var: migration 0008 + `SUPABASE_SERVICE_ROLE_KEY`.**

1. `supabase/migrations/0008_generation_guard.sql` uygulanmalı (`supabase db push`
   veya SQL editor). Uygulanana kadar **her iki uç da fail-closed**:
   LLM uçları `null` döner (UI deterministik metne düşer), kart üretimi
   `{ image: null }` döner ve gotik yer tutucuda kalır. Degraded mod **artık
   yok** — yerel sayaçla sağlayıcı çağrısı açan bir yol bırakılmadı.
2. Sunucu ortamına `SUPABASE_SERVICE_ROLE_KEY` (VITE_ ÖNEKSİZ, yalnız sunucu)
   konmalı. Tanımlı değilse **iade yapılmaz** (talep harcanmış kalır) — güvenli
   yön, ama sağlayıcı arızasında kullanıcı kotası yanar.

Sıradaki adım (sahip onayıyla):

1. **Önce §1'deki "MIGRATION RİSKİ" koşullarını** yerine getir (düzeltilmiş 0008
   commit edilmiş + ledger'dan uygulama durumu doğrulanmış), sonra migration'ı
   uygula; service-role anahtarını sunucuya ekle.
2. Duman testi: kart üret (görsel gelmeli), aynı isteği tekrar oynat (ikinci
   ücretli çağrı olmamalı), tarayıcıdan `release_llm_call` çağırmayı dene
   (403/permission denied dönmeli), 24 saatte 6 anonim kart sınırını doğrula.
3. Çalışma kopyasını commit'le, `git push` ile dalı paylaş
   (`fix/p0-generation-security`) ve PR aç. **Bu turda commit/push YAPILMADI.**

---

## 4. Olası sonuçlar

**A — Migration uygulanır, her şey beklendiği gibi:** Kartlar üretilir, tekrar
oynatma reddedilir, günlük limitler DB'de tutulur. PR merge edilebilir.

**B — Migration uygulanmaz:** LLM uçları `null` döner (UI deterministik metne
düşer), kart üretimi fail-closed (gotik yer tutucu). **Sağlayıcı çağrısı
yapılmaz** — degraded mod yoktur, yerel pencereyle açılan bir yol bırakılmadı.
Güvenlik açığı YOK; özellikler kısıtlı. Bu durumda ya migration uygulanır ya da
bilinçli olarak özellik kapalı bırakılır.

**C — Migration uygulandı ama iade çalışmıyorsa:** en sık neden, sunucuda
`SUPABASE_SERVICE_ROLE_KEY` tanımlı olmamasıdır. İade **yalnız** server-side
`service_role` istemcisiyle yapılır (`release_*` fonksiyonları istemciye kapalı);
anahtar yoksa **iade hiç yapılmaz** — talep harcanmış kalır, sağlayıcı arızasında
kota bir tık daha hızlı tükenir. Güvenlik etkilenmez: istemciye açık bir iade
yolu yoktur (istemci kendi kotasını sıfırlayamaz). Kontrol:
`select proname, proacl from pg_proc where proname like 'release_%';` —
`proacl` yalnız `service_role` içermeli, `PUBLIC`/`anon`/`authenticated`
**içermemeli**.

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
- İki ayrı single-flight farklı ömürlerle kurulursa kota **fazla** tüketilir:
  rezervasyon istek başına, dedupe yalnız sağlayıcı çağrısı üzerinde olursa N
  eşzamanlı kopya N claim yakar. Claim, paylaşılan pencerenin **içinde**
  alınmalı; "yetki" (admission) ile "kota harcama" (grant) ayrı tipler olmalı.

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
4. Migration `0008_generation_guard.sql` yazıldı (uygulanmadı) + o turda +66 test.
5. F7: `release_*` yalnız `service_role`e açık, talep kimliğine bağlı; F8:
   degraded mod kaldırıldı, kota alınamazsa çağrı yok. Kart handler testleri
   eklendi. Kapılar (o turda): `tsc` 0, `lint` 0, Vitest 1758/2, build + `check:bundle`
   temiz. **Commit/push YOK.**
6. F-D: rezervasyon paylaşılan in-flight penceresine taşındı (`LlmAdmission` →
   `LlmGrant`); eşzamanlı aynı istek artık 1 claim + 1 sağlayıcı çağrısı
   tüketiyor. Kapılar: `tsc` 0, `lint` 0, Vitest **1760/2**, build +
   `check:bundle` temiz. **Commit/push YOK.**
