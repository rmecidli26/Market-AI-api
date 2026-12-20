# Market AI — Kampaniya və qərar idarəetməsi (v3)

Bu arxiv 18 dekabr 2026 tarixli **Market-AI-admin.zip** nüsxəsi əsasında hazırlanıb. Son düzəlişlər əvvəlki Market-AI-v2-final.zip üzərində edilib. GitHub deposu dəyişdirilməyib. Əvvəlki quraşdırma və miqrasiyalar qorunub; yeni dəyişikliklər 0027, 0028, 0029 və 0030 miqrasiyalarındadır.

## 1. VS Code ilə başlamaq

1. ZIP-i yeni qovluğa açın. VS Code-da package.json faylı olan Market-AI qovluğunu açın.
2. Node.js 22+ və layihənin package.json faylında göstərilən pnpm 10.28.0 versiyasından istifadə edin. Mövcud PostgreSQL-in ehtiyat nüsxəsini alın; əvvəlcə ayrı sınaq bazasında yoxlayın.
3. Yeni quraşdırmada .env.example faylını .env adı ilə kopyalayın. Mövcud sistemdə əvvəlki .env faylını qoruyun və yeni dəyişənləri əl ilə əlavə edin. Real məlumatları və şifrələri GitHub-a göndərməyin.
4. Terminalda:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @market-ai/schemas build
pnpm db:migrate
pnpm dev:db
```

http://localhost:3000/az/login ünvanına keçin. API portu 4000, konsol portu 3000-dır. Yalnız ayrıca, boş sınaq bazası üçün `pnpm db:seed:demo` işlədin; real bazada bu əmri işlətməyin. Bazasız `pnpm demo` rejimi CSV və yerli analiz təqdimatı üçündür; real backend funksiyaları üçün `pnpm dev:db` istifadə edin.

Windows PostgreSQL, Neon və digər quraşdırma addımları üçün docs/local-setup-windows.md və docs/neon-pgadmin.md fayllarına baxın. Köhnə sənədlərdə əvvəlki kampaniya və jurnal qaydaları qala bilər; bu versiya üçün BASLA.md əsasdır.

## 2. Əsas yeniliklər

### Kampaniya və endirimlər

- Kritik kateqoriya sayı 16 və ya daha çox **və ya** kritik məhsul çeşidi (unikal SKU/variant) sayı 32 və ya daha çox olduqda kampaniya təklifi göstərilir.
- Kritik: 1–2 gün; yüksək risk: 3–5 gün; yalnız satıla bilən, son istifadə tarixi keçməmiş və mövcud stoklu partiyalar nəzərə alınır.
- Bayram və xüsusi gün (təqvimdə yaxın 10 gün), mövsümün başlanğıcı (ilk 7 gün) də uyğun riskli stok olduqda səbəb ola bilər. Mövcud bayram təqvimində dəyişən dini bayram tarixlərini rəsmi tarixə uyğun yeniləyin.
- Təkliflər Kampaniyalar ekranında hesablanır. Avtomatik kampaniya bütün şirkət üzrə hesablanır (filiallar arasında təkrarlanan SKU yalnız bir dəfə sayılır). Sistem təkliflər arasındakı fasiləni özü seçir: kritik həddə 5 gün, çox yüksək riskli məhsul (ən az 16) və ya yaxın bayramda 7 gün, xüsusi gündə 10 gün, digər uyğun mövsümi hallarda 14 gün. Fasilə layihənin yaradıldığı tarixdən hesablanır. Gözləyən layihə və uyğun riskli stokun olmaması yeni təklifi gecikdirə bilər; aktiv endirimdəki eyni partiya yenidən daxil edilmir. Sistem özbaşına qiymət dəyişdirmir; admin təklifdən kampaniya layihəsi yaradır.
- Avtomatik kampaniyada yüksək riskli məhsullar əvvəl araşdırılır, kritiklər də daxil edilir. Hər partiyanın qiyməti ayrıca hesablanır; son istifadə tarixindən sonra təklif göstərilmir. Kampaniya üçün başlanğıc/son tarix və səbəb saxlanılır.
- Endirimlərin təsdiqi ekranında fərdi məhsul endirimini bir şirkət admini təsdiq və ya rədd edə bilər. Təsdiq dərhal qiymət tarixçəsinə və jurnala yazılır (satıla bilən, maya dəyərindən aşağı olmayan məhsul üçün). Kampaniya və ümumi şirkət qərarlarında isə bütün şirkət adminlərinin təsdiqi saxlanılıb.
- Təsdiq edilmiş aktiv endirimlər avtomatik jurnala daxil edilir. Jurnal standart olaraq hamısını göstərir; admin istəsə ölçü seçərək daha kiçik jurnal hazırlaya bilər. Kampaniya filtrindən uyğun jurnalı seçin. Kampaniya üçün təsdiqlənmiş gələcək tarixli jurnal öncədən hazırlana bilir; onun endirimi başlanğıcdan əvvəl canlı deyil.
- Jurnalın üzlüyü və posteri mövzuya görə dəyişir. Jurnalı və ya ayrıca poster PDF-ni yükləmək üçün mövcud journal.export icazəsi tələb olunur.
- Məhsul kataloqunda məhsula klikləyərək əvvəlki məhsul kartını, barkodu, qiymət və partiya məlumatlarını görmək olur.
- İstifadəçi interfeysindən Fuzzy ifadələri çıxarılıb. Hesablama alqoritmi saxlanılıb. Marka üzrə boykot məhdudiyyəti endirim və görünürlük üçün istifadə edilmir; silinmiş məhsulların gizlədilməsi saxlanılıb.

### CSV → analiz → təsdiq → jurnal

1. Şirkət admini “İdxal” bölməsini açır və **Məhsul + stok (bir fayl)** növünü seçir.
2. CSV şablonunu yükləyin. `examples/mehsul-stok-numune.csv` nümunəsi də arxivdədir. Demo SKU, filial kodu və son istifadə tarixini öz məlumatlarınızla əvəz edin. Əsas sütunlar: group_code, product_name, sku, purchase_price və ya cost_price, selling_price, branch_code (və ya ekranda filial seçin), lot_number, expires_on, quantity. UTF-8 CSV, vergül və nöqtəli vergül ayrıcıları dəstəklənir; bir çox ümumi AZ/TR/EN başlıqları tanınır. Naməlum sütunlar üçün şablona uyğunlaşdırın.
3. Ön baxışda xətaları yoxlayın, sonra təsdiq edin. Eyni SKU müxtəlif partiyalarda ola bilər, lakin məhsul məlumatları eyni olmalıdır. Hər sətirdə kataloq və stok eyni tranzaksiyada saxlanılır. Eyni partiya və miqdar təkrar yükləndikdə stok ikiqat artmır. Miqdar azalması üçün əvvəlki Partiyalar idxalı (anomal silinmə yoxlaması) istifadə olunur. Uğurlu birləşmiş idxal bir düymə ilə geri qaytarılmır; məhsul və stok ayrıca idarə olunur.
4. İdxaldan sonra analiz avtomatik başlayır. “AI endirim təkliflərinə bax” düyməsi ilə siyahıya keçin. Orada “AI analizini başlat” düyməsi də var. Analiz mövcud risk, stok, son istifadə tarixi, maya dəyəri və satış proqnozuna əsaslanır: hər yüklənən məhsula mütləq endirim verilmir.
5. Məhsulu qəbul/redd edin. Qəbul olunmuş aktiv endirimlər “Endirim jurnalı”na avtomatik əlavə edilir. Kampaniya və ümumi qərarların yekdil təsdiq qaydası dəyişmir.
6. Satış tarixçəsi ayrıca Satışlar CSV-si ilə idxal edilə bilər; daha dəqiq proqnoz üçün həqiqi satış məlumatı istifadə edin.

### Xatırlatmalar və qərarlar

- “Xatırlatmalar və qərarlar” bölməsində tarix, Bakı vaxtı (UTC+4) və mətn seçib gələcək xatırlatma yaradın.
- Vaxtı çatmış xatırlatma növbəti girişdə və ya açıq səhifədə 15 saniyəlik yoxlama zamanı dialoq kimi göstərilir. Sağ yuxarıdakı bağlama düyməsi xatırlatmanı bağlayır.
- Şirkət adminlərinin öz şirkətləri üçün söhbət bölməsi var (15 saniyəlik yenilənmə; mesajlar bazada saxlanılır).
- Yeni qərar bütün şirkət adminlərinin səsini gözləyir. Mətn qərarları təsdiqlənmiş qərarlar siyahısına düşür; filial statusu seçildikdə, son təsdiqlə status eyni tranzaksiyada dəyişir. Mövcud filial statusu birbaşa redaktə edilmir.
- Kampaniya və filial status qərarları yekdil səsverməyə bağlıdır. Fərdi məhsul endiriminə bir şirkət admininin təsdiqi kifayətdir. Adi stok əməliyyatları, kataloq redaktəsi, idxal və digər mövcud əməliyyatlar əvvəlki səlahiyyət mexanizmi ilə işləyir; bütün sistem əməliyyatları üçün ümumi “hər dəyişiklik səsvermədən keçsin” rejimi yoxdur.

### Viewer və Super Admin

- Viewer filiala bağlanmır; şirkət idarəetmə görünüşünü oxuma rejimində görür. Qiymət və statistika üçün bulanıq yer tutucular göstərilir; həqiqi rəqəmlər API cavabına göndərilmir. Məhsul adı, SKU və barkod görünür.
- Viewer Excel idxalında filial sütunu tələb olunmur. Viewer rejimində başqa vəzifə yazılsa belə Viewer yaradılır. İşçi idxalında ad/soyad verilərsə saxlanılır.
- Super Admin şirkətlər siyahısında əvvəlcə yalnız şirkət kimliyini görür. Daxili məlumatların icazəsi üçün səbəb yazıb sorğu göndərir.
- Şirkət adminlərinə e-poçt və tətbiqdaxili bildiriş göndərilir. Admin “Xatırlatmalar və qərarlar” bölməsində təsdiq/rədd/ləğv edə bilər.
- Şirkət admini müddətli (1–8760 saat, standart 24 saat) və ya müddətsiz (ləğv edilənədək) oxuma icazəsini seçir. Hər iki icazə istənilən vaxt ləğv oluna bilər; müddətli icazə avtomatik bitir. İcazədən sonra Super Admin şirkətin filiallarını, məhsul/barkod və qiymət məlumatlarını, 30 günlük satış xülasəsini yalnız oxuma dialoqunda görür. Super Admin üçün sərbəst şirkət hesabına keçid və redaktə yoxdur.
- SMTP olmayan mühitdə sorğu tətbiqdə yaranır, email həqiqətən göndərilmiş sayılmır.

## 3. İki verilənlər bazası (sistem və ümumi arxiv)

Aktiv sistem bazasının `DATABASE_URL`-i əvvəlki kimi işləyir. Yeni `market_archive` sxemi məhsul, variant və barkod tarixçəsini saxlayır. Hər yaradılma/yenilənmə/silinmə tranzaksiyada ayrıca tarixçəyə yazılır; əvvəlki məhsullar miqrasiyada arxivə köçürülür. Aktiv məhsul silinə bilər, arxiv qeydləri qalmış olur. Arxiv cədvəlinin UPDATE/DELETE/TRUNCATE əməliyyatları bloklanır.

Tam fiziki ayrılıq üçün yeni PostgreSQL məlumat bazası yaradın (məsələn market_ai_archive). Müstəqil istifadəçi və güclü şifrə seçin. .env faylında:

```dotenv
DATABASE_URL=postgres://market_ai_app:YOUR_PASSWORD@localhost:5432/market_ai
ARCHIVE_DATABASE_URL=postgres://archive_writer:YOUR_OTHER_PASSWORD@localhost:5432/market_ai_archive
```

API yenidən başladıqda ümumi bazada market_product_history cədvəli yaradılır, daxili arxivdən yeni qeydlər hər 30 saniyədə 200-lük qruplarla kopyalanır. Eyni qeyd təkrarlanmır. Əlaqə kəsilsə, yerli arxiv saxlanılır və sonrakı cəhddə davam edilir. Fiziki baza dəyişəni boşdursa yalnız məntiqi arxiv işləyir; tam iki fiziki baza üçün ikinci bağlantı məcburidir. Hər iki bazanın ehtiyat nüsxəsini ayrıca saxlayın. Arxiv hesabını yalnız bu xidmət üçün istifadə edin.

Bu arxiv məhsul məlumatları üçündür, bütün satış/stock/audit cədvəllərinin tam ehtiyat nüsxəsini əvəz etmir.

## 4. OpenAI API-ni qoşmaq

1. https://platform.openai.com/ saytında hesabınıza daxil olun, Market AI üçün layihə yaradın və API istifadəsi üçün ödəniş/büdcə limitlərini müəyyənləşdirin.
2. https://platform.openai.com/api-keys səhifəsində layihə üçün məxfi API açarı yaradın.
3. Layihənin kökündəki .env faylına əlavə edin:

```dotenv
OPENAI_API_KEY=YOUR_SECRET_API_KEY
OPENAI_MODEL=gpt-4o-mini
OPENAI_IMAGE_MODEL=gpt-image-2.6-flare
```

Modeli API hesabınızın dəstəklədiyi Structured Outputs uyğun model ilə dəyişə bilərsiniz. API açarını frontend və NEXT_PUBLIC dəyişənlərində, GitHub-da, ekran görüntüsündə və paylaşılmış ZIP-də saxlamayın. ChatGPT Plus abunəliyi API ödənişini əhatə etmir.

4. API serverini yenidən başladın. Şirkət admini ilə “Endirim jurnalı” → **“AI jurnal üzlüyü”** bölməsində təsviri yazın, məsələn: “Yeni il üçün qırmızı və qızılı rənglər, şam budaqları, qar dənələri və isti işıq.” “Üzlüyü yarat” düyməsi backend-də Images API-yə həmin təsviri və jurnal üzlüyü üçün sistem təlimatını göndərir. API açarı sadəcə autentifikasiya üçündür; şəkil məqsədini prompt izah edir.
5. Şəkil portret formatında yaradılır, şirkətin ümumi jurnalına və ya seçilmiş kampaniyaya verilənlər bazasında saxlanılır. Avtomatik üzlük seçimində görünür; əvvəlki şablon seçimini dəyişmək və ya AI üzlüyünü silmək mümkündür. Şəkil yaratmaq əlavə API xərci yaradır. Eyni açarın seçilmiş Image modelinə icazəsi və balansı olmalıdır. Şirkət üzrə bu sorğu ən çox 60 saniyədə bir göndərilir. Vizual yalnız təsvir və kampaniya adı ilə hazırlanır; qiymət, tarix, şirkət adı və jurnal məhsulları şablonda ayrıca göstərilir.
6. Mətn və statistika üçün API backend-dən Responses API vasitəsilə çağırılır. Jurnal başlığı, alt başlıq, icazəli şablon mövzusu və mətn şərhi qaytarır. Server formatı yoxlayır. Poster və jurnal faktiki təsdiqli məhsullarla mövcud şablondan yığılır, AI yeni qiymət və statistika uydurmur və qiymət dəyişdirmir. Qrafiklər və maliyyə hesablamaları PostgreSQL/TypeScript-də qalır.
7. Jurnal üçün təsdiqlənmiş məhsul adları, endirim faizləri, kampaniya konteksti və məcmu göstəricilər, statistika şərhi üçün seçilmiş dövrün gündəlik məcmu satış göstəriciləri OpenAI-yə göndərilə bilər. Real şirkət məlumatları üçün əvvəlcə təşkilatın məlumat paylaşma qaydasını yoxlayın.
8. Açar yoxdursa yalnız AI düymələri konfiqurasiya xətası göstərir; digər əməliyyatlar işləyir. Qoruma üçün bir server prosesi üzrə şirkətə 30 saniyədə bir mətn AI sorğusu və 60 saniyədə bir üzlük sorğusu verilə bilər.

Rəsmi sənədlər:
- https://developers.openai.com/api/docs/quickstart
- https://developers.openai.com/api/docs/guides/structured-outputs
- https://developers.openai.com/api/reference/resources/images/methods/generate

## 5. SMTP və giriş

Real sistemdə LOGIN_MODE=password_otp (və ya email_otp) seçin. OPEN_LOGIN=true yalnız boş demo/sınaq bazası üçündür. SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS və SMTP_FROM parametrlərini .env faylında qurun. Email göndərişi vasitəsilə real OTP və icazə mesajlarını ayrıca yoxlayın.

Mövcud Rəşad admin hesablarının quraşdırılması əvvəlki kimi `pnpm db:setup-admins` (və ya `pnpm db:setup-admins SIRKET_KODU`) ilə mümkündür; şirkət əvvəl yaradılmalıdır. Bu əmr açıq giriş rejimində işləmir.

## 6. Yoxlamalar və məhdudiyyətlər

- Ayrı müvəqqəti PostgreSQL-də 110 API testi keçdi. Bunlara miqrasiya, kampaniya həddi, səsvermə, kampaniya jurnalı, xatırlatma, söhbət, Viewer/Super Admin qoruması və ayrı fiziki arxivə sinxronizasiya daxildir.
- 5 konsol testi, TypeScript yoxlamaları və Next.js istehsal yığımı keçdi.
- Real OpenAI açarı və real SMTP hesabı verilmədiyi üçün canlı xidmətlərə sorğu göndərilməyib. Email göndərişi test dublu ilə, şəkil API sorğusu/üzlük saxlanması mock cavabla, AI-nin açarsız davranışı avtomatlaşdırılmış testlə yoxlanılıb. Real şəkil yaradılması və PDF-də vizual nəticə real açarla ayrıca sınanmalıdır.
- Tam brauzer E2E, real məlumat dəstləri və canlı serverdə yerləşdirmə yoxlanılmayıb. İstehsala keçməzdən əvvəl ehtiyat nüsxə götürüb bu funksiyaları sınaq mühitində yoxlayın.

## V4 — Sürətli, bazasız demo və izləyici paneli

**Real sistem:** `pnpm dev:db` əvvəlki kimi PostgreSQL və şirkət hesabları ilə işləyir. CSV saxlandıqdan sonra AI analizini ayrıca `Endirim təsdiqi → AI analizini başlat` düyməsi ilə başladın. Satış CSV-si üçün toplu SQL yazılışı və təkrar SKU sorğularının keşlənməsi əlavə edilib. Real sistemdəki məlumatlar və təsdiq qaydaları saxlanılır.

**Bazasız təqdimat:** bütün serverləri dayandırın, sonra layihə qovluğunda `pnpm install --frozen-lockfile` (ilk dəfə) və `pnpm demo` işlədin. `http://localhost:3000/az/dashboard` ünvanına keçin. Bu ayrıca demo rejimidir; PostgreSQL və API açarı tələb olunmur. `Import / Export → Məhsul + stok` bölməsində `apps/console/public/demo-samples/MarketAI_Test_Mehsul_Stok.csv`, sonra `Satışlar` növündə `MarketAI_Test_Satis_Tarixcesi.csv` faylını seçin. Hər iki faylda `NRM` filial kodu var. Tarixlər 20.12.2026 üçün hazırlanıb; daha gec təqdimatda tarixləri yeniləyin. CSV faylları maksimum 2 MB / 5000 sətir. Excel fayllarını əvvəlcə CSV UTF-8 formatında saxlayın.

