# Life in Sound — Otonom Geliştirme Ajanı Mimarisi

> **Statü: PROPOSED / ARCHITECTURE-ONLY.** Bu belge, ürünün Music System veya Visual System runtime'ına yeni bir ajan eklemez. OpenHands/Hermes ve repository araçları üzerinden çalışan, Life in Sound geliştirme işlerini güvenli biçimde sürdüren ayrı bir **Development Agent** tasarlar. Bu belge tek başına implementasyon veya Production yetkisi vermez.
>
> **Amaç:** Görevleri kanıtla planlayan, araçlarla uygulayan, bağımsız inceleyen, test eden, başarısızlıktan doğrulanmış ders çıkaran ve güvenli biçimde sonraki göreve geçen; aynı hatayı sonsuz döngüde tekrarlamayan otonom geliştirme sistemi.

---

## 1. Mevcut durum ve problem

### 1.1 Bugünkü Orchestra'nın gerçek sınırı

- `orchestra/` Python sistemi geliştirme sırasında kullanılan çok-modelli rol yönlendiricisidir; ürün runtime'ı değildir.
- `orchestra/router.py` tek bir `run_role(role, ...)` çağrısı yapar. Kalıcı görev durumu, kuyruk, checkpoint, retry politikası, araç yetki modeli veya crash recovery sağlamaz.
- `orchestra/smoke_test.py` tanımlı rolleri bir görev üzerinde sırayla çağırır; bu, kendi kendini sürdüren bir iş döngüsü değildir.
- Ürün runtime'ındaki TypeScript `src/lib/llm/orchestra.ts` yalnızca `summarizer` rolünü çalıştırır. Python Orchestra ile karıştırılmamalı ve bu geliştirme ajanı ürün runtime'ına bağlanmamalıdır.
- `CLAUDE.md` içindeki Architecture / Coding / Review / Testing rol ayrımı iyi bir başlangıçtır; fakat roller arasında kalıcı, kanıta bağlı, hata sınıflandıran bir supervisor henüz tanımlı değildir.

**Sonuç:** Bugünkü sistem çok-rol çağırabilir; ancak tek başına otonom, kalıcı, kendi hatasından öğrenen ve güvenli biçimde devam eden ajan değildir.

### 1.2 Bu işin kapsamı

**Dahil:**
- Life in Sound repository'si için geliştirme ve operasyon görevlerini yürütme.
- GitHub, CI, Vercel Preview, Supabase salt-okunur denetimi ve izin verilen çalışma alanı araçları.
- Görev kuyruğu, kalıcı durum, kanıt defteri, retry/repair, reviewer ve verifier kapıları.
- Hata sınıflandırması ve doğrulanmış derslerin sonraki görevlere aktarılması.

**Hariç:**
- Son kullanıcıya sunulan ürün içinde otonom ajan.
- Music DNA, Life Story veya Visual AI sorumluluklarını birleştirmek.
- Onaysız Production migration/deploy, PR merge, secret rotasyonu, ücretli kaynak açma veya veri silme.
- Kendi mimari kurallarını, ürün kararlarını veya kabul kriterlerini kendiliğinden değiştirmek.
- Model ağırlıklarını eğitmek veya doğrulanmamış tahminleri kalıcı gerçek olarak saklamak.

---

## 2. Mimari ilkeler

1. **Tek supervisor, ayrılmış roller:** Görevin sahibi Supervisor'dır. Alt roller görev alır; kendi kendilerine yeni görev/yan etki başlatamaz.
2. **Kanıt önce gelir:** Her karar, dosya/commit/CI/tool sonucu veya açıkça işaretlenmiş varsayıma bağlanır.
3. **Deterministik kontrol, olasılıksal üretim:** Model plan/öneri üretir; durum geçişleri, izinler, limitler, kabul kriterleri ve güvenlik kontrolleri deterministiktir.
4. **Öğrenme = doğrulanmış operasyonel hafıza:** Model ağırlığı güncellemesi değildir. Başarılı çözüm ve başarısızlık nedenleri kaynak, tarih, kapsam ve doğrulama ile saklanır.
5. **Self-edit ≠ self-approve:** Ajan kendi yazdığı kodu tek başına onaylayamaz. Review ve test/verifier bağımsız kapılardır.
6. **Fail closed:** Kimlik, credential, quota, tool veya kanıt eksikse güvenli işlem yapılmaz; sahte başarı üretilmez.
7. **Bir ana görev:** Aynı anda yalnız bir ana görev yürür. Salt-okunur araştırma paralel olabilir; aynı dosya/branch/DB üzerinde eşzamanlı yazma yoktur.
8. **Ürün sınırları korunur:** Music System, Visual System ve tek kanonik Poster renderer kuralları Development Agent tarafından değiştirilemez.
9. **Main koruması:** Kod değişikliği izole feature branch'te yapılır. `main` doğrudan değiştirilmez.
10. **Geri alınabilirlik:** Her yazma adımı küçük, idempotent ve diff/rollback planı olan bir checkpoint üretir.

