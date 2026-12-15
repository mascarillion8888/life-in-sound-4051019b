# Migrations — Operasyon Runbook'u

> **Durum:** Prosedür belgesi. Bu belgenin yazıldığı görevde **hiçbir remote
> (staging/production) aşama yürütülmemiştir.** Buradaki adımlar onay
> alınmadan çalıştırılmaz.

---

## 1. Amaç ve kapsam

Bu belge, `supabase/migrations/` altındaki migration'ların — özellikle
`0006_journey_encounters.sql` — güvenli, tekrarlanabilir ve denetlenebilir
biçimde uygulanmasını tanımlar.

Kapsam:

- Local doğrulama
- Staging ön kontrolleri (preflight)
- Staging uygulama ve doğrulama
- Production öncesi onay ve uygulama
- Hata, rollback ve history drift prosedürleri

Kapsam dışı: uygulama kodu dağıtımı (Vercel) ve secret yönetimi
(`docs/TECH/DEPLOYMENT.md` ve secret store prosedürlerine bakın).

---

## 2. Kullanılan Supabase CLI sürümü

| Alan | Değer |
|---|---|
| Sürüm | **`3.6.0`** (exact pin) |
| Konum | `package.json` → `devDependencies.supabase` |
| Lock | `package-lock.json` → `node_modules/supabase` = `3.6.0` |
| Çağrı | `npm ci` sonrası `npx supabase ...` |

**Kural:** `latest`, `^3.6.0`, `~3.6.0` **kullanılmaz**. Her ortamda
`npx supabase --version` çıktısı `3.6.0` olmalıdır.

Standart uygulama yöntemi, repository'de sabitlenmiş bu CLI üzerinden
yürütülmelidir. Farklı bir CLI/runner kullanılacaksa bu belgedeki doğrulama
matrisi (özellikle transaction ve `LOCK TABLE` davranışı) yeniden
çalıştırılmalıdır.

---

## 3. Repository migration yapısı

- Konum: `supabase/migrations/`
- Adlandırma: `<rakamlar>_<ad>.sql` — CLI regex'i `^([0-9]+)_(.*)\.sql$`
- Sıra: dosya adındaki sayısal önek (lexicographic)
- Migration dosyaları **yeniden adlandırılmaz** ve içerikleri onaysız değiştirilmez.

| Dosya | SHA-256 |
|---|---|
| `0001_journeys.sql` | `72524d0dbb8bff502f515b31752b71a15a7854ee1a7716f5a374114a571c4ab7` |
| `0002_journey_songs.sql` | `f3f408a030aa3ea936f8e4cfa69b8c1ca2f767c85a002f684f10e1c93a38ce01` |
| `0003_cards.sql` | `de30c8c23824cbf9d7b37c3a02e985c2116d0b3a7ef1cfb178fea4ee93d5d05e` |
| `0004_profiles.sql` | `c7d373440dffa03334675b88dd6cfa6b5e04d48f442a49aecd215836a8ee2811` |
| `0005_collection_entries.sql` | `237f4dac17b15840872b1c957a3701ad4e9d686e9fdbc9798d72d1ee59bd4d12` |
| `0006_journey_encounters.sql` | `f65ab67b8b2cd8d419a17d3129f71d513ba4f200691d1250ce7047b4ffb34da8` |

`0006_journey_encounters.sql` açık **`BEGIN;`** ve **`COMMIT;`** içerir.
`transaction=false` direktifi **kullanılmaz**; bu direktif transaction'ı
kapatır ve hata durumunda kısmi şema bırakır.

---

## 4. Local doğrulama yöntemi

```bash
npm ci
npx supabase --version          # 3.6.0 olmalı
npx supabase start
npx supabase db reset           # 0001..0006 sırayla uygulanır
```

Doğrulama ortamı: **Supabase CLI 3.6.0 + local PostgreSQL 17**.

`0006` bu ortamda başarıyla doğrulanmıştır (kolonlar, default'lar, 3 CHECK
constraint, INSERT/UPDATE trigger, backfill, P0-1 fail-closed, revision/
`appliedAt`, `SHARE ROW EXCLUSIVE` kilidi ve rollback).

> **Önemli:** Bu local doğrulama, remote staging veya production'da başarı
> anlamına **gelmez**. Remote ortamın sürümü, şeması ve verisi ayrıca
> doğrulanmalıdır.

---

## 5. Staging ön kontrolleri (preflight)

Remote veritabanına **bağlanmadan önce** aşağıdakiler salt okunur olarak
doğrulanır. Tüm sorgular read-only'dir.

### 5.1 Sürüm ve eklentiler

