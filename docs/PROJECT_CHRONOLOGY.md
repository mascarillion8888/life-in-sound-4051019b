# LIFE IN SOUND — KRONOLOJİK PROJE KAYDI

> Bu çizelge yalnızca GitHub'da doğrulanabilen commit/PR ve repo belgelerini kaydeder. OpenHands yerel çalışma alanındaki commit edilmemiş değişiklikler buraya kanıt olmadan eklenmez.

## Doğrulanmış kilometre taşları

| Tarih | Gelişme | Kanıt / kapsam | Proje etkisi |
|---|---|---|---|
| 2026-11-14 | Poster P0-1: LifePoster veri modeli | PR #33 merge; `posterModel.ts` | Poster için deterministik veri sözleşmesi kuruldu |
| 2026-11-14 | Poster P0-2: Layout çekirdeği | PR #34 merge; `posterLayout.ts` | 2048×3072 yerleşim, 0 / 1–3 / 4–8 / 9+ varyantları |
| 2026-11-30 | Poster P0-3: Draw plan + Canvas/PNG export | PR #35 merge; `posterDrawPlan.ts`, `posterCanvas.ts` | Saf çizim planı ve 2048×3072 PNG export temeli |
| 2026-11-30 | 1990s backdrop asset paketi hazırlandı | Commit `40d880d`; 14 genre / 126 dosya | Dönem × tür arka plan kapsamı genişledi |
| 2026-12-06 | Backdrop testleri envanterden bağımsızlaştırıldı | Commit `eb8fa1b` | Asset eklenince test beklentileri bozulmasın diye fixture tabanlı test |
| 2026-12-06 | 1990s backdrop paketi main'e alındı | PR #37 merge; commit `406fd42` | Asset paketi main'de |
| 2026-12-09 | Deterministik A0–A3 poster temelleri main'e alındı | PR #38 merge; commit `2a9df0e` | Yeni poster temelleri main'de; Results entegrasyonu tamamlanmış değil |
| 2026-12-09 | Poster dokümantasyonu / asset ref sıralama düzeltmesi | `0888369`, `ea1066a` | Doküman ve deterministik asset sıralama düzeltmeleri |
| 2026-12-10 – 2026-12-14 | GitHub'da yeni commit görünmüyor | 2026-12-15 GitHub commit sorgusunda en yeni ürün commit'i 2026-12-09 | Bu aralıkta OpenHands'te çalışma yapılmış olabilir; GitHub'a aktarılmış kanıt bulunamadı |
| 2026-12-15 | Ortak proje kontrol sistemi kuruldu | `PROJECT_CONTROL.md`, `PROJECT_CHRONOLOGY.md`, `PROJECT_ROADMAP.md` | Oturumlar arası tek kontrol noktası ve günlük kayıt standardı |
| 2026-12-15 | Aktif OpenHands dalı kullanıcı tarafından doğrulandı | `feat/poster-a0-a3`; GitHub compare: main'den 4 geride / 0 ileride | Remote branch'te benzersiz commit yok; yerel OpenHands değişiklikleri henüz incelenmedi; hiçbir sync/reset yapılmadı |

## Günlük çalışma günlüğü

> Her çalışma günü sonunda yeni satır ekle. Çalışılmayan günler için ilerleme uydurma; “GitHub'da yeni kanıt yok” diye işaretle.

| Tarih | Ortam | Hedef | Yapılan gerçek iş | Test / doğrulama | GitHub kanıtı | Durum |
|---|---|---|---|---|---|---|
| 2026-12-10 | Bilinmiyor | Bilinmiyor | Kayıtlı kanıt yok | Yok | Yeni commit bulunamadı | BLOCKED / kayıt eksik |
| 2026-12-11 | Bilinmiyor | Bilinmiyor | Kayıtlı kanıt yok | Yok | Yeni commit bulunamadı | BLOCKED / kayıt eksik |
| 2026-12-12 | Bilinmiyor | Bilinmiyor | Kayıtlı kanıt yok | Yok | Yeni commit bulunamadı | BLOCKED / kayıt eksik |
| 2026-12-13 | Bilinmiyor | Bilinmiyor | Kayıtlı kanıt yok | Yok | Yeni commit bulunamadı | BLOCKED / kayıt eksik |
| 2026-12-14 | OpenHands olduğu kullanıcı tarafından bildirildi; ayrıntı henüz doğrulanmadı | Kullanıcının bildirdiği bir haftalık çalışma | GitHub'a aktarılmış dosya/commit kanıtı henüz yok | Henüz incelenmedi | 2026-12-09 sonrası commit görünmüyor | BLOCKED / yerel çalışma kanıtı gerekli |
| 2026-12-15 | ChatGPT + GitHub kontrolü | Ortak kontrol sistemi ve yol haritası; aktif dalı tespit | Kontrol belgeleri oluşturuldu; kullanıcı aktif dalı `feat/poster-a0-a3` olarak doğruladı | GitHub branch compare: main'den 4 geride / 0 ileride | Kontrol dokümanı commit'leri; branch compare | PARTIAL — OpenHands yerel diff bekleniyor |

## Her gün kullanılacak kayıt şablonu

```markdown
### YYYY-MM-DD — [tek görev adı]
- Ortam:
- Başlangıç branch / SHA:
- Hedef:
- Yapılan:
- Değişen dosyalar:
- Test:
- Typecheck / lint / build:
- Tarayıcı E2E + ekran görüntüsü:
- GitHub commit / PR:
- Açık kalan:
- Sonraki tek görev:
- Durum: DONE / PARTIAL / BLOCKED
```

## Günlük ilerleme nasıl ölçülür?

- **DONE:** Kod/doküman GitHub'da; doğrulama kanıtı var; kabul kriteri geçti.
- **PARTIAL:** Somut değişiklik var ama test, entegrasyon veya kullanıcı kabulü eksik.
- **BLOCKED:** Değişiklik yalnız yerelde, kanıt eksik, branch belirsiz veya gerekli karar bekliyor.
- “Çok saat çalışıldı” ilerleme ölçütü değildir. İlerleme = kabul kriteri geçen, doğrulanabilir ürün çıktısı.