### 2.1 Proje karar hiyerarşisi

Ajan, çelişen proje belgelerini şu sırayla çözmelidir:

1. Kullanıcının en son açıkça onayladığı kararlar
2. `ANA_YASA.md`
3. `STATE.md`
4. `docs/PROJECT_CONTROL.md`
5. `docs/PROJECT_ROADMAP.md`
6. `docs/PROJECT_CHRONOLOGY.md`
7. `docs/HANDOFF.md`
8. Eski tasarım belgeleri ve tarihsel notlar

Üst sıradaki kaynak alt sıradakini geçersiz kılar. Çelişki sessizce çözülmez; Conflict Register'a kaydedilir ve etkilenen görevde görünür kılınır. Kodun gerçek davranışı ayrıca repository kanıtıyla doğrulanır; doküman iddiası tek başına uygulama kanıtı değildir.

---

## 3. Hedef mimari

```text
                TASK INTAKE / SCHEDULE / EVENT
                           |
                           v
                 PERSISTENT SUPERVISOR
            (state machine + policy + budget)
                           |
              +------------+------------+
              |            |            |
              v            v            v
          PLANNER      CONTEXT       SAFETY
          / TRIAGE     RETRIEVER     GUARDIAN
              |            |            |
              +------------+------------+
                           |
                           v
                    TASK EXECUTION
              (one bounded work unit at a time)
                           |
          +----------------+----------------+
          |                |                |
          v                v                v
       CODER /          TOOL             RESEARCHER
       OPERATOR         ADAPTERS
          |          GitHub / Vercel /
          |          Supabase / workspace
          +----------------+----------------+
                           |
                           v
                    INDEPENDENT REVIEW
                           |
                           v
                  TEST + BUILD + E2E
                           |
                           v
                    EVIDENCE VERIFIER
                           |
                 +---------+---------+
                 |                   |
               PASS                FAIL
                 |                   |
                 v                   v
          KNOWLEDGE UPDATE       FAILURE TRIAGE
                 |                   |
                 v             bounded repair loop
          TASK CHECKPOINT            |
                 |                   |
                 +--------<----------+
                 |
                 v
          NEXT READY TASK / IDLE
```

### 3.1 Supervisor state machine

İzin verilen durumlar:

- `QUEUED` — görev kuyruğunda.
- `PREFLIGHT` — kaynak, branch, yetki, risk ve bağımlılık kontrolü.
- `PLANNING` — kapsam, alt görev ve kabul kriterleri netleştirilir.
- `EXECUTING` — tek bir sınırlı iş birimi yürütülür.
- `REVIEWING` — bağımsız mimari/kod incelemesi.
- `VERIFYING` — test, typecheck, lint, build, CI, Preview veya SQL read-only doğrulaması.
- `REPAIRING` — kanıta dayalı düzeltme.
- `CHECKPOINTED` — commit/PR veya doğrulanmış doküman çıktısı kaydedildi.
- `BLOCKED` — eksik credential, yetki, harici servis, maliyet onayı veya riskli işlem.
- `FAILED` — limit içinde çözülemeyen hata.
- `DONE` — bütün kabul kriterleri kanıtlandı.

Durum geçişleri yalnız Supervisor tarafından yapılır. Alt ajanlar yalnızca yapılandırılmış sonuç döndürür. Süreç yeniden başlatıldığında son kalıcı durumdan devam eder; tamamlanmış bir adımı yeniden uygulamaz.

### 3.2 Görev sözleşmesi

Her görev aşağıdaki alanları taşır:

