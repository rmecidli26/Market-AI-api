# Market AI V6 — Sürətli analiz və port düzəlişi

Bu ZIP əvvəlki Market-AI-v5-fast.zip-dən hazırlanıb. GitHub deposu dəyişdirilməyib.

## Bazasız təqdimat (ən sürətli)
1. ZIP-i **yeni qovluğa** çıxarın. VS Code-da Market-AI qovluğunu açın.
2. Terminalda:
   ```powershell
   pnpm install --frozen-lockfile
   pnpm dev
   ```
3. Terminalın çap etdiyi **yeni** ünvanı açın. 3000 məşğuldursa 3001, 3002 və s. seçilir. Köhnə 3000 səhifəsi yeni versiya deyil.
4. Endirimlər → Endirim təsdiqi → AI analizini başlat. Əgər əvvəlcə öz CSV-nizi idxal etməmisinizsə, sistem hazır test CSV-lərini cari Bakı tarixinə uyğunlaşdırıb yükləyəcək. Öz CSV faylınızın tarixləri dəyişdirilmir.
5. Öz məlumatınız üçün Import / Export → Məhsul + stok → CSV → Sürətli yüklə (bazasız). Sonra satış CSV-si (varsa). Analizi başladın; bir şirkət admininin təsdiqi jurnal üçün kifayətdir. Demo yaddaşı yalnız həmin brauzer tabındadır; heç bir məhsul Neon/PostgreSQL-ə yazılmır.
6. CSV-lərin maksimum ölçüsü 2 MB, maksimum 5000 sətirdir; Excel fayllarını CSV UTF-8 kimi saxlayın.

## Real hesablar / PostgreSQL / OpenAI jurnal üzlüyü
Köhnə real sisteminizin .env faylını yeni qovluğa kopyalayın. Açarları və parolları ZIP-ə və GitHub-a əlavə etməyin.
```powershell
pnpm install --frozen-lockfile
pnpm dev:db
```
- API portu 4000 məşğuldursa növbəti boş port seçilir; konsol avtomatik düzgün API-yə bağlanır. Terminalın göstərdiyi yeni URL-dən istifadə edin.
- Bu sürüm yeni miqrasiya tələb etmir (V5 bazasına uyğundur). Boş yeni baza üçün əvvəlki quraşdırma təlimatında `pnpm db:migrate` tələb olunur.
- Real bazada **pnpm db:seed:demo**, db:clear və digər silmə əmrlərini işlətməyin.
- Real rejimdə idxal və təsdiqlər bazaya yazılır. Real OpenAI üzlüyü, SMTP və çoxadminli qərarlar üçün bu rejim tələb olunur.
- Qiymət analizi yerli proqnoz və mövcud qayda sistemi ilə hesablanır. OpenAI açarı qiymət analizinə tələb olunmur.
- Satış tarixçəsi olmayan, kritik/yüksək riskli partiyalar üçün (1–5 gün) ilkin qiymət təklifi mümkündür: maksimum kritik 15%, yüksək 10%; kateqoriya limiti və maya dəyəri qorunur. Bu satış/mənfəət proqnozu deyil. Tarixçə olduqda mövcud optimallaşdırma qaydası qalır.
- Bütün uyğun məhsullara mütləq endirim verilmir: bitmiş tarix, sıfır stok, icazəsiz kateqoriya, maya dəyəri və real satış proqnozu məhdudiyyətləri saxlanılır.

## Windows port xətası
EADDRINUSE = portu başqa proses tutur. V6 bunu avtomatik həll edir. Başqa prosesi avtomatik silmir. Əgər köhnə serveri dayandırmaq istəyirsinizsə, onun terminalında Ctrl+C basın. Port sahibini PowerShell-də yoxlamaq:
```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen | Select-Object OwningProcess
```
PID-in sizə aid köhnə server olduğunu yoxlamadan prosesi dayandırmayın.

## Dəyişikliklər
- Bütün partiyaların satış/stok məlumatları indeksli şəkildə bir neçə toplu sorğu ilə oxunur; təkliflər 250 partiyalı SQL qrupları ilə saxlanır. Hər partiya üçün ayrı-ayrı şəbəkə sorğuları aradan qaldırılıb.
- Eyni şirkətdə eyni anda iki analiz işə düşmür.
- Nəticə, xəta və boş siyahının səbəbi ekranda göstərilir; təkliflər 80 sətirlik səhifələrlə göstərilir.
- Real API ilk başlatmada workspace schemas paketini kompilyasiya edir; build uğursuz olarsa köhnə kodla başlatmır.
- Testlər lokal PostgreSQL və bazasız demo üzərində aparılıb. Real Neon bağlantısı, Rəşadın Windows kompüterindəki faktiki sürət və OpenAI açarı ilə üzlük yaratma ayrıca yoxlanmalıdır.

## Son yoxlama
- Alternativ portdakı konsol ayrıca Next.js keş qovluğundan istifadə edir; köhnə serverin kilid faylı yeni konsolu dayandırmır.
- Satış CSV-si yenidən yüklənəndə artıq təsdiqlənmiş, etibarlı endirimlər jurnalda qalır. Məhsulun maya dəyəri və ya satış qiyməti dəyişəndə həmin lotun əvvəlki təsdiqi bitmiş sayılır; yenidən analiz və təsdiq tələb olunur.
- Vaxtı bitən endirimlər aktiv siyahıdan və jurnaldan çıxarılır. Tarixçəsiz ilkin endirim üçün proqnozlaşdırılmış əlavə mənfəət göstərilmir.
