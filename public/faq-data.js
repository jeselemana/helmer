/**
 * Helmer — Frequently Asked Questions (FAQ) Content
 * Grounded strictly in verified Helmer functionality, limits, and legal policies.
 * Localized for all Helmer interface languages.
 */

export const FAQ_CATEGORIES = [
  { id: "all", label: { az: "Hamısı", en: "All", tr: "Tümü", es: "Todas", ru: "Все" } },
  { id: "getting-started", label: { az: "Başlanğıc", en: "Getting Started", tr: "Başlarken", es: "Primeros pasos", ru: "Начало работы" } },
  { id: "ask", label: { az: "Ask", en: "Ask", tr: "Ask", es: "Ask", ru: "Ask" } },
  { id: "build", label: { az: "Build", en: "Build", tr: "Build", es: "Build", ru: "Build" } },
  { id: "deep-research", label: { az: "Dərin Araşdırma", en: "Deep Research", tr: "Deep Research", es: "Deep Research", ru: "Deep Research" } },
  { id: "planner", label: { az: "Planlaşdırıcı", en: "Planner", tr: "Planner", es: "Planner", ru: "Planner" } },
  { id: "split-view", label: { az: "Split View", en: "Split View", tr: "Split View", es: "Split View", ru: "Split View" } },
  { id: "models-reasoning", label: { az: "Modellər və Düşünmə", en: "Models & Reasoning", tr: "Modeller ve düşünme", es: "Modelos y razonamiento", ru: "Модели и рассуждение" } },
  { id: "background-execution", label: { az: "Arxa Fonda İcra", en: "Background Execution", tr: "Arka planda çalışma", es: "Ejecución en segundo plano", ru: "Фоновое выполнение" } },
  { id: "usage-limits", label: { az: "İstifadə və Limitlər", en: "Usage & Limits", tr: "Kullanım ve sınırlar", es: "Uso y límites", ru: "Использование и лимиты" } },
  { id: "privacy-security", label: { az: "Məxfilik və Təhlükəsizlik", en: "Privacy & Security", tr: "Gizlilik ve güvenlik", es: "Privacidad y seguridad", ru: "Конфиденциальность и безопасность" } },
  { id: "account-support", label: { az: "Hesab və Dəstək", en: "Account & Support", tr: "Hesap ve destek", es: "Cuenta y soporte", ru: "Аккаунт и поддержка" } },
];

export const FAQ_UI = {
  az: {
    pageTitle: "Tez-tez verilən suallar (FAQ) | Helmer",
    metaDescription: "Helmer-in Ask, Build, Dərin Araşdırma, Planlaşdırıcı, Split View, modellər, limitlər, məxfilik və hesab parametrləri barədə tez-tez verilən suallar.",
    skipLink: "Suallara keç",
    navWorkspace: "İş mühiti",
    navFaq: "FAQ",
    navTerms: "İstifadə Şərtləri",
    navPrivacy: "Məxfilik Siyasəti",
    navAriaLabel: "Səhifə naviqasiyası",
    langGroupAriaLabel: "Dil seçimi",
    heroTitle: "Tez-tez verilən suallar",
    heroSubtitle: "Helmer-dən istifadə, rejimlər, limitlər, məxfilik və hesabınızla bağlı əsas cavablar.",
    searchPlaceholder: "Sual və ya mövzu axtarın…",
    searchAriaLabel: "Suallar arasında axtarış",
    clearSearchLabel: "Axtarışı təmizlə",
    categoriesAriaLabel: "FAQ kateqoriyaları",
    resultsCountOne: "1 sual tapıldı",
    resultsCountMany: "{count} sual tapıldı",
    emptyTitle: "Uyğun sual tapılmadı",
    emptyDescription: "Başqa açar söz yoxlayın və ya bütün kateqoriyalara baxın.",
    emptyReset: "Filtrləri sıfırla",
    footerContactLabel: "Əlavə sualınız var?",
    footerContactAction: "support@helmeros.com",
    footerTerms: "İstifadə Şərtləri",
    footerPrivacy: "Məxfilik Siyasəti",
    footerCopyright: "© 2026 Helmer",
    themeToDark: "Qaranlıq rejimə keç",
    themeToLight: "Açıq rejimə keç",
  },
  en: {
    pageTitle: "Frequently Asked Questions (FAQ) | Helmer",
    metaDescription: "Answers to common questions about Helmer's Ask, Build, Deep Research, Planner, Split View, models, usage limits, privacy, and accounts.",
    skipLink: "Skip to questions",
    navWorkspace: "Workspace",
    navFaq: "FAQ",
    navTerms: "Terms of Service",
    navPrivacy: "Privacy Policy",
    navAriaLabel: "Page navigation",
    langGroupAriaLabel: "Language selection",
    heroTitle: "Frequently asked questions",
    heroSubtitle: "Clear answers about using Helmer, modes, limits, privacy, and your account.",
    searchPlaceholder: "Search questions or topics…",
    searchAriaLabel: "Search frequently asked questions",
    clearSearchLabel: "Clear search",
    categoriesAriaLabel: "FAQ categories",
    resultsCountOne: "1 question found",
    resultsCountMany: "{count} questions found",
    emptyTitle: "No matching questions",
    emptyDescription: "Try a different search term or view all categories.",
    emptyReset: "Reset filters",
    footerContactLabel: "Still have a question?",
    footerContactAction: "support@helmeros.com",
    footerTerms: "Terms of Service",
    footerPrivacy: "Privacy Policy",
    footerCopyright: "© 2026 Helmer",
    themeToDark: "Switch to dark mode",
    themeToLight: "Switch to light mode",
  },
  tr: {
    pageTitle: "Sık sorulan sorular (SSS) | Helmer",
    metaDescription: "Helmer'da Ask, Build, Deep Research, Planner, Split View, modeller, kullanım sınırları, gizlilik ve hesaplarla ilgili sık sorulan soruların yanıtları.",
    skipLink: "Sorulara geç",
    navWorkspace: "Çalışma alanı",
    navFaq: "SSS",
    navTerms: "Kullanım Koşulları",
    navPrivacy: "Gizlilik Politikası",
    navAriaLabel: "Sayfa menüsü",
    langGroupAriaLabel: "Dil seçimi",
    heroTitle: "Sık sorulan sorular",
    heroSubtitle: "Helmer kullanımı, modlar, sınırlar, gizlilik ve hesabınla ilgili temel soruların yanıtları.",
    searchPlaceholder: "Soru veya konu ara…",
    searchAriaLabel: "Sık sorulan sorularda ara",
    clearSearchLabel: "Aramayı temizle",
    categoriesAriaLabel: "Soru kategorileri",
    resultsCountOne: "1 soru bulundu",
    resultsCountMany: "{count} soru bulundu",
    emptyTitle: "Eşleşen soru bulunamadı",
    emptyDescription: "Başka bir arama terimi dene veya tüm kategorilere göz at.",
    emptyReset: "Filtreleri sıfırla",
    footerContactLabel: "Başka bir soru sormak ister misin?",
    footerContactAction: "support@helmeros.com",
    footerTerms: "Kullanım Koşulları",
    footerPrivacy: "Gizlilik Politikası",
    footerCopyright: "© 2026 Helmer",
    themeToDark: "Koyu moda geç",
    themeToLight: "Açık moda geç",
  },
  es: {
    pageTitle: "Preguntas frecuentes | Helmer",
    metaDescription: "Respuestas a preguntas frecuentes sobre Ask, Build, Deep Research, Planner, Split View, modelos, límites de uso, privacidad y cuentas en Helmer.",
    skipLink: "Ir a las preguntas",
    navWorkspace: "Espacio de trabajo",
    navFaq: "Preguntas frecuentes",
    navTerms: "Términos de servicio",
    navPrivacy: "Política de privacidad",
    navAriaLabel: "Navegación de la página",
    langGroupAriaLabel: "Selección de idioma",
    heroTitle: "Preguntas frecuentes",
    heroSubtitle: "Respuestas sobre el uso de Helmer, sus modos, los límites, la privacidad y tu cuenta.",
    searchPlaceholder: "Buscar preguntas o temas…",
    searchAriaLabel: "Buscar en las preguntas frecuentes",
    clearSearchLabel: "Borrar búsqueda",
    categoriesAriaLabel: "Categorías de preguntas frecuentes",
    resultsCountOne: "Se encontró 1 pregunta",
    resultsCountMany: "Se encontraron {count} preguntas",
    emptyTitle: "No hay preguntas que coincidan",
    emptyDescription: "Prueba con otro término de búsqueda o consulta todas las categorías.",
    emptyReset: "Restablecer filtros",
    footerContactLabel: "¿Tienes otra pregunta?",
    footerContactAction: "support@helmeros.com",
    footerTerms: "Términos de servicio",
    footerPrivacy: "Política de privacidad",
    footerCopyright: "© 2026 Helmer",
    themeToDark: "Cambiar al modo oscuro",
    themeToLight: "Cambiar al modo claro",
  },
  ru: {
    pageTitle: "Частые вопросы | Helmer",
    metaDescription: "Ответы на частые вопросы об Ask, Build, Deep Research, Planner, Split View, моделях, лимитах, конфиденциальности и аккаунтах Helmer.",
    skipLink: "Перейти к вопросам",
    navWorkspace: "Рабочее пространство",
    navFaq: "Частые вопросы",
    navTerms: "Условия использования",
    navPrivacy: "Политика конфиденциальности",
    navAriaLabel: "Навигация по странице",
    langGroupAriaLabel: "Выбор языка",
    heroTitle: "Частые вопросы",
    heroSubtitle: "Ответы на вопросы о работе с Helmer, режимах, лимитах, конфиденциальности и вашем аккаунте.",
    searchPlaceholder: "Поиск по вопросам и темам…",
    searchAriaLabel: "Поиск по частым вопросам",
    clearSearchLabel: "Очистить поиск",
    categoriesAriaLabel: "Категории вопросов",
    resultsCountOne: "Найден 1 вопрос",
    resultsCountMany: "Найдено вопросов: {count}",
    emptyTitle: "Подходящих вопросов нет",
    emptyDescription: "Измените запрос или просмотрите все категории.",
    emptyReset: "Сбросить фильтры",
    footerContactLabel: "Остались вопросы?",
    footerContactAction: "support@helmeros.com",
    footerTerms: "Условия использования",
    footerPrivacy: "Политика конфиденциальности",
    footerCopyright: "© 2026 Helmer",
    themeToDark: "Включить тёмную тему",
    themeToLight: "Включить светлую тему",
  },
};