```ts
type AgentTask = {
  id: string;
  title: string;
  source: "user" | "roadmap" | "incident" | "scheduled";
  priority: "P0" | "P1" | "P2";
  baseline: { branch: string; sha: string };
  scope: { allowedPaths: string[]; excludedPaths: string[] };
  acceptance: Array<{ id: string; criterion: string; evidenceRequired: string[] }>;
  permissions: {
    read: string[];
    write: string[];
    production: "none" | "read-only" | "approved-operation";
    network: string[];
    spendingLimitUsd: number;
  };
  limits: { maxRepairAttempts: number; deadlineMs: number; maxToolCalls: number };
  dependencies: string[];
};
```

Kabul kriteri olmayan görev `EXECUTING` durumuna geçemez. Başlangıç SHA/branch bilinmiyorsa önce preflight yapılır.

### 3.3 Roller

| Rol | Sorumluluk | Yasak |
|---|---|---|
| Supervisor / Orchestrator | State machine, kuyruk, izin, checkpoint, devam kararı | Kendi kendine izin genişletme |
| Planner / Triage | Görevi küçük ve test edilebilir işlere bölme | Kabul kriterini sessizce değiştirme |
| Context Retriever | Hiyerarşiye göre doküman/kod/önceki kanıtı bulma | Eski notu yeni karar gibi sunma |
| Researcher | Dokümantasyon, API ve hata nedenlerini araştırma | Kaynaksız iddia |
| Coder / Operator | İzinli branch ve araçlarda değişiklik | Main/Production'a doğrudan yazma |
| Reviewer | Diff, güvenlik, mimari ve kalite incelemesi | Kendi yazdığı diff'i onaylama |
| Tester | Test/build/E2E/contract kontrolleri | Testi geçsin diye assertion gevşetme |
| Verifier | Kabul kriteri ↔ kanıt eşlemesi, PASS/FAIL | Kanıt yokken DONE |
| Safety Guardian | Risk/izin/secret/harcama kapısı | Yetki yükseltme veya kullanıcı adına onay uydurma |
| Knowledge Curator | Doğrulanmış dersleri hafızaya aktarma | Tahmin veya tek seferlik hatayı kalıcı kural yapma |

### 3.4 Mevcut dört kanonik proje rolüyle uyum

`CLAUDE.md` içindeki dört rol korunur; yukarıdaki ayrıntılı roller yeni, bağımsız onay makamları değildir:

| Kanonik rol | Bu mimarideki uzmanlaşmalar |
|---|---|
| Architecture Agent | Planner, Context Retriever, Researcher |
| Coding Agent | Coder / Operator |
| Review Agent | Reviewer, Safety Guardian |
| Testing Agent | Tester, Verifier |

Supervisor yalnızca iş akışını yönetir; mimari veya ürün kararı vermez. Knowledge Curator yalnızca Testing Agent doğrulamasından sonra kanıtlanmış dersleri kaydeder; hiçbir görevi tek başına onaylayamaz. Aynı rol çıktısı kendi kendini review/test edemez. `STATE.md` proje durumunun kanonik güncelleme noktası olmaya devam eder.

---

---

## 4. Otonom öğrenme ve hafıza

Üç ayrı hafıza türü tutulur:

### 4.1 Episodic Run Ledger
Her çalışmanın değiştirilemez olay kaydı:
- task id, zaman, başlangıç branch/SHA;
- araç adı ve redakte edilmiş argüman özeti;
- gözlenen çıktı, hata sınıfı, karar;
- değişen dosyalar, commit/PR/CI referansları;
- kabul kriteri başına kanıt;
- harcanan model/token/tool bütçesi.

Secret, access token, kişisel veri veya ham provider payload kaydedilmez.

### 4.2 Semantic Lessons
Tekrarlanan ve doğrulanan operasyonel dersler:
- belirti → kök neden → işe yarayan düzeltme;
- hangi sürüm/branch/ortam için geçerli olduğu;
- kaynak ve doğrulama referansı;
- güven düzeyi ve son doğrulanma tarihi.

Bir ders, tek başarısız denemeyle kalıcı kural olmaz. İkinci bağımsız kanıt veya Reviewer + Verifier onayı gerekir. Eski dersler yeni kanıtla geçersiz kılınabilir; geçmiş silinmez, superseded olarak işaretlenir.

### 4.3 Decision Register
Ürün/mimari kararları, sahibi ve onay tarihiyle saklanır. Ajan bu kayıtları okuyabilir; yeni karar önerebilir ancak kullanıcı onayı olmadan kalıcı ürün kararı yapamaz.