Demo məlumatı yalnız həmin brauzer tabının sessionStorage yaddaşında saxlanılır; səhifələr arasında keçid və yeniləmə zamanı qalır, tab bağlandıqda normalda silinir. Real bazaya yazılmır və başqa istifadəçilərə ötürülmür. Demo CSV yükləndikdən sonra kataloq, stok, dashboard, satış analitikası, yerli endirim analizi, kampaniya təklifi və təsdiqlənmiş məhsulların jurnalı yeni məlumatdan istifadə edir. Analiz eyni əsas proqnoz, qayda və qiymət optimallaşdırma funksiyalarını istifadə edir, lakin real serverdəki kateqoriya limitləri, filiallararası müqayisə və audit tam simulyasiya olunmur. Kampaniya təsdiqi, çoxadminli qərarlar, SMTP, OpenAI üzlük yaratma və digər real idarəetmə əməliyyatları üçün `pnpm dev:db` istifadə edin. Demo rejimini real məlumat və məxfi fayllarla istifadə etməyin.

**Viewer:** şirkət admininin menyu bölmələri görünür; kataloq, filiallar, kampaniyalar, stok və endirim siyahıları ayrıca təhlükəsiz baxış API-si ilə göstərilir. Qiymətlər və statistikalar əvəzinə sabit bulanıq işarələr göstərilir. İdxal, əməkdaşlar, təhlükəsizlik, icazə və daxili yazışmalar kimi məxfi/idarəetmə bölmələri yalnız kilidli baxış ekranıdır. Admin icazələri verilmir. Şəxsi profil və şifrə dəyişməsi əvvəlki kimi mümkündür.


## V5 — Sürətli təqdimat (bazasız, standart)

İlk dəfə `pnpm install --frozen-lockfile`, sonra **`pnpm dev`** (və ya `pnpm demo`). http://localhost:3000/az/dashboard açın. API serveri və PostgreSQL işə düşmür. İdxal bölməsində CSV seçin və **Sürətli yüklə (bazasız)** düyməsini basın. Analiz və məhsul təsdiqi yerli işləyir. Endirimlərdə **Hamısını təsdiqlə** yalnız göstərilən təklifləri bir əməliyyatda təsdiqləyir. Jurnalda təsdiqlənmiş məhsullar görünür. Məlumat bu tabın yaddaşındadır, real bazaya yazılmır; yaddaş limiti dolarsa səhifəni yeniləmədən davam edin. Real sistem üçün `pnpm dev:db` işlədin. AI üzlük və real hesablar yalnız real sistemdə işləyir.
