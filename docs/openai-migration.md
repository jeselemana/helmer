# Helmer OpenAI miqrasiyası

## İcra və məlumat axını

Ask-ın standart modeli `gpt-6.1-terra` və standart düşünmə səviyyəsi `low`-dur. Hesaba daxil olduqdan sonra model menyusundakı `gpt-6.2-sol` seçimi eyni Responses axınında `low`, `medium` və `high` səviyyələrini dəstəkləyir. Terra üçün `none` səviyyəsi də qalır.

Build Auto üçün standart istifadəçi marşrutu `gpt-6.2-sol` və `medium`-dur. Sol marşrutu qonaqlar üçün `gpt-6.1-terra` ilə icra olunur. Autentifikasiya tələb edən açıq `astra` seçimi qiymətləndirmə, generasiya və refinements üçün `gpt-6.3-astra` modelini `medium`, `high` və ya `xhigh` ilə işlədir. Açıq model seçimi adaptive routing-ə daxil edilmir və mövcud feature flag qüvvədə qalır. Hazırlıq vaxtının təxmini lokal hesablanır.

Yeni Deep Research işləri mövcud fon işi və arxiv axınında `gpt-6.2-sol` və `low` ilə işləyir. Web Search aktivdirsə planlama, mənbələrin axtarışı və çarpaz yoxlanması, həmçinin hesabatın sintezi bir Responses sorğusunda aparılır. Hesabat yalnız tamamlanmış cavab və təsdiqlənmiş mənbə yoxlamalarından sonra yayımlanır. Hər üç rejim Responses API-yə mövcud provayder büdcəsi və icazə yoxlamaları vasitəsilə qoşulur.