### 4.4 Hafıza depolama kararı

İlk sürüm ürün Supabase veritabanına bağımlı olmamalıdır. P0 migration/credential kapıları kapanana kadar geliştirme ortamında kalıcı workspace üzerinde append-only JSONL olay defteri + atomik snapshot kullanılabilir. Depolama arayüzü daha sonra ayrı, izole bir backend'e taşınabilir. Agent ledger ürün tabloları `journeys/cards/profiles` içine yazılmaz.

---

## 5. Kendi kendini düzeltme — döngü kontrolü

Her başarısızlık şu sıradan geçer:

1. Hata mesajını ve önceki tool sonucunu kaydet.
2. Hata parmak izi üret: hata sınıfı + araç + hedef + ilgili dosya/işlem.
3. Önceki denemede yeni kanıt olup olmadığını kontrol et.
4. Kök neden hipotezlerini ayır; bir sonraki deneme önceki denemeden farklı bir yaklaşım içermeli.
5. En küçük düzeltmeyi uygula.
6. Aynı kabul kriterini yeniden test et.
7. Başarıyı veya yeni hata sınıfını ledger'a yaz.

**Anti-loop kuralları:**
- Aynı hata parmak izi ve aynı argümanlarla, arada yeni kanıt yoksa tool tekrar çağrılmaz.
- Aynı hata sınıfında en fazla 3 repair denemesi. Sonrasında `BLOCKED` veya `FAILED`; sonsuz retry yok.
- Yalnız geçici ağ/429/5xx hatalarında sınırlı backoff; kalıcı 4xx, eksik key, permission denied veya migration mismatch tekrar denenmez.
- Bir görev için üst sınır: 3 repair denemesi, 30 dakika aktif süre ve 100 tool çağrısı (görev bazında daha düşük limit tanımlanabilir).
- Bir alt görev tamamlanınca Supervisor kuyruktaki sonraki bağımlı göreve geçer; aynı görevi baştan başlatmaz.
- Süreç crash/restart olursa idempotency key + ledger ile kaldığı yerden devam eder.
- Eksik credential veya harcama limiti nedeniyle bloke olan görev, yeni bilgi/izin gelene kadar bekler; key uydurulmaz veya gizli değer loglanmaz.

---

## 6. Araç ve güvenlik yetki modeli

### Varsayılan izinler
- GitHub: read, branch create, feature branch commit/PR; PR merge kapalı.
- Vercel: deployment/Preview read, build/runtime log read; Production deploy kapalı.
- Supabase: project/schema/migration/advisor/log read; remote SQL mutation ve migration kapalı.
- Workspace: proje dosyalarını okuma, görev branch'inde sınırlı yazma ve test.
- Model providers: yalnız konfigüre edilmiş server-side key; secret değerleri prompt, log veya repo'ya yazılmaz.

### Ayrı onay gerektiren işlemler
- Production migration / schema mutation.
- Production deployment, rollback veya traffic yönlendirme.
- PR merge, branch protection değişikliği.
- Secret/key oluşturma, rotasyon, silme veya Production ortamına taşıma.
- Ücret doğuran kaynak veya model bütçesi artışı.
- Veri silme, kullanıcı verisi değiştirme veya geri dönüşü zor işlem.

Kullanıcının genel otonomi talebi, ajanı güvenli ve geri alınabilir adımlarda serbest bırakır; riskli işlemlerde ajan etkiyi, hedefi ve geri dönüş yolunu açıkça göstermeden yürütmez.

### Secret yönetimi
- Secret'lar yalnız ilgili platformun encrypted/sensitive environment store'unda tutulur.
- Ajan yalnız varlık/isim/hedef metadata'sını okuyarak preflight yapar.
- Secret değerini okuma, başka ortama kopyalama veya rotate etme varsayılan olarak kapalıdır.
- Bir işlem için credential eksikse `BLOCKED_CREDENTIAL` kaydı oluşturulur; secret value hiçbir zaman ledger'a girmez.

---

## 7. Uygulama fazları

### A0 — Mimari ve kabul sözleşmesi
**Durum: Bu belgeyle önerildi; implementasyon yok.**
- Mevcut Orchestra / CLAUDE rollerini ve ürün runtime ayrımını koru.
- Supervisor state machine, task schema, permission policy ve anti-loop kurallarını kilitle.
- Kabul: roller, sınırlar, durumlar, risk kapıları ve test edilebilir bitti tanımı yazılı.

