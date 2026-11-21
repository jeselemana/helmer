/**
 * Structured legal documents for Helmer Strategy OS (AZ & EN).
 * Verbatim official texts for /terms and /privacy.
 */

export const LEGAL_DOCUMENTS = {
  terms: {
    az: {
      badge: "Hüquqi Sənəd",
      title: "İSTİFADƏÇİ RAZILAŞMASI (İSTİFADƏ ŞƏRTLƏRİ)",
      subtitle: "Helmer Strategy OS platformasına çıxışı və ondan əvəzsiz istifadə qaydalarını tənzimləyən ümumi şərtlər",
      tocTitle: "Mündəricat",
      metadataTitle: "Sənəd Rekvizitləri",
      metadata: [
        { label: "Qüvvəyə minmə tarixi", value: "13 noyabr 2026-cı il" },
        { label: "İnformasiya Ehtiyatının Operatoru (Təşəbbüskar)", value: "Innova Group Azerbaijan (müstəqil qeyri-kommersiya tədqiqat və texnologiya təşəbbüsü)" },
        { label: "Rəsmi İnternet İnformasiya Ehtiyatı", value: "helmeros.com", href: "https://helmeros.com" },
        { label: "Hüquqi və Texniki Əlaqə Ünvanı", value: "support@helmeros.com", href: "mailto:support@helmeros.com" },
        { label: "Hüquqi Status və Fəaliyyət Rejimi", value: "Qeyri-kommersiya xarakterli, əvəzsiz rəqəmsal analitik informasiya ehtiyatı" },
      ],
      callout: {
        id: "preambula",
        title: "Preambula və Avtomatlaşdırılmış Texnoloji İnfrastruktur",
        paragraphs: [
          "Helmer Strategy OS platforması («Helmer Strategy OS», «Helmer», «Platforma» və ya «İnformasiya Ehtiyatı») analitik tədqiqatların aparılması, strateji modelləşdirmə, bazar təhlili və strukturlaşdırılmış analitik xülasələrin hazırlanması məqsədilə süni intellekt alqoritmlərindən, böyük dil modellərindən (LLM), tətbiq proqramlaşdırma interfeyslərindən (API) və üçüncü tərəf hesablama texnologiyalarından (avtomatlaşdırılmış informasiya emalı sistemlərindən) istifadə edir. Platformanın texniki dayanıqlığını və funksionallığını təmin etmək məqsədilə istifadə olunan sistem modelləri, texniki provayderlər və arxitektura həlləri Innova Group Azerbaijan təşəbbüs qrupu («Operator») tərəfindən Platformanın əməliyyat zərurətinə uyğun olaraq istənilən vaxt birtərəfli qaydada dəyişdirilə, məhdudlaşdırıla və ya yenilənə bilər.",
        ],
      },
      articles: [
        {
          id: "madde-1",
          title: "Maddə 1. Ümumi Müddəalar, Qeyri-Kommersiya Statusu və Tərəflərin Razılığı",
          blocks: [
            {
              type: "paragraph",
              text: "1.1. Tənzimləmə predmeti: Hazırkı İstifadəçi Razılaşması («Razılaşma» və ya «Şərtlər») müstəqil qeyri-kommersiya tədqiqat və texnologiya təşəbbüsü olan Innova Group Azerbaijan tərəfindən idarə edilən Helmer Strategy OS platformasına çıxışı, ondan əvəzsiz istifadə qaydalarını və tərəflərin hüquq və vəzifələrini tənzimləyir.",
            },
            {
              type: "paragraph",
              text: "1.2. Hüquqi status və qeyri-kommersiya xarakteri: Platforma və onu idarə edən Innova Group Azerbaijan təşəbbüsü kommersiya hüquqi şəxsi və ya sahibkarlıq subyekti deyildir, kommersiya mənfəəti (gəlir) əldə etmək məqsədi daşımır və ödənişli elektron ticarət fəaliyyəti həyata keçirmir. Platforma müstəsna olaraq elmi-analitik tədqiqatların təşviqi, strateji planlaşdırma metodologiyalarının sınaqdan keçirilməsi və açıq texnoloji ekosistem təcrübəsi məqsədilə tamamilə əvəzsiz (pulsuz) təqdim edilən internet informasiya ehtiyatıdır. Platformadan istifadə tərəflər arasında kommersiya alqı-satqısı, ödənişli xidmət və ya istehlakçı-icraçı hüquq münasibətləri yaratmır.",
            },
            {
              type: "paragraph",
              text: "1.3. Aksept (Qeyd-şərtsiz razılıq): Azərbaycan Respublikası Mülki Məcəlləsinin müddəalarına uyğun olaraq, Platformadan istənilən formada istifadə edilməsi — o cümlədən hesab qeydiyyatı və ya sistemə sorğuların göndərilməsi — istifadəçinin hazırkı Şərtlərlə tam tanış olduğunu, onların hüquqi məcburiyyət qüvvəsini dərk etdiyini və icrasına qeyd-şərtsiz razılıq verdiyini təsdiq edir. Hazırkı Şərtlərlə razı olmayan şəxslərin Platformadan istifadə etmək hüququ yoxdur.",
            },
            {
              type: "paragraph",
              text: "1.4. Köməkçi təyinat: Helmer Strategy OS strateji və analitik araşdırmalar üçün nəzərdə tutulmuş, müstəsna olaraq köməkçi və məlumatlandırıcı xarakterli rəqəmsal proqram mühitidir.",
            },
            {
              type: "paragraph",
              text: "1.5. Microsoft ilə giriş: Microsoft girişi Helmer hesabına daxil olmaq üçün seçimdir. Helmer üzrə bu Şərtlər istifadəçi ilə Innova Group Azerbaijan arasındadır. Microsoft hesabının və giriş xidmətinin istifadəsinə Microsoft-un şərtləri, iş və ya təhsil hesablarına isə təşkilatın qaydaları da tətbiq oluna bilər. Tətbiq olunan qanunun icazə verdiyi həddə Microsoft adından Platforma ilə bağlı bütün zəmanətlər və məsuliyyət istisna edilir.",
            },
          ],
        },
        {
          id: "madde-2",
          title: "Maddə 2. Yaş Həddi və Mülki Hüquq Fəaliyyət Qabiliyyəti",
          blocks: [
            {
              type: "paragraph",
              text: "2.1. Tam fəaliyyət qabiliyyəti: Azərbaycan Respublikası Mülki Məcəlləsinin müvafiq tələblərinə uyğun olaraq, Platforma yalnız 18 (on səkkiz) yaşına çatmış, tam fəaliyyət qabiliyyətli fiziki şəxslərin istifadəsi üçün nəzərdə tutulmuşdur.",
            },
            {
              type: "paragraph",
              text: "2.2. İstifadəçi təsdiqi: Platformadan istifadə edən hər bir şəxs ən azı 18 yaşında olduğunu, razılaşmalar bağlamaq və öhdəliklər götürmək üçün zəruri hüquq və fəaliyyət qabiliyyətinə malik olduğunu rəsmi şəkildə bəyan və təsdiq edir.",
            },
            {
              type: "paragraph",
              text: "2.3. Tədbirlər: Platformadan 18 yaşına çatmamış şəxslər tərəfindən istifadə edildiyi müəyyən edilərsə, Operator əvvəlcədən xəbərdarlıq etmədən müvafiq hesaba xidməti dərhal və birtərəfli qaydada dayandırmaq və ya ləğv etmək hüququnu özündə saxlayır.",
            },
          ],
        },
        {
          id: "madde-3",
          title: "Maddə 3. Peşəkar Məsləhətin İstisna Edilməsi və Alqoritmik Ehtimal Xarakteri",
          blocks: [
            {
              type: "paragraph",
              text: "3.1. Konseptual məlumat: Platforma vasitəsilə təqdim olunan bütün analitik strukturlar, biznes modelləri, bazar təhlilləri, büdcə bölgüləri və fəaliyyət planları sırf köməkçi, konseptual və məlumatlandırıcı xarakter daşıyır.",
            },
            {
              type: "paragraph",
              text: "3.2. Peşəkar rəyin əvəzedilməzliyi: Platformanın fəaliyyəti və təqdim etdiyi nəticələr hüquq, maliyyə, investisiya, vergi, audit və ya digər lisenziyalaşdırılan peşə sahələri üzrə ekspert rəyini əvəz etmir. İstifadəçi ilə Operator arasında heç bir fidusiar (etimad), konsaltinq, tapşırıq və ya digər peşəkar nümayəndəlik münasibətləri yaranmır.",
            },
            {
              type: "paragraph",
              text: "3.3. Alqoritmik xəta («hallüsinasiya») riski: Süni intellekt texnologiyalarının və ehtimal modellərinin təbiətinə görə, sistem tərəfindən generasiya edilən nəticələr qeyri-dəqiq, natamam, köhnəlmiş və ya təhrif olunmuş faktlar (alqoritmik hallüsinasiya riski) ehtiva edə bilər. İstifadəçi Platformanın məlumatlarına əsaslanaraq hər hansı kommersiya, əməliyyat, maliyyə və ya hüquqi qərar qəbul etməzdən əvvəl həmin məlumatların düzgünlüyünü ixtisaslaşmış mütəxəssislər vasitəsilə müstəqil şəkildə yoxlamaq məsuliyyətini şəxsən daşıyır.",
            },
          ],
        },
        {
          id: "madde-4",
          title: "Maddə 4. Əqli Mülkiyyət, Kontent və Fərdiləşdirmə / Modelin Təkmilləşdirilməsi Asılılığı",
          blocks: [
            {
              type: "paragraph",
              text: "4.1. İstifadəçi Kontenti: İstifadəçi tərəfindən sistemə daxil edilən fərdi təsvirlər, briflər, təhlil sənədləri və digər materiallar («İstifadəçi Kontenti») üzərində hüquqlar tam olaraq istifadəçinin mülkiyyətində qalır. İstifadəçi bu materialları sistemə təqdim etməklə, Operatora yalnız Platformanın texniki icrasını və funksiyalarını təmin etmək üçün zəruri olan həcmdə məhdud və əvəzsiz emal icazəsi verir.",
            },
            {
              type: "paragraph",
              text: "4.2. Modelin Təkmilləşdirilməsi Funksiyası (Opt-In): Yeni yaradılan hesablarda həm fərdiləşdirilmiş xidmət rejimi, həm də modelin təkmilləşdirilməsi funksiyası ilkin olaraq (default) deaktiv vəziyyətdədir. İstifadəçi şəxsi profil tənzimləmələrindən bu funksiyaları istənilən vaxt açıq şəkildə aktivləşdirmək (opt-in) və ya sərbəst şəkildə deaktiv etmək (opt-out) hüququna malikdir.",
            },
            {
              type: "paragraph",
              text: "4.3. Avtomatik Kontekst və Modelin Təkmilləşdirilməsi: Modelin təkmilləşdirilməsi funksiyasını aktivləşdirmək üçün fərdiləşdirilmiş xidmət rejimi (yaddaş konteksti) aktiv olmalıdır. Fərdiləşdirilmiş xidmət rejimi istifadəçi tərəfindən deaktiv edildikdə, modelin təkmilləşdirilməsi funksiyası da sistem tərəfindən avtomatik və dərhal dayandırılır. Modelin təkmilləşdirilməsi söndürüldükdə əvvəlki söhbətlərdən və strategiyalardan avtomatik kontekst seçimi dayanır. Bu halda yeni qarşılıqlı əlaqə məzmunu modelin təkmilləşdirilməsindən istisna edilir və yalnız zəruri əməliyyat qeydləri saxlanılır.",
            },
            {
              type: "paragraph",
              text: "4.4. Generasiya Olunan Nəticələr: Tətbiq edilən qanunvericiliyin və tərəfdaş provayderlərin icazə verdiyi hədlər daxilində, istifadəçi öz sorğuları nəticəsində generasiya olunan analitik nəticələrdən kommersiya və qeyri-kommersiya məqsədləri üçün sərbəst istifadə edə bilər. Alqoritmik sistemlərin ümumi təbiətinə uyğun olaraq, oxşar sorğular göndərən digər şəxslər üçün də oxşar nəticələr generasiya oluna bilər və bu hal nəticələrin unikallığına dair iddialar irəli sürümək hüququ vermir.",
            },
          ],
        },
        {
          id: "madde-5",
          title: "Maddə 5. Zəmanətlərdən İmtina və İstifadəçi Qərarları",
          blocks: [
            {
              type: "paragraph",
              text: "5.1. «Olduğu kimi» təqdimat: Platforma əvəzsiz qeyri-kommersiya təşəbbüsü kimi təqdim edildiyindən, Xidmət və onun bütün funksional imkanları «olduğu kimi» («as is») və «mövcud olduğu dərəcədə» («as available») prinsipi əsasında təmin edilir.",
            },
            {
              type: "paragraph",
              text: "5.2. Zəmanətlərin istisnası: Operator Platforma tərəfindən təqdim edilən analitik təkliflərin tətbiqi, hər hansı kommersiya uğuru, satış dövriyyəsinin və ya mənfəətliliyin artması, bazar payının əldə edilməsi və ya investisiyaların cəlb olunması ilə bağlı heç bir birbaşa və ya dolayı zəmanət vermir. Platformanın məlumatları əsasında həyata keçirilən fəaliyyətlərin bütün riskləri və iqtisadi nəticələri istifadəçinin birbaşa şəxsi məsuliyyətidir.",
            },
          ],
        },
        {
          id: "madde-6",
          title: "Maddə 6. Qadağan Olunmuş İstifadə",
          blocks: [
            {
              type: "paragraph",
              text: "6.1. Qadağalar: Platformadan qanunvericiliyin tələblərini pozan məqsədlər üçün istifadə edilməsi, kibertəhlükəsizlik maneələrini aşmağa yönəlmiş müdaxilələr (o cümlədən «prompt injection», modelin dekompilyasiyası, arxitekturanın tərsinə mühəndisliyi), sistem resurslarının kütləvi sorğularla həddindən artıq yüklənməsi və üçüncü şəxslərin qanuni hüquqlarının pozulması qəti qadağandır.",
            },
            {
              type: "paragraph",
              text: "6.2. Məhdudlaşdırma: İstifadə qaydalarının pozulması aşkar edildikdə, Operator əvvəlcədən xəbərdarlıq etmədən istifadəçinin Platformaya çıxışını dayandırmaq və ya həmişəlik ləğv etmək hüququna malikdir.",
            },
          ],
        },
        {
          id: "madde-7",
          title: "Maddə 7. Zərərin Ödənilməsi (Təqsir Əsaslı Məsuliyyət)",
          blocks: [
            {
              type: "paragraph",
              text: "İstifadəçi hazırkı Şərtləri qəsdən və ya kobud ehtiyatsızlıqdan pozduqda, Platformadan qanunsuz məqsədlər üçün istifadə etdikdə və ya sistemə təqdim etdiyi materiallarla üçüncü şəxslərin hüquqlarını (əqli mülkiyyət və ya məxfilik hüquqları daxil olmaqla) təqsirli şəkildə pozduqda, üçüncü şəxslər tərəfindən irəli sürülən əsaslandırılmış iddialar nəticəsində Operatora, onun təşəbbüskarlarına (nümayəndələrinə) və texnoloji tərəfdaşlarına dəymiş birbaşa zərər və rəsmi məhkəmə xərcləri tətbiq edilən qanunvericiliyə uyğun olaraq təqsirkar istifadəçi tərəfindən ödənilir.",
            },
          ],
        },
        {
          id: "madde-8",
          title: "Maddə 8. Məsuliyyətin Məhdudlaşdırılması və Qanuni İstisnalar",
          blocks: [
            {
              type: "paragraph",
              text: "8.1. Dolayı Zərərlər: Qanunvericiliyin icazə verdiyi həddə, Operator Platformadan istifadə və ya istifadə edə bilməmə, yaxud sistem nəticələrinə etibar edilməsi nəticəsində yaranan dolayı zərərlərə, əldən çıxmış faydaya, gözlənilən gəlirin itirilməsinə, qazanc itkisinə və ya fəaliyyətin dayanması nəticəsində yaranan itkilərə görə heç bir məsuliyyət daşımır.",
            },
            {
              type: "paragraph",
              text: "8.2. Əvəzsiz Xidmət üzrə Məsuliyyət Həddi: Platformanın qeyri-kommersiya təşəbbüsü kimi tamamilə əvəzsiz (pulsuz) təqdim edildiyi və tərəflər arasında heç bir ödənişli kommersiya dövriyyəsinin olmadığı nəzərə alınaraq, Operatorun Platforma ile əlaqədar yaranan maddi məsuliyyəti qanunvericiliyin icazə verdiyi minimum həddə — sıfır (0.00 AZN) məbləğində məhdudlaşdırılır.",
            },
            {
              type: "paragraph",
              text: "8.3. Qarşısıalınmaz Qüvvə (Fors-major): Operator qlobal rabitə şəbəkələrindəki kəsintilər, üçüncü tərəf bulud və API provayderlərinin texniki nasazlıqları, kiberhücumlar və ya tərəflərin iradəsindən asılı olmayan digər qarşısıalınmaz qüvvə halları nəticəsində yaranan fasilələrə görə məsuliyyət daşımır.",
            },
            {
              type: "paragraph",
              text: "8.4. İstisna Edilməyən Qanuni Məsuliyyət: Hazırkı Şərtlərin heç bir müddəası Operatorun qəsdi və ya kobud ehtiyatsızlığı nəticəsində vurulmuş zərərə, həyat və sağlamlığa vurulan ziyana və ya Azərbaycan Respublikasının qanunvericiliyi ilə məhdudlaşdırılması və ya istisna edilməsi qadağan olunan digər imperativ məsuliyyət hallarına şamil edilmir və onları aradan qaldırmır.",
            },
          ],
        },
        {
          id: "madde-9",
          title: "Maddə 9. Xidmətin Fəaliyyəti və Texniki Dəyişikliklər",
          blocks: [
            {
              type: "paragraph",
              text: "9.1. Texniki fasilələr: Texniki xidmət, qlobal infrastruktur yeniləmələri və ya asılı xarici şəbəkələrin fəaliyyəti ilə əlaqədar Platformanın işində fasilələr və ya gecikmələr baş verə bilər; Operator sistemin fasiləsiz işləməsinə zəmanət vermir.",
            },
            {
              type: "paragraph",
              text: "9.2. Birtərəfli dəyişikliklər: Operator zərurət yarandıqda Platformanın funksional imkanlarını, təqdim olunan modelləri, texniki limitləri və interfeys parametrlərini birtərəfli qaydada dəyişdirmək, habelə qeyri-kommersiya layihəsi kimi Platformanın fəaliyyətini dayandırmaq hüququnu özündə saxlayır.",
            },
          ],
        },
        {
          id: "madde-10",
          title: "Maddə 10. Hesab Təhlükəsizliyi",
          blocks: [
            {
              type: "paragraph",
              text: "İstifadəçi öz hesab məlumatlarının və aktiv sessiya açarlarının məxfiliyinin qorunmasına görə şəxsən məsuliyyət daşıyır. Hesaba icazəsiz giriş və ya təhlükəsizlik pozuntusu barədə şübhə yarandıqda, istifadəçi dərhal Platformanın dəstək xidmətini (support@helmeros.com) məlumatlandırmalıdır.",
            },
          ],
        },
        {
          id: "madde-11",
          title: "Maddə 11. Şərtlərə Dəyişikliklər və Müddəaların Ayrılma Qabiliyyəti",
          blocks: [
            {
              type: "paragraph",
              text: "11.1. Yenilənmə: Operator zərurət yarandıqda hazırkı Şərtləri birtərəfli qaydada yeniləyə bilər. Yenilənmiş Şərtlər Platformada dərc edildiyi andan qüvvəyə minir.",
            },
            {
              type: "paragraph",
              text: "11.2. Müddəaların qüvvəsi: Hazırkı Şərtlərin hər hansı bir müddəası məhkəmə tərəfindən etibarsız və ya icrası mümkün olmayan hesab edilərsə, bu hal qalan müddəaların hüquqi qüvvəsinə təsir göstərmir.",
            },
          ],
        },
        {
          id: "madde-12",
          title: "Maddə 12. Mübahisələrin Həlli, Daxili Şikayət Proseduru və Tətbiq Edilən Hüquq",
          blocks: [
            {
              type: "paragraph",
              text: "12.1. Tətbiq edilən hüquq: Hazırkı Şərtlər və ondan irəli gələn münasibətlər Azərbaycan Respublikasının maddi və prosessual qanunvericiliyinə uyğun olaraq tənzimlənir və təfsir edilir.",
            },
            {
              type: "paragraph",
              text: "12.2. Daxili şikayət və məhkəməyəqədər tənzimləmə proseduru: Tərəflər arasında yaranan fikir ayrılıqlarının operativ və qarşılıqlı razılıq əsasında həlli məqsədilə tərəflər 30 (otuz) təqvim günlük məhkəməyəqədər daxili şikayətə baxılma proseduru müəyyən edirlər. İstifadəçi Platformanın fəaliyyəti ilə bağlı narazılıq və ya tələblərini ilk növbədə support@helmeros.com elektron poçt ünvanına yazılı müraciət (şikayət) şəklində göndərə bilər.",
            },
            {
              type: "paragraph",
              text: "12.3. Pozuntunun və ya texniki uyğunsuzluğun aradan qaldırılması: Operator daxil olmuş yazılı müraciəti 30 (otuz) təqvim günü ərzində araşdırır və mübahisə predmeti olan texniki xətanın düzəldilməsi, müvafiq məlumatın silinməsi və ya hesabla bağlı zəruri tədbirlərin görülməsi istiqamətində tədbirlər görür. Uyğunsuzluğun Operator tərəfindən aradan qaldırılması faktiki pozuntunun dayandırılması kimi qiymətləndirilir, lakin bu hal tərəflər arasında ayrıca yazılı razılaşma imzalanmadıqca istifadəçinin qanunvericiliklə nəzərdə tutulmuş digər hüquqi tələblərini avtomatik olaraq ləğv etmir.",
            },
            {
              type: "paragraph",
              text: "12.4. Konstitusiya və dövlət orqanlarına müraciət hüquqlarının toxunulmazlığı: Hazırkı Şərtlərin heç bir müddəası istifadəçinin Azərbaycan Respublikası Konstitusiyasının 60-cı maddəsi ilə təminat verilmiş məhkəmə müdafiəsi hüququnu, habelə səlahiyətli dövlət orqanlarına və nəzarət qurumlarına müraciət etmək hüququnu məhdudlaşdırmır və istisna etmir.",
            },
            {
              type: "paragraph",
              text: "12.5. Məhkəmə aidiyyəti: Qarşılıqlı danışıqlar və ya daxili şikayət proseduru nəticəsində razılıq əldə olunmadıqda, mübahisələr Azərbaycan Respublikasının Bakı şəhəri üzrə aidiyyəti məhkəmələrində həll edilir.",
            },
            {
              type: "paragraph",
              text: "12.6. Dil üstünlüyü: Bu sənəd rahatlıq üçün ingilis və ya digər dillərə tərcümə edilə bilər; Azərbaycan dilindəki orijinal mətnlə hər hansı tərcümə arasında ziddiyyət, uyğunsuzluq və ya mübahisə yarandıqda, Azərbaycan dilindəki orijinal versiya əsas götürülür və üstün hüquqi qüvvəyə malikdir.",
            },
          ],
        },
      ],
      footer: {
        copyright: "© 2026 Innova Group Azerbaijan / Helmer Strategy OS. Bütün hüquqlar qorunur.",
        precedence: "Dil Üstünlüyü: Bu sənəd rahatlıq üçün ingilis və ya digər dillərə tərcümə edilə bilər; Azərbaycan dilindəki orijinal mətnlə hər hansı tərcümə arasında ziddiyyət, uyğunsuzluq və ya mübahisə yarandıqda, Azərbaycan dilindəki orijinal versiya əsas götürülür və üstün hüquqi qüvvəyə malikdir.",
        companionLabel: "Əlaqədar sənəd:",
        companionText: "Məxfilik Siyasəti (Privacy Policy)",
        companionHref: "/privacy",
      },
    },
    en: {
      badge: "Legal Document",
      title: "TERMS OF SERVICE",
      subtitle: "General terms and conditions governing gratuitous access to and use of the Helmer Strategy OS platform",
      tocTitle: "Table of Contents",
      metadataTitle: "Document Details",
      metadata: [
        { label: "Effective Date", value: "November 13, 2026" },
        { label: "Information Resource Operator (Initiative)", value: "Innova Group Azerbaijan (Independent Non-Commercial Research & Technology Initiative)" },
        { label: "Official Internet Information Resource", value: "helmeros.com", href: "https://helmeros.com" },
        { label: "Legal & Technical Contact Address", value: "support@helmeros.com", href: "mailto:support@helmeros.com" },
        { label: "Legal Status & Operational Mode", value: "Gratuitous, non-commercial digital analytical information resource" },
      ],
      callout: {
        id: "preamble",
        title: "Preamble and Automated Technological Infrastructure",
        paragraphs: [
          "The Helmer Strategy OS platform (\"Helmer Strategy OS\", \"Helmer\", \"Platform\", or \"Information Resource\") utilizes artificial intelligence algorithms, large language models (LLMs), application programming interfaces (APIs), and third-party computing technologies (automated information processing systems) for conducting analytical research, strategic modeling, market analysis, and producing structured analytical intelligence. The system models, technical providers, and architectural solutions utilized to ensure technical resilience and functionality may be unilaterally modified, restricted, or updated at any time by the Innova Group Azerbaijan initiative (\"Operator\") in accordance with the operational necessities of the Platform.",
        ],
      },
      articles: [
        {
          id: "article-1",
          title: "Article 1. General Provisions, Non-Commercial Status, and Parties' Consent",
          blocks: [
            {
              type: "paragraph",
              text: "1.1. Scope of Regulation: These Terms of Service (\"Terms\") govern the access to and gratuitous use of the Helmer Strategy OS platform operated by Innova Group Azerbaijan, an independent non-commercial research and technology initiative, as well as the rights and obligations of the parties.",
            },
            {
              type: "paragraph",
              text: "1.2. Legal Status and Non-Commercial Character: The Platform and the Innova Group Azerbaijan initiative operating it do not constitute a commercial legal entity or entrepreneurial enterprise, do not pursue commercial profit (revenue), and do not engage in paid electronic commerce. The Platform is an internet information resource provided strictly free of charge (gratuitously) solely for promoting analytical research, testing strategic planning methodologies, and advancing open digital ecosystem experimentation. Use of the Platform does not establish any commercial sale, paid service, or consumer-vendor legal relationship between the parties.",
            },
            {
              type: "paragraph",
              text: "1.3. Acceptance (Unconditional Consent): In accordance with the provisions of the Civil Code of the Republic of Azerbaijan, any form of use of the Platform — including account registration or submitting queries to the system — confirms that the user has fully reviewed these Terms, understands their legally binding force, and gives unconditional consent to their performance. Persons who do not agree with these Terms have no right to use the Platform.",
            },
            {
              type: "paragraph",
              text: "1.4. Auxiliary Nature: Helmer Strategy OS is a digital software environment of a strictly auxiliary and informational nature designed for strategic and analytical research.",
            },
            {
              type: "paragraph",
              text: "1.5. Microsoft sign-in: Microsoft sign-in is an option for accessing a Helmer account. These Terms for Helmer are between you and Innova Group Azerbaijan. Microsoft account and sign-in services are subject to Microsoft’s terms. Your organization’s policies may also apply to work or school accounts. To the extent permitted by applicable law, all warranties and liability relating to the Platform are disclaimed on behalf of Microsoft.",
            },
          ],
        },
        {
          id: "article-2",
          title: "Article 2. Age Limit and Civil Legal Capacity",
          blocks: [
            {
              type: "paragraph",
              text: "2.1. Full Legal Capacity: In accordance with the relevant requirements of the Civil Code of the Republic of Azerbaijan, the Platform is intended for use solely by fully capable individuals who have reached 18 (eighteen) years of age.",
            },
            {
              type: "paragraph",
              text: "2.2. User Declaration: Each individual using the Platform officially declares and confirms that they are at least 18 years of age and possess the necessary legal capacity and authority to enter into agreements and undertake obligations.",
            },
            {
              type: "paragraph",
              text: "2.3. Enforcement: If it is determined that the Platform is being used by individuals under 18 years of age, the Operator reserves the right to immediately and unilaterally suspend or terminate access to the respective account without prior notice.",
            },
          ],
        },
        {
          id: "article-3",
          title: "Article 3. Non-Reliance, Exclusion of Professional Advice, and Probabilistic Nature",
          blocks: [
            {
              type: "paragraph",
              text: "3.1. Conceptual Information: All analytical structures, business models, market analyses, budget simulations, and action plans provided through the Platform are purely auxiliary, conceptual, and informational in nature.",
            },
            {
              type: "paragraph",
              text: "3.2. Non-Substitution of Professional Advice: The Platform’s operations and provided outputs do not substitute for expert opinions in professional legal, financial, investment, tax, audit, or other licensed domains. No fiduciary, consulting, agency, or other professional advisory relationship is established between the user and the Operator.",
            },
            {
              type: "paragraph",
              text: "3.3. Algorithmic Error (\"Hallucination\") Risk: By the nature of artificial intelligence technologies and probabilistic models, outputs generated by the system may contain inaccurate, incomplete, outdated, or distorted facts (algorithmic hallucination risk). The user personally bears full responsibility to independently verify the accuracy of such information through specialized professionals before making any commercial, operational, financial, or legal decisions based on the Platform’s data.",
            },
          ],
        },
        {
          id: "article-4",
          title: "Article 4. Intellectual Property, Content, and Personalization / Model Improvement Dependency",
          blocks: [
            {
              type: "paragraph",
              text: "4.1. User Content: Rights to individual project descriptions, briefs, analysis documents, and other materials submitted by the user to the system (\"User Content\") remain fully owned by the user. By submitting these materials to the system, the user grants the Operator a limited, gratuitous processing license solely to the extent necessary to ensure the technical execution and functions of the Platform.",
            },
            {
              type: "paragraph",
              text: "4.2. Model Improvement Functionality (Opt-In): For newly created accounts, both the personalized service mode and the model improvement functionality are disabled (inactive) by default. The user has the right to explicitly enable (opt in) or freely deactivate (opt out) these functionalities at any time from their personal profile settings.",
            },
            {
              type: "paragraph",
              text: "4.3. Automatic Context and Model Improvement: Personalized service mode (memory context) must be active in order to enable the model improvement functionality. When the personalized service mode is deactivated by the user, the model improvement functionality is also automatically and immediately discontinued by the system. Turning off model improvement also disables automatic context retrieval from earlier chats and strategies. In that case, new interaction content is excluded from model improvement and only necessary operational records are retained.",
            },
            {
              type: "paragraph",
              text: "4.4. Generated Outputs: Within the limits permitted by applicable law and partner providers, the user may freely use analytical outputs generated as a result of their queries for commercial and non-commercial purposes. In accordance with the general nature of algorithmic systems, similar results may be generated for other individuals submitting similar queries, and this circumstance does not grant the right to assert claims regarding the uniqueness or exclusivity of the outputs.",
            },
          ],
        },
        {
          id: "article-5",
          title: "Article 5. Disclaimer of Warranties and User Decisions",
          blocks: [
            {
              type: "paragraph",
              text: "5.1. \"As Is\" Provision: Because the Platform is provided as a gratuitous non-commercial initiative, the Service and all its functional capabilities are provided on an \"as is\" and \"as available\" basis without any express or implied warranties.",
            },
            {
              type: "paragraph",
              text: "5.2. Exclusion of Performance Warranties: The Operator provides no direct or implied warranty regarding any commercial success, increase in sales turnover or profitability, acquisition of market share, attracting investments, or fitness for a particular purpose of the analytical proposals presented by the Platform. All risks and economic or legal outcomes of activities conducted on the basis of the Platform’s data are the direct personal responsibility of the user.",
            },
          ],
        },
        {
          id: "article-6",
          title: "Article 6. Prohibited Use",
          blocks: [
            {
              type: "paragraph",
              text: "6.1. Restrictions: Using the Platform for purposes that violate statutory requirements under the Law of the Republic of Azerbaijan \"On Information, Informatization, and Protection of Information\", interventions aimed at bypassing cybersecurity barriers (including prompt injection, model decompilation, reverse engineering of architecture), overloading system resources with mass automated queries, and infringing upon the lawful rights of third parties are strictly prohibited.",
            },
            {
              type: "paragraph",
              text: "6.2. Suspension and Termination: When a violation of usage rules is detected, the Operator has the right to suspend or permanently terminate the user’s access to the Platform without prior notice.",
            },
          ],
        },
        {
          id: "article-7",
          title: "Article 7. Indemnification of Damages (Fault-Based Liability)",
          blocks: [
            {
              type: "paragraph",
              text: "In the event that the user intentionally or through gross negligence violates these Terms, uses the Platform for unlawful purposes, or culpably infringes third-party rights (including intellectual property or privacy rights) with materials submitted to the system, the direct damages and official court expenses incurred by the Operator, its initiators/representatives, and technology partners as a result of substantiated claims brought by third parties shall be compensated by the culpable user in accordance with applicable legislation.",
            },
          ],
        },
        {
          id: "article-8",
          title: "Article 8. Limitations of Liability and Statutory Exceptions",
          blocks: [
            {
              type: "paragraph",
              text: "8.1. Indirect Damages: To the maximum extent permitted by law, the Operator bears no liability for indirect damages, lost profits, loss of anticipated revenue, loss of earnings, reputational harm, data loss, or losses resulting from operational interruption arising out of the use or inability to use the Platform, or reliance upon system results.",
            },
            {
              type: "paragraph",
              text: "8.2. Scope of Liability for Gratuitous Service: Considering that the Platform is provided entirely free of charge as a non-commercial initiative and involves no paid commercial transactions between the parties, the Operator’s financial or pecuniary liability arising in connection with the Platform is limited to the minimum threshold permitted by applicable law — zero (0.00 AZN).",
            },
            {
              type: "paragraph",
              text: "8.3. Force Majeure: The Operator bears no liability for delays, interruptions, or failures caused by global network outages, third-party cloud or API provider disruptions, cyberattacks, or other force majeure events beyond the reasonable control of the Operator.",
            },
            {
              type: "paragraph",
              text: "8.4. Non-Excludable Statutory Liabilities: No provision of these Terms shall apply to or eliminate liability for damages caused by the intent or gross negligence of the Operator, harm to life and health, or other mandatory liability cases whose limitation or exclusion is prohibited by the legislation of the Republic of Azerbaijan.",
            },
          ],
        },
        {
          id: "article-9",
          title: "Article 9. Service Operations and Technical Modifications",
          blocks: [
            {
              type: "paragraph",
              text: "9.1. Technical Interruptions: Interruptions or delays may occur in the operation of the Platform due to technical maintenance, global infrastructure updates, or the operation of dependent external networks; the Operator does not guarantee uninterrupted operation of the system.",
            },
            {
              type: "paragraph",
              text: "9.2. Unilateral Modifications: The Operator reserves the right to unilaterally modify the Platform’s functional capabilities, provided models, technical limits, and interface parameters, or to suspend or discontinue the Platform as a non-commercial project whenever necessary.",
            },
          ],
        },
        {
          id: "article-10",
          title: "Article 10. Account Security",
          blocks: [
            {
              type: "paragraph",
              text: "The user is personally responsible for maintaining the confidentiality of their account credentials and active session keys. The user must immediately notify the Platform’s support service (support@helmeros.com) upon suspecting unauthorized access to the account or a security breach.",
            },
          ],
        },
        {
          id: "article-11",
          title: "Article 11. Amendments to Terms and Severability",
          blocks: [
            {
              type: "paragraph",
              text: "11.1. Updates: The Operator may unilaterally update these Terms when necessary. Updated Terms take effect from the moment of their publication on the Platform.",
            },
            {
              type: "paragraph",
              text: "11.2. Severability: If any provision of these Terms is deemed invalid or unenforceable by a court, this shall not affect the legal validity of the remaining provisions.",
            },
          ],
        },
        {
          id: "article-12",
          title: "Article 12. Dispute Resolution, Internal Complaint Procedure, and Applicable Law",
          blocks: [
            {
              type: "paragraph",
              text: "12.1. Governing Law: These Terms and any relationships arising therefrom are governed by and construed in accordance with the substantive and procedural laws of the Republic of Azerbaijan.",
            },
            {
              type: "paragraph",
              text: "12.2. Internal Complaint and Pre-Trial Settlement Procedure: To facilitate the prompt and amicable resolution of disagreements, the parties establish a 30 (thirty) calendar day internal complaint review procedure. The user may initially submit any complaint or claim regarding the operation of the Platform in writing to support@helmeros.com.",
            },
            {
              type: "paragraph",
              text: "12.3. Remediation of Technical or Content Issues: Upon receipt of a written complaint, the Operator shall review the matter within 30 (thirty) calendar days and take appropriate measures to rectify the technical error, remove the disputed data, or address the account-related issue. While such remediation by the Operator constitutes cessation of the factual discrepancy, it does not automatically extinguish the user's remaining statutory claims unless expressly agreed upon in a separate written settlement between the parties.",
            },
            {
              type: "paragraph",
              text: "12.4. Preservation of Constitutional and Regulatory Rights: Nothing in these Terms restricts, limits, or waives the user's right to judicial protection guaranteed under Article 60 of the Constitution of the Republic of Azerbaijan, nor the right to file complaints or applications with competent state and regulatory authorities.",
            },
            {
              type: "paragraph",
              text: "12.5. Jurisdiction: If an agreement cannot be reached through mutual negotiations or the internal complaint procedure, disputes shall be adjudicated by the competent courts possessing jurisdiction in Baku, Republic of Azerbaijan.",
            },
            {
              type: "paragraph",
              text: "12.6. Governing Language Precedence: This document is translated from the original Azerbaijani version for convenience. In the event of any conflict, discrepancy, ambiguity, or dispute between this English translation and the original Azerbaijani text, the original Azerbaijani version shall govern and prevail.",
            },
          ],
        },
      ],
      footer: {
        copyright: "© 2026 Innova Group Azerbaijan / Helmer Strategy OS. All rights reserved.",
        precedence: "Governing Language Precedence: This document is translated from the original Azerbaijani version for convenience. In the event of any conflict, discrepancy, ambiguity, or dispute between this English translation and the original Azerbaijani text, the original Azerbaijani version shall govern and prevail.",
        companionLabel: "Companion Document:",
        companionText: "Privacy Policy",
        companionHref: "/privacy",
      },
    },
  },
  privacy: {
    az: {
      badge: "Hüquqi Sənəd",
      title: "MƏXFİLİK SİYASƏTİ",
      subtitle: "Fərdi məlumatların toplanılması, işlənilməsi, saxlanılması və mühafizəsi qaydaları və standartları",
      tocTitle: "Mündəricat",
      metadataTitle: "Sənəd Göstəriciləri",
      metadata: [
        { label: "Son yenilənmə tarixi", value: "3 oktyabr 2026-cı il" },
        { label: "Qüvvəyə minmə tarixi", value: "13 noyabr 2026-cı il" },
        { label: "İnformasiya Ehtiyatının Operatoru", value: "Innova Group Azerbaijan (müstəqil qeyri-kommersiya tədqiqat təşəbbüsü)" },
        { label: "Rəsmi İnternet İnformasiya Ehtiyatı", value: "helmeros.com", href: "https://helmeros.com" },
        { label: "Məxfilik Məsələləri üzrə Əlaqə", value: "support@helmeros.com", href: "mailto:support@helmeros.com" },
        { label: "Hüquqi Status", value: "Əvəzsiz, qeyri-kommersiya xarakterli rəqəmsal informasiya ehtiyatı" },
      ],
      callout: {
        id: "google-limited-use",
        title: "Google API İstifadəçi Məlumatları Siyasətinə Uyğunluq (Məhdud İstifadə Tələbi)",
        paragraphs: [
          "Helmer Strategy OS platformasının Google API-lərindən əldə edilən məlumatlardan istifadəsi və onların hər hansı digər tətbiqə ötürülməsi Məhdud İstifadə (Limited Use) tələbləri də daxil olmaqla, Google API Services User Data Policy şərtlərinə tam uyğun həyata keçirilir.",
        ],
        links: [
          { label: "Google API Services User Data Policy", href: "https://developers.google.com/terms/api-services-user-data-policy#limited-use" },
        ],
      },
      preamble: {
        id: "preambula",
        title: "Preambula",
        paragraphs: [
          "Hazırkı Məxfilik Siyasəti («Siyasət») müstəqil qeyri-kommersiya tədqiqat və texnologiya təşəbbüsü olan Innova Group Azerbaijan («Operator») tərəfindən idarə edilən Helmer Strategy OS platforması («Helmer Strategy OS», «Platforma», «Xidmət») daxilində istifadəçilərə aid fərdi və konfidensial məlumatların toplanılması, işlənilməsi, saxlanılması, mühafizəsi və transsərhəd ötürülməsi qaydalarını tənzimləyir.",
          "Platformadan istifadə etməklə istifadəçi, «Fərdi məlumatlar haqqında» Azərbaycan Respublikasının Qanununa və digər tətbiq edilən qanunvericilik aktlarına uyğun olaraq, öz fərdi məlumatlarının hazırkı Siyasətdə müəyyən edilmiş şərtlər və hədlər daxilində toplanılmasına və işlənilməsinə razılığını ifadə edir.",
        ],
      },
      articles: [
        {
          id: "madde-1",
          title: "Maddə 1. Əsas Prinsiplər və Qeyri-Kommersiya Xarakteri",
          blocks: [
            {
              type: "paragraph",
              text: "1.1. Qeyri-kommersiya təşəbbüsü: Platforma hüquqi şəxs yaratmadan fəaliyyət göstərən müstəqil, qeyri-kommersiya xarakterli elmi-analitik tədqiqat və strateji idarəetmə təşəbbüsü kimi çıxış edir və istifadəçilərə tamamilə əvəzsiz (pulsuz) təqdim olunur.",
            },
            {
              type: "paragraph",
              text: "1.2. Məlumatların satılmaması: İstifadəçilərin fərdi məlumatları birbaşa və ya dolayı kommersiya mənfəəti əldə etmək məqsədilə üçüncü şəxslərə, reklam şəbəkələrinə və ya məlumat brokerlərinə satılmır.",
            },
            {
              type: "paragraph",
              text: "1.3. Emal prinsipləri: Məlumatların işlənilməsi qanunilik, məxfilik, məqsədyönlülük və məlumatların minimallaşdırılması prinsiplərinə əsaslanır; emal prosesinə yalnız Xidmətin texniki və funksional fəaliyyəti üçün zəruri olan minimum həcmdə məlumat cəlb edilir.",
            },
          ],
        },
        {
          id: "madde-2",
          title: "Maddə 2. İşlənilən Məlumatların Kateqoriyaları",
          blocks: [
            {
              type: "paragraph",
              text: "Platforma xidmətlərin göstərilməsi və sistem təhlükəsizliyinin təmin edilməsi məqsədilə aşağıdakı kateqoriyalar üzrə məlumatları işləyir:",
            },
            {
              type: "paragraph",
              text: "2.1. İdentifikasiya və Giriş Göstəriciləri: İstifadəçinin adı, soyadı, istifadəçi adı, elektron poçt ünvanı və kriptoqrafiya vasitəsilə təhlükəsiz şəkildə heşlənmiş daxili identifikasiya parametrləri (User ID).",
            },
            {
              type: "paragraph",
              text: "2.2. Google ilə Giriş Göstəriciləri (Google OAuth 2.0): İstifadəçi vahid giriş texnologiyası vasitəsilə Platformaya daxil olduqda, autentifikasiya provayderi tərəfindən təqdim edilən yalnız icazə verilmiş baza profil məlumatları (istifadəçinin adı, soyadı, elektron poçt ünvanı, profil şəklinin URL-i və sistem təhlükəsizlik tokeni) qəbul edilir. Heç bir şəraitdə istifadəçinin xarici platforma şifrələrinə, əlaqə siyahısına, bulud yaddaşına və ya digər şəxsi sənədlərinə çıxış əldə edilmir və onlar saxlanılmır.",
            },
            {
              type: "paragraph",
              text: "2.2.1. Microsoft ilə giriş: Platforma şəxsi Microsoft hesabları və iş və ya təhsil hesabları üçün OpenID Connect vasitəsilə identifikasiya, baza profil və e-poçt məlumatını istəyir. Helmer hesabı Microsoft tenant identifikatoru və bu tətbiqə məxsus sabit hesab identifikatoru ilə tanınır. Microsoft təqdim edərsə, profil adı, istifadəçi adı və e-poçt ünvanı Helmer profilinin yaradılması və göstərilməsi üçün istifadə edilir. Microsoft-un bildirdiyi e-poçt profil göstəricisidir. Hesab bərpası üçün ayrıca əlaqə ünvanı təsdiqlənməlidir. Microsoft poçt qutusu, kontaktlar, təqvim və OneDrive faylları üçün icazə istənilmir.",
            },
            {
              type: "paragraph",
              text: "2.3. Analitik və Kontent Konteksti: İstifadəçi tərəfindən sistemə təqdim edilən strateji briflər, bazar təhlili parametrləri, sorğular (Input Data) və sistem tərəfindən hazırlanan analitik planlar, generasiya olunmuş hesabatlar (Output Data), qarşılıqlı əlaqə tarixçəsi və layihə qeydləri.",
            },
            {
              type: "paragraph",
              text: "2.4. Texniki və Şəbəkə Təhlükəsizliyi Göstəriciləri: Kibertəhlükəsizlik auditi və nasazlıqların aradan qaldırılması üçün sessiya açarları, IP ünvanları, əməliyyat sistemi göstəriciləri, brauzer növü və sistem hadisə qeydləri (server loqları).",
            },
          ],
        },
        {
          id: "madde-3",
          title: "Maddə 3. Fərdiləşdirilmiş Rejim, Modelin Təkmilləşdirilməsi və Avtomatik Kontekst",
          blocks: [
            {
              type: "paragraph",
              text: "Platformada məlumatların necə istifadə olunduğunu tənzimləyən aşağıdakı mexanizmlər tətbiq edilir:",
            },
            {
              type: "paragraph",
              text: "3.1. Fərdiləşdirilmiş Təcrübə Rejimi: Platforma cavabları istifadəçinin fərdi layihə strukturuna, üslubuna və kontekstinə uyğunlaşdırmaq üçün tənzimlənə bilən fərdiləşdirilmiş yaddaş rejimi təklif edir.",
            },
            {
              type: "paragraph",
              text: "3.2. Modelin Təkmilləşdirilməsi Funksiyası (Opt-In): Yeni yaradılan istifadəçi hesabları üçün həm fərdiləşdirilmiş təcrübə rejimi, həm də modelin təkmilləşdirilməsi funksiyası ilkin olaraq (default) deaktivdir. İstifadəçi şəxsi profil tənzimləmələri vasitəsilə bu funksiyaları istənilən vaxt açıq şəkildə aktivləşdirmək (opt-in) və ya sərbəst şəkildə deaktiv etmək (opt-out) hüququna malikdir.",
            },
            {
              type: "paragraph",
              text: "3.3. Avtomatik Kontekst və Deaktivasiya Qaydası: Modelin təkmilləşdirilməsi funksiyasını aktivləşdirmək üçün fərdiləşdirilmiş təcrübə rejimi aktiv olmalıdır. İstifadəçi profil tənzimləmələrindən fərdiləşdirilmiş təcrübə rejimini deaktiv etdikdə, modelin təkmilləşdirilməsi funksiyası da sistem tərəfindən dərhal və avtomatik olaraq dayandırılır. Modelin təkmilləşdirilməsi söndürüldükdə əvvəlki söhbətlərdən və strategiyalardan avtomatik kontekst seçimi dayanır. Bu halda yeni göndərilən sorğular və nəticələr modelin təkmilləşdirilməsindən istisna edilir, mövcud təlim namizədləri təmizlənir və yalnız zəruri əməliyyat qeydləri saxlanılır.",
            },
            {
              type: "paragraph",
              text: "3.4. Anonimləşdirmə Tədbirləri: Modelin təkmilləşdirilməsi prosesinə ötürülən məlumatların təmizlənməsi/adsızlaşdırılması üçün avtomatlaşdırılmış filtrlər tətbiq olunur; birbaşa identifikasiya detalları silinir və məlumatlar istifadəçi profilindən ayrılmış şəkildə işlənilir. Bununla belə, sərbəst formalı mətn daxiletməsinin təbiətinə görə bütün fərdi detalların mütləq şəkildə silinməsinə şərtsiz zəmanət verilə bilməz və istifadəçilərə sistemə həssas məlumatlar daxil etməmək qətiyyətlə tövsiyə olunur.",
            },
            {
              type: "paragraph",
              text: "3.5. İmtinanın (Opt-Out) Texniki Sərhədi: Funksiya deaktiv edildikdə, modelin təkmilləşdirilməsi məqsədilə yeni göndərilən sorğuların toplanması dərhal dayandırılır, icrada olan əməliyyatlar kəsilir və mövcud təlim namizədləri ixrac uyğunluğundan çıxarılır.",
            },
          ],
        },
        {
          id: "madde-4",
          title: "Maddə 4. Həssas Məlumatlar və İstifadəçinin Şəxsi Məsuliyyəti",
          blocks: [
            {
              type: "paragraph",
              text: "4.1. Zərurətin olmaması: Helmer Strategy OS analitik və strateji təhlil platformasıdır; sistemin fəaliyyəti üçün xüsusi kateqoriyalı və ya yüksək həssaslığa malik fərdi məlumatların toplanılmasına zərurət yoxdur.",
            },
            {
              type: "paragraph",
              text: "4.2. Qadağan olunan məlumatlar: Aşağıdakı məlumatların Platformaya daxil edilməməsi qəti şəkildə tələb olunur:",
            },
            {
              type: "list",
              items: [
                "Bank kartı məlumatları, CVV/CVC kodları və maliyyə hesabı sirləri;",
                "Şəxsiyyəti təsdiq edən sənədlərin seriyası, nömrələri və fərdi identifikasiya nömrələri (FİN);",
                "Biometrik, genetik və ya sağlamlıq məlumatları;",
                "Məxfi giriş açarları və sistem şifrələri.",
              ],
            },
            {
              type: "paragraph",
              text: "4.3. İstifadəçi məsuliyyəti: İstifadəçi bu tövsiyəyə zidd olaraq öz təşəbbüsü ilə belə məlumatları sistemə daxil edərsə, onların avtomatlaşdırılmış emala məruz qalması riskini və bundan irəli gələn bütün məsuliyyəti şəxsən daşıyır.",
            },
          ],
        },
        {
          id: "madde-5",
          title: "Maddə 5. Süni İntellekt İnfrastrukturu və Transsərhəd Ötürülmə",
          blocks: [
            {
              type: "paragraph",
              text: "5.1. Subprosessorlar: Platforma analitik tədqiqat, canlı veb əsaslandırma (live web grounding) və strukturlaşdırılmış mətn generasiyası funksiyalarını icra etmək üçün rəsmi korporativ API şəbəkələrindən və süni intellekt subprosessorlarından — o cümlədən Google Cloud (Vertex AI / Gemini API, Google Search Grounding) və OpenAI texnologiyalarından istifadə edir.",
            },
            {
              type: "paragraph",
              text: "5.2. Şifrələmə: Məlumatların ötürülməsi təhlükəsiz TLS/HTTPS şifrələmə standartları vasitəsilə həyata keçirilir və sorğular yalnız aktiv generasiya sessiyasının texniki icrası üçün zəruri olan həcmdə işlənilir.",
            },
            {
              type: "paragraph",
              text: "5.3. Ümumi təlim qadağası: İstifadəçilərin sorğuları və fərdi göstəriciləri üçüncü tərəflərin ümumi ictimai təməl modellərinin açıq təlimi üçün istifadə edilmir.",
            },
            {
              type: "paragraph",
              text: "5.4. Transsərhəd ötürülmə: Xidmətin hesablama qovşaqları Azərbaycan Respublikasının hüdudlarından kənarda yerləşə bilər. Platformadan istifadə etməklə istifadəçi, «Fərdi məlumatlar haqqında» Azərbaycan Respublikasının Qanununun tələblərinə və beynəlxalq şifrələmə protokollarına uyğun olaraq, Xidmətin icrası üçün zəruri olan texniki məlumatların xaricdə yerləşən serverlərdə tranzit emalına razılıq verir.",
            },
          ],
        },
        {
          id: "madde-6",
          title: "Maddə 6. Google Məlumat Siyasəti və Giriş İcazələrinin İdarə Edilməsi",
          blocks: [
            {
              type: "paragraph",
              text: "6.1. Məhdud İstifadə Açıqlaması: Platformanın Google API-lərindən alınan məlumatlardan istifadəsi və onların hər hansı digər tətbiqə ötürülməsi Məhdud İstifadə (Limited Use) tələbləri də daxil olmaqla, Google API Services User Data Policy və Google Cloud Service Specific Terms qaydalarına uyğun həyata keçirilir.",
            },
            {
              type: "paragraph",
              text: "6.2. Model Təlimi və Üçüncü Tərəfə Ötürülmə Qadağası: Google API-ləri vasitəsilə alınan istifadəçi məlumatları (ad, elektron poçt ünvanı və profil göstəriciləri daxil olmaqla), eləcə də Google Search Grounding vasitəsilə əldə edilən axtarış nəticələri (Grounded Results) və axtarış sorğuları/təklifləri (Search Suggestions) qətiyyən süni intellekt və ya maşın öyrənməsi modellərinin təlimi (training, fine-tuning) üçün istifadə edilmir, təlim məlumat dəstlərində ixrac olunmur və Google-dan kənar üçüncü tərəf modellərinə ötürülmür.",
            },
            {
              type: "paragraph",
              text: "6.3. Satış və Reklam Qadağası: Google istifadəçi məlumatları heç bir şəraitdə reklam şəbəkələrinə və ya məlumat brokerlərinə satılmır, icarəyə verilmir və hədəflənmiş reklamların göstərilməsi üçün işlənilmir.",
            },
            {
              type: "paragraph",
              text: "6.4. İcazələrin Ləğvi: İstifadəçilər Platformaya verilmiş Google icazələrini istənilən vaxt birbaşa öz Google Hesablarının təhlükəsizlik tənzimləmələri bölməsindən ləğv edə bilərlər.",
            },
            {
              type: "paragraph",
              text: "6.5. Microsoft icazələrinin idarə edilməsi: Şəxsi hesablar üçün verilən icazələri Microsoft hesabının tətbiq icazələri bölməsindən idarə etmək olar. Təşkilat adından verilmiş icazələri idarə etmək üçün həmin təşkilatın administratoruna müraciət edin. Helmer sessiyalarını bağlamaq və ya hesab məlumatlarının silinməsini istəmək üçün Helmer hesab parametrlərindən və ya aşağıdakı dəstək ünvanından istifadə edin.",
            },
          ],
        },
        {
          id: "madde-7",
          title: "Maddə 7. Məlumatların Saxlanılması, İnfrastruktur və İnformasiya Təhlükəsizliyi",
          blocks: [
            {
              type: "paragraph",
              text: "7.1. Texniki mühit: Məlumatların bütövlüyü və məxfiliyi müasir bulud saxlama infrastrukturları (Cloudflare R2), yüksək məhsuldarlıqlı keşləmə qovşaqları (Redis) və beynəlxalq sertifikatlı server mühiti vasitəsilə təmin edilir.",
            },
            {
              type: "paragraph",
              text: "7.2. Mühafizə tədbirləri: Verilənlər bazalarına icazəsiz girişin, məlumat sızmasının və ya müdaxilənin qarşısını almaq üçün «İnformasiya, informasiyalaşdırma və informasiyanın mühafizəsi haqqında» Azərbaycan Respublikasının Qanununa uyğun olaraq təşkilati və proqram-texniki mühafizə tədbirləri həyata keçirilir.",
            },
            {
              type: "paragraph",
              text: "7.3. Saxlanma müddəti: Fərdi məlumatlar istifadəçinin aktiv hesabı mövcud olduğu müddətdə saxlanılır. Hesaba xitam verildikdə, fərdi məlumatlar aktiv sistemlərdən silinir. Texniki loqlar kibertəhlükəsizlik rotasiyası qaydalarına uyğun olaraq müəyyən edilmiş müddətdən sonra avtomatik yenilənir və ya təmizlənir.",
            },
            {
              type: "paragraph",
              text: "7.4. Microsoft girişindən gələn hesab identifikatorları və profil göstəriciləri Helmer-in istifadəçi anbarında saxlanılır. Giriş cavabındakı tokenlər sessiya yaradılarkən yoxlanılır və istifadəçi profilində saxlanılmır. Helmer sessiyası üçün brauzerdə sessiya kukisi, serverdə isə sessiya açarının heşi və sessiya qeydi istifadə olunur. Sorğu metadatası və məhdud autentifikasiya hadisələri təhlükəsizlik və əməliyyat məqsədləri üçün jurnallara daxil ola bilər.",
            },
          ],
        },
        {
          id: "madde-8",
          title: "Maddə 8. Yetkinlik Yaşına Çatmayanların Məlumatlarının Mühafizəsi",
          blocks: [
            {
              type: "paragraph",
              text: "8.1. Yaş həddi: Azərbaycan Respublikası Mülki Məcəlləsinin fəaliyyət qabiliyyətinə dair müddəalarına uyğun olaraq, Helmer Strategy OS yalnız 18 yaşına çatmış şəxslərin istifadəsi üçün nəzərdə tutulmuşdur və 18 yaşına çatmamış şəxslərdən bilərəkdən fərdi məlumat toplamır.",
            },
            {
              type: "paragraph",
              text: "8.2. Silinmə: Platformaya 18 yaşına çatmamış şəxsə aid fərdi məlumatların daxil edildiyi aşkarlandıqda və ya bununla bağlı sorğu daxil olduqda, həmin məlumatlar və əlaqəli profil aktiv sistemlərdən silinir.",
            },
          ],
        },
        {
          id: "madde-9",
          title: "Maddə 9. İstifadəçinin Qanuni Hüquqları və Hesabın Silinməsi Proseduru",
          blocks: [
            {
              type: "paragraph",
              text: "«Fərdi məlumatlar haqqında» Azərbaycan Respublikasının Qanununa əsasən, istifadəçi aşağıdakı hüquqlara malikdir:",
            },
            {
              type: "list",
              items: [
                "Fərdi məlumatlarının işlənilib-işlənilməməsi barədə məlumat almaq və onların tərkibi ilə tanış olmaq;",
                "Saxlanılan təhlilləri, qarşılıqlı əlaqə tarixçəsini və fərdiləşdirmə yaddaşını istənilən vaxt Platformanın interfeysi vasitəsilə silmək;",
                "Şəxsi tənzimləmələr vasitəsilə fərdiləşdirilmiş rejimi və modelin təkmilləşdirilməsi seçimlərini idarə etmək və ya deaktiv etmək;",
                "Profilinin və fərdi məlumatlarının aktiv sistemlərdən tamamilə silinməsini tələb etmək.",
              ],
            },
            {
              type: "paragraph",
              text: "Hesabın silinməsi və qanuni hüquqların həyata keçirilməsi ilə bağlı rəsmi sorğular support@helmeros.com elektron poçt ünvanına göndərilir. Qanunla nəzərdə tutulmuş başqa saxlanma tələbi olmadıqda, sorğu 30 təqvim günü ərzində icra edilir.",
            },
          ],
        },
        {
          id: "madde-10",
          title: "Maddə 10. Siyasətə Dəyişikliklər və Əlaqə Məlumatları",
          blocks: [
            {
              type: "paragraph",
              text: "10.1. Yenilənmə: Operator qanunvericilik dəyişiklikləri və ya Platformanın texniki arxitektura yeniləmələri ilə əlaqədar hazırkı Siyasətə birtərəfli dəyişikliklər etmək hüququnu özündə saxlayır. Yenilənmiş Siyasət Platformada dərc edildiyi andan qüvvəyə minir.",
            },
            {
              type: "paragraph",
              text: "10.2. Hüquqi və Texniki Əlaqə:",
            },
            {
              type: "list",
              items: [
                "İnformasiya Ehtiyatının Operatoru (Təşəbbüskar): Innova Group Azerbaijan (müstəqil qeyri-kommersiya tədqiqat təşəbbüsü), Bakı, Azərbaycan",
                "Platforma: Helmer Strategy OS",
                "Rəsmi İnternet İnformasiya Ehtiyatı: helmeros.com",
                "Məxfilik və Hüquqi Məsələlər üzrə Əlaqə: support@helmeros.com",
              ],
            },
          ],
        },
      ],
      footer: {
        copyright: "© 2026 Innova Group Azerbaijan / Helmer Strategy OS. Bütün hüquqlar qorunur.",
        precedence: "Dil Üstünlüyü: Bu sənəd rahatlıq üçün ingilis və ya digər dillərə tərcümə edilə bilər. Azərbaycan dilindəki orijinal mətnlə hər hansı tərcümə arasında ziddiyyət, uyğunsuzluq, qeyri-müəyyənlik və ya mübahisə yarandıqda, Azərbaycan dilindəki orijinal versiya əsas götürülür və üstün hüquqi qüvvəyə malikdir.",
        companionLabel: "Əlaqədar sənəd:",
        companionText: "İstifadəçi Razılaşması (Terms of Service)",
        companionHref: "/terms",
      },
    },
    en: {
      badge: "Legal Document",
      title: "PRIVACY POLICY",
      subtitle: "Rules and standards for the collection, processing, retention, and protection of personal data",
      tocTitle: "Table of Contents",
      metadataTitle: "Document Metrics",
      metadata: [
        { label: "Last Updated Date", value: "October 3, 2026" },
        { label: "Effective Date", value: "November 13, 2026" },
        { label: "Information Resource Operator", value: "Innova Group Azerbaijan (Independent Non-Commercial Research Initiative)" },
        { label: "Official Internet Information Resource", value: "helmeros.com", href: "https://helmeros.com" },
        { label: "Privacy Matters Contact", value: "support@helmeros.com", href: "mailto:support@helmeros.com" },
        { label: "Legal Status", value: "Gratuitous, non-commercial digital information resource" },
      ],
      callout: {
        id: "google-limited-use",
        title: "Google API User Data Policy Compliance (Limited Use Requirement)",
        paragraphs: [
          "Helmer Strategy OS platform's use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.",
        ],
        links: [
          { label: "Google API Services User Data Policy", href: "https://developers.google.com/terms/api-services-user-data-policy#limited-use" },
        ],
      },
      preamble: {
        id: "preamble",
        title: "Preamble",
        paragraphs: [
          "This Privacy Policy (\"Policy\") governs the rules for the collection, processing, storage, protection, and cross-border transfer of personal and confidential data belonging to users within the Helmer Strategy OS platform (\"Helmer Strategy OS\", \"Platform\", \"Service\") operated by Innova Group Azerbaijan (\"Operator\"), an independent non-commercial research and technology initiative.",
          "By using the Platform, the user expresses their consent to the collection and processing of their personal data within the conditions and limits established in this Policy, in accordance with the Law of the Republic of Azerbaijan \"On Personal Data\" and other applicable legislative acts.",
        ],
      },
      articles: [
        {
          id: "article-1",
          title: "Article 1. Core Principles and Non-Commercial Character",
          blocks: [
            {
              type: "paragraph",
              text: "1.1. Non-Commercial Initiative: The Platform operates as an unincorporated, independent non-commercial research and strategic governance initiative and is provided entirely free of charge (gratuitously).",
            },
            {
              type: "paragraph",
              text: "1.2. No Sale of Data: Users' personal data is never sold to third parties, advertising networks, or data brokers for the purpose of obtaining direct or indirect commercial profit.",
            },
            {
              type: "paragraph",
              text: "1.3. Processing Principles: Data processing is based on the principles of legality, confidentiality, purposefulness, and data minimization; only the minimum volume of data necessary for the technical and functional operation of the Service is involved in processing.",
            },
          ],
        },
        {
          id: "article-2",
          title: "Article 2. Categories of Processed Data",
          blocks: [
            {
              type: "paragraph",
              text: "The Platform processes data under the following categories for the purpose of providing services and ensuring system security:",
            },
            {
              type: "paragraph",
              text: "2.1. Identification and Access Metrics: User's first name, last name, username, email address, and internal identification parameters securely hashed via cryptography (User ID).",
            },
            {
              type: "paragraph",
              text: "2.2. Google Sign-In Metrics (Google OAuth 2.0): When a user accesses the Platform via single sign-on technology, only permitted base profile data (user's first name, last name, email address, profile photo URL, and system security token) provided by the authentication provider is accepted. Under no circumstances are the user's external platform passwords, contacts list, cloud storage, or other personal documents accessed or stored.",
            },
            {
              type: "paragraph",
              text: "2.2.1. Microsoft sign-in: The Platform requests OpenID Connect identity, basic profile, and email information for personal Microsoft accounts and work or school accounts. Helmer recognizes the account using the Microsoft tenant identifier and an immutable identifier specific to this application. If Microsoft provides a display name, username, or email address, Helmer uses it to create or display the Helmer profile. A Microsoft-reported email is profile information. Account recovery requires a separately verified contact address. Helmer requests no permissions for Microsoft mailboxes, contacts, calendars, or OneDrive files.",
            },
            {
              type: "paragraph",
              text: "2.3. Analytical and Content Context: Strategic briefs, market analysis parameters, queries (Input Data) submitted to the system by the user, and analytical plans, generated reports (Output Data), interaction history, and project notes produced by the system.",
            },
            {
              type: "paragraph",
              text: "2.4. Technical and Network Security Metrics: Session keys, IP addresses, operating system metrics, browser type, and system event logs (server logs) for cybersecurity auditing and troubleshooting.",
            },
          ],
        },
        {
          id: "article-3",
          title: "Article 3. Personalized Mode, Model Improvement, and Automatic Context",
          blocks: [
            {
              type: "paragraph",
              text: "The following mechanisms governing how data is used are implemented on the Platform:",
            },
            {
              type: "paragraph",
              text: "3.1. Personalized Experience Mode: The Platform offers a configurable personalized memory mode to adapt responses to the user's individual project structure, style, and analytical context.",
            },
            {
              type: "paragraph",
              text: "3.2. Model Improvement Functionality (Opt-In): For newly created user accounts, both the personalized experience mode and the model improvement functionality are disabled (inactive) by default. The user has the right to explicitly enable (opt in) or freely deactivate (opt out) these functionalities at any time via personal profile settings.",
            },
            {
              type: "paragraph",
              text: "3.3. Automatic Context and Deactivation: The personalized experience mode must be active in order to enable the model improvement functionality. When the user deactivates the personalized experience mode from profile settings, the model improvement functionality is also immediately and automatically stopped by the system. Turning off model improvement also disables automatic context retrieval from earlier chats and strategies. In that case, newly submitted queries and outputs are excluded from model improvement, existing training candidates are purged, and only necessary operational records are retained.",
            },
            {
              type: "paragraph",
              text: "3.4. Anonymization Measures: Automated filters are applied for sanitizing/de-identifying data transmitted to the model improvement process; direct identification details are removed and data is processed detached from the user profile. Nonetheless, due to the inherent nuances of free-form text input, absolute removal of all personal details cannot be unconditionally guaranteed, and users are strongly advised not to enter sensitive data into the system.",
            },
            {
              type: "paragraph",
              text: "3.5. Technical Boundary of Opt-Out: Upon deactivating the functionality, collection of newly submitted queries for model improvement purposes ceases immediately, in-flight executions are halted, and existing training candidates are removed from export eligibility.",
            },
          ],
        },
        {
          id: "article-4",
          title: "Article 4. Sensitive Data and User's Personal Responsibility",
          blocks: [
            {
              type: "paragraph",
              text: "4.1. Lack of Necessity: Helmer Strategy OS is an analytical and strategic analysis platform; there is no necessity for collecting special categories of or highly sensitive personal data for the system's operations.",
            },
            {
              type: "paragraph",
              text: "4.2. Prohibited Inputs: It is strictly requested not to input the following data into the Platform:",
            },
            {
              type: "list",
              items: [
                "Bank card credentials, CVV/CVC codes, and financial account secrets;",
                "Identity document series, numbers, and personal identification numbers (FIN);",
                "Biometric, genetic, or health data;",
                "Confidential access keys and system passwords.",
              ],
            },
            {
              type: "paragraph",
              text: "4.3. Assumption of Risk: If the user, contrary to this recommendation, inputs such information into the system on their own initiative, they personally bear the risk of its exposure to automated processing and all liability arising therefrom.",
            },
          ],
        },
        {
          id: "article-5",
          title: "Article 5. Artificial Intelligence Infrastructure and Cross-Border Transfer",
          blocks: [
            {
              type: "paragraph",
              text: "5.1. Enterprise APIs and Subprocessors: The Platform utilizes official enterprise API networks and AI subprocessors — including Google Cloud (Vertex AI / Gemini API, Google Search Grounding) and OpenAI — to execute analytical research, live web grounding, and structured text generation functions.",
            },
            {
              type: "paragraph",
              text: "5.2. Encrypted Transmission: Data transfer is conducted via secure TLS/HTTPS encryption standards, and queries are processed solely to the extent necessary for the technical execution of the active generation session.",
            },
            {
              type: "paragraph",
              text: "5.3. Prohibition on Public Foundation Model Training: Users' analytical queries and personal metrics are not used for public training of third parties' general public foundation models.",
            },
            {
              type: "paragraph",
              text: "5.4. Consent to Cross-Border Transfer: The Service's computing nodes may be located outside the borders of the Republic of Azerbaijan. By using the Platform, the user consents to the transit processing on servers located abroad of technical data necessary for executing the Service, in accordance with the requirements of the Law of the Republic of Azerbaijan \"On Personal Data\" and international encryption protocols.",
            },
          ],
        },
        {
          id: "article-6",
          title: "Article 6. Google Data Policy and Sign-In Permissions",
          blocks: [
            {
              type: "paragraph",
              text: "6.1. Limited Use Disclosure: The Platform's use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy and the Google Cloud Service Specific Terms, including the Limited Use requirements.",
            },
            {
              type: "paragraph",
              text: "6.2. Prohibition on Model Training and Third-Party Transfer: User data received via Google APIs (including name, email address, and profile metrics), as well as search results (Grounded Results) and search queries/suggestions (Search Suggestions) obtained via Google Search Grounding, are strictly never used to train (training, fine-tuning) artificial intelligence or machine learning models, never exported in training datasets, and never transferred to non-Google third-party models.",
            },
            {
              type: "paragraph",
              text: "6.3. Prohibition on Sale and Advertising: Google user data is under no circumstances sold or leased to advertising networks or data brokers, nor processed for serving targeted advertisements.",
            },
            {
              type: "paragraph",
              text: "6.4. Revocation of Permissions: Users may revoke Google permissions granted to the Platform at any time directly from the security settings section of their Google Account.",
            },
            {
              type: "paragraph",
              text: "6.5. Managing Microsoft permissions: You can manage grants for personal accounts through your Microsoft account’s app permissions. Contact your organization’s administrator about permissions granted on its behalf. Use Helmer account settings or the support address below to end Helmer sessions or request deletion of Helmer account data.",
            },
          ],
        },
        {
          id: "article-7",
          title: "Article 7. Data Storage, Infrastructure, and Information Security",
          blocks: [
            {
              type: "paragraph",
              text: "7.1. Infrastructure: Data integrity and confidentiality are ensured through modern cloud storage infrastructures (Cloudflare R2), high-performance caching nodes (Redis), and an internationally certified server environment.",
            },
            {
              type: "paragraph",
              text: "7.2. Protection Measures: Organizational and software-technical protection measures are implemented in compliance with the Law of the Republic of Azerbaijan \"On Information, Informatization, and Protection of Information\" to prevent unauthorized access to databases, data leaks, or tampering.",
            },
            {
              type: "paragraph",
              text: "7.3. Retention Period: Personal data is retained while the user's active account exists. Upon account termination, personal data is removed from active systems. Technical logs are automatically renewed or cleared after a specified period in accordance with cybersecurity rotation rules.",
            },
            {
              type: "paragraph",
              text: "7.4. Microsoft sign-in account identifiers and profile information are stored in Helmer’s user store. Sign-in response tokens are checked when establishing a session and are discarded after use. Helmer uses a browser session cookie and stores a hash of the session key and a session record on the server. Request metadata and limited authentication events may be logged for security and operational purposes.",
            },
          ],
        },
        {
          id: "article-8",
          title: "Article 8. Protection of Minors' Data",
          blocks: [
            {
              type: "paragraph",
              text: "8.1. Age Limit: In accordance with the provisions on legal capacity under the Civil Code of the Republic of Azerbaijan, Helmer Strategy OS is intended for use solely by individuals who have reached 18 years of age and does not knowingly collect personal data from individuals under 18 years of age.",
            },
            {
              type: "paragraph",
              text: "8.2. Removal: If personal data belonging to an individual under 18 years of age is detected to have been entered into the Platform or upon receipt of an inquiry regarding this, such data and the associated profile are removed from active systems.",
            },
          ],
        },
        {
          id: "article-9",
          title: "Article 9. Statutory Rights of the User and Account Deletion Procedure",
          blocks: [
            {
              type: "paragraph",
              text: "Under the Law of the Republic of Azerbaijan \"On Personal Data\", the user has the following rights:",
            },
            {
              type: "list",
              items: [
                "To receive information regarding whether their personal data is being processed and to inspect its composition;",
                "To delete stored analyses, interaction history, and personalization memory through the Platform’s interface at any time;",
                "To manage or disable personalized mode and model improvement preferences via personal settings;",
                "To request complete deletion of their profile and personal data from active systems.",
              ],
            },
            {
              type: "paragraph",
              text: "Official requests regarding account deletion and exercising statutory rights are sent to the email address support@helmeros.com. Unless there is another retention requirement provided by law, the request is executed within 30 calendar days.",
            },
          ],
        },
        {
          id: "article-10",
          title: "Article 10. Amendments to Policy and Contact Details",
          blocks: [
            {
              type: "paragraph",
              text: "10.1. Unilateral Amendments: The Operator reserves the right to make unilateral changes to this Policy in connection with legislative changes or technical architecture updates of the Platform. The updated Policy enters into force from the moment it is published on the Platform.",
            },
            {
              type: "paragraph",
              text: "10.2. Legal and Technical Contact:",
            },
            {
              type: "list",
              items: [
                "Information Resource Operator (Initiative): Innova Group Azerbaijan (Independent Non-Commercial Research Initiative), Baku, Azerbaijan",
                "Platform: Helmer Strategy OS",
                "Official Internet Information Resource: helmeros.com",
                "Privacy and Legal Affairs Contact: support@helmeros.com",
              ],
            },
          ],
        },
      ],
      footer: {
        copyright: "© 2026 Innova Group Azerbaijan / Helmer Strategy OS. All rights reserved.",
        precedence: "Governing Language Precedence: This document is translated from the original Azerbaijani version for convenience. In the event of any conflict, discrepancy, ambiguity, or dispute between this English translation and the original Azerbaijani text, the original Azerbaijani version shall govern and prevail.",
        companionLabel: "Companion Document:",
        companionText: "Terms of Service",
        companionHref: "/terms",
      },
    },
  },
};