```sql
select current_setting('server_version');
select current_setting('server_version_num');
select extversion from pg_extension where extname = 'pgcrypto';
```

Beklenen: PostgreSQL major sürümü `supabase/config.jsonc` içindeki
`db.major_version` (şu an **17**) ile uyumlu olmalı. Farklıysa local
doğrulama ortamı da o sürüme hizalanıp yeniden çalıştırılmalıdır.

### 5.2 Migration history

```sql
select to_regclass('supabase_migrations.schema_migrations') as history_table;
select version, name from supabase_migrations.schema_migrations order by version;
```

### 5.3 Dosya hash'leri

Yerel dosyaların SHA-256 değerleri (bkz. §3) staging'de uygulanacak sürümle
birebir aynı olmalıdır. Farklıysa **dur**; hangi sürümün uygulanacağı
netleşmeden devam edilmez.

### 5.4 Mevcut şema

```sql
-- journeys kolonları
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'journeys'
 order by ordinal_position;

-- 0006 constraint'leri
select conname, pg_get_constraintdef(oid)
  from pg_constraint
 where conrelid = 'public.journeys'::regclass
   and conname like 'journeys_encounters%'
 order by conname;

-- trigger'lar
select tgname, tgtype, tgenabled
  from pg_trigger
 where tgrelid = 'public.journeys'::regclass and not tgisinternal
 order by tgname;

-- index'ler
select indexname, indexdef from pg_indexes
 where schemaname = 'public' and tablename = 'journeys'
 order by indexname;
```

### 5.5 Backup / PITR

Bkz. §9. Backup durumu doğrulanmadan staging onayı verilmez.

**Onay kapısı:** Staging preflight tamamlanmadan staging approval'a geçilmez.

---

## 6. Migration history kontrolü

`supabase_migrations.schema_migrations` tablosu, CLI'nin hangi migration'ları
uyguladığını izler.

**Kurallar:**

1. `migration repair` **SQL çalıştırmaz**; yalnızca history kaydını değiştirir.
2. Şema eşdeğerliği (schema equivalence) kanıtlanmadan bir migration
   `applied` olarak işaretlenmez.
3. History kaydı mevcut ama şema eksikse migration **körlemesine reverted
   yapılıp yeniden çalıştırılmaz**. Önce gerçek şema incelenir, fark
   belirlenir, sonra karar verilir.
4. `IF NOT EXISTS` tek başına mevcut nesnenin **doğru tanımlandığını
   kanıtlamaz**; tanım `pg_get_constraintdef` / `information_schema` ile
   doğrulanır.

Örnek senaryolar:

| History | Şema | Yapılacak |
|---|---|---|
| 0006 yok | 0006 nesneleri yok | Normal `db push` |
| 0006 yok | 0006 nesneleri **var** | Şema eşdeğerliğini kanıtla → gerekirse `migration repair --status applied 0006`; aksi halde `db push` |
| 0006 var | 0006 nesneleri var | No-op; `db push` atlar |
| 0006 var | 0006 nesneleri **eksik** | **Dur.** Drift incelemesi; `reverted` + yeniden çalıştırma ancak şema kanıtıyla |

---

## 7. Mevcut şema ile migration uyumluluğu

`0006` preflight'ı aşağıdaki durumlarda **abort eder** (sessizce düzeltmez):

- `journeys.encounters` yanlış tip/nullability
- `journeys.encounters` üzerinde DEFAULT bulunması
- `encounters_meta` / `encounters_rev` / `encounters_conflicts` yanlış DEFAULT
- Aynı isimli constraint'in farklı tanımla var olması
- `encounters IS NULL` + dolu `encounters_meta` (ADR-08 fail-closed)
- Backfill sonrası orphan kayıt (encounters var, meta yok)
- Trigger'ın INSERT+UPDATE kapsamının eksik olması

Bu hatalar **beklenen güvenlik davranışıdır**; migration'ı zorlamak için
preflight devre dışı bırakılmaz.

---

## 8. Veri preflight kontrolleri

Tümü salt okunur:

```sql
-- Toplam satır
select count(*) from public.journeys;

-- Backfill kapsamı
select count(*) from public.journeys where encounters is null;

-- ADR-08: bu sayı 0 OLMALIDIR; >0 ise migration durur
select count(*) from public.journeys
 where encounters is null and encounters_meta <> '{}'::jsonb;

-- Shape ihlalleri (0 olmalı)
select count(*) from public.journeys
 where encounters is not null and jsonb_typeof(encounters) <> 'object';
select count(*) from public.journeys
 where songs is not null and jsonb_typeof(songs) <> 'object';

-- Backfill'e girecek geçerli stage/track sayısı
select count(*)
  from public.journeys j
  cross join lateral jsonb_each(
    case when jsonb_typeof(j.songs) = 'object' then j.songs else '{}'::jsonb end
  ) as s(key, value)
 where j.encounters is null
   and array_position(array['1','2','3','4','5','6','7','8'], s.key) is not null
   and jsonb_typeof(s.value) = 'object'
   and jsonb_typeof(s.value -> 'provider') = 'string'
   and s.value ->> 'provider' in ('musicbrainz','itunes','spotify','manual')
   and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
   and jsonb_typeof(s.value -> 'title') = 'string' and s.value ->> 'title' <> ''
   and jsonb_typeof(s.value -> 'artist') = 'string';

-- Atlanacak anahtarlar (geçersiz stage/provider/alan)
select s.key, count(*)
  from public.journeys j
  cross join lateral jsonb_each(
    case when jsonb_typeof(j.songs) = 'object' then j.songs else '{}'::jsonb end
  ) as s(key, value)
 where j.encounters is null
   and (
     array_position(array['1','2','3','4','5','6','7','8'], s.key) is null
     or not (
       jsonb_typeof(s.value) = 'object'
       and jsonb_typeof(s.value -> 'provider') = 'string'
       and s.value ->> 'provider' in ('musicbrainz','itunes','spotify','manual')
       and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
       and jsonb_typeof(s.value -> 'title') = 'string' and s.value ->> 'title' <> ''
       and jsonb_typeof(s.value -> 'artist') = 'string'
     )
   )
 group by s.key
 order by s.key;
```

**Veri koruma kanıtı:** Migration öncesi ve sonrası `songs` checksum'ı
alınmalı ve **aynı** olmalıdır:

```sql
select md5(string_agg(id::text || md5(songs::text), '' order by id)) as songs_checksum
  from public.journeys;
```

`0006` `songs` alanını **değiştirmez**; backfill yalnızca yeni `encounters`
kolonlarına yazar. Backfill yalnızca `encounters IS NULL AND
encounters_meta = '{}'` satırlarını etkiler.

**Orphan kontrolü (migration sonrası 0 olmalı):**

```sql
select count(*)
  from public.journeys j
 where j.encounters is not null
   and exists (
     select 1 from jsonb_object_keys(j.encounters) as k
      where j.encounters_meta -> k is null
   );
```

---

## 9. Backup / PITR doğrulaması

**Bu belge yazıldığında backup/PITR durumu doğrulanmamıştır.** Aşağıdaki
durumlardan biri açıkça kaydedilir:

| Durum | Anlamı | Migration için |
|---|---|---|
| **A** | Backup mevcut ve restore test edilmiş | Uygun |
| **B** | Backup mevcut, restore test edilmemiş | Koşullu — restore prosedürü doğrulanmalı |
| **C** | Backup/PITR bilinmiyor | **Bloklayıcı** |
| **D** | Backup yok | **Bloklayıcı** |

Ek olarak:

- Migration öncesi **restore point / timestamp** kaydedilir.
- Mümkünse `pg_dump` (schema + data) alınır.
- Supabase planına bağlı olarak PITR açık olup olmadığı Dashboard'dan
  doğrulanır (Database → Backups).

---

## 10. Uygulama öncesi trafik / yazma durdurma planı

`0006` içindeki `LOCK TABLE public.journeys IN SHARE ROW EXCLUSIVE MODE`
**yazmaları bloke eder** (okumalar engellenmez). Bu nedenle:

1. Bakım penceresi planlanır (tahmini süre + tampon).
2. Uygulama yazma trafiği durdurulur (ör. Vercel trafiğini bakım moduna
   alma veya deployment'ı geçici olarak durdurma).
3. Açık transaction'ların bitmesi beklenir.
4. Migration çalıştırılır; kilit `COMMIT`'e kadar tutulur.
5. Doğrulama yapılır, ardından trafik yeniden açılır.

> Repo'da hâlihazırda bir maintenance/read-only modu yoktur; staging için
> operasyonel bir durdurma yöntemi önceden tanımlanmalıdır.

---

## 11. Migration uygulama prosedürü

**Ön koşullar:** §5–§10 tamamlandı; staging approval verildi.

```bash
# Temiz checkout, pinned CLI
npm ci
npx supabase --version            # 3.6.0

# Staging'e uygula (uzak proje ref'i açıkça verilir)
npx supabase db push --project-ref <STAGING_PROJECT_REF>
```

Kurallar:

- Komut, repository'deki sabitlenmiş CLI ile çalıştırılır.
- `--project-ref` açıkça verilir; yanlış projeye gönderim engellenir.
- Çıktı logları saklanır (hangi migration'ların uygulandığı).
- `transaction=false` kullanılmaz.
- Migration dosyaları çalıştırma sırasında değiştirilmez.

---

## 12. Uygulama sonrası doğrulama

```sql
-- History
select version, name from supabase_migrations.schema_migrations
 where version = '0006';

-- Kolonlar
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'journeys'
   and column_name like 'encounters%'
 order by column_name;

-- Constraint'ler
select conname, pg_get_constraintdef(oid)
  from pg_constraint
 where conrelid = 'public.journeys'::regclass
   and conname like 'journeys_encounters%';

-- Trigger
select tgname, tgtype from pg_trigger
 where tgrelid = 'public.journeys'::regclass and not tgisinternal;

-- Backfill sonucu
select count(*) from public.journeys where encounters is not null;
select count(*) from public.journeys where encounters is null;

-- Orphan (0 olmalı)
select count(*)
  from public.journeys j
 where j.encounters is not null
   and exists (
     select 1 from jsonb_object_keys(j.encounters) as k
      where j.encounters_meta -> k is null
   );

-- songs korunumu (öncesiyle aynı olmalı)
select md5(string_agg(id::text || md5(songs::text), '' order by id)) as songs_checksum
  from public.journeys;
```

Ek: uygulama smoke testi (giriş, journey yükleme, poster) ve hata
metriklerinin izlenmesi.

---

## 13. Hata ve rollback prosedürü

**Transaction davranışı (pinned CLI 3.6.0 + `BEGIN/COMMIT`):**

- Hata durumunda CLI `ROLLBACK` çalıştırır; o migration'ın DDL/DML'i geri
  alınır.
- Başarısız migration history'ye **yazılmaz**.
- Doğrulama: `\d public.journeys` ile kolonların oluşmadığı, history'de
  ilgili sürümün olmadığı kontrol edilir.

**Önemli sınır:** Transaction rollback, `COMMIT` sonrasındaki başka
işlemleri veya veri değişikliklerini geri almaz. Commit sonrası geri dönüş
gerekiyorsa:

1. Backup/restore (PITR veya dump) **veya**
2. Forward-fix migration (yeni bir düzeltme migration'ı)

kullanılır. History kaydı ile gerçek şema durumu **ayrı** değerlendirilir.

---

## 14. Migration history drift durumunda izlenecek yol

1. **Dur.** Yeni migration uygulamayın.
2. History ve şemayı salt okunur sorgularla karşılaştırın (§5.2, §5.4).
3. Farkı belirleyin:
   - History eksik, şema doğru → şema eşdeğerliğini kanıtlayın; gerekirse
     `supabase migration repair --status applied <version>` (yalnızca
     history yazar, SQL çalıştırmaz).
   - History var, şema eksik → **körlemesine `reverted` + yeniden çalıştırma
     yapmayın**; önce şemayı inceleyin, eksik nesneleri ve nedeni belirleyin.
   - Her ikisi de var → no-op; `db push` atlar.
4. Kararı ve kanıtı runbook kaydına yazın.

---

## 15. Production öncesi onay kontrol listesi

- [ ] Staging'de migration başarıyla uygulandı ve doğrulandı
- [ ] Staging'de backfill sayaçları ve `songs` checksum'ı beklenenle uyumlu
- [ ] Orphan sayısı 0
- [ ] History kaydı doğru (`0006` mevcut)
- [ ] Backup/PITR durumu doğrulandı (A veya B)
- [ ] Restore prosedürü test edildi (en az staging'de)
- [ ] Bakım penceresi ve trafik durdurma planı hazır
- [ ] Uygulama sürümü ile şema uyumu kontrol edildi (migration additive)
- [ ] Rollback/forward-fix planı yazılı
- [ ] Secret'lar repoda değil (secret store)
- [ ] Onay veren kişi ve tarih kaydedildi

---

## Onay kapıları

Aşağıdaki aşamalar birbirinden bağımsızdır; her biri ayrı onay gerektirir:

1. **Local validation** — `supabase db reset`, testler
2. **Staging preflight** — §5–§10 salt okunur kontroller
3. **Staging approval** — preflight sonuçlarının onayı
4. **Staging execution** — §11
5. **Staging verification** — §12
6. **Production approval** — §15 kontrol listesi
7. **Production execution** — §11 (prod project ref)

Bu belge yalnızca prosedürü tanımlar; hiçbir remote aşama bu görevde
yürütülmemiştir.