### A1 — Persistent Supervisor + Run Ledger
- Task schema ve state machine.
- JSONL event ledger + atomik snapshot.
- Restart recovery, idempotency, task lock.
- Kabul: process restart sonrası tek bir tool adımı iki kez çalışmaz; görev durumu kanıtla geri yüklenir.

**A1 çekirdeği** bu PR'da eklendi; Python testleri ve CI doğrulaması sürüyor.

### A2 — Tool Registry + Policy Engine

**Uygulama güvenlik notu (A2a):** ToolRegistry, task_id'yi yalnız Supervisor gibi güvenilir kaynaktan çözümlenen AgentTask ile eşleştirir. Modelin kendi ürettiği allowed_paths yetki kaynağı değildir. Dosya işlemleri açık path/path-list argümanı taşımak zorundadır; canonical POSIX-relative path, görev allowlist'i ve explicit exclude listesi adapter çağrısından önce doğrulanır. Mutlak yol, Windows ayıracı, NUL, "."/".." segmenti ve kapsam dışı yol reddedilir. Bu kontrol mantıksal path sınırıdır; workspace adapter'ı ayrıca gerçek filesystem root'una resolve edip symlink escape'lerini engellemelidir. Böyle bir filesystem adapter henüz entegre edilmediğinden symlink güvenliği tamamlanmış sayılmaz.
- **A2a (çekirdek):** default-deny PolicyEngine, tool operation/capability eşlemesi, guarded ToolRegistry, dry-run, audit ledger, exact-operation grants, network host allowlist ve restart sonrası geri yüklenen harcama bütçesi.
- **A2b (entegrasyon):** GitHub, Vercel, Supabase ve workspace adapter'ları; her tool için read/write/production/spend sınıflandırması.
- Kabul: yasak işlem adapter çağrısından önce engellenir; main/Production, secret, destructive ve ücretli işler varsayılan olarak reddedilir; bütçe sınırı restart sonrasında da korunur; yetki hatası retry edilmez.

### A3 — Role pipeline
- Dört kanonik rol: Architecture → Coding → Review → Testing. Planner/Researcher uzmanlıkları Architecture içinde; Tester/Verifier Testing içinde kalır.
- Typed RoleResult sözleşmesi, role-specific evidence ve audit ledger.
- Coding, Review ve Testing ayrı agent instance'larıdır; Review/Testing açık onay vermeden pipeline tamamlanmaz.
- Kabul: coder kendi işini onaylayamaz; blocked review testing'i durdurur; kanıt yoksa task DONE olamaz.

### A4 — Bounded self-repair
- Failure fingerprint, evidence digest, approach id ve kalıcı max-3 repair geçmişi.
- Aynı kanıt + aynı başarısız yaklaşım tekrar edilemez.
- Permission, credential ve quota hataları otomatik retry edilmez; dış müdahale için BLOCKED kalır.
- Kabul: sabit hata simülasyonunda ajan sonsuz döngüye girmez; restart sonrası deneme sınırı korunur; yeni kanıt/plan olmadan aynı çağrı tekrarlanmaz.

### A5 — Otonom queue runner
- Persistent dependency-aware queue, P0/P1/P2 priority, blocked dependency detection ve restart recovery.
- Scheduled/CI event trigger ve otomatik executor bağlantısı A5b entegrasyon aşamasında.
- Kabul: sıradaki güvenli ve bağımlılıkları tamamlanmış görev seçilir; blocked task kuyruğu kilitlemez.

### A6 — Sürekli iyileştirme
- Append-only lesson proposal, en az iki kanıt, bağımsız Reviewer + Tester doğrulaması, verified lesson search ve supersession.
- Stale knowledge detection, regression checks ve cost/quality telemetry A6b aşamasında.
- Kabul: yalnız doğrulanmış dersler yeniden kullanılabilir; eski ders yeni doğrulanmış çözümle superseded edilir.

**Sıralama:** A0 → A1 → A2 → A3 → A4 → A5 → A6. A1–A6 çekirdekleri bu PR'da test ediliyor; A2b live adapters, A5b scheduler/executor ve A6b telemetry/stale detection entegrasyonları sonraki aşamadır.

---

## 8. Kabul kriterleri — bütün sistem

