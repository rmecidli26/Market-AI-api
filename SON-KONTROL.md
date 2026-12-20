# Market AI – Son kontrol
20 Aralık 2026

## Doğrulananlar
- Yeni çıkarılan V6 ZIP üzerinden çalışıldı; GitHub deposu değişmedi.
- API: **111/111** test başarılı (13 test dosyası). Yerel PostgreSQL, 30 mevcut veritabanı migrasyonu.
- Konsol: **7/7** test başarılı (3 test dosyası). Bazasız CSV, fiyat önerisi, tek onay, jurnal akışı, satış yüklemesinden sonra onayın korunması ve süresi dolan önerilerin kapatılması.
- API ve konsol TypeScript kontrolü başarılı.
- Aynı klasörden iki demo sunucusu: 3000 ve 3001 portlarında indirim sayfası HTTP 200.
- Gerçek mod: 3000 ve 4000 meşgulken konsol 3001 ve API 4001; PostgreSQL sağlık kontrolü ve konsoldan API'ye istek HTTP 200.
- Yeni CSV yüklemesi, geçerli onaylı ürünleri jurnalden kaldırmaz; maliyet veya satış fiyatı değişen parti tekrar onay ister.
- Tarihçesiz fiyat önerisinin ek kâr tahmini gösterilmez. Demo istatistiklerinde satışlar ürün/gün/şubeye göre önceden indekslenir.

## Kalan sınırlar
- Gerçek Neon bağlantısı, Rəşad'ın Windows bilgisayarı, SMTP ve canlı OpenAI API anahtarı test ortamında mevcut değildi. Gerçek ağ gecikmesi ölçülmedi.
- Bazasız demo CSV UTF-8 destekler (dosya başına 2 MB / 5.000 satır); gerçek hesaplar, e-posta, çok-admin yetkilendirme ve OpenAI jurnal kapağı için veritabanlı mod gerekir.
- Gerçek indirim listesinin tek sorgusu ilk 500 sonucu gösterir; şube filtresiyle daraltmak veya onaylayarak veya reddederek sonraki sonuçları görmek mümkündür. Analiz, uygun partileri bu görüntüleme sınırından bağımsız işler.
- Üretim ortamı için geçerli APP_SECRET zorunludur. Testte yalnızca örnek test anahtarı kullanılmıştır; gerçek parolalar veya API anahtarları arşivde bulunmaz.
