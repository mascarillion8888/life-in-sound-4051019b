# LIFE IN SOUND — PROJECT CONTROL (TEK KONTROL NOKTASI)

> Son güncelleme: 2026-12-15  
> Kontrol kaydı: GitHub `main`  
> Ürün kodu için kullanıcının seçtiği aktif OpenHands çalışma dalı: **`feat/poster-a0-a3`**. GitHub remote dalı 2026-12-15 kontrolünde `main`'in 4 commit gerisinde ve 0 commit ileride; yerel OpenHands değişiklikleri henüz doğrulanmadı.  
> Bu dosya her AI oturumunun ilk okuyacağı ortak kontrol noktasıdır.

## 1. Değişmez ürün amacı

**Life in Sound = hayat boyu müzik duygu yoldaşlığı.** Kullanıcının müzikle yaşadığı gerçek anları, gerçek şarkıları ve kendi verdiği bağlamı kişisel bir müzik biyografisine dönüştürür. Ürün jenerik tür/istatistik panosu değildir.

İlk deneyim 8 soruluk gerçek şarkı yolculuğudur; uzun vadeli ürün ise kullanıcının zaman içinde yeni müzik anıları ekleyebildiği yaşayan bir müzik hafızasıdır.

## 2. Tek doğru ürün ve veri mimarisi

```text
8 GERÇEK ŞARKI + 8 KULLANICI YAŞAM BAĞLAMI
                  |
        +---------+---------+
        |                   |
     MusicDNA          Life Context
 (gerçek müzik       (kullanıcının
  davranışı)          verdiği bağlam)
        |                   |
        +---------+---------+
                  |
        Grounded Life Story
                  |
        Emotional Timeline
                  |
       Cinematic Life Poster
                  |
       Results / Gallery / Share
```

### Kilit mimari kurallar

1. **MusicDNA ≠ LifeMusicIdentity.** MusicDNA kullanıcının gerçek müzik davranışını ve anlatısını temsil eder. LifeMusicIdentity posterin müzikal kimliğini temsil eder. Aynı çıktıyı vermeye zorlanmazlar.
2. Çalışan MusicDNA davranışı, poster katmanıyla eşleşsin diye değiştirilmez.
3. Gerçek şarkı/metadata ve kullanıcının verdiği bağlam kaynak gerçektir. Eksik veri eksik kalır; şarkı, duygu, yaş, olay veya ilişki uydurulmaz.
4. Deterministik katman hesaplar; AI/LLM yalnızca mevcut gerçekleri anlatır. AI başarısız olsa da kullanıcı boş/kırık ekran görmez.
5. **Poster için tek üretim yolu:** Kullanıcının onayladığı Karar B doğrultusunda mevcut `poeticPoster` / `MasterPoster` ailesi temel alınır. İkinci, bağımsız bir production poster motoru oluşturulmaz. Main'deki A0–A3 P0 temelleri şu an ayrı/dev önizleme hattındadır; Results'a bağlanmadan ve mevcut poster ailesiyle entegrasyon kararı kanıtlanmadan production tamamlandı sayılamaz.
6. Varsayılan ürün akışında runtime görsel üretimi yoktur. Onaylı statik/manuel asset'ler ve deterministik resolver kullanılır. Gerçek albüm kapakları ve lisanslı materyal korunur.
7. Music Memory / lifelong companion uzun vadeli vizyondur. Önce 8 soruluk Journey → Results deneyimi gerçek kullanıcılarla doğrulanır; mevcut roadmap'teki 10 kişi doğrulama kapısı geçilmeden yeni memory sistemi/fazı başlatılmaz.

## 3. Bugünkü doğrulanmış durum — 2026-12-15

**GitHub'da görülen son ürün commit'i (kontrol dosyaları eklenmeden önce):** `2a9df0e`, 2026-12-09, PR #38 merge — deterministic A0–A3 poster foundations.

| Alan | Durum | Kanıt / not |
|---|---|---|
| 8 soruluk Journey ve Results | Mevcut temel | Repo roadmap'inde Faz 1 tamamlandı işaretli; güncel tarayıcı E2E onayı ayrıca gerekli |
| MusicDNA | Çalışan temel | Gerçek Song verisinden türetilen davranış korunacak; bu kontrol kaydı değişiklik istemez |
| Life Story / Timeline | Temel mevcut | Güncel uçtan uca kullanıcı akışı doğrulaması gerekli |
| Poster P0-1 model | Main'de | PR #33 merge |
| Poster P0-2 layout | Main'de | PR #34 merge |
| Poster P0-3 draw plan / canvas export | Main'de | PR #35 merge |
| 1990s backdrop paketi | Main'de | PR #37 merge; 14 tür / 126 dosya |
| A0–A3 poster temelleri | Main'de, entegrasyon bekliyor | PR #38 merge; mevcut handoff'a göre Results üretim yoluna bağlı değil, `/dev/poster` önizlemesi |
| Poster'ın gerçek Results entegrasyonu | **AÇIK — sıradaki ana iş** | Gerçek kullanıcı verisi → tek kanonik poster → Results → tarayıcı görsel doğrulaması |
| Music Memory / Companion | Tasarım / gelecek faz | Roadmap doğrulama kapısı geçilmeden kodlanmayacak |
| Açık PR #36 | Draft | Listener meeting age; main'e merge edilmiş sayılmaz |
| Açık PR #11 | Draft | Generation security/cache isolation; otomatik veya toplu merge yok |

### Aktif dal kararı ve senkronizasyon durumu