export const FAQ_ITEMS = [
  // ── Getting Started ──────────────────────────────────────────────────────
  {
    id: "what-is-helmer",
    category: "getting-started",
    az: {
      question: "Helmer nədir və hansı əsas rejimləri təklif edir?",
      answer: [
        "Helmer strateji analiz, qərarvermə və icra planlaması üçün vahid süni intellekt iş mühitidir.",
        "Platformada iki əsas iş rejimi — operativ sual-cavab və təhlil üçün Ask, strukturlaşdırılmış strategiyalar hazırlamaq üçün Build — eləcə də əhatəli mənbə araşdırması üçün Dərin Araşdırma (Deep Research) və tapşırıqları izləmək üçün Planlaşdırıcı (Planner) mövcuddur.",
      ],
    },
    en: {
      question: "What is Helmer and what modes does it offer?",
      answer: [
        "Helmer is a unified AI workspace for strategic analysis, decision-making, and execution planning.",
        "It centers on two primary modes — Ask for interactive analysis and questions, and Build for structured strategies — alongside Deep Research for multi-source investigation and Planner for tracking actionable tasks.",
      ],
    },
    tr: {
      question: "Helmer nedir ve hangi modları sunar?",
      answer: [
        "Helmer stratejik analiz, karar verme ve uygulama planlaması için tek bir yapay zekâ çalışma alanı sunar.",
        "İki ana moddan Ask, etkileşimli analiz ve soru yanıtlamaya, Build ise yapılandırılmış stratejiler oluşturmaya yarar. Ayrıca Deep Research ile birden çok kaynağı araştırabilir, Planner ile görevlerini izleyebilirsin.",
      ],
    },
    es: {
      question: "¿Qué es Helmer y qué modos ofrece?",
      answer: [
        "Helmer es un espacio de trabajo con IA que reúne el análisis estratégico, la toma de decisiones y la planificación de la ejecución.",
        "Cuenta con dos modos principales. Ask permite hacer preguntas y análisis interactivos, y Build crea estrategias estructuradas. Además, Deep Research investiga en varias fuentes y Planner te ayuda a dar seguimiento a tus tareas.",
      ],
    },
    ru: {
      question: "Что такое Helmer и какие в нём есть режимы?",
      answer: [
        "Helmer — единое рабочее пространство с ИИ для стратегического анализа, принятия решений и планирования работы.",
        "В Helmer два основных режима. В Ask можно задавать вопросы и обсуждать результаты анализа, а в Build — создавать структурированные стратегии. Кроме того, Deep Research помогает изучить разные источники, а Planner — отслеживать выполнение задач.",
      ],
    },
  },
  {
    id: "use-without-account",
    category: "getting-started",
    az: {
      question: "Hesab yaratmadan Helmer-dən istifadə edə bilərəmmi?",
      answer: [
        "Bəli. Qeydiyyatsız qonaq kimi standart Ask və Build rejimlərindən istifadə edə bilərsiniz.",
        "Lakin Ask rejimində Thinking (dərin təhlil), fayl yükləmə və analizi, saxlanılmış strategiyalar, Planlaşdırıcı (Planner), Dərin Araşdırma, Split View və premium modellər (GPT-6.2 Sol, GPT-6.3 Astra) üçün hesabla daxil olmaq tələb olunur.",
      ],
    },
    en: {
      question: "Can I use Helmer without creating an account?",
      answer: [
        "Yes. You can try standard Ask and Build modes as a guest without signing in.",
        "Signing in is required to use Ask Thinking (deeper reasoning), file uploads and analysis, Saved Strategies, Planner Tasks, Deep Research, Split View, and premium models (GPT-6.2 Sol and GPT-6.3 Astra).",
      ],
    },
    tr: {
      question: "Hesap oluşturmadan Helmer'ı kullanabilir miyim?",
      answer: [
        "Evet. Oturum açmadan, misafir olarak standart Ask ve Build modlarını deneyebilirsin.",
        "Ask'te Thinking (derinlemesine düşünme), dosya yükleme ve analiz, kayıtlı stratejiler, Planner görevleri, Deep Research, Split View ve premium modeller (GPT-6.2 Sol ve GPT-6.3 Astra) için oturum açmalısın.",
      ],
    },
    es: {
      question: "¿Puedo usar Helmer sin crear una cuenta?",
      answer: [
        "Sí. Como invitado puedes probar los modos estándar de Ask y Build sin iniciar sesión.",
        "Debes iniciar sesión para usar Thinking en Ask (razonamiento más profundo), subir y analizar archivos, acceder a estrategias guardadas, usar tareas de Planner, Deep Research, Split View y los modelos premium GPT-6.2 Sol y GPT-6.3 Astra.",
      ],
    },
    ru: {
      question: "Можно ли пользоваться Helmer без аккаунта?",
      answer: [
        "Да. В гостевом режиме доступны стандартные функции Ask и Build без входа в аккаунт.",
        "Для режима Thinking в Ask (углублённое рассуждение), загрузки и анализа файлов, доступа к сохранённым стратегиям, задачам Planner, Deep Research, Split View и премиальным моделям GPT-6.2 Sol и GPT-6.3 Astra нужно войти в аккаунт.",
      ],
    },
  },
  {
    id: "languages-and-themes",
    category: "getting-started",
    az: {
      question: "Helmer hansı dilləri və görünüş rejimlərini dəstəkləyir?",
      answer: [
        "Helmer interfeysi Azərbaycan (AZ), ingilis (EN), türk (TR), ispan (ES) və rus (RU) dillərində işləyir. Dili istənilən vaxt yan menyudan və ya səhifə başlığından dəyişə bilərsiniz.",
        "Həmçinin Açıq rejim (Light Mode) və Qaranlıq rejim (Dark Mode) dəstəklənir; seçiminiz cihazınızda yadda saxlanılır.",
      ],
    },
    en: {
      question: "Which languages and themes does Helmer support?",
      answer: [
        "Helmer's interface is available in Azerbaijani (AZ), English (EN), Turkish (TR), Spanish (ES), and Russian (RU), and you can switch languages anytime from the navigation bar or page header.",
        "Both Light Mode and Dark Mode are supported, and your preference is saved automatically.",
      ],
    },
    tr: {
      question: "Helmer hangi dilleri ve temaları destekliyor?",
      answer: [
        "Helmer arayüzünü Azerbaycan Türkçesi (AZ), İngilizce (EN), Türkçe (TR), İspanyolca (ES) veya Rusça (RU) kullanabilirsin. Dili istediğin zaman menüden veya sayfa başlığından değiştirebilirsin.",
        "Açık ve koyu modlar desteklenir. Tercihin otomatik olarak kaydedilir.",
      ],
    },
    es: {
      question: "¿Qué idiomas y temas admite Helmer?",
      answer: [
        "La interfaz de Helmer está disponible en azerbaiyano (AZ), inglés (EN), turco (TR), español (ES) y ruso (RU). Puedes cambiar de idioma en cualquier momento desde la barra de navegación o el encabezado de la página.",
        "Puedes elegir entre el modo claro y el modo oscuro. Tu preferencia se guarda automáticamente.",
      ],
    },
    ru: {
      question: "Какие языки и темы поддерживает Helmer?",
      answer: [
        "Интерфейс Helmer доступен на азербайджанском (AZ), английском (EN), турецком (TR), испанском (ES) и русском (RU) языках. Язык можно в любой момент изменить на панели навигации или в верхней части страницы.",
        "Доступны светлая и тёмная темы. Выбор сохраняется автоматически.",
      ],
    },
  },
  {
    id: "install-as-app",
    category: "getting-started",
    az: {
      question: "Helmer-i cihazıma tətbiq kimi əlavə edə bilərəmmi?",
      answer: [
        "Bəli. Helmer veb-tətbiq (PWA) kimi işləyir və brauzerinizin dəstəyindən asılı olaraq yan menyudakı “Tətbiqi yüklə” seçimi ilə ana ekranınıza və ya masaüstünüzə əlavə edilə bilər.",
      ],
    },
    en: {
      question: "Can I install Helmer as an app on my device?",
      answer: [
        "Yes. Helmer works as an installable web app (PWA). Depending on your browser, you can add it to your home screen or desktop using the “Install App” option in the menu.",
      ],
    },
    tr: {
      question: "Helmer'ı cihazıma uygulama olarak yükleyebilir miyim?",
      answer: [
        "Evet. Helmer yüklenebilir bir web uygulaması (PWA) olarak çalışır. Tarayıcına bağlı olarak menüdeki “Uygulamayı yükle” seçeneğiyle ana ekranına veya masaüstüne ekleyebilirsin.",
      ],
    },
    es: {
      question: "¿Puedo instalar Helmer como aplicación en mi dispositivo?",
      answer: [
        "Sí. Helmer es una aplicación web instalable (PWA). Si tu navegador lo permite, puedes añadirla a la pantalla de inicio o al escritorio con la opción «Instalar aplicación» del menú.",
      ],
    },
    ru: {
      question: "Можно ли установить Helmer на устройство как приложение?",
      answer: [
        "Да. Helmer работает как устанавливаемое веб-приложение (PWA). Если браузер поддерживает эту функцию, выберите в меню «Установить приложение», чтобы добавить Helmer на главный экран или рабочий стол.",
      ],
    },
  },

  // ── Ask ──────────────────────────────────────────────────────────────────
  {
    id: "what-is-ask",
    category: "ask",
    az: {
      question: "Ask rejimi nə üçündür?",
      answer: [
        "Ask gündəlik suallar, sürətli analitik müzakirələr, fərziyyələrin yoxlanılması və sənədlərin təhlili üçün interaktiv söhbət rejimidir.",
        "Söhbət boyu kontekst qorunur; qeydiyyatlı istifadəçilər ayrıca söhbətlərdə paralel sorğular göndərə, saxlanılmış strategiyaları müzakirə edə və cavabları real vaxtda yenilənən veb mənbələri ilə dəstəkləyə bilərlər.",
      ],
    },
    en: {
      question: "What is Ask mode used for?",
      answer: [
        "Ask is an interactive chat mode for quick questions, analytical discussions, exploring hypotheses, and reviewing uploaded documents.",
        "Conversation context is preserved across turns. Signed-in users can also run Ask requests across separate chats in parallel, discuss saved strategies, and inspect web sources attached to grounded answers.",
      ],
    },
    tr: {
      question: "Ask modu ne işe yarar?",
      answer: [
        "Ask hızlı sorular, analitik tartışmalar, hipotezleri inceleme ve yüklenen belgeleri değerlendirme için etkileşimli bir sohbet modudur.",
        "Sohbetin bağlamı mesajlar arasında korunur. Oturum açtığında farklı sohbetlerde aynı anda Ask istekleri gönderebilir, kayıtlı stratejileri tartışabilir ve web araştırmasına dayalı yanıtlara eklenen kaynakları inceleyebilirsin.",
      ],
    },
    es: {
      question: "¿Para qué sirve el modo Ask?",
      answer: [
        "Ask es un chat interactivo para hacer preguntas rápidas, debatir análisis, explorar hipótesis y revisar documentos que subas.",
        "El contexto se conserva entre mensajes. Si inicias sesión, también puedes enviar consultas en paralelo en diferentes chats de Ask, comentar estrategias guardadas y consultar las fuentes web de las respuestas basadas en ellas.",
      ],
    },
    ru: {
      question: "Для чего нужен режим Ask?",
      answer: [
        "Ask — интерактивный чат для быстрых вопросов, обсуждения аналитики, проверки гипотез и разбора загруженных документов.",
        "Контекст беседы сохраняется между сообщениями. После входа в аккаунт можно параллельно отправлять запросы в разных чатах Ask, обсуждать сохранённые стратегии и просматривать веб-источники, на которые опираются ответы.",
      ],
    },
  },
  {
    id: "ask-web-search",
    category: "ask",
    az: {
      question: "Ask rejimində canlı veb axtarışı necə işləyir?",
      answer: [
        "Güncəl məlumat tələb edən suallarda Helmer canlı veb axtarışından istifadə edə bilər.",
        "Axtarış aparıldıqda istinad edilən mənbələr cavabın mənbə təfərrüatları hissəsində göstərilir ki, məlumatları birbaşa yoxlaya biləsiniz.",
      ],
    },
    en: {
      question: "How does live web search work in Ask?",
      answer: [
        "When a question calls for up-to-date information, Helmer can perform a live web search as part of generating the answer.",
        "Whenever web sources are used, they are listed in the response's source details so you can review and verify them directly.",
      ],
    },
    tr: {
      question: "Ask'te canlı web araması nasıl çalışır?",
      answer: [
        "Sorun güncel bilgi gerektiriyorsa Helmer yanıt oluştururken canlı web araması yapabilir.",
        "Kullanılan web kaynaklarını yanıtın kaynak ayrıntılarında bulabilir, doğrudan inceleyip doğrulayabilirsin.",
      ],
    },
    es: {
      question: "¿Cómo funciona la búsqueda web en tiempo real en Ask?",
      answer: [
        "Cuando tu pregunta requiere información actualizada, Helmer puede buscar en la web en tiempo real al generar la respuesta.",
        "Si se utilizan fuentes web, aparecen en los detalles de fuentes de la respuesta para que puedas consultarlas y verificarlas directamente.",
      ],
    },
    ru: {
      question: "Как в Ask работает поиск в интернете в реальном времени?",
      answer: [
        "Если для ответа нужны актуальные сведения, Helmer может искать их в интернете прямо во время подготовки ответа.",
        "Все использованные веб-источники перечислены в сведениях об источниках ответа. Вы можете открыть их и проверить информацию.",
      ],
    },
  },
  {
    id: "ask-file-uploads",
    category: "ask",
    az: {
      question: "Hansı faylları yükləyib analiz etdirə bilərəm?",
      answer: [
        "Fayl yükləmə və analiz funksiyası qeydiyyatlı istifadəçilər üçün aktivdir. Hər fayl maksimum 20 MB ola bilər.",
        "PDF, şəkillər (PNG, JPG, WEBP, GIF, HEIC), DOCX, XLSX, CSV, TXT, Markdown, JSON və digər mətn/kod faylları dəstəklənir. Köhnə .doc, .xls və .svg formatları dəstəklənmir.",
      ],
    },
    en: {
      question: "What files can I upload and analyze?",
      answer: [
        "File upload and analysis is available to signed-in users, with a maximum size of 20 MB per file.",
        "Supported formats include PDF, images (PNG, JPG, WEBP, GIF, HEIC), DOCX, XLSX, CSV, TXT, Markdown, JSON, and other text or code files. Legacy .doc, .xls, and .svg files are not supported.",
      ],
    },
    tr: {
      question: "Hangi dosyaları yükleyip analiz edebilirim?",
      answer: [
        "Oturum açan kullanıcılar dosya başına en fazla 20 MB olmak üzere dosya yükleyip analiz edebilir.",
        "PDF, görseller (PNG, JPG, WEBP, GIF, HEIC), DOCX, XLSX, CSV, TXT, Markdown, JSON ve diğer metin veya kod dosyaları desteklenir. Eski .doc ve .xls biçimleri ile .svg dosyaları desteklenmez.",
      ],
    },
    es: {
      question: "¿Qué archivos puedo subir y analizar?",
      answer: [
        "Puedes subir y analizar archivos de hasta 20 MB cada uno después de iniciar sesión.",
        "Se admiten PDF, imágenes (PNG, JPG, WEBP, GIF, HEIC), DOCX, XLSX, CSV, TXT, Markdown, JSON y otros archivos de texto o código. No se admiten los formatos antiguos .doc y .xls ni los archivos .svg.",
      ],
    },
    ru: {
      question: "Какие файлы можно загружать и анализировать?",
      answer: [
        "После входа в аккаунт можно загружать и анализировать файлы размером до 20 МБ каждый.",
        "Поддерживаются PDF, изображения (PNG, JPG, WEBP, GIF, HEIC), DOCX, XLSX, CSV, TXT, Markdown, JSON, а также другие текстовые файлы и файлы с кодом. Старые форматы .doc и .xls, а также файлы .svg не поддерживаются.",
      ],
    },
  },
  {
    id: "ask-memory-personalization",
    category: "ask",
    az: {
      question: "Helmer cavabları mənim profilimə və yaddaşıma uyğunlaşdıra bilərmi?",
      answer: [
        "Bəli. Qeydiyyatlı istifadəçilər Parametrlər bölməsində fərdiləşdirməni idarə edə, brend, bazar, auditoriya və üslub üstünlüklərini qeyd edə, həmçinin başqa süni intellekt köməkçisindən yaddaş məlumatlarını təsdiqləyərək Helmer-ə köçürə bilərlər.",
        "Fərdiləşdirməni istənilən vaxt Parametrlərdə söndürə bilərsiniz.",
      ],
    },
    en: {
      question: "Can Helmer personalize answers to my profile and preferences?",
      answer: [
        "Yes. Signed-in users can configure profile preferences (such as brand, industry, market, audience, tone, and custom instructions) and optionally import memory from another AI assistant after reviewing every item before it is saved.",
        "You can turn personalization off at any time in Settings.",
      ],
    },
    tr: {
      question: "Helmer yanıtlarını profilime ve tercihlerime göre kişiselleştirebilir mi?",
      answer: [
        "Evet. Oturum açınca marka, sektör, pazar, hedef kitle, üslup ve özel talimatlar gibi profil tercihlerini ayarlayabilirsin. Dilersen başka bir yapay zekâ asistanındaki belleğini, kaydetmeden önce her öğeyi inceleyerek içe aktarabilirsin.",
        "Kişiselleştirmeyi istediğin zaman Ayarlar'dan kapatabilirsin.",
      ],
    },
    es: {
      question: "¿Puede Helmer adaptar las respuestas a mi perfil y mis preferencias?",
      answer: [
        "Sí. Al iniciar sesión puedes configurar tu perfil con datos como la marca, el sector, el mercado, el público objetivo, el tono y las instrucciones personalizadas. También puedes importar la memoria de otro asistente de IA tras revisar cada elemento antes de guardarlo.",
        "Puedes desactivar la personalización en cualquier momento desde Configuración.",
      ],
    },
    ru: {
      question: "Может ли Helmer учитывать мой профиль и предпочтения в ответах?",
      answer: [
        "Да. После входа в аккаунт можно указать в профиле бренд, отрасль, рынок, аудиторию, тон общения и собственные инструкции. При желании можно импортировать память из другого ИИ-ассистента, проверив каждую запись перед сохранением.",
        "Персонализацию можно в любой момент отключить в настройках.",
      ],
    },
  },

  // ── Build ────────────────────────────────────────────────────────────────
  {
    id: "what-is-build",
    category: "build",
    az: {
      question: "Build rejimi Ask-dan nə ilə fərqlənir?",
      answer: [
        "Ask sürətli dialoq və sual-cavab üçündür, Build isə verilmiş brif əsasında strukturlaşdırılmış, bölmələrə ayrılmış, yol xəritəsi və növbəti addımları olan tam strategiya sənədi yaratmaq üçün nəzərdə tutulub.",
        "Lazım olduqda Build əvvəlcə bir neçə dəqiqləşdirici sual verir, sonra strategiyanı hazırlayır.",
      ],
    },
    en: {
      question: "How is Build different from Ask?",
      answer: [
        "Ask is designed for interactive conversation and quick analysis, while Build turns your brief into a structured strategy document complete with sections, a roadmap, and concrete next steps.",
        "When helpful, Build first asks a few targeted clarifying questions before generating the full strategy.",
      ],
    },
    tr: {
      question: "Build'in Ask'ten farkı nedir?",
      answer: [
        "Ask etkileşimli sohbet ve hızlı analiz içindir. Build ise proje özetini bölümler, yol haritası ve somut sonraki adımlar içeren düzenli bir strateji belgesine dönüştürür.",
        "Build gerektiğinde tüm stratejiyi oluşturmadan önce konuyu netleştirmek için birkaç odaklı soru sorar.",
      ],
    },
    es: {
      question: "¿En qué se diferencia Build de Ask?",
      answer: [
        "Ask está pensado para conversar y hacer análisis rápidos. Build convierte la descripción de tu proyecto en un documento de estrategia organizado en secciones, con una hoja de ruta y próximos pasos concretos.",
        "Cuando resulta útil, Build hace algunas preguntas específicas para aclarar detalles antes de generar la estrategia completa.",
      ],
    },
    ru: {
      question: "Чем Build отличается от Ask?",
      answer: [
        "Ask предназначен для диалога и быстрого анализа. Build превращает ваше задание в документ со стратегией, разделами, дорожной картой и конкретными следующими шагами.",
        "При необходимости Build задаёт несколько уточняющих вопросов, прежде чем подготовить полную стратегию.",
      ],
    },
  },
  {
    id: "build-refinement-versions",
    category: "build",
    az: {
      question: "Hazır strategiyanı yenidən dəyişdirə və ya təkmilləşdirə bilərəmmi?",
      answer: [
        "Bəli. Build-də yaratdığınız strategiyaya hədəfli düzəlişlər və təkmilləşdirmələr əlavə edə bilərsiniz. Helmer əvvəlki versiyaları saxlayaraq yenilənmiş strategiyanı təqdim edir.",
      ],
    },
    en: {
      question: "Can I refine or revise a strategy after it is generated?",
      answer: [
        "Yes. You can request targeted refinements on an existing strategy in Build. Helmer updates the relevant parts while preserving version history.",
      ],
    },
    tr: {
      question: "Oluşturulan stratejiyi sonradan iyileştirebilir veya değiştirebilir miyim?",
      answer: [
        "Evet. Build'de mevcut stratejinin belirli yönlerini iyileştirmeyi isteyebilirsin. Helmer sürüm geçmişini koruyarak ilgili bölümleri günceller.",
      ],
    },
    es: {
      question: "¿Puedo mejorar o revisar una estrategia después de generarla?",
      answer: [
        "Sí. Puedes solicitar cambios específicos en una estrategia existente en Build. Helmer actualiza las partes pertinentes y conserva el historial de versiones.",
      ],
    },
    ru: {
      question: "Можно ли доработать или изменить уже созданную стратегию?",
      answer: [
        "Да. В Build можно запросить конкретные изменения в существующей стратегии. Helmer обновит нужные части и сохранит историю версий.",
      ],
    },
  },
  {
    id: "build-export-formats",
    category: "build",
    az: {
      question: "Build strategiyalarını hansı formatlarda yükləyə bilərəm?",
      answer: [
        "Strategiyaları PDF, Word (.docx), Excel (.xlsx) və PowerPoint (.pptx) formatlarında ixrac etmək mümkündür. Bundan əlavə, strategiyadakı növbəti addımları birbaşa Planlaşdırıcıya (Planner) tapşırıq kimi göndərə bilərsiniz.",
      ],
    },
    en: {
      question: "Which formats can I export Build strategies to?",
      answer: [
        "You can export strategies as PDF, Word (.docx), Excel (.xlsx), and PowerPoint (.pptx) files. You can also send a strategy's next steps directly into Planner as actionable tasks.",
      ],
    },
    tr: {
      question: "Build stratejilerini hangi biçimlerde dışa aktarabilirim?",
      answer: [
        "Stratejileri PDF, Word (.docx), Excel (.xlsx) ve PowerPoint (.pptx) biçimlerinde dışa aktarabilirsin. Stratejinin sonraki adımlarını görev olarak doğrudan Planner'a da gönderebilirsin.",
      ],
    },
    es: {
      question: "¿En qué formatos puedo exportar las estrategias de Build?",
      answer: [
        "Puedes exportarlas como archivos PDF, Word (.docx), Excel (.xlsx) y PowerPoint (.pptx). También puedes enviar los próximos pasos directamente a Planner como tareas concretas.",
      ],
    },
    ru: {
      question: "В какие форматы можно экспортировать стратегии из Build?",
      answer: [
        "Стратегии можно экспортировать в PDF, Word (.docx), Excel (.xlsx) и PowerPoint (.pptx). Следующие шаги стратегии также можно отправить прямо в Planner в виде задач.",
      ],
    },
  },
  {
    id: "build-saved-strategies",
    category: "build",
    az: {
      question: "Strategiyalarımı necə saxlaya və sonradan tapa bilərəm?",
      answer: [
        "Qeydiyyatlı istifadəçilər strategiyaları Arxiv bölməsində (“Saxlanılmış strategiyalar”) saxlaya, istənilən vaxt yenidən aça, təkmilləşdirə və ya Ask rejimində müzakirə edə bilərlər.",
        "Qonaq istifadəçilər saxlanılmış strategiyalar arxivinə daxil ola bilmirlər — bu funksiya üçün hesabla giriş tələb olunur.",
      ],
    },
    en: {
      question: "How do I save strategies and access them later?",
      answer: [
        "Signed-in users can save strategies to their Archive (“My Strategies”), reopen or refine them later, and discuss any saved strategy inside Ask.",
        "Saved Strategies and discussing a saved strategy require a signed-in account.",
      ],
    },
    tr: {
      question: "Stratejileri nasıl kaydeder ve daha sonra bunlara nasıl erişirim?",
      answer: [
        "Oturum açınca stratejilerini arşivine (“Stratejilerim”) kaydedebilir, daha sonra yeniden açıp iyileştirebilir ve kayıtlı herhangi bir stratejiyi Ask'te tartışabilirsin.",
        "Kayıtlı stratejilere erişmek ve bunları tartışmak için oturum açmak gerekir.",
      ],
    },
    es: {
      question: "¿Cómo guardo mis estrategias y cómo vuelvo a acceder a ellas?",
      answer: [
        "Si inicias sesión, puedes guardar estrategias en el archivo («Mis estrategias»), volver a abrirlas o mejorarlas más tarde y comentar cualquiera de ellas en Ask.",
        "Debes iniciar sesión para acceder a las estrategias guardadas y comentarlas.",
      ],
    },
    ru: {
      question: "Как сохранить стратегию и вернуться к ней позже?",
      answer: [
        "После входа в аккаунт можно сохранять стратегии в архиве («Мои стратегии»), открывать и дорабатывать их позже, а также обсуждать любую сохранённую стратегию в Ask.",
        "Чтобы открыть или обсудить сохранённую стратегию, нужно войти в аккаунт.",
      ],
    },
  },

  // ── Deep Research ────────────────────────────────────────────────────────
  {
    id: "what-is-deep-research",
    category: "deep-research",
    az: {
      question: "Dərin Araşdırma (Deep Research) nədir?",
      answer: [
        "Dərin Araşdırma mürəkkəb mövzular üzrə çoxsaylı etibarlı veb mənbələrini toplayıb sintez edən, arxa fonda işləyən əhatəli araşdırma rejimidir.",
        "Bu funksiya qeydiyyatlı istifadəçilər üçün əlçatandır və GPT-6.2 Sol modeli ilə işləyir.",
      ],
    },
    en: {
      question: "What is Deep Research?",
      answer: [
        "Deep Research is an in-depth, background research mode that gathers and synthesizes information from multiple credible web sources into a structured report.",
        "It is available to signed-in users and is powered by GPT-6.2 Sol.",
      ],
    },
    tr: {
      question: "Deep Research nedir?",
      answer: [
        "Deep Research, arka planda kapsamlı araştırma yaparak çeşitli güvenilir web kaynaklarından bilgi toplayan ve bunları düzenli bir raporda bir araya getiren bir moddur.",
        "Oturum açan kullanıcılar için sunulur ve GPT-6.2 Sol ile çalışır.",
      ],
    },
    es: {
      question: "¿Qué es Deep Research?",
      answer: [
        "Deep Research es un modo de investigación en profundidad que trabaja en segundo plano. Recopila y sintetiza información de varias fuentes web confiables en un informe estructurado.",
        "Está disponible para quienes inician sesión y utiliza GPT-6.2 Sol.",
      ],
    },
    ru: {
      question: "Что такое Deep Research?",
      answer: [
        "Deep Research — режим углублённого исследования, который в фоновом режиме собирает информацию из нескольких надёжных веб-источников и обобщает её в структурированном отчёте.",
        "Режим доступен после входа в аккаунт и работает на модели GPT-6.2 Sol.",
      ],
    },
  },
  {
    id: "deep-research-how-it-works",
    category: "deep-research",
    az: {
      question: "Dərin Araşdırma zamanı gözləmək məcburidirmi?",
      answer: [
        "Xeyr. Dərin Araşdırma arxa fonda icra olunur — sorğunu başlatdıqdan sonra digər bölmələrə keçə və ya səhifəyə sonradan qayıdaraq nəticəni izləyə bilərsiniz.",
        "Hər hesabda eyni anda yalnız bir Dərin Araşdırma tapşırığı aktiv ola bilər.",
      ],
    },
    en: {
      question: "Do I have to stay on the page while Deep Research runs?",
      answer: [
        "No. Deep Research runs in the background, so you can switch views or come back later to check progress and read the finished report.",
        "Each account can run one active Deep Research task at a time.",
      ],
    },
    tr: {
      question: "Deep Research çalışırken sayfada kalmam gerekir mi?",
      answer: [
        "Hayır. Deep Research arka planda çalışır. Görünüm değiştirebilir veya ilerlemeyi kontrol edip biten raporu okumak için daha sonra dönebilirsin.",
        "Her hesap aynı anda tek bir etkin Deep Research görevi çalıştırabilir.",
      ],
    },
    es: {
      question: "¿Tengo que permanecer en la página mientras se ejecuta Deep Research?",
      answer: [
        "No. Deep Research se ejecuta en segundo plano, así que puedes cambiar de vista o volver después para consultar el progreso y leer el informe final.",
        "Cada cuenta puede tener una sola tarea de Deep Research activa a la vez.",
      ],
    },
    ru: {
      question: "Нужно ли оставаться на странице во время работы Deep Research?",
      answer: [
        "Нет. Deep Research работает в фоне, поэтому можно перейти в другой раздел или вернуться позже, чтобы проверить ход исследования и прочитать готовый отчёт.",
        "В каждом аккаунте одновременно может выполняться одна задача Deep Research.",
      ],
    },
  },
  {
    id: "deep-research-sources",
    category: "deep-research",
    az: {
      question: "Dərin Araşdırmada mənbələr necə seçilir?",
      answer: [
        "Helmer araşdırma zamanı yüksək etibarlılıqlı analitik, rəsmi və elmi mənbələrə üstünlük verir, aşağı keyfiyyətli və ya etibarsız saytları süzgəcdən keçirir.",
        "Qeyd: artıq veb axtarışına əsaslanan mövcud nəticəni yeni Dərin Araşdırma sorğusuna kontekst kimi ötürmək mümkün deyil.",
      ],
    },
    en: {
      question: "How are sources selected in Deep Research?",
      answer: [
        "Deep Research prioritizes high-signal publications, official filings, and research domains while filtering out low-quality sources.",
        "Note that existing content already grounded in web search cannot be passed as input context into a new Deep Research run.",
      ],
    },
    tr: {
      question: "Deep Research kaynakları nasıl seçer?",
      answer: [
        "Deep Research düşük kaliteli kaynakları elerken bilgi değeri yüksek yayınlara, resmî belgelere ve araştırma sitelerine öncelik verir.",
        "Daha önce web aramasına dayalı olarak üretilmiş içerikler, yeni bir Deep Research çalışmasına girdi bağlamı olarak aktarılamaz.",
      ],
    },
    es: {
      question: "¿Cómo se eligen las fuentes en Deep Research?",
      answer: [
        "Deep Research da prioridad a las publicaciones de alto valor informativo, los documentos oficiales y los sitios de investigación. También descarta fuentes de baja calidad.",
        "El contenido que ya se generó a partir de una búsqueda web no se puede usar como contexto de entrada en una nueva investigación de Deep Research.",
      ],
    },
    ru: {
      question: "Как Deep Research выбирает источники?",
      answer: [
        "Deep Research отдаёт предпочтение содержательным публикациям, официальным документам и исследовательским ресурсам, отсеивая источники низкого качества.",
        "Материалы, уже созданные на основе веб-поиска, нельзя передавать в качестве исходного контекста для нового исследования Deep Research.",
      ],
    },
  },

  // ── Planner ──────────────────────────────────────────────────────────────
  {
    id: "what-is-planner",
    category: "planner",
    az: {
      question: "Planlaşdırıcı (Planner) nə işə yarayır?",
      answer: [
        "Planlaşdırıcı strategiyalarınızdan çıxan addımları və ya öz əlavə etdiyiniz işləri konkret tapşırıqlar kimi idarə etməyə imkan verir.",
        "Bu bölmə qeydiyyatlı istifadəçilər üçün əlçatandır.",
      ],
    },
    en: {
      question: "What does Planner do?",
      answer: [
        "Planner helps you turn strategy next steps — or your own action items — into organized, trackable tasks.",
        "Planner Tasks is available to signed-in users.",
      ],
    },
    tr: {
      question: "Planner ne işe yarar?",
      answer: [
        "Planner, stratejinin sonraki adımlarını veya kendi yapılacaklar listeni düzenli ve izlenebilir görevlere dönüştürmene yardımcı olur.",
        "Planner görevleri oturum açan kullanıcılar tarafından kullanılabilir.",
      ],
    },
    es: {
      question: "¿Para qué sirve Planner?",
      answer: [
        "Planner te ayuda a convertir los próximos pasos de una estrategia o tus propias acciones pendientes en tareas organizadas que puedes seguir.",
        "Las tareas de Planner están disponibles para quienes inician sesión.",
      ],
    },
    ru: {
      question: "Для чего нужен Planner?",
      answer: [
        "Planner помогает превратить следующие шаги стратегии или ваши собственные планы в упорядоченные задачи и отслеживать их выполнение.",
        "Задачи Planner доступны после входа в аккаунт.",
      ],
    },
  },
  {
    id: "planner-features",
    category: "planner",
    az: {
      question: "Planlaşdırıcıda tapşırıqlarla hansı əməliyyatları edə bilərəm?",
      answer: [
        "Tapşırıqları əl ilə əlavə edə və ya Build strategiyasından birbaşa köçürə, statuslarını (ediləcək, icrada, tamamlandı), prioritet səviyyəsini, zaman çərçivəsini və qeydləri yeniləyə bilərsiniz.",
        "Həmçinin tapşırıqları AI ilə ümumiləşdirmək və yenidən prioritetləşdirmək mümkündür.",
      ],
    },
    en: {
      question: "What can I do with tasks in Planner?",
      answer: [
        "You can add tasks manually or send them directly from a Build strategy, update their status (to-do, in progress, completed), set priorities, timeframes, and personal notes.",
        "You can also use built-in AI actions to summarize or re-prioritize your tasks.",
      ],
    },
    tr: {
      question: "Planner'da görevlerle neler yapabilirim?",
      answer: [
        "Görevleri elle ekleyebilir veya Build stratejisinden doğrudan gönderebilirsin. Durumlarını (yapılacak, sürüyor, tamamlandı) güncelleyebilir, öncelik ve süre belirleyip kişisel not ekleyebilirsin.",
        "Yerleşik yapay zekâ araçlarıyla görevlerini özetleyebilir veya önceliklerini yeniden belirleyebilirsin.",
      ],
    },
    es: {
      question: "¿Qué puedo hacer con las tareas en Planner?",
      answer: [
        "Puedes añadir tareas manualmente o enviarlas desde una estrategia de Build, actualizar su estado (pendiente, en curso o completada), asignar prioridades y plazos y añadir notas personales.",
        "También puedes usar las funciones de IA integradas para resumir las tareas o reorganizar sus prioridades.",
      ],
    },
    ru: {
      question: "Что можно делать с задачами в Planner?",
      answer: [
        "Задачи можно добавлять вручную или отправлять прямо из стратегии Build. Можно менять статус («К выполнению», «В работе», «Выполнено»), задавать приоритеты и сроки, добавлять личные заметки.",
        "Встроенные функции ИИ помогают кратко изложить задачи или пересмотреть их приоритеты.",
      ],
    },
  },

  // ── Split View ───────────────────────────────────────────────────────────
  {
    id: "what-is-split-view",
    category: "split-view",
    az: {
      question: "Split View nədir və nə zaman faydalıdır?",
      answer: [
        "Split View qeydiyyatlı istifadəçilərə Ask və Build rejimlərini eyni iş sahəsində yanaşı istifadə etməyə imkan verir (kiçik ekranlarda isə iki bölmə arasında sürətli keçid təqdim edir).",
        "Bu rejimdə Ask hazırda açıq olan Build strategiyası ilə əlaqələndirilir — beləliklə, strategiya hazırlanarkən onun cari mərhələsi və ya təxmini hazır olma vaxtı barədə soruşa, yaxud hazır bölmələri dərhal müzakirə edə bilərsiniz.",
      ],
    },
    en: {
      question: "What is Split View and when should I use it?",
      answer: [
        "Split View lets signed-in users work with Ask and Build side by side in the same workspace (or switch quickly between the two tabs on narrower screens).",
        "Ask stays linked to your active Build strategy so you can ask about its current status or estimated completion time while it is running, or discuss specific sections once it is ready.",
      ],
    },
    tr: {
      question: "Split View nedir ve ne zaman kullanmalıyım?",
      answer: [
        "Split View, oturum açan kullanıcıların Ask ve Build ile aynı çalışma alanında yan yana çalışmasını sağlar. Daha dar ekranlarda iki sekme arasında hızlıca geçiş yapabilirsin.",
        "Ask etkin Build stratejine bağlı kalır. İşlem sürerken durumu veya tahmini bitiş zamanını sorabilir, strateji hazır olduğunda belirli bölümleri tartışabilirsin.",
      ],
    },
    es: {
      question: "¿Qué es Split View y cuándo conviene usarlo?",
      answer: [
        "Si inicias sesión, Split View te permite trabajar con Ask y Build en paralelo en el mismo espacio de trabajo. En pantallas más estrechas puedes alternar rápidamente entre las dos pestañas.",
        "Ask permanece vinculado a la estrategia activa de Build. Puedes preguntar por su estado o la hora estimada de finalización mientras se genera y comentar secciones específicas cuando esté lista.",
      ],
    },
    ru: {
      question: "Что такое Split View и когда им пользоваться?",
      answer: [
        "После входа в аккаунт Split View позволяет открыть Ask и Build рядом в одном рабочем пространстве. На узком экране можно быстро переключаться между двумя вкладками.",
        "Ask сохраняет связь с активной стратегией Build. Пока она создаётся, можно спросить о статусе или примерном времени завершения, а затем обсудить отдельные разделы.",
      ],
    },
  },
  {
    id: "split-view-editing-and-model",
    category: "split-view",
    az: {
      question: "Split View-da Ask strategiyanı birbaşa dəyişdirə bilərmi?",
      answer: [
        "Xeyr. Split View-dakı Ask söhbəti əlaqəli Build strategiyasını oxumaq və müzakirə etmək üçündür; strategiyanın özündə dəyişikliklər Build tərəfində aparılır.",
        "Split View açıq olduqda Ask yan-yana sürətli işləmə üçün avtomatik model seçimindən (Auto) istifadə edir.",
      ],
    },
    en: {
      question: "Can Ask directly edit my strategy in Split View?",
      answer: [
        "No. Ask in Split View has read-only context of your linked Build strategy so you can review and discuss it, while any actual edits or refinements are made in Build.",
        "While Split View is open, Ask uses automatic model selection (Auto) tuned for responsive side-by-side discussion.",
      ],
    },
    tr: {
      question: "Split View'da Ask stratejimi doğrudan düzenleyebilir mi?",
      answer: [
        "Hayır. Split View'da Ask, bağlantılı Build stratejine yalnızca okuma amacıyla erişir. Stratejiyi inceleyip tartışabilirsin. Tüm düzenlemeler ve iyileştirmeler Build'de yapılır.",
        "Split View açıkken Ask hızlı ve kesintisiz bir görüşme için otomatik model seçimini (Auto) kullanır.",
      ],
    },
    es: {
      question: "¿Puede Ask editar directamente mi estrategia en Split View?",
      answer: [
        "No. En Split View, Ask solo tiene acceso de lectura al contexto de la estrategia vinculada de Build para que puedas revisarla y comentarla. Los cambios y las mejoras se hacen en Build.",
        "Mientras Split View está abierto, Ask usa la selección automática de modelo (Auto), ajustada para mantener una conversación ágil en paralelo.",
      ],
    },
    ru: {
      question: "Может ли Ask напрямую редактировать стратегию в Split View?",
      answer: [
        "Нет. В Split View у Ask есть доступ к контексту связанной стратегии Build только для чтения. Стратегию можно просматривать и обсуждать, а изменения и доработки вносятся в Build.",
        "Пока открыт Split View, в Ask действует автоматический выбор модели (Auto), настроенный на быстрый диалог при параллельной работе.",
      ],
    },
  },

  // ── Models & Reasoning ───────────────────────────────────────────────────
  {
    id: "available-models",
    category: "models-reasoning",
    az: {
      question: "Helmer-də hansı modellər mövcuddur?",
      answer: [
        "Ask rejimində standart olaraq GPT-6.1 Terra istifadə olunur; qeydiyyatlı istifadəçilər əlavə olaraq GPT-6.2 Sol modelini seçə bilərlər.",
        "Build rejimində tapşırığın mürəkkəbliyinə avtomatik uyğunlaşan Auto rejimi və qeydiyyatlı istifadəçilər üçün daha mürəkkəb strategiyalara yönəlmiş GPT-6.3 Astra mövcuddur. Dərin Araşdırma isə GPT-6.2 Sol ilə işləyir.",
      ],
    },
    en: {
      question: "Which models are available in Helmer?",
      answer: [
        "In Ask, GPT-6.1 Terra is the standard model, and signed-in users can also select GPT-6.2 Sol.",
        "In Build, you can use Auto (which adapts to the complexity of your brief) or, when signed in, select GPT-6.3 Astra for complex strategies. Deep Research runs on GPT-6.2 Sol.",
      ],
    },
    tr: {
      question: "Helmer'da hangi modeller var?",
      answer: [
        "Ask'in standart modeli GPT-6.1 Terra'dır. Oturum açan kullanıcılar GPT-6.2 Sol'u da seçebilir.",
        "Build'de proje özetinin karmaşıklığına uyum sağlayan Auto'yu kullanabilir veya oturum açtıktan sonra karmaşık stratejiler için GPT-6.3 Astra'yı seçebilirsin. Deep Research, GPT-6.2 Sol ile çalışır.",
      ],
    },
    es: {
      question: "¿Qué modelos están disponibles en Helmer?",
      answer: [
        "En Ask, el modelo estándar es GPT-6.1 Terra. Si inicias sesión, también puedes elegir GPT-6.2 Sol.",
        "En Build puedes usar Auto, que se adapta a la complejidad de tu descripción, o iniciar sesión y elegir GPT-6.3 Astra para estrategias complejas. Deep Research usa GPT-6.2 Sol.",
      ],
    },
    ru: {
      question: "Какие модели доступны в Helmer?",
      answer: [
        "Стандартная модель в Ask — GPT-6.1 Terra. После входа в аккаунт можно также выбрать GPT-6.2 Sol.",
        "В Build доступен режим Auto, который учитывает сложность задания. После входа в аккаунт для сложных стратегий можно выбрать GPT-6.3 Astra. Deep Research работает на GPT-6.2 Sol.",
      ],
    },
  },
  {
    id: "reasoning-effort-levels",
    category: "models-reasoning",
    az: {
      question: "Düşünmə səviyyəsi (Effort / Thinking) nəyi dəyişir?",
      answer: [
        "Düşünmə səviyyəsi cavabın sürəti ilə analitik dərinliyi arasında balansı tənzimləyir.",
        "Ask rejimində Instant, Fast, Balanced və Deep səviyyələri mövcuddur (GPT-6.2 Sol seçildikdə minimum səviyyə Fast olur; Thinking funksiyası hesabla giriş tələb edir). Build rejimində isə GPT-6.3 Astra üçün Orta (Medium), Yüksək (High) və Çox yüksək (Extra high) səviyyələri seçilə bilər.",
      ],
    },
    en: {
      question: "What does the reasoning effort (Thinking) setting control?",
      answer: [
        "Reasoning effort lets you balance response speed against deeper analysis.",
        "In Ask, you can choose between Instant, Fast, Balanced, and Deep (GPT-6.2 Sol starts at Fast, and Ask Thinking requires signing in). In Build, GPT-6.3 Astra supports Medium, High, and Extra high effort.",
      ],
    },
    tr: {
      question: "Düşünme düzeyi (Thinking) ayarı neyi kontrol eder?",
      answer: [
        "Düşünme düzeyi, yanıt hızı ile analiz derinliği arasında denge kurmanı sağlar.",
        "Ask'te Anında, Hızlı, Dengeli ve Derin düzeyleri arasından seçim yapabilirsin. GPT-6.2 Sol, Hızlı düzeyinden başlar ve Ask'te Thinking için oturum açman gerekir. Build'de GPT-6.3 Astra, Orta, Yüksek ve Çok yüksek düzeylerini destekler.",
      ],
    },
    es: {
      question: "¿Qué controla el nivel de razonamiento (Thinking)?",
      answer: [
        "El nivel de razonamiento permite equilibrar la velocidad de respuesta y la profundidad del análisis.",
        "En Ask puedes elegir entre Instantáneo, Rápido, Equilibrado y Profundo. GPT-6.2 Sol parte de Rápido y debes iniciar sesión para usar Thinking en Ask. En Build, GPT-6.3 Astra admite los niveles Medio, Alto y Muy alto.",
      ],
    },
    ru: {
      question: "На что влияет уровень рассуждения (Thinking)?",
      answer: [
        "Уровень рассуждения позволяет выбирать баланс между скоростью ответа и глубиной анализа.",
        "В Ask доступны уровни «Мгновенный», «Быстрый», «Сбалансированный» и «Глубокий». Для GPT-6.2 Sol минимальный уровень — «Быстрый». Чтобы использовать Thinking в Ask, нужно войти в аккаунт. В Build модель GPT-6.3 Astra поддерживает уровни «Средний», «Высокий» и «Очень высокий».",
      ],
    },
  },
  {
    id: "why-auto-or-fallback",
    category: "models-reasoning",
    az: {
      question: "Nə üçün Build bəzən GPT-6.3 Astra əvəzinə Auto ilə davam edir?",
      answer: [
        "GPT-6.3 Astra yüksək hesablama resursları tələb etdiyi üçün hesab üzrə hər 30 dəqiqədə maksimum 3 istifadə limiti və yüklənmə qoruması tətbiq olunur.",
        "Bu limit dolduqda və ya model müvəqqəti yüksək yük altında olduqda işinizin dayanmaması üçün Build avtomatik olaraq Auto rejimi ilə davam edir.",
      ],
    },
    en: {
      question: "Why does Build sometimes continue with Auto instead of GPT-6.3 Astra?",
      answer: [
        "Because GPT-6.3 Astra is designed for heavy strategic workloads, direct usage is capped at 3 runs per rolling 30-minute window per account and protected against high load.",
        "If that allowance is reached or the model is under heavy load, Build automatically continues with Auto so your work is not interrupted.",
      ],
    },
    tr: {
      question: "Build neden bazen GPT-6.3 Astra yerine Auto ile devam eder?",
      answer: [
        "GPT-6.3 Astra yoğun strateji çalışmaları için tasarlanmıştır. Doğrudan kullanım, her hesap için son 30 dakikada 3 çalıştırmayla sınırlıdır ve aşırı yüke karşı korunur.",
        "Bu sınıra ulaşıldığında veya model çok yoğun olduğunda Build, çalışman kesintiye uğramasın diye otomatik olarak Auto ile devam eder.",
      ],
    },
    es: {
      question: "¿Por qué a veces Build continúa con Auto en lugar de GPT-6.3 Astra?",
      answer: [
        "GPT-6.3 Astra está diseñado para trabajos estratégicos exigentes. Su uso directo se limita a 3 ejecuciones por cuenta en cualquier periodo de 30 minutos y está protegido frente a la sobrecarga.",
        "Si alcanzas ese límite o el modelo tiene mucha demanda, Build continúa automáticamente con Auto para que tu trabajo no se interrumpa.",
      ],
    },
    ru: {
      question: "Почему Build иногда продолжает работу в режиме Auto вместо GPT-6.3 Astra?",
      answer: [
        "Модель GPT-6.3 Astra рассчитана на ресурсоёмкие стратегические задачи. Для защиты от перегрузки в каждом аккаунте доступно до 3 прямых запусков за любые 30 минут.",
        "Если лимит исчерпан или модель сильно загружена, Build автоматически продолжает работу в режиме Auto, чтобы не прерывать процесс.",
      ],
    },
  },

  // ── Background Execution ─────────────────────────────────────────────────
  {
    id: "how-background-execution-works",
    category: "background-execution",
    az: {
      question: "Arxa fonda icra necə işləyir? Səhifəni bağlasam nə baş verir?",
      answer: [
        "Qeydiyyatlı istifadəçilər üçün Build və Dərin Araşdırma tapşırıqları arxa fonda davam edə bilir. Başqa bölməyə keçsəniz, səhifəni yeniləsəniz və ya brauzer tabını bağlasanız belə proses dayanmır.",
        "Qayıtdıqda aktiv tapşırığın gedişatını yenidən görə və ya istəsəniz onu özünüz dayandıra bilərsiniz.",
      ],
    },
    en: {
      question: "How does background execution work if I leave or close the tab?",
      answer: [
        "For signed-in users, Build and Deep Research tasks can continue running in the background even if you switch views, refresh the page, or close the browser tab.",
        "When you return, Helmer reconnects to the active task so you can track its progress, view the finished output, or cancel it explicitly.",
      ],
    },
    tr: {
      question: "Sekmeden ayrılırsam veya sekmeyi kapatırsam arka planda çalışma nasıl işler?",
      answer: [
        "Oturum açtıysan görünüm değiştirsen, sayfayı yenilesen veya tarayıcı sekmesini kapatsan bile Build ve Deep Research görevlerin arka planda devam edebilir.",
        "Geri döndüğünde Helmer etkin göreve yeniden bağlanır. İlerlemeyi izleyebilir, tamamlanan sonucu görebilir veya görevi kendin iptal edebilirsin.",
      ],
    },
    es: {
      question: "¿Cómo funciona la ejecución en segundo plano si salgo de la pestaña o la cierro?",
      answer: [
        "Si iniciaste sesión, las tareas de Build y Deep Research pueden seguir en segundo plano aunque cambies de vista, actualices la página o cierres la pestaña del navegador.",
        "Cuando regresas, Helmer se vuelve a conectar a la tarea activa para que puedas consultar el progreso, ver el resultado final o cancelarla de forma explícita.",
      ],
    },
    ru: {
      question: "Как работает фоновое выполнение, если уйти со вкладки или закрыть её?",
      answer: [
        "После входа в аккаунт задачи Build и Deep Research могут продолжать работу в фоне, даже если вы перейдёте в другой раздел, обновите страницу или закроете вкладку браузера.",
        "Когда вы вернётесь, Helmer снова подключится к активной задаче. Вы сможете проверить ход работы, посмотреть результат или отменить задачу вручную.",
      ],
    },
  },
  {
    id: "background-concurrency-limits",
    category: "background-execution",
    az: {
      question: "Eyni anda neçə arxa fon tapşırığı icra edə bilərəm?",
      answer: [
        "Hər hesab eyni anda arxa fonda maksimum 1 Build və 1 Dərin Araşdırma tapşırığı icra edə bilər.",
        "Ümumilikdə isə Build və Dərin Araşdırma üzrə saatda maksimum 8 arxa fon tapşırığı (hərəkətli 1 saatlıq pəncərədə) icra etmək mümkündür.",
      ],
    },
    en: {
      question: "How many background tasks can I run at the same time?",
      answer: [
        "Each account can run up to 1 active Build task and 1 active Deep Research task in the background at the same time.",
        "Across both Build and Deep Research combined, accounts can run up to 8 background tasks per rolling hour.",
      ],
    },
    tr: {
      question: "Aynı anda kaç görevi arka planda çalıştırabilirim?",
      answer: [
        "Her hesap arka planda aynı anda en fazla 1 Build ve 1 Deep Research görevi çalıştırabilir.",
        "Herhangi bir 60 dakikalık dönemde Build ve Deep Research için toplam en fazla 8 arka plan görevi çalıştırabilirsin.",
      ],
    },
    es: {
      question: "¿Cuántas tareas puedo ejecutar en segundo plano a la vez?",
      answer: [
        "Cada cuenta puede tener hasta 1 tarea de Build y 1 de Deep Research activas en segundo plano al mismo tiempo.",
        "El límite combinado de Build y Deep Research es de 8 tareas en segundo plano por cuenta en cualquier periodo de 60 minutos.",
      ],
    },
    ru: {
      question: "Сколько фоновых задач можно выполнять одновременно?",
      answer: [
        "В одном аккаунте в фоне могут одновременно выполняться не более 1 задачи Build и 1 задачи Deep Research.",
        "Для Build и Deep Research действует общий лимит в 8 фоновых задач на аккаунт за любые 60 минут.",
      ],
    },
  },

  // ── Usage & Limits ───────────────────────────────────────────────────────
  {
    id: "guest-vs-account-limits",
    category: "usage-limits",
    az: {
      question: "Qonaq və qeydiyyatlı istifadəçilər arasında istifadə fərqləri nələrdir?",
      answer: [
        "Qonaqlar standart Ask və Build modellərindən sabit gündəlik mesaj sayı olmadan istifadə edə bilərlər, lakin qonaq söhbətləri və strategiya qaralamaları 7 gün saxlanılır və maksimum 10 söhbət / 10 strategiya ilə məhdudlaşır.",
        "Qeydiyyatlı istifadəçilər isə saxlanılmış strategiyalara, fayl yükləməyə, Ask Thinking-ə, Planlaşdırıcıya, Dərin Araşdırmaya, Split View-a, paralel Ask söhbətlərinə və GPT-6.2 Sol / GPT-6.3 Astra modellərinə çıxış əldə edirlər.",
      ],
    },
    en: {
      question: "What is the difference between guest access and a signed-in account?",
      answer: [
        "Guests can use standard Ask and Build models without a fixed daily message count, subject to fair-use rate limits. Guest chats and drafts are kept for up to 7 days and capped at 10 chats and 10 strategies.",
        "Signed-in users unlock Saved Strategies, file uploads, Ask Thinking, Planner, Deep Research, Split View, parallel Ask chats, and GPT-6.2 Sol / GPT-6.3 Astra.",
      ],
    },
    tr: {
      question: "Misafir erişimi ile hesapla oturum açma arasındaki fark nedir?",
      answer: [
        "Misafirler, adil kullanım hız sınırlarına uyarak standart Ask ve Build modellerini sabit bir günlük mesaj kotası olmadan kullanabilir. Misafir sohbetleri ve taslakları en fazla 7 gün tutulur. Sınır 10 sohbet ve 10 stratejidir.",
        "Oturum açınca kayıtlı stratejiler, dosya yükleme, Ask Thinking, Planner, Deep Research, Split View, paralel Ask sohbetleri ve GPT-6.2 Sol ile GPT-6.3 Astra kullanılabilir.",
      ],
    },
    es: {
      question: "¿Qué diferencia hay entre usar Helmer como invitado e iniciar sesión?",
      answer: [
        "Los invitados pueden usar los modelos estándar de Ask y Build sin una cantidad fija de mensajes diarios, con límites de frecuencia para garantizar el uso equitativo. Se conservan hasta 10 chats y 10 estrategias en borrador durante un máximo de 7 días.",
        "Al iniciar sesión puedes acceder a estrategias guardadas, subir archivos y usar Thinking en Ask, Planner, Deep Research, Split View, chats paralelos de Ask, GPT-6.2 Sol y GPT-6.3 Astra.",
      ],
    },
    ru: {
      question: "Чем гостевой доступ отличается от работы с аккаунтом?",
      answer: [
        "Гости могут пользоваться стандартными моделями Ask и Build без фиксированного дневного лимита сообщений. Действуют ограничения частоты запросов для справедливого доступа. Гостевые чаты и черновики хранятся до 7 дней. Лимит составляет 10 чатов и 10 стратегий.",
        "После входа в аккаунт доступны сохранённые стратегии, загрузка файлов, Thinking в Ask, Planner, Deep Research, Split View, параллельные чаты Ask и модели GPT-6.2 Sol и GPT-6.3 Astra.",
      ],
    },
  },
  {
    id: "rate-and-capacity-limits",
    category: "usage-limits",
    az: {
      question: "Hansı sorğu sürəti və istifadə limitləri tətbiq olunur?",
      answer: [
        "Platformanın sabit işləməsi üçün qeydiyyatlı Ask sorğularında hesab üzrə dəqiqədə maksimum 15 sorğu limiti tətbiq edilir (eyni söhbətdə bir anda bir cavab yaradılır, lakin ayrı-ayrı söhbətlərdə paralel işləmək olar).",
        "Arxa fon Build və Dərin Araşdırma tapşırıqları saatda cəmi 8 tapşırıq, birbaşa GPT-6.3 Astra seçimi isə 30 dəqiqədə 3 istifadə ilə məhdudlaşır. Bundan əlavə, sui-istifadənin qarşısını almaq üçün gündəlik ədalətli istifadə limitləri mövcuddur.",
      ],
    },
    en: {
      question: "What rate and capacity limits apply?",
      answer: [
        "To keep the platform reliable, signed-in Ask requests are limited to 15 submissions per minute per account (one active generation per chat, with parallel runs supported across separate chats).",
        "Background Build and Deep Research share a rolling limit of 8 tasks per hour, and direct GPT-6.3 Astra Build usage is limited to 3 runs per 30 minutes before continuing with Auto. Fair-use daily budgets and IP abuse protections also apply.",
      ],
    },
    tr: {
      question: "Hangi hız ve kapasite sınırları uygulanır?",
      answer: [
        "Platformun güvenilir çalışması için oturum açan hesaplarda Ask dakikada 15 istekle sınırlıdır. Her sohbette aynı anda bir yanıt oluşturulabilir, ayrı sohbetlerde paralel çalışılabilir.",
        "Arka plandaki Build ve Deep Research görevlerinde toplam sınır son 60 dakikada 8 görevdir. Build'de GPT-6.3 Astra doğrudan 30 dakikada 3 kez çalıştırılabilir, ardından Auto ile devam edilir. Adil kullanım için günlük bütçeler ve IP tabanlı kötüye kullanım önlemleri de geçerlidir.",
      ],
    },
    es: {
      question: "¿Qué límites de frecuencia y capacidad se aplican?",
      answer: [
        "Para mantener la estabilidad de la plataforma, al iniciar sesión puedes enviar hasta 15 solicitudes de Ask por minuto por cuenta. Cada chat puede generar una respuesta a la vez y puedes trabajar en paralelo en chats distintos.",
        "Build y Deep Research comparten un límite de 8 tareas en segundo plano en cualquier periodo de 60 minutos. El uso directo de GPT-6.3 Astra en Build se limita a 3 ejecuciones en 30 minutos antes de continuar con Auto. También se aplican presupuestos diarios de uso equitativo y medidas contra el abuso por dirección IP.",
      ],
    },
    ru: {
      question: "Какие действуют ограничения частоты запросов и нагрузки?",
      answer: [
        "Для стабильной работы платформы после входа в аккаунт можно отправлять до 15 запросов Ask в минуту на аккаунт. В каждом чате одновременно создаётся один ответ, но в разных чатах можно работать параллельно.",
        "В Build и Deep Research вместе можно запустить до 8 фоновых задач за любые 60 минут. В Build доступно до 3 прямых запусков GPT-6.3 Astra за 30 минут, затем работа продолжается в режиме Auto. Также действуют дневные бюджеты для справедливого доступа и защита от злоупотреблений по IP-адресу.",
      ],
    },
  },

  // ── Privacy & Security ───────────────────────────────────────────────────
  {
    id: "model-improvement-privacy",
    category: "privacy-security",
    az: {
      question: "Yazdıqlarım modelin təkmilləşdirilməsi üçün istifadə olunurmu?",
      answer: [
        "Bu seçimə özünüz nəzarət edirsiniz. Qeydiyyatlı istifadəçilər Parametrlər bölməsində modelin təkmilləşdirilməsi seçimini söndürə bilərlər — bu halda sorğularınız və cavablarınız təkmilləşdirmə məqsədilə saxlanılmır.",
        "Bundan əlavə, canlı veb axtarışına əsaslanan cavablar heç vaxt modelin təkmilləşdirilməsi dövrələrinə ötürülmür.",
      ],
    },
    en: {
      question: "Are my prompts and outputs used to improve models?",
      answer: [
        "You control this setting. Signed-in users can turn off Model Improvement in Settings — when turned off, your prompts and outputs are not retained for improvement or content telemetry.",
        "In addition, responses grounded with live web search are never sent to model improvement or learning loops.",
      ],
    },
    tr: {
      question: "İstemlerim ve çıktılarım modelleri iyileştirmek için kullanılıyor mu?",
      answer: [
        "Bu ayar senin kontrolünde. Oturum açan kullanıcılar Ayarlar'da model iyileştirmeyi kapatabilir. Kapalıyken istemlerin ve çıktıların iyileştirme veya içerik telemetrisi için saklanmaz.",
        "Canlı web aramasına dayalı yanıtlar hiçbir zaman model iyileştirme veya öğrenme süreçlerine gönderilmez.",
      ],
    },
    es: {
      question: "¿Se usan mis instrucciones y resultados para mejorar los modelos?",
      answer: [
        "Tú controlas esta opción. Si inicias sesión, puedes desactivar la mejora de modelos en Configuración. Al desactivarla, no se conservan tus instrucciones ni los resultados para mejorar los modelos ni para la telemetría de contenido.",
        "Las respuestas basadas en búsquedas web en tiempo real nunca se envían a los procesos de mejora de modelos ni a los ciclos de aprendizaje.",
      ],
    },
    ru: {
      question: "Используются ли мои запросы и результаты для улучшения моделей?",
      answer: [
        "Вы сами управляете этим параметром. После входа в аккаунт можно отключить улучшение моделей в настройках. Тогда ваши запросы и результаты не будут сохраняться для улучшения моделей или сбора телеметрии о содержимом.",
        "Ответы на основе веб-поиска в реальном времени никогда не передаются в процессы улучшения или обучения моделей.",
      ],
    },
  },
  {
    id: "data-retention",
    category: "privacy-security",
    az: {
      question: "Söhbətlərim və veb axtarışına əsaslanan nəticələr nə qədər saxlanılır?",
      answer: [
        "Qonaq sessiyalarında yaradılan qeydlər 7 gün sonra avtomatik silinir.",
        "Qeydiyyatlı hesablarda canlı veb axtarışı ilə zənginləşdirilmiş söhbət cavabları və strategiyalar maksimum 2 il saxlanılır və bu müddətdən sonra avtomatik təmizlənir. Ətraflı məlumat üçün /privacy səhifəsinə baxa bilərsiniz.",
      ],
    },
    en: {
      question: "How long are my chats and web-grounded results retained?",
      answer: [
        "Records created during guest sessions are automatically removed after 7 days.",
        "For signed-in accounts, web-grounded chat turns and strategies are retained for a maximum of 2 years and are automatically pruned afterward. See our /privacy for details.",
      ],
    },
    tr: {
      question: "Sohbetlerim ve web kaynaklarına dayalı sonuçlarım ne kadar süreyle saklanır?",
      answer: [
        "Misafir oturumlarında oluşturulan kayıtlar 7 gün sonra otomatik olarak silinir.",
        "Oturum açan kullanıcıların web kaynaklarına dayalı sohbet mesajları ve stratejileri en fazla 2 yıl saklanır ve ardından otomatik olarak silinir. Ayrıntılar için /privacy sayfasına bakabilirsin.",
      ],
    },
    es: {
      question: "¿Cuánto tiempo se conservan mis chats y los resultados basados en fuentes web?",
      answer: [
        "Los registros de las sesiones de invitados se eliminan automáticamente después de 7 días.",
        "En las cuentas con sesión iniciada, los intercambios de chat y las estrategias basados en fuentes web se conservan un máximo de 2 años y luego se eliminan automáticamente. Para más información, consulta nuestra /privacy.",
      ],
    },
    ru: {
      question: "Как долго хранятся чаты и результаты на основе веб-источников?",
      answer: [
        "Записи, созданные в гостевых сеансах, автоматически удаляются через 7 дней.",
        "В аккаунтах пользователей сообщения чата и стратегии, основанные на веб-источниках, хранятся не более 2 лет, а затем автоматически удаляются. Подробнее об этом — в документе «/privacy».",
      ],
    },
  },
  {
    id: "google-signin-permissions",
    category: "privacy-security",
    az: {
      question: "Google ilə daxil olduqda Helmer mənim Gmail və ya Google Drive fayllarıma baxa bilirmi?",
      answer: [
        "Xeyr. Standart Google (və ya Microsoft) autentifikasiyası yalnız kimliyinizi təsdiqləmək üçündür və Gmail məktublarınıza, Google Drive və ya OneDrive fayllarınıza, kontaktlarınıza və təqviminizə heç bir çıxış icazəsi yaratmır.",
      ],
    },
    en: {
      question: "If I sign in with Google, can Helmer access my Gmail or Google Drive?",
      answer: [
        "No. Standard Google (or Microsoft) sign-in is used solely for authentication and does not grant Helmer access to your Gmail messages, Google Drive or OneDrive files, contacts, calendar, or personal documents.",
      ],
    },
    tr: {
      question: "Google ile oturum açarsam Helmer Gmail veya Google Drive hesabıma erişebilir mi?",
      answer: [
        "Hayır. Google (veya Microsoft) ile standart oturum açma yalnızca kimlik doğrulama içindir. Helmer'a Gmail iletilerine, Google Drive veya OneDrive dosyalarına, kişilerine, takvimine veya kişisel belgelerine erişim sağlamaz.",
      ],
    },
    es: {
      question: "Si inicio sesión con Google, ¿puede Helmer acceder a mi Gmail o Google Drive?",
      answer: [
        "No. El inicio de sesión estándar con Google o Microsoft solo sirve para autenticarte. No permite a Helmer acceder a tus mensajes de Gmail, archivos de Google Drive o OneDrive, contactos, calendario ni documentos personales.",
      ],
    },
    ru: {
      question: "Если я войду через Google, получит ли Helmer доступ к Gmail или Google Диску?",
      answer: [
        "Нет. Стандартный вход через Google или Microsoft служит только для подтверждения личности. Он не даёт Helmer доступа к письмам Gmail, файлам Google Диска или OneDrive, контактам, календарю и личным документам.",
      ],
    },
  },
  {
    id: "account-security-measures",
    category: "privacy-security",
    az: {
      question: "Hesabım və məlumatlarım necə qorunur?",
      answer: [
        "Şifrələr müasir kriptoqrafik üsullarla qorunur və hər istifadəçinin söhbətləri, strategiyaları və tapşırıqları bir-birindən təcrid olunmuş şəkildə saxlanılır.",
        "Şifrə və ya e-poçt dəyişdirildikdə, yaxud “Bütün cihazlardan çıxış” seçildikdə digər aktiv sessiyalar dərhal etibarsız edilir. Hesabınızda icazəsiz giriş şübhəsi varsa, dərhal support@helmeros.com ünvanı ilə əlaqə saxlayın.",
      ],
    },
    en: {
      question: "How are my account and workspace data protected?",
      answer: [
        "Passwords are protected with modern cryptographic hashing, and each user's chats, strategies, and tasks are stored in isolated per-account storage.",
        "Changing your password or email, or signing out of all devices, immediately invalidates active sessions across devices. If you suspect unauthorized access, contact support@helmeros.com right away.",
      ],
    },
    tr: {
      question: "Hesabım ve çalışma alanı verilerim nasıl korunuyor?",
      answer: [
        "Parolalar modern kriptografik özetleme yöntemleriyle korunur. Her kullanıcının sohbetleri, stratejileri ve görevleri hesabına özel ayrı bir alanda saklanır.",
        "Parolanı veya e-posta adresini değiştirdiğinde ya da tüm cihazlardan çıkış yaptığında tüm cihazlardaki etkin oturumlar hemen geçersiz olur. Yetkisiz erişimden şüpheleniyorsan hemen support@helmeros.com adresine yaz.",
      ],
    },
    es: {
      question: "¿Cómo se protegen los datos de mi cuenta y mi espacio de trabajo?",
      answer: [
        "Las contraseñas se protegen con funciones criptográficas de hash modernas. Los chats, las estrategias y las tareas de cada cuenta se almacenan de forma aislada.",
        "Cambiar tu contraseña o correo electrónico, o cerrar sesión en todos los dispositivos, invalida de inmediato las sesiones activas en todos ellos. Si sospechas que alguien accedió sin autorización, escribe de inmediato a support@helmeros.com.",
      ],
    },
    ru: {
      question: "Как защищены данные моего аккаунта и рабочего пространства?",
      answer: [
        "Пароли защищены современными методами криптографического хеширования. Чаты, стратегии и задачи каждого аккаунта хранятся изолированно.",
        "Смена пароля или адреса электронной почты, а также выход на всех устройствах немедленно аннулируют активные сеансы на всех устройствах. Если вы подозреваете несанкционированный доступ, сразу напишите на support@helmeros.com.",
      ],
    },
  },

  // ── Account & Support ────────────────────────────────────────────────────
  {
    id: "minimum-age-requirement",
    category: "account-support",
    az: {
      question: "Helmer-dən istifadə etmək üçün minimum yaş tələbi varmı?",
      answer: [
        "Bəli. İstifadə Şərtlərimizə (/terms) uyğun olaraq Helmer yalnız 18 yaşına çatmış şəxslər üçün nəzərdə tutulub. 18 yaşından kiçik şəxslərin hesab yaratmasına icazə verilmir.",
      ],
    },
    en: {
      question: "Is there a minimum age requirement to use Helmer?",
      answer: [
        "Yes. Under our /terms, Helmer is intended strictly for individuals aged 18 or older. People under 18 may not create an account or use the service.",
      ],
    },
    tr: {
      question: "Helmer'ı kullanmak için yaş sınırı var mı?",
      answer: [
        "Evet. /terms uyarınca Helmer yalnızca 18 yaşını doldurmuş kişilere yöneliktir. 18 yaşından küçükler hesap oluşturamaz veya hizmeti kullanamaz.",
      ],
    },
    es: {
      question: "¿Hay una edad mínima para usar Helmer?",
      answer: [
        "Sí. Según nuestros /terms, Helmer está reservado a personas de 18 años o más. Los menores de 18 años no pueden crear una cuenta ni usar el servicio.",
      ],
    },
    ru: {
      question: "С какого возраста можно пользоваться Helmer?",
      answer: [
        "Согласно документу «/terms», сервис Helmer предназначен только для лиц от 18 лет. Лицам младше 18 лет запрещено создавать аккаунт и пользоваться сервисом.",
      ],
    },
  },
  {
    id: "signin-and-google-linking",
    category: "account-support",
    az: {
      question: "E-poçtla yaratdığım hesaba Google girişini əlavə edə bilərəmmi?",
      answer: [
        "Bəli. Təhlükəsizlik səbəbindən mövcud e-poçt hesabları Google hesabı ilə avtomatik birləşdirilmir — əvvəlcə təsdiqlənmiş hesabınıza daxil olaraq Google hesabınızı əlaqələndirə bilərsiniz.",
      ],
    },
    en: {
      question: "Can I link Google sign-in to an existing email account?",
      answer: [
        "Yes. For security, Helmer does not automatically merge unverified accounts by email — sign in to your verified account first, then link your Google account from Settings.",
      ],
    },
    tr: {
      question: "Google ile oturum açmayı mevcut e-posta hesabıma bağlayabilir miyim?",
      answer: [
        "Evet. Güvenliğin için Helmer doğrulanmamış hesapları e-posta adresine göre otomatik olarak birleştirmez. Önce doğrulanmış hesabında oturum aç, ardından Ayarlar'dan Google hesabını bağla.",
      ],
    },
    es: {
      question: "¿Puedo vincular el inicio de sesión con Google a una cuenta de correo existente?",
      answer: [
        "Sí. Por seguridad, Helmer no combina automáticamente cuentas sin verificar a partir del correo electrónico. Primero inicia sesión en tu cuenta verificada y luego vincula tu cuenta de Google desde Configuración.",
      ],
    },
    ru: {
      question: "Можно ли привязать вход через Google к существующему аккаунту с электронной почтой?",
      answer: [
        "Да. В целях безопасности Helmer не объединяет автоматически неподтверждённые аккаунты по электронной почте. Сначала войдите в подтверждённый аккаунт, затем привяжите аккаунт Google в настройках.",
      ],
    },
  },
  {
    id: "delete-account",
    category: "account-support",
    az: {
      question: "Helmer hesabımı necə silə bilərəm?",
      answer: [
        "Hesabın silinməsini Parametrlər bölməsindən və ya support@helmeros.com ünvanına yazaraq tələb edə bilərsiniz.",
        "Parametrlərdən silinmə sorğusu verdikdə hesabınız 14 günlük gözləmə müddətinə keçir — bu müddət ərzində yenidən daxil olsanız silinmə ləğv edilir. Məxfilik və silinmə müraciətləri qanunvericiliklə daha qısa müddət müəyyən edilmədikdə 30 təqvim günü ərzində icra olunur.",
      ],
    },
    en: {
      question: "How can I delete my Helmer account?",
      answer: [
        "You can request account deletion directly from Settings or by emailing support@helmeros.com.",
        "Self-service deletion starts a 14-day grace period during which signing back in cancels the deletion. Deletion and privacy requests sent to support are handled within 30 calendar days unless a shorter period is required by law.",
      ],
    },
    tr: {
      question: "Helmer hesabımı nasıl silebilirim?",
      answer: [
        "Hesabının silinmesini doğrudan Ayarlar'dan veya support@helmeros.com adresine e-posta göndererek isteyebilirsin.",
        "Silme işlemini kendin başlattığında 14 günlük bir bekleme süresi başlar. Bu sürede yeniden oturum açarsan silme işlemi iptal olur. Desteğe iletilen silme ve gizlilik talepleri, yasalar daha kısa süre gerektirmiyorsa 30 takvim günü içinde sonuçlandırılır.",
      ],
    },
    es: {
      question: "¿Cómo elimino mi cuenta de Helmer?",
      answer: [
        "Puedes solicitar la eliminación de tu cuenta desde Configuración o por correo a support@helmeros.com.",
        "Si solicitas la eliminación desde tu cuenta, se abre un plazo de 14 días. Si vuelves a iniciar sesión durante ese plazo, se cancela la eliminación. Las solicitudes de eliminación y privacidad enviadas a soporte se atienden en un plazo de 30 días naturales, salvo que la ley exija un plazo menor.",
      ],
    },
    ru: {
      question: "Как удалить аккаунт Helmer?",
      answer: [
        "Запросить удаление аккаунта можно в настройках или по электронной почте support@helmeros.com.",
        "При самостоятельном удалении начинается период ожидания в 14 дней. Если за это время вы снова войдёте в аккаунт, удаление отменится. Служба поддержки обрабатывает запросы на удаление и обращения по вопросам конфиденциальности в течение 30 календарных дней, если закон не требует более короткого срока.",
      ],
    },
  },
  {
    id: "contact-support",
    category: "account-support",
    az: {
      question: "Dəstək komandası ilə necə əlaqə saxlaya bilərəm?",
      answer: [
        "Texniki dəstək, hesab təhlükəsizliyi, məxfilik və ya hüquqi məsələlərlə bağlı bütün müraciətlərinizi support@helmeros.com elektron poçt ünvanına göndərə bilərsiniz.",
      ],
    },
    en: {
      question: "How do I contact Helmer support?",
      answer: [
        "For technical support, account security, privacy, or legal inquiries, please email us at support@helmeros.com.",
      ],
    },
    tr: {
      question: "Helmer destek ekibine nasıl ulaşabilirim?",
      answer: [
        "Teknik destek, hesap güvenliği, gizlilik veya yasal konularla ilgili soruların için support@helmeros.com adresine yazabilirsin.",
      ],
    },
    es: {
      question: "¿Cómo contacto al equipo de soporte de Helmer?",
      answer: [
        "Para consultas de soporte técnico, seguridad de la cuenta, privacidad o asuntos legales, escríbenos a support@helmeros.com.",
      ],
    },
    ru: {
      question: "Как связаться со службой поддержки Helmer?",
      answer: [
        "По вопросам технической поддержки, безопасности аккаунта, конфиденциальности или правовым вопросам напишите нам на support@helmeros.com.",
      ],
    },
  },
];
