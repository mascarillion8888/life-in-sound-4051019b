# LIFE IN SOUND — GÖRSEL YOL HARİTASI VE TESLİMAT PLANI

> Tarih: 2026-12-15. Bu yol haritası mevcut repo kanıtı ve onaylı ürün yönüyle hazırlanmıştır. “Mevcut temel” etiketi, son kullanıcı kabulünün tamamlandığı anlamına gelmez.

## Ürün akışı

```mermaid
flowchart TD
    A["8 gerçek şarkı + 8 yaşam bağlamı"] --> B["MusicDNA<br/>gerçek müzik davranışı"]
    A --> C["Life Context<br/>kullanıcının kendi anlattıkları"]
    B --> D["Grounded Life Story"]
    C --> D
    D --> E["Emotional Timeline"]
    E --> F["Cinematic Life Poster"]
    F --> G["Results / Gallery / Share"]
    G --> H{"10 gerçek kullanıcı<br/>doğrulaması geçti mi?"}
    H -- "Hayır" --> I["Journey + Results deneyimini iyileştir"]
    I --> H
    H -- "Evet" --> J["Music Memory<br/>tasarla ve ayrı fazda uygula"]
    J --> K["Lifelong music companion"]
```

## Aşamalar ve kabul kriterleri

### 0 — Ortak kontrol ve branch disiplini
**Durum: Kontrol merkezi kuruldu; aktif çalışma dalı `feat/poster-a0-a3` olarak kullanıcı tarafından seçildi.**

- Tek kontrol noktası: `docs/PROJECT_CONTROL.md`
- Kronoloji: `docs/PROJECT_CHRONOLOGY.md`
- Her oturum başlangıçta aynı kayıtları okur.
- Aktif çalışma dalı `feat/poster-a0-a3` olarak belirlendi. README / STATE / HANDOFF içindeki eski branch metinleri sonraki dokümantasyon senkronunda düzeltilir.
- GitHub remote branch main'den 4 commit geride / 0 ileride; OpenHands yerel diff henüz doğrulanmadı.
- Kabul: tüm AI oturumları aynı branch ve SHA'yı raporlar; eski/yerel işin durumu açıkça görünür.

### 1 — 8 soruluk Journey ve Results
**Durum: Mevcut temel; güncel E2E kabulü bekliyor.**

- 8 soruda gerçek şarkı seçimi.
- Şarkı verisi ve yaşam bağlamı kaybolmadan saklanır.
- Results sayfası doğru şarkıları ve anlatıyı gösterir.
- Kabul: baştan sona tarayıcı testi; yenileme/persist kontrolü; mobil + masaüstü; kullanıcı görsel onayı.

### 2 — MusicDNA ve grounded anlatı
**Durum: Deterministik temel mevcut; korunacak.**

- MusicDNA yalnız gerçek şarkı davranışından türetilir.
- Life Context kullanıcının verdiği bağlamı taşır.
- Life Story / Emotional Timeline gerçek veriye dayanır.
- MusicDNA ile LifeMusicIdentity farklı sorumluluklardır; eşitlenmez.
- Kabul: veri akışının testlerle kanıtı; eksik alanların uydurulmadığı; mevcut MusicDNA regresyonu olmadığı.

### 3 — Sinematik poster motoru
**Durum: P0 temelleri main'de; üretim entegrasyonu eksik.**

- P0-1 model, P0-2 layout, P0-3 draw plan / canvas export main'de.
- A0–A3 poster temelleri PR #38 ile main'de.
- 1990s backdrop paketi PR #37 ile main'de.
- **Tek kanonik production renderer** mevcut `poeticPoster` / `MasterPoster` ailesidir (Karar B). Yeni temeller bu tek üretim yoluna entegre edilir; paralel ikinci poster motoru bırakılmaz.
- Kabul: gerçek Journey verisiyle Results'ta poster görünür; 2048×3072 export; veri eksikse güvenli fallback; mobil/masaüstü görsel testi; kullanıcı onayı.

### 4 — Ürün kalitesi ve kullanıcı doğrulaması
**Durum: Bekliyor.**

- Poster, metin, şarkı eşleşmesi, yükleme ve hata durumları cilalanır.
- Proje dışından en az 10 kişi Journey → Results akışını dener.
- “Tekrar kullanır mı / postere para verir mi / yeni anı eklemek için geri gelir mi?” geri bildirimi toplanır.
- Kabul: bulgular kayıtlı; ürün sahibinin faz geçiş onayı var.

### 5 — Music Memory / lifelong companion
**Durum: Uzun vadeli vizyon; henüz başlatılmayacak.**

- İstediği an yeni müzik anısı kaydetme.
- Kişisel duygusal zaman çizelgesi.
- Zaman içinde desen keşfi ve anlatı.
- Ham anılar kullanıcının gerçekleri olarak saklanır; AI yorumları ayrı tutulur.
- Kabul: Faz 4/6 tasarım ve veri kararları ayrı onaylanır; doğrulama kapısı geçilmeden kod başlanmaz.

## Öncelik sırası — bundan sonra

1. `feat/poster-a0-a3` üzerindeki OpenHands yerel değişikliklerini `git status` / `git diff` / `git log` ile kurtar ve kayda al.
2. Yerel değişikliklerin güvenli checkpoint'ini kullanıcı onayıyla GitHub'a aktar; main'den gelen 4 commit farkını ancak yerel çalışma güvenceye alındıktan sonra çöz.
3. Poster'ın tek kanonik renderer'a entegrasyonunu tamamla.
4. Journey → Results → Poster uçtan uca tarayıcı doğrulaması.
5. Kullanıcı görsel onayı.
6. 10 kişi doğrulama kapısı.
7. Sonra Music Memory fazını başlat.

## Günlük çalışma ritmi

```mermaid
flowchart LR
    A["1. Kontrol kaydını oku"] --> B["2. Tek görevi seç"]
    B --> C["3. Sınırlı değişiklik"]
    C --> D["4. Test / build / E2E"]
    D --> E["5. Diff ve kanıt"]
    E --> F["6. GitHub checkpoint"]
    F --> G["7. Kronoloji + sonraki görev"]
    G --> A
```

**Bitti tanımı:** Sadece “kod yazıldı” değil; değişiklik doğru branch'te, GitHub'da, testli, gözle doğrulanmış ve kabul kriteri geçmiş olmalıdır.