- Kullanıcı 2026-12-15 tarihinde OpenHands'te aktif çalıştığı dalı **`feat/poster-a0-a3`** olarak bildirdi. Aktif çalışma dalı kararı budur.
- GitHub'da aynı isimli remote branch mevcut. `main...feat/poster-a0-a3` karşılaştırması: branch `main`'in **4 commit gerisinde**, **0 commit ileride**; ortak taban `ea1066a`. Dolayısıyla bu remote branch üzerinde GitHub'a gönderilmiş benzersiz commit görünmüyor.
- `README.md` hâlâ `restore/pre-cloudflare-2501bd2` diyor; `STATE.md` ve `HANDOFF.md` eski snapshot içeriyor. Bu belgeler seçilen dalı yansıtacak şekilde henüz hizalanmadı.
- **Önemli:** OpenHands yerel çalışma alanındaki uncommitted/staged değişiklikler GitHub karşılaştırmasında görünmez. Bir haftalık emeğin var/yok olduğu bu remote karşılaştırmasından anlaşılamaz.
- Kontrol merkezi `main` üzerinde kalır; ürün kodunun aktif çalışma dalı `feat/poster-a0-a3`'tür. Bu kayıt dalı merge etmez, rebase etmez, force-push yapmaz.
- Sonraki adım: OpenHands terminalinden `git status --short --branch`, `git log -5 --oneline --decorate` ve `git diff --stat` çıktılarıyla yerel emeği tespit etmek. Yerel durum incelenmeden branch sync veya reset yapılmaz.

## 4. Çalışma oturumu protokolü — her AI, her ortam

### Oturum başında
1. Bu dosyayı oku.
2. `docs/PROJECT_CHRONOLOGY.md` ve `docs/PROJECT_ROADMAP.md` dosyalarını oku.
3. GitHub'da güncel main SHA, açık PR'lar ve ilgili çalışma dalını kontrol et.
4. Kullanıcının OpenHands çalışma alanında commit edilmemiş iş olabileceğini varsay; bunu GitHub'da varmış gibi raporlama. Gerekirse OpenHands çalışma alanından `git status`, `git diff`, `git log` kanıtı istenir.
5. Aynı anda yalnızca **bir** ana görev yürüt.

### Görev sırasında
- Önce küçük kapsam; yalnız gerekli dosyalar.
- Kullanıcı onayı olmadan ürün mimarisini, MusicDNA'yı, Song veri sözleşmesini, storage/migration'ları veya branch topolojisini değiştirme.
- Her görev için başlangıç SHA, değişen dosyalar, neden, test/build sonuçları ve tarayıcı kanıtı kaydedilir.
- UI işi gerçek tarayıcıda sonuna kadar denenir; ekran görüntüsü ve kullanıcı görsel onayı olmadan UI tamamlandı sayılmaz.

### Gün sonu / oturum kapanışı
- `docs/PROJECT_CHRONOLOGY.md` içine tarihli kayıt ekle.
- Bu dosyanın "Bugünkü doğrulanmış durum" bölümünü güncelle.
- `docs/HANDOFF.md` mevcut repo kuralına göre güncel ve çelişkisiz tutulur.
- Kod işi için: test + typecheck + lint + build (projede geçerli kapılar) ve gerekli UI doğrulaması tamamlanmadan başarı ilan edilmez.
- Checkpoint commit/PR, yalnız kullanıcının onayladığı çalışma dalında ve o dalın güvenlik kurallarına göre yapılır. Kontrol dokümanları için main'e yapılan bu ilk docs-only commit istisnası dışında doğrudan main'e ürün kodu yazılmaz.

## 5. Günlük kayıt formatı

Her gün şu alanlar doldurulur:
- Tarih / oturum / çalışma ortamı
- Başlangıç branch + SHA
- Hedef (tek cümle)
- Gerçekten yapılan işler (dosya ve davranış)
- Test / build / tarayıcı sonuçları
- GitHub kanıtı (commit / PR / dosya bağlantısı)
- Açık kalanlar ve engel
- Sonraki tek görev
- Durum: DONE / PARTIAL / BLOCKED

**Kural: Kanıt yoksa tamamlandı sayılmaz.** Sohbette söylenmiş olması, OpenHands'in “done” demesi veya yerel değişiklik tek başına GitHub checkpoint'i değildir.

## 6. İlk sıradaki işler

1. **Yerel çalışma durumunu kurtar:** `feat/poster-a0-a3` dalında OpenHands'in yerel değişikliklerini ve unpushed commit'lerini kanıtla; hiçbir reset/merge/rebase yapma.
2. **Poster entegrasyonunu bitir:** A0–A3 temelleri ile mevcut `poeticPoster` / `MasterPoster` ailesini tek kanonik üretim yolunda birleştir; ikinci renderer bırakma.
3. **Gerçek akış testi:** 8 gerçek şarkı → MusicDNA/Life Story → poster → Results/Gallery; masaüstü ve mobil tarayıcıda görsel doğrulama.
4. **Kullanıcı kabulü:** Poster kompozisyonu, metin okunabilirliği, gerçek şarkı/metadata doğruluğu kullanıcı tarafından onaylanır.
5. **10 kişi doğrulama kapısı:** 8 soruluk Journey → Results deneyimini proje dışından en az 10 kişiyle test et; sonuçları kaydet.
6. Bu kapıdan sonra Music Memory / lifelong companion için ayrı, ölçülebilir sprint planla.

---
Bu dosya ortak başlangıç noktasıdır. Yeni oturumlarda geçmiş sohbetleri baştan anlatmak yerine buradaki kanıta ve bağlantılı kontrol kayıtlarına dön.