Ask açarı bağlı olduqda yeni provayder sorğusunda alət verilmir. Açıq olduqda əsas cavab çağırışı `tool_choice: "auto"` ilə işləyir. Cavabı yeniləmək üçün istifadəçinin təsdiqlədiyi konkret sorğuda alət seçimi məcburidir və nəticə təsdiqlənmiş mənbə tələb edir. Təklif eyni cavabın strukturlaşdırılmış sahələrindən əldə edilir. Axtarış göstəricisi provayder hadisəsindən, mənbələr `url_citation` qeydlərindən yaranır. [OpenAI Web Search](https://developers.openai.com/api/docs/guides/tools-web-search), [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs).

Helmer söhbətin və reviziyanın əsas mənbəyidir. Provayder çağırışlarında `store: false` istifadə olunur. Davam suallarında serverin sahiblik yoxlamasından keçmiş, məhdud tarixçə yenidən göndərilir. Tarixi Google mənbə metadatası OpenAI-yə ötürülmür. Söhbətin özündə OpenAI mənbə istinadları məhdudlaşdırılmış kontekst kimi istifadə oluna bilər. Grounded məzmunun öyrənmə, telemetriya və digər iş axınlarından izolyasiyası və ikiillik saxlanma limiti tətbiq olunur. OpenAI-nin standart sui-istifadə monitorinqi 30 günədək məlumat saxlaya bilər. OpenAI layihəsində qüvvədə olan data controls siyasətini ayrıca təsdiqləyin. [Conversation state](https://developers.openai.com/api/docs/guides/conversation-state), [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).

## Lokal ölçmələr

24 noyabr 2026 tarixində eyni kod və `low` reasoning ilə 12 sintetik Ask sorğusu real API üzərindən tamamlandı. TTFT tətbiq kodunun qəbul etdiyi ilk görünən mətn hissəsindən ölçüldü. HTTP header, SSE statusu və ilk provayder hadisəsi bu vaxta daxil edilmədi. Cədvəl daxili xidmət ölçməsidir. Autentifikasiyalı brauzer sınağı ayrıca aparıldı.

| Ask ssenarisi | N | TTFT P50 | Tam vaxt P50 | Müşahidə |
|---|---:|---:|---:|---|
| Web Search bağlı | 3 | 1,51 san | 1,77 san | 0 alət çağırışı |
| Web Search açıq, tərcümə | 3 | 1,28 san | 1,91 san | 0 alət çağırışı, 0 təklif |
| Web Search açıq, aktual nümunə istəyə bağlıdır | 3 | 2,07 san | 2,98 san | 3 təklif, 0 alət çağırışı |
| Açıq veb axtarışı tələbi | 3 | 4,97 san | 5,75 san | 3/3 real axtarış və istinad |

Hər sınaqda bir API sorğusu oldu. Giriş tokenləri 1 285–14 224, çıxış tokenləri 21–132, reasoning tokenləri 0–74, cache-dən oxunan giriş tokenləri 1 269–5 961 aralığında idi. Hər hosted alət çağırışını ödənişli hesablayan standart tarif üzrə 12 sorğunun yuxarı xərc təxmini 0,0913 ABŞ dollarıdır. Faktiki hesab-faktura dəyəri ölçülməyib. Nümunələr əsasən cache istifadə edib. P95/P99, cold/warm fərqi və Web Search açarının ayrıca latency təsiri üçün bu nümunə kifayət etmir. Əvvəlki Gemini sisteminin müqayisə edilə bilən canlı latency baseline-ı mövcud deyildi. [OpenAI tarifləri](https://developers.openai.com/api/docs/pricing).

Autentifikasiyalı brauzerdə veb açarı bağlı olduqda ilk görünən mətn 3,35 saniyədə, açıq aktual axtarışda 5,77 saniyədə gəldi. Bunlar serverin SSE mətn ölçmələridir. Təklif göstərilən cavab 2,57 saniyədə mətn ötürməyə başladı. «Yes» ilə təsdiqlənən yeniləmə mənbə yoxlamasından sonra 6,54 saniyədə göstərildi. Build-in iki uğurlu yekun generasiyası 34,87 və 22,32 saniyə çəkdi. İkinci nəticə brauzer bağlantısı kəsiləndən sonra arxivə yazıldı.

## Yoxlamaların sərhədi

İlkin test paketi 963/963, yeni paket 973/973 nəticə ilə keçdi. Son paket həm yerli Node 22.21.0, həm də rəsmi Node 24.22.3-də işlədi. `npm run check`, `npm run build` və `git diff --check` uğurludur. Real API qəbul sınaqları Ask üçün none/low/medium/high və Build üçün medium/high/xhigh səviyyələrini təsdiqlədi. Altı lokal qonaq sorğusu beş cavabdan sonra eyni limit bildirişini və HTTP 429-u təsdiqlədi.

Brauzer və real API sınaqları Redis və R2-yə qoşulmayan ayrıca lokal məlumat sahəsində aparılıb. Canlı çoxreplika Redis/R2 və Cloud Run sınağı, hesab-faktura tutuşdurması, geniş uzun-söhbət keyfiyyət qiymətləndirməsi və tarixi Gemini cavabının autentifikasiyalı brauzer yoxlaması açıq qalır. HEIC/HEIF faylları OpenAI image input-a ötürülmür. PDF dəstəyi sintetik sənədlə yoxlanılıb. Build-də avtomatik saxlanılan autentifikasiyalı generasiya əlaqə kəsildikdə davam edir. Server prosesinin yenidən başlamasından əvvəl mövcud işləri boşaltmaq lazımdır.

## Deployment və rollback

1. Staging mühitində server üçün `OPENAI_API_KEY` sirrini və hər iki modelə layihə girişini təsdiqləyin. `AI_MODEL_PRICING` təyin edilibsə onun modelə aid dəyişikliklərini yoxlayın. Mövcud Redis, R2, OAuth və sessiya sirlərini saxlayın. Model identifikatorları və standart qiymət cədvəli kodda mərkəzləşdirilib. [OpenAI tarifləri](https://developers.openai.com/api/docs/pricing).
2. Mövcud Cloud Run reviziyasını, image digest-i, regionları və trafik paylanmasını qeydə alın. Yeni reviziyaya trafik köçürməzdən əvvəl əvvəlki reviziyada aktiv Build və Research generasiyalarının tamamlanmasını gözləyin. Yeni reviziya yeni Research işlərini OpenAI ilə yaradır və tamamlanmamış Gemini işlərini yenidən icraya almır. Tamamlanmış nəticələr və arxiv serverdə qalır.
3. İzolyasiya edilmiş staging reviziyasında login, çoxreplika Redis/R2, OpenAI xərcləri və background Build davamlılığını yoxlayın. Sonra mövcud Cloud Run trafik idarəetməsindən istifadə edərək hər regionda mərhələli keçid edin. `scripts/deploy-cloudrun.sh` standart olaraq iki regiona yerləşdirir. Staging və trafik nəzarəti üçün ayrıca Cloud Run reviziya idarəetməsindən istifadə edin.
4. Rollback zamanı hər regionun əvvəlki sağlam reviziyasına trafiki qaytarın. Cari və əvvəlki reviziyaların image və sirr istinadlarını geri dönüş pəncərəsi ərzində saxlayın. Söhbət və strategiya qeydlərinin dəyişiklikləri əlavə sahələrdən ibarətdir. Rollback üçün storage silinməsi tələb olunmur.

Production yerləşdirməsi bu iş çərçivəsində icra edilməyib.

## API xərc uçotu və lokal testlər

Strukturlaşdırılmış xərc loglarında `ai_provider_dispatched`, `ai_provider_first_event` və
`ai_provider_terminal` hadisələri `attemptId` üzrə əlaqələndirilir. `operationId` eyni
əməliyyatın cəhdlərini və mövcud nəticə mərhələlərini bağlayır. `estimatedUsdMicros`
tətbiqin standart tarif təxminidir. `null` olduqda kifayət qədər provayder usage məlumatı
gəlməyib. `searchCalls` tarifə daxil edilən axtarış hərəkətlərini, `webToolCalls` isə
provayderin qeyd etdiyi axtarış aləti hərəkətlərini göstərir. Action tipi gəlməyəndə təxmini
uçot həmin çağırışı ehtiyatla axtarış kimi götürür və `unknownWebToolCalls` bunu göstərir.
Xərcləri faktiki hesabla tutuşdurmaq üçün OpenAI Costs və Usage ixracında eyni UTC aralığını,
layihəni və modeli seçin.

`npm test` xarici TCP bağlantılarını bloklayır və lokal fixture serverlərinə icazə verir.
Sahib tərəfindən ayrıca təsdiqlənən lokal ödənişli icra üçün `--allow-paid-api-tests`,
`ALLOW_PAID_API_TESTS=true`, üç `PAID_API_MAX_*` limiti və ayrıca test açarı tələb olunur.
Büdcə hər proses üzrə hesablanır və benchmark worker-ləri onu paylaşır. Eyni təsdiqi əlavə
proseslərdə təkrar istifadə etməyin. Limitlərə ehtiyat qiymətləndirmə, paralel dispatch və
bütün cəhdlər daxildir. Tətbiq bağlanmış və uğursuz provayder cəhdlərinin rezervasiyasını
geri qaytarmır. Test mühiti opt-in zamanı da fixture rejimində qalır.

Build Responses sabit developer prefiksinin sonunda cache breakpoint istifadə edir.
Brif, düzəliş konteksti və fərdiləşdirmə həmin prefiksdən sonra gəlir. Ask söhbət üzrə
prefiks təkrar istifadəsini saxlayır və dəyişən qonaq kvotasını təlimatın sonuna yerləşdirir.
[OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)

## Localization release gate

All developers and coding agents must follow the [five-language policy](localization.md). New and modified user-facing content ships together in `az`, `en`, `tr`, `es` and `ru`. Translation parity, safe interpolation, plural rules, browser checks and offline email rendering are required for completion and release.