1. Görev, branch/SHA, kapsam, izinler ve kabul kriterleri olmadan çalışmaya başlayamaz.
2. Her state transition kalıcı ledger'a yazılır.
3. Restart sonrası kaldığı yerden idempotent devam eder.
4. Aynı hata/aynı input tekrarı yeni kanıt olmadan yapılmaz.
5. Aynı hata sınıfı en fazla 3 kez onarılmaya çalışılır.
6. Coder, Reviewer ve Tester rolleri birbirinden ayrıdır.
7. Her kabul kriteri kaynaklı kanıtla PASS/FAIL olur.
8. Secret'lar log, prompt, Git, artifact veya semantic memory'ye yazılmaz.
9. Production ve ücretli işlemler policy gate olmadan çağrılamaz.
10. Bir görev DONE olunca Supervisor sıradaki READY göreve geçer.
11. Bloke görev açıklanır, kuyrukta tutulur ve diğer güvenli görevler devam eder.
12. Music DNA, Visual AI, poster renderer ve kullanıcı verisi mimarileri bu ajan nedeniyle değişmez.
13. Tüm testler, typecheck, lint, build ve ilgili E2E/Preview kapıları geçmeden kod görevi DONE olmaz.
14. Ajanın öğrenmesi doğrulanmış operasyonel derslerle sınırlıdır; ürün kararlarını kendi kendine değiştiremez.

---

## 9. İlk uygulama görevi

**Görev:** A1 — Persistent Supervisor + Run Ledger için bağımsız, test edilebilir çekirdek tasarımını ve ardından minimal implementasyonunu hazırla.

**İlk implementasyon kapsamı (A1):**
- `orchestra/agent_runtime/` altında görev modeli, durum enum'u, state transition validator, append-only ledger ve recovery.
- Provider bağımlılığı olmayan unit tests; sahte tool adapter ile idempotency/restart senaryoları.
- Var olan `orchestra/router.py` davranışını kırmadan adapter arkasına alma; eski tek-seferlik çağrı geriye uyumlu kalmalı.
- `src/` ürün runtime'ına import eklenmemeli.
- Yeni dependency eklemek yerine Python standard library tercih edilmeli.

**A1 dışı:** canlı provider çağrısı, Supabase agent tabloları, Vercel/Production yazma, otomatik PR merge, scheduled runner ve self-repair. Bunlar sonraki fazlardır.

**A1 bitiş kanıtı:**
- State machine transition testleri.
- Ledger append/read/recovery testleri.
- Crash/restart ve duplicate task testleri.
- Secret redaction testi.
- Yasak state transition testleri.
- Mevcut Orchestra smoke/unit testlerinde regresyon yok.
- Dosya diff'i ve test sonuçları Reviewer + Verifier tarafından ayrı ayrı onaylanmış.

---

## 10. Açık kararlar — A1 öncesi

Bu kararlar implementasyonda varsayımla kilitlenmemelidir:

- Agent runtime hangi ortamda kalıcı çalışacak: OpenHands workspace, Hermes host, yoksa ayrı worker?
- Görev tetikleme kaynağı: yalnız kullanıcı/CI mı, yoksa zamanlanmış tarama da mı?
- Model routing için ilk kurulum: mevcut provider key'leri mi, yerel model mi, yoksa sağlayıcıdan bağımsız ilk adapter mı?
- Günlük/aylık model harcama tavanı.
- Ajanın hangi repository path'lerine otomatik write izni olacağı.
- Otomatik PR açma ve otomatik review comment yetkisi.

Bu kararlar netleşene kadar A1 çekirdeği provider ve platformdan bağımsız tasarlanır; credential gerektirmez.

---

## 11. Kanonik mimariyle uyum

- Bu ajan **Development System**'dir; Life in Sound'un iki ürün AI sistemi olan Music System ve Visual System'e üçüncü bir ürün AI motoru eklemez.
- Python `orchestra/` geliştirme aracı olarak kalır; ürün runtime'ına taşınmaz.
- Music System deterministik-first davranışı korunur.
- Visual System'in provider-agnostic ve onaylı asset sınırları korunur.
- Tek kanonik poster renderer kuralı değişmez.
- Her ürün özelliği kendi roadmap/acceptance gate'inden geçer; ajan bu kapıları atlayamaz.

---

_Son güncelleme: 2027-01-01 — A0 architecture proposal. No product code, database, secret, or deployment changed._
