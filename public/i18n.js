/// <reference path="../types/browser.d.ts" />
import { security } from "./locales/security.js";
import ruCore from "./locales/ru-core.js";
import ruSettings from "./locales/ru-settings.js";
import esCore from "./locales/es-core.js";
import esSettings from "./locales/es-settings.js";
import trCore from "./locales/tr-core.js";
import trSettings from "./locales/tr-settings.js";
/**
 * Helmer — Centralized Localization & Internationalization (i18n)
 * Five interface languages share the same lookup and formatting functions.
 */

import { DEFAULT_LANGUAGE, LANGUAGES, localeFor } from "./languages.js";
export { LANGUAGES, isLanguage, localeFor, nextLanguage } from "./languages.js";
import { ui } from "./locales/ui.js";
const STORAGE_KEY = "helmer_language";
const SUPPORTED_LANGUAGES = new Set(LANGUAGES);

const buildModels = Object.freeze({ auto: "Auto", astra: "GPT-6.3 Astra", neon: "Gemini 4 Neon" });

export const TRANSLATIONS = {
  az: {
    securityUi: security.az, ui: ui.az,
    buildModels,
    buildEfforts: { low: "Aşağı", medium: "Orta", high: "Yüksək", xhigh: "Çox yüksək" },
    askEfforts: { none: "Ani", low: "Sürətli", medium: "Balanslı", high: "Dərin düşüncə" },
    askEffortDescriptions: {
      none: "Ən sürətli cavab",
      low: "Sürətli və qənaətcil",
      medium: "Balanslı dərinlik",
      high: "Daha ətraflı təhlil",
    },
    memoryImport: {
      label: "Yaddaşı köçür",
      back: "Geri",
      close: "Bağla",
      returnToSummary: "Yaddaş icmalına qayıt",
      step: "Mərhələ {step} / 4",
      intro: {
        title: "Yaddaşını gətir.",
        description: "Sıfırdan başlamadan Helmer-lə davam et.",
        action: "Davam et",
      },
      paste: {
        title: "Helmer səni tanısın.",
        description: "AI köməkçindən aldığın cavabı bura yapışdır.",
        action: "Yaddaşı analiz et",
      },
      analyzing: {
        title: "Yaddaş analiz edilir…",
        description: "Helmer yadda saxlamaq istəyə biləcəyin məlumatları müəyyən edir.",
      },
      review: {
        title: "Nələri yadda saxlayaq?",
        description: "Helmer-in yadda saxlamasını istədiyin məlumatları seç.",
        action: "Seçilən məlumatları köçür",
      },
      done: {
        title: "Hər şey hazırdır.",
        description: "Daha fərdi Helmer təcrübəsi buradan başlayır.",
        action: "Bitir",
      },
      sendPrompt: "Bu mətni kopyala və hazırda istifadə etdiyin AI köməkçisinə göndər.",
      copyPrompt: "Mətni kopyala",
      copied: "Mətn kopyalandı",
      copyError: "Mətni aşağıdakı sahədən kopyala.",
      control: "Nəyin köçürüləcəyinə sən qərar verirsən.",
      placeholder: "AI cavabını bura yapışdır…",
      beforeSave: "Sən təsdiqləyənədək yaddaşa heç nə əlavə edilmir.",
      invalid: "Oxunaqlı mətn olan cavabı yapışdır.",
      tooLong: "Cavab həddən artıq uzundur. Mətni qısaldıb yenidən cəhd et.",
      excluded: "Helmer həssas məlumatları və yaddaşa aid olmayan göstərişləri çıxardı.",
      nothingFound: "Helmer yadda saxlamaq üçün uyğun məlumat tapmadı. Geri qayıt və daha dolğun cavabla cəhd et.",
      duplicate: "Yaddaşda var və ya cavabda təkrarlanır.",
      conflict: "Ziddiyyətli məlumatdır və köçürülməyəcək.",
      replaceProfile: "Seçsən, profildəki cari məlumat bununla əvəz olunacaq.",
      current: "Helmer-də hazırda saxlanılan: {value}",
      selected: "{count} məlumat seçilib",
      capacity: "Yaddaşa daha {count} qeyd əlavə edə bilərsən. Seçimi dəyiş və ya yaddaş icmalında yer aç.",
      personalize: "Helmer cavablarını yaddaşıma uyğunlaşdırsın",
      personalizeDetail: "Helmer cavablarını profilinə və yaddaşına uyğunlaşdıracaq. Bunu parametrlərdə istənilən vaxt söndürə bilərsən.",
      privacy: "Məxfilik Siyasəti",
      saving: "Köçürülür…",
      saved: "Seçdiyin məlumatlar yaddaşa köçürüldü.",
      importedOne: "1 məlumat köçürüldü",
      imported: "{count} məlumat köçürüldü",
      offline: "İnternet bağlantısı yoxdur. Qoşulub yenidən cəhd et.",
      busy: "Helmer başqa sorğunu icra edir. Sorğu bitdikdən sonra yenidən cəhd et.",
      tryLater: "Sorğu həddinə çatmısan. Bir qədər sonra yenidən cəhd et.",
      analysisError: "Helmer cavabı analiz edə bilmədi. Mətnin bu sahədə qalıb. Yenidən cəhd et.",
      saveError: "Helmer köçürməni təsdiqləyə bilmədi. Seçiminin saxlanıb-saxlanmadığını yoxlamaq üçün yenidən cəhd et.",
      reviewAgain: "Baxışın müddəti bitib və ya yaddaşın dəyişib. Hansı məlumatların hələ də yeni olduğunu görmək üçün cavabı yenidən analiz et.",
      fields: {
        brandName: "Brend",
        industry: "Fəaliyyət sahəsi",
        primaryMarket: "Bazar",
        targetAudience: "Auditoriya",
        tone: "Cavab üslubu",
        customInstructions: "Xüsusi təlimatlar",
      },
      tones: {
        professional: "Peşəkar",
        direct: "Birbaşa",
        creative: "Yaradıcı",
        executive: "İdarəetmə yönümlü",
        concise: "Yığcam",
        friendly: "Səmimi",
        data_driven: "Məlumat əsaslı",
      },
      prompt: "Helmer-ə keçirəm. Çıxışın olan söhbətlərimizi və yaddaş qeydlərini nəzərdən keçir. Yeni köməkçimin məni tanımasına kömək edəcək davamlı məlumatları ümumiləşdir. Şəxsi seçimlərimi, üstünlük verdiyim dili və ünsiyyət tərzini, üzərində işlədiyim layihələri, məqsədlərimi, vərdişlərimi və uyğun məhdudiyyətləri daxil et. Faydalı olduqda iş və biznes kontekstini də qeyd et. Hər cümlədə və ya bənddə bir konkret məlumatı sadə dillə yaz. Mənanı və vacib şərtləri qoru. Yalnız açıq şəkildə paylaşdığım məlumatlardan istifadə et. Ehtimalları, qeyri-müəyyən və köhnəlmiş məlumatları, birdəfəlik hadisələri daxil etmə. Şifrələri, API açarlarını, autentifikasiya tokenlərini, təsdiq və bərpa kodlarını, digər giriş məlumatlarını, telefon nömrələrini, dəqiq yaşayış ünvanlarını, maliyyə hesabı məlumatlarını və digər həssas şəxsi məlumatları heç vaxt paylaşma. Cavabı köçürməzdən əvvəl nəzərdən keçirə bilməyim üçün Azərbaycan dilində, təbii şəkildə yaz.",
    },
    split: {
      open: "Ask və Build-i yanaşı aç",
      openMobile: "Ask və Build-i Dual View-da aç",
      openMenu: "Split-view aç",
      openMenuMobile: "Dual View aç",
      mobileUnavailable: "Bu funksiya hazırda yalnız desktopda helmeros.com üzərindən əlçatandır. Tezliklə mobil cihazlarda da istifadəyə veriləcək.",
      closeLabel: "Bağla",
      askEmptyTitle: "Sual verin",
      askEmptyBody: "İdeyanı araşdırın və ya Build-dəki iş barədə soruşun.",
      awaitingBuildTitle: "Əvvəlcə Build-də brif göndərin",
      awaitingBuildBody: "Build panelində brif göndərildikdən sonra Ask avtomatik aktivləşəcək və strategiya konteksti ilə işləyəcək.",
      awaitingBuildBanner: "Ask-dan istifadə etmək üçün əvvəlcə Build panelində brif göndərin.",
      focusBuild: "Build-ə fokuslan",
      buildTaskFallback: "Aktiv Build tapşırığı",
      openBuildPane: "Build görünüşünə keç",
      mobileTabsLabel: "Ask və Build görünüşləri",
      unreadUpdate: "Yeni yenilik var",
      buildEmptyTitle: "Brif hazırlayın",
      buildEmptyBody: "Strategiyanızın məqsədini və əsas tələblərini yazın.",
      close: "Bölünmüş görünüşü bağla",
      closeMobile: "Dual View-u bağla",
      railNewChat: "Əsas səhifəyə qayıt",
      closeConfirmTitle: "Split View-u bağlamaq istəyirsiniz?",
      closeConfirmDesc: "Split View bağlanacaq və əsas səhifəyə qayıdacaqsınız.",
      closeConfirmCancel: "Ləğv et",
      closeConfirmSubmit: "Bağla və davam et",
      askBusy: "Cari Ask cavabı tamamlandıqdan sonra söhbəti dəyişə bilərsiniz.",
      buildBusy: "Cari Build icrası tamamlandıqdan sonra sessiyanı dəyişə bilərsiniz.",
      resize: "Ask və Build panellərinin ölçüsü",
      linked: "Kontekst əlaqələndirildi",
      restricted: "Veb nəticəsi Build-də saxlanılır",
      contextPending: "Kontekst gözlənilir",
      linkRequired: "Kontekst əlaqəsini yoxlayıb yenidən göndərin.",
      awaiting: "Brif gözlənilir",
      linking: "Kontekst yoxlanılır",
      revoked: "Kontekst əlaqəsi bitib",
      unavailable: "Build statusu hazırda təsdiqlənmir",
      disconnected: "İzləmə bağlantısı kəsilib. Yenidən qoşuluruq.",
      retry: "Yenidən qoşul",
      follow: "Mərhələləri izlə",
      stop: "İzləməni dayandır",
      following: "Canlı izləmə",
      followIntro: "Build prosesini izləyirəm. Yeni mərhələ qeydə alındıqda məlumat verəcəyəm.",
      followStopped: "Canlı izləmə dayandırıldı.",
      heartbeat: "Hələ də buradayam və izləməyə davam edirəm.",
      eta: "Nə vaxta hazır olar?",
      etaUnknown: "Etibarlı bitmə vaxtı hələ məlum deyil.",
      elapsed: "Keçən vaxt: {time}",
      status: "Hazırda hansı statusdadır?",
      understanding: "Tapşırıq necə başa düşülüb?",
      clarifications: "Hansı məsələlər aydınlaşdırılır?",
      summary: "Nəticəni xülasə et",
      risks: "Nəticənin əsas strateji risklərini qiymətləndir",
      decisions: "Əsas qərarları izah et",
      improve: "Nəyi təkmilləşdirmək olar?",
      autoModel: "Model avtomatik seçilir.",
      draft: "Bu sessiya üçün Build icrası hələ təsdiqlənməyib.",
      assessing: "Brif qiymətləndirməyə qəbul edildi.",
      generating: "Brifin hazırlanmasına başlanıldı.",
      refining: "Təsdiqlənmiş düzəliş qəbul edildi.",
      provider_started: "Build nəticəsi üçün model sorğusu başladılıb.",
      search_started: "Veb axtarışı başladı.",
      validating_output: "Strukturlaşdırılmış nəticə yoxlanılır.",
      retrying: "Build yeni cəhdə hazırlaşır.",
      clarification_required: "Dəqiqləşdirmə sualları hazırdır.",
      assessment_ready: "Brif qiymətləndirildi və hazırlıq üçün kifayətdir.",
      assessment_incomplete: "Brif qiymətləndirildi və kifayət qədər məlumat yoxdur.",
      completed: "Build nəticəsi hazırdır.",
      failed: "Cari Build icrası xəta ilə bitdi.",
      cancelled: "Build icrası dayandırıldı.",
      unknown: "Build statusu hazırda təsdiqlənmir.",
    },
    // ── Global & Brand ────────────────────────────────────────────────────────
    brand: {
      personalAccount: "Şəxsi hesab",
      guestAccount: "Qonaq hesabı",
      homeAriaLabel: "Helmer ana səhifə",
    },

    // ── Navigation & Rail ─────────────────────────────────────────────────────
    nav: {
      skipToMain: "Əsas hissəyə keç",
      menu: "Menyu",
      openMenu: "Workspace menyusunu aç",
      closeMenu: "Menyunu bağla",
      home: "Başlanğıc",
      askChat: "Söhbət",
      archive: "Arxiv",
      planner: "Planlaşdırılanlar",
      deepResearch: "Dərin Araşdırma",
      agent: "Agent",
      soonBadge: "Tezliklə",
      installApp: "Tətbiqi yüklə",
      whatsNew: "Yeniliklər",
      faq: "FAQ",
      about: "Haqqımızda",
      search: "Axtarış",
      searchChats: "Axtarış",
      newChat: "Yeni söhbət",
      recentWork: "Son işlər",
      chatHistory: "Söhbət tarixçəsi",
      more: "Daha çox",
      modeSwitchAria: "İş rejimi",
      quickNavAria: "Sürətli naviqasiya",
      mainNavAria: "Əsas naviqasiya",
      shortcuts: "Qısayollar",
      terms: "İstifadə şərtləri",
      privacy: "Məxfilik siyasəti",
      languageToggle: "Dili dəyiş (EN)",
      languageToggleAria: "İnterfeys dilini ingilis dilinə dəyiş",
      themeToggleDark: "Dark Mode-a keç",
      themeToggleLight: "Light Mode-a keç",
      accountSettings: "Hesab tənzimləmələri",
      openAccountSettings: "Hesab tənzimləmələrini aç",
    },

    // ── Deep Research Page ─────────────────────────────────────────────────
    deepResearch: {
      badge: "Deep Research",
      welcomeTitle: "Bu gün nəyi dərindən araşdıraq?",
      welcomeSubtitle: "Bazar dinamikası, rəqib təhlili və mənbəyə əsaslanan ətraflı hesabatlar hazırlayın.",
      placeholder: "Araşdırmaq istədiyiniz mövzunu və ya sualı yazın...",
      newResearch: "Yeni araşdırma",
      exitThread: "Geri",
      historyTitle: "Tarixçə",
      historyShowAll: "Hamısı",
      historyShowLess: "İlk 3",
      historyEmpty: "Hələ araşdırma tarixçəsi yoxdur.",
      statusCompleted: "Tamamlandı",
      statusRunning: "Davam edir",
      statusFailed: "Xəta",
      guestRequiredNotice: "Dərin Araşdırma funksiyasından istifadə etmək üçün hesabınıza daxil olun və ya qeydiyyatdan keçin.",
      sendLabel: "Araşdırmanı başlat",
      customizationsTitle: "Customizations",
      googleSearchLabel: "Google Search",
      googleSearchDesc: "Canlı veb mənbələrdə axtarış",
      progressStatusRunning: "İcrada",
      progressStatusCompleted: "Tamamlandı",
      progressStatusFailed: "Xəta",
      progressTitleRunning: "Araşdırma aparılır.",
      progressTitleCompleted: "Araşdırma tamamlandı.",
      progressTitleFailed: "Araşdırma dayandırıldı.",
      progressSubtitleRunning: "Dəlillər araşdırılır, perspektivlər müqayisə edilir və ətraflı hesabat hazırlanır.",
      progressSubtitleCompleted: "Bütün araşdırma mərhələləri yoxlanıldı və hesabatınızda sintez olundu.",
      progressStagesCaption: "{done} / {total} araşdırma mərhələsi tamamlandı",
      progressSourcesCollected: "{count} mənbə toplandı",
      progressSourcesCollecting: "Canlı mənbələr toplanır…",
      progressShowDetails: "Araşdırma detallarını göstər",
      progressHideDetails: "Araşdırma detallarını gizlət",
      navNewBadge: "Yeni",
      modelUpgradeNotice: "Dərin Araşdırma artıq GPT-6.2 Sol ilə işləyir.",
      deprecationNotice: "Deep Research yaxın zamanda ayrıca bölmə kimi ləğv ediləcək. O yeni \"Helmer Agent\" daxilində tam avtonom şəkildə fəaliyyətini davam etdirəcək. Təklif və iradlarınız bizi həmişə maraqlandırır. Helmer ilə {email} üzərindən əlaqə saxlayaraq fikirlərinizi bölüşə bilərsiniz. Hələ yeni başlayırıq!",
    },

    // ── Helmer Agent ────────────────────────────────────────────────────────
    agent: {
      title: "Helmer Agent",
      navNewBadge: "Yeni",
      navBetaBadge: "Beta",
      zeroTitle: "Bu gün nəyi icra edək?",
      zeroSubtitle: "Planlaşdırın, yönləndirin və nəticələri idarə edin.",
      zeroAppsCardTitle: "Sevimli tətbiqlərini Agent-ə gətir",
      zeroCards: {
        planner: {
          title: "Tapşırıqlar",
          fallback: "Prioritetləri müəyyən et",
          fallbackPrompt: "Bu gün üçün prioritet tapşırıqlarımı müəyyən et və qısa plan çıxar",
          priorityCount: {
            one: "{count} prioritet iş gözləyir",
            few: "{count} prioritet iş gözləyir",
            many: "{count} prioritet iş gözləyir",
            other: "{count} prioritet iş gözləyir",
          },
          priorityPrompt: "Prioritet tapşırıqlarımı çıxar və bu gün üçün ardıcıl icra planı qur",
          openCount: {
            one: "{count} açıq tapşırıq var",
            few: "{count} açıq tapşırıq var",
            many: "{count} açıq tapşırıq var",
            other: "{count} açıq tapşırıq var",
          },
          openPrompt: "Açıq tapşırıqlarımı nəzərdən keçir və prioritetləşdir",
        },
        research: {
          title: "Araşdırma",
          fallback: "Yeni araşdırma başlat",
          fallbackPrompt: "Bu həftə üçün aktual bazar araşdırması başlat",
          topicSubtitle: "{topic} üzrə yeniliklər",
          topicPrompt: "{topic} üzrə son yenilikləri araşdır və qısa icmal çıxar",
        },
        build: {
          title: "Brief-lər",
          fallback: "Mövcud işi davam etdir",
          fallbackPrompt: "Aktiv brief-i gözdən keçir və növbəti addımları təklif et",
          continueBrief: "{name} işinə davam et",
          continuePrompt: "{name} brief-ini gözdən keçir və təkmilləşdirmə təklifləri ver",
        },
      },
      placeholder: "Tapşırıq yazın…",
      followUpPlaceholder: "Davamı üçün yazın…",
      mobilePlaceholder: "Tapşırıq yazın…",
      mobileFollowUpPlaceholder: "Davamı üçün yazın…",
      autoLabel: "Auto",
      autoTooltip: "Hər addım üçün uyğun model avtomatik seçilir.",
      send: "Başlat",
      stop: "Dayandır",
      retry: "Yenidən cəhd et",
      newTask: "Yeni iş",
      newChat: "Yeni söhbət",
      plusMenuLabel: "Əlavə seçimlər",
      directExecuted: "Birbaşa icra olundu",
      back: "Geri",
      copy: "Kopyala",
      copied: "Kopyalandı",
      starters: {
        roadmap: "Prioritet tapşırıqlarımı çıxar və yol xəritəsi qur",
        research: "Bu həftə üçün bazar araşdırması başlat",
        briefReview: "Aktiv brief-i gözdən keçir",
      },
      status: {
        idle: "Hazırdır",
        queued: "Növbədədir",
        retry_pending: "Yenidən cəhd olunur",
        working: "İşləyir",
        awaiting_approval: "Təsdiq gözləyir",
        completed: "Tamamlandı",
        stopped: "Dayandırıldı",
        failed: "Xəta",
      },
      planTitle: "İcra planı",
      stepsTitle: "Fəaliyyət addımları",
      summaryTitle: "İcmal",
      backgroundBadge: "Arxa planda işləyir",
      workingHint: "Cavab hazırlanır…",
      statusHints: {
        responding: "Cavab hazırlanır…",
        readingHistory: "Tarixçə məlumatlarına baxıram",
        usingPersonalization: "Fərdiləşdirmə istifadə olunur",
        readingPlanner: "Planner məlumatlarına baxıram",
        readingBuild: "Build məlumatlarına baxıram",
        readingResearch: "Araşdırma qeydlərinə baxıram",
        readingGithub: "GitHub repozitoriyalarına baxıram",
        readingGoogleDrive: "Google Drive fayllarına baxıram",
        readingNotion: "Notion məlumatlarına baxıram",
      },
      stepsCount: {
        one: "{count} addım",
        few: "{count} addım",
        many: "{count} addım",
        other: "{count} addım",
      },
      stepsDone: {
        one: "{count} addım tamamlandı",
        few: "{count} addım tamamlandı",
        many: "{count} addım tamamlandı",
        other: "{count} addım tamamlandı",
      },
      openActiveRun: "Aktiv işə keç",
      tools: {
        planner_read_tasks: "Planner məlumatlarına baxıldı",
        build_list_briefs: "Build brief siyahısına baxıldı",
        build_read_brief: "Build brief oxundu",
        ask_read_history: "Tarixçə məlumatlarına baxıldı",
        ask_read_personalization: "Fərdiləşdirmə istifadə olundu",
        deep_research_start: "Bazar araşdırması tamamlandı",
        deep_research_read: "Araşdırma qeydləri oxundu",
        github_list_repos: "GitHub repolarına baxıldı",
        github_get_repo_tree: "GitHub fayl ağacı oxundu",
        github_read_file: "GitHub faylı oxundu",
        github_list_commits: "GitHub commit-lərinə baxıldı",
        github_list_issues: "GitHub issue-larına baxıldı",
        github_list_pull_requests: "GitHub PR-larına baxıldı",
        github_request_repo_selection: "GitHub repozitoriya seçimi istənildi",
        google_drive_list_files: "Google Drive fayllarına baxıldı",
        google_drive_read_file: "Google Drive faylı oxundu",
        google_drive_request_files: "Google Drive fayl seçimi istənildi",
        gmail_get_profile: "Gmail profilinə baxıldı",
        gmail_fetch_emails: "Gmail e-poçtlarına baxıldı",
        gmail_get_message: "Gmail mesajı oxundu",
        gmail_get_thread: "Gmail söhbəti oxundu",
        gmail_list_threads: "Gmail söhbət siyahısına baxıldı",
        gmail_list_drafts: "Gmail qaralamalarına baxıldı",
        gmail_list_labels: "Gmail etiketlərinə baxıldı",
        gmail_create_draft: "Gmail qaralaması yaradılması təklifi",
        gmail_send_email: "Gmail e-poçtu göndərilməsi təklifi",
        gmail_reply_to_thread: "Gmail cavabı göndərilməsi təklifi",
        notion_search: "Notion səhifə və database-ləri axtarıldı",
        notion_get_page: "Notion səhifəsi oxundu",
        notion_get_block_children: "Notion səhifə məzmunu oxundu",
        notion_query_database: "Notion database sorğulandı",
        notion_create_page: "Notion səhifəsi yaradılması təklifi",
        notion_update_page: "Notion səhifəsinin yenilənməsi təklifi",
        notion_append_blocks: "Notion məzmunu əlavə edilməsi təklifi",
        planner_add_tasks: "Planner-ə yeni tapşırıq təklifi",
        planner_update_task: "Planner tapşırığına düzəliş təklifi",
        planner_delete_task: "Planner tapşırığının silinməsi təklifi",
        build_update_brief: "Build brief yenilənmə təklifi",
        count: {
          one: "{count} qeyd",
          few: "{count} qeyd",
          many: "{count} qeyd",
          other: "{count} qeyd",
        },
        showDetails: "Detalları göstər",
        hideDetails: "Detalları gizlət",
        durationMs: "{ms} ms",
        durationSec: "{sec} san",
      },
      approvals: {
        badge: "Təsdiq gözləyir",
        approvedBadge: "Təsdiqləndi və icra olundu",
        rejectedBadge: "İmtina edildi",
        approve: "Təsdiqlə",
        reject: "İmtina et",
        approving: "İcra edilir…",
        notePlaceholder: "İstəyə bağlı qısa qeyd əlavə edin…",
        changesPreview: "Dəyişiklik önizləməsi",
        before: "Əvvəl",
        after: "Sonra",
        newTaskLabel: "Əlavə ediləcək tapşırıq",
        removeTaskLabel: "Silinəcək tapşırıq",
        priorityHigh: "Prioritet",
        priorityNormal: "Standart",
        titles: {
          plannerAdd: "Planner-ə {count} yeni tapşırıq əlavə edilsin?",
          plannerUpdate: "“{title}” tapşırığı yenilənsin?",
          plannerDelete: "“{title}” tapşırığı silinsin?",
          briefUpdate: "“{title}” brief-də {count} bölmə yenilənsin?",
        },
        fields: {
          title: "Başlıq",
          brief: "Brief mətni",
          summary: "İcmal",
          timeframe: "Müddət",
          status: "Status",
          priority: "Prioritet",
        },
        approvedToast: "Dəyişiklik təsdiqləndi və tətbiq edildi.",
        rejectedToast: "Təklif edilən dəyişiklik ləğv edildi.",
        externalTitle: "Bu cavabda {integration} istifadə edim?",
        externalApprove: "İcazə ver",
        externalReject: "İmtina et",
        externalApproving: "İcazə verilir…",
        externalApprovedStatus: "{integration} istifadəsinə icazə verildi",
        externalExecutingStatus: "{integration} icra edilir…",
        externalFailedStatus: "{integration} əməliyyatı alınmadı",
        externalUnknownOutcomeStatus: "{integration} nəticəsi qeyri-müəyyəndir — provayderdə yoxlayın",
        externalExpiredStatus: "{integration} təsdiq vaxtı bitdi",
        externalRejectedStatus: "İmtina edildi",
        gmailWrite: {
          approve: "Təsdiqlə",
          cancel: "Ləğv et",
          approving: "İcra edilir…",
          approvedStatus: "Gmail əməliyyatı təsdiqləndi və icra olundu",
          executingStatus: "Gmail əməliyyatı icra edilir…",
          failedStatus: "Gmail əməliyyatı alınmadı — yenidən cəhd üçün yeni təsdiq lazımdır",
          unknownOutcomeStatus: "Gmail əməliyyatının nəticəsi qeyri-müəyyəndir — dublikat riskinə görə avtomatik təkrarlanmadı",
          expiredStatus: "Gmail təsdiq kartının vaxtı bitdi",
          cancelledStatus: "Gmail əməliyyatı ləğv edildi · icra dayandırıldı",
          fields: {
            to: "Kimə",
            cc: "Nüsxə (Cc)",
            bcc: "Gizli nüsxə (Bcc)",
            subject: "Mövzu",
            preview: "Önizləmə",
            thread: "Söhbət",
          },
          actions: {
            createDraft: "Qaralama yarat",
            sendEmail: "Email göndər",
            reply: "Cavabla",
            forward: "Yönləndir",
            archive: "Arxivlə",
            delete: "Sil",
            modifyLabels: "Etiketləri yenilə",
          },
        },
        notionWrite: {
          approve: "Təsdiqlə",
          cancel: "Ləğv et",
          approving: "İcra edilir…",
          approvedStatus: "Notion əməliyyatı təsdiqləndi və icra olundu",
          executingStatus: "Notion əməliyyatı icra edilir…",
          failedStatus: "Notion əməliyyatı alınmadı — yenidən cəhd üçün yeni təsdiq lazımdır",
          unknownOutcomeStatus: "Notion əməliyyatının nəticəsi qeyri-müəyyəndir — dublikat riskinə görə avtomatik təkrarlanmadı",
          expiredStatus: "Notion təsdiq kartının vaxtı bitdi",
          cancelledStatus: "Notion əməliyyatı ləğv edildi · icra dayandırıldı",
          fields: {
            target: "Hədəf",
            title: "Başlıq",
            changes: "Dəyişikliklər",
            preview: "Önizləmə",
          },
          changeSummary: {
            newChildPage: "Yeni alt səhifə",
            newDatabaseRow: "Yeni verilənlər bazası sətri",
            withProperties: "xassələrlə",
            plusBlocks: "+{count} blok",
            updatePage: "Səhifəni yenilə",
            updateWithFields: "Yenilə: {fields}",
            fieldTitle: "başlıq",
            fieldProperties: "xassələr",
            fieldArchive: "arxivlə",
            fieldRestore: "bərpa et",
            appendBlocks: "{count} blok əlavə et",
          },
          actions: {
            createPage: "Notion səhifəsi yarat",
            updatePage: "Notion səhifəsini yenilə",
            appendBlocks: "Notion məzmunu əlavə et",
          },
        },
        batchTitle: "Bu cavabda {integration} üçün {count} əməliyyata icazə verim?",
        batchSelectAll: "Hamısını seç",
        batchApproveAll: "Hamısına icazə ver",
        batchApproveSelected: "Seçilənlərə icazə ver ({count})",
        batchRejectAll: "İmtina et",
        batchSelectedCount: "{selected}/{total} seçilib",
        batchApprovedStatus: "{integration} üçün {count} əməliyyata icazə verildi",
        batchPartialStatus: "{approved} icazə verildi, {rejected} imtina edildi",
        batchRejectedStatus: "{integration} üçün {count} əməliyyatdan imtina edildi",
        batchItemAria: "{label} — icazə üçün seç",
        externalDetails: {
          githubListRepos: "Yalnız icazə verdiyiniz repozitoriyaların adlarına baxım",
          githubListReposQuery: "İcazə verdiyiniz repozitoriyalar arasında “{query}” axtarım",
          githubRepoTree: "Fayl strukturu · {repo}",
          githubReadFile: "Fayl oxuma · {repo} · {path}",
          githubListCommits: "Son commit-lər · {repo}",
          githubListIssues: "Issue siyahısı · {repo}",
          githubListPullRequests: "Pull Request siyahısı · {repo}",
          githubSelectRepo: "Repozitoriya seçimi",
          githubSelectRepoQuery: "Repozitoriya seçimi · {query}",
          driveListFiles: "Yalnız sizin seçib icazə verdiyiniz fayl adlarına baxım — bütün Drive-ınız oxunmur",
          driveListFilesQuery: "Seçib icazə verdiyiniz fayllar arasında “{query}” axtarım — bütün Drive-ınız oxunmur",
          driveReadFile: "Fayl oxuma · {name}",
        },
      },
      a2ui: {
        streamingBlock: "Strukturlaşdırılmış blok hazırlanır…",
        openLink: "Yeni vərəqdə açılır",
        actionsHeading: "Hansı istiqamətdə davam edək?",
        progressAria: "İcra gedişatı: {percent}%",
        chartTotal: "Cəmi",
        chartFallbackNote: "Qrafik məlumatı natamam olduğu üçün cədvəl kimi göstərilir.",
        copyPrompt: "Kopyala",
        copiedPrompt: "Kopyalandı",
        promptLabel: "Hazır prompt",
        openDetails: "Ətraflı bax",
        closeModal: "Pəncərəni bağla",
        sortBy: "{column} üzrə sırala",
        submitSelection: "Göndər",
        selectionSent: "Göndərildi",
        selectionReply: "{title}: {value}",
        selectDate: "Tarix seçin",
        fallbackNote: "Məlumat natamam olduğu üçün sadə görünüşdə göstərilir.",
        statusLabels: {
          todo: "Gözləyir",
          in_progress: "Davam edir",
          done: "Tamamlandı",
        },
      },
      artifacts: {
        roadmap: "Yol xəritəsi",
        task_summary: "Tapşırıq icmalı",
        research_report: "Araşdırma hesabatı",
        brief_review: "Brief baxışı",
        highlights: "Əsas tapıntılar",
        gaps: "Çatışmazlıqlar",
        recommendations: "Tövsiyələr",
        sources: "Mənbələr",
        openSource: "Mənbəni aç",
      },
      activity: {
        title: "Fəaliyyət",
        toggle: "Fəaliyyət paneli",
        close: "Fəaliyyət panelini bağla",
        liveSection: "Cari icra",
        historySection: "Tarixçə",
        searchPlaceholder: "Tarixçədə axtar…",
        emptyHistory: "Hələ saxlanılmış iş yoxdur.",
        emptySearch: "Uyğun nəticə tapılmadı.",
        deleteThread: "Sil",
        deletedToast: "İş tarixçədən silindi.",
        loading: "Yüklənir…",
        openRun: "Aç",
        pendingCount: "{count} təsdiq",
        backgroundActive: "{count} aktiv",
        noLiveRun: "Aktiv icra yoxdur.",
        threadDefault: "Yeni iş",
        groups: {
          today: "Bu gün",
          yesterday: "Dünən",
          earlier: "Əvvəlki",
        },
      },
      sidebar: {
        label: "Agent naviqasiyası",
        collapse: "Menyunu yığ",
        expand: "Menyunu aç",
        openMenu: "Menyunu aç",
        closeMenu: "Menyunu bağla",
        more: "Daha çox",
        recentRuns: "Son icralar",
        viewAllActivity: "Bütün fəaliyyətə bax",
        emptyGuest: "İcra tarixçəsi girişdən sonra burada görünəcək.",
        lightMode: "İşıqlı rejim",
        darkMode: "Qaranlıq rejim",
      },
      connectors: {
        title: "İcazələr və Bağlantılar",
        subtitle: "Agent-in nəyi görə və edə biləcəyini siz müəyyən edirsiniz.",
        summaryNone: "Hələ tətbiq qoşulmayıb",
        connectCardTitle: "Tətbiq qoşun",
        connectCardDescription: "Agent sizin üçün daha çox iş görsün deyə istifadə etdiyiniz tətbiqləri qoşun.",
        summaryNote: "Xarici tətbiqlərdə dəyişiklik və göndərmə yalnız təsdiqinizlə.",
        capabilitiesTitle: "Agent nə edə bilər",
        capabilities: {
          githubRead: "Repozitoriyaları oxumaq",
          githubWrite: "Kodu dəyişmək",
          driveRead: "Seçilmiş faylları oxumaq",
          driveWrite: "Faylları dəyişmək",
          gmailRead: "Məktubları oxumaq",
          gmailSend: "Məktub göndərmək",
          notionRead: "Səhifələri oxumaq",
          notionWrite: "Səhifə yaratmaq və yeniləmək",
        },
        permission: {
          allowed: "İcazəli",
          ask: "Təsdiqlə",
          unavailable: "Mümkün deyil",
        },
        access: {
          gmail: "Təsdiqlə oxu və göndər",
          notion: "Oxu · Təsdiqlə yenilə",
        },
        backgroundNote: "Agent-də arxa fon əməliyyatları default olaraq aktivdir.",
        openButton: "İcazələr və Bağlantılar",
        activeCount: "{active}/{total}",
        enabled: "Aktivdir",
        disabled: "Deaktivdir",
        comingSoon: "Tezliklə",
        connectAction: "Qoşul",
        disconnectAction: "Ayır",
        connected: "Qoşulub",
        notConnected: "Qoşulmayıb",
        connectHint: "Qoşulmaq üçün kliklə",
        githubConnectedToast: "GitHub hesabı qoşuldu.",
        githubDisconnectedToast: "GitHub bağlantısı ayrıldı. Tətbiqi tam silmək üçün GitHub ayarlarından App-i silə bilərsiniz.",
        githubConnectError: "GitHub bağlantısını tamamlamaq mümkün olmadı.",
        githubDisconnectError: "GitHub bağlantısını ayırmaq mümkün olmadı.",
        manageAction: "İdarə et",
        reconnectAction: "Yenidən qoşul",
        needsReauth: "Yenidən icazə tələb olunur",
        googleDriveConnectedToast: "Google Drive hesabı qoşuldu.",
        googleDriveDisconnectedToast: "Google Drive bağlantısı ayrıldı.",
        googleDriveConnectError: "Google Drive bağlantısını tamamlamaq mümkün olmadı.",
        googleDriveDisconnectError: "Google Drive bağlantısını ayırmaq mümkün olmadı.",
        gmailConnectedToast: "Gmail hesabı qoşuldu.",
        gmailDisconnectedToast: "Gmail bağlantısı ayrıldı.",
        gmailConnectError: "Gmail bağlantısını tamamlamaq mümkün olmadı.",
        gmailDisconnectError: "Gmail bağlantısını ayırmaq mümkün olmadı.",
        notionConnectedToast: "Notion workspace qoşuldu.",
        notionDisconnectedToast: "Notion bağlantısı ayrıldı.",
        notionConnectError: "Notion bağlantısını tamamlamaq mümkün olmadı.",
        notionDisconnectError: "Notion bağlantısını ayırmaq mümkün olmadı.",
        googleDriveManageTitle: "Google Drive",
        googleDriveManageSubtitle: "Yalnız burada seçdiyiniz fayllar Agent tərəfindən read-only oxuna bilər.",
        googleDriveAddFiles: "Fayl əlavə et",
        googleDriveAddingFiles: "Açılır…",
        googleDriveSelectedFiles: "Seçilmiş fayllar",
        googleDriveNoFiles: "Hələ heç bir fayl seçilməyib.",
        googleDriveLoadingFiles: "Fayllar yüklənir…",
        googleDriveRemoveFile: "{name} faylını siyahıdan çıxar",
        googleDriveFilesAddedToast: "Seçilmiş fayllar əlavə edildi.",
        googleDriveFileRemovedToast: "Fayl siyahıdan çıxarıldı.",
        googleDrivePickerError: "Google Picker pəncərəsini açmaq mümkün olmadı.",
        googleDriveFilesError: "Google Drive fayllarını yeniləmək mümkün olmadı.",
        googleDriveNeedsReauthHint: "Giriş icazəsinin müddəti bitib və ya ləğv edilib. Davam etmək üçün yenidən qoşulun.",
        googleDriveFileTooLargeError: "Fayl ölçüsü icazə verilən limiti aşır.",
        googleDriveUnsupportedFileError: "Bu fayl növü dəstəklənmir.",
        readOnlyBadge: "Yalnız oxuma",
        privacyNote: "Oxuma sorğuları yalnız istəyinizi yerinə yetirmək üçün işlədilir; Gmail və Notion kimi dəyişiklik və göndərmə əməliyyatları yalnız sizin açıq təsdiqinizlə icra olunur. Konnektor məlumatları daxili yaddaşa yazılmır.",
        privacyPolicyLink: "Məxfilik Siyasəti",
        termsLink: "İstifadə Şərtləri",
        manageReposAction: "Repozitoriyaları idarə et",
        githubScopeAll: "Bütün repozitoriyalar",
        githubScopeSelected: "Seçilmiş repozitoriyalar",
        googleDriveFilesCount: {
          one: "{count} fayl seçilib",
          few: "{count} fayl seçilib",
          many: "{count} fayl seçilib",
          other: "{count} fayl seçilib",
        },
        closeModal: "Bağla",
        inline: {
          connectGoogleDriveTitle: "Google Drive qoşulmayıb",
          connectGoogleDriveDesc: "Seçilmiş faylları yalnız oxumaq üçün hesabınızı qoşun.",
          connectGoogleDriveBtn: "Google Drive-a qoşul",
          reconnectGoogleDriveTitle: "Google Drive icazəsini yeniləyin",
          reconnectGoogleDriveDesc: "Bağlantının müddəti bitib. Davam etmək üçün yenidən qoşulun.",
          reconnectGoogleDriveBtn: "Google Drive-a yenidən qoşul",
          connectGithubTitle: "GitHub qoşulmayıb",
          connectGithubDesc: "Repozitoriyaları yalnız oxumaq üçün hesabınızı qoşun.",
          connectGithubBtn: "GitHub-a qoşul",
          reconnectGithubTitle: "GitHub icazəsini yeniləyin",
          reconnectGithubDesc: "Bağlantının icazəsi ləğv edilib və ya müddəti bitib. Davam etmək üçün yenidən qoşulun.",
          reconnectGithubBtn: "GitHub-a yenidən qoşul",
          connectGmailTitle: "Gmail qoşulmayıb",
          connectGmailDesc: "E-poçtları oxumaq və təsdiqinizlə göndərmək üçün Composio vasitəsilə qoşun.",
          connectGmailBtn: "Gmail-ə qoşul",
          reconnectGmailTitle: "Gmail icazəsini yeniləyin",
          reconnectGmailDesc: "Bağlantının müddəti bitib və ya ləğv edilib. Davam etmək üçün yenidən qoşulun.",
          reconnectGmailBtn: "Gmail-ə yenidən qoşul",
          connectNotionTitle: "Notion qoşulmayıb",
          connectNotionDesc: "Səhifələri oxumaq və təsdiqinizlə yeniləmək üçün Notion hesabınızı qoşun.",
          connectNotionBtn: "Notion-a qoşul",
          reconnectNotionTitle: "Notion icazəsini yeniləyin",
          reconnectNotionDesc: "Bağlantının müddəti bitib və ya ləğv edilib. Davam etmək üçün yenidən qoşulun.",
          reconnectNotionBtn: "Notion-a yenidən qoşul",
          selectDriveFilesTitle: "Google Drive faylı seçin",
          selectDriveFilesDesc: "Bu sorğu üçün hansı faylların oxunacağını elə burada seçin.",
          selectDriveFilesBtn: "Fayl seç",
          selectingDriveFilesBtn: "Açılır…",
          chooseDriveFileQuestion: "Əlavə edilən cari fayllardan birinə baxılmasını, yoxsa yeni birini əlavə etmək istərdiniz?",
          addDriveFileTileLabel: "Yeni fayl",
          addDriveFileTileAria: "Google Drive-dan yeni fayl əlavə et",
          driveFilesSelected: "Seçildi: {names}",
          driveFilesSelectedCount: "{count} fayl seçildi",
          selectGithubRepoTitle: "GitHub repozitoriyası seçin",
          selectGithubRepoDesc: "Davam etmək üçün baxılacaq repozitoriyanı seçin.",
          selectGithubRepoFilter: "Repozitoriya axtar…",
          selectGithubRepoEmpty: "İcazə verilmiş repozitoriya tapılmadı.",
          selectGithubRepoUpdateAccess: "İcazəni yenilə",
          githubRepoPrivate: "Şəxsi",
          githubRepoSelected: "Seçildi: {repo}",
        },
        mentionMenuLabel: "Konnektorlar menyusu",
        removeConnector: "{name} konnektorunu çıxar",
        connectedApps: {
          one: "{count} tətbiq qoşulub",
          few: "{count} tətbiq qoşulub",
          many: "{count} tətbiq qoşulub",
          other: "{count} tətbiq qoşulub",
        },
        connectedAppsMenuLabel: "Qoşulmuş tətbiqlər",
        sections: {
          connected: "Qoşulu",
          helmer: "Helmer daxilində",
          thirdParty: "Əlavə edə bilərsiniz",
        },
        thirdParty: {
          github: {
            name: "GitHub",
            description: "Repoları, commit-ləri, Issue və PR-ları oxumaq üçün.",
          },
          googleDrive: {
            name: "Google Drive",
            description: "Sənədləri, cədvəlləri və brief fayllarını oxumaq üçün.",
          },
          gmail: {
            name: "Gmail",
            description: "E-poçtları oxumaq, axtarmaq və təsdiqinizlə qaralama/cavab göndərmək üçün.",
            viaComposio: "Composio vasitəsilə qoşulur",
          },
          notion: {
            name: "Notion",
            description: "Səhifələri və database-ləri oxumaq, təsdiqinizlə yaratmaq və yeniləmək üçün.",
          },
          microsoftWord: {
            name: "Microsoft Word",
            description: "Word sənədlərini (.docx) oxumaq və istinad etmək üçün.",
          },
          microsoftExcel: {
            name: "Microsoft Excel",
            description: "Cədvəlləri və strukturlaşdırılmış datanı (.xlsx) oxumaq üçün.",
          },
        },
        disableAction: "Deaktiv et",
        accessToggle: "Modul icazəsi",
        approvalTitle: "Əməliyyatdan əvvəl",
        approvalOnTitle: "Həmişə soruş",
        approvalOnDesc: "Yazma və dəyişiklik əməliyyatlarından əvvəl çatda təsdiq kartı göstərilsin.",
        approvalOffTitle: "Avtomatik",
        approvalOffDesc: "Bu modul üzrə əməliyyatlar əlavə təsdiq gözləmədən birbaşa icra olunsun.",
        savedToast: "İcazə ayarı yeniləndi.",
        saveError: "İcazə ayarını saxlamaq mümkün olmadı.",
        blockedNotice: "{names} hazırda deaktivdir. Bu əməliyyat üçün Connectors bölməsindən aktiv edin.",
        items: {
          build: {
            name: "Build",
            description: "Brief-ləri oxumaq və icazə verilərsə düzəliş etmək.",
          },
          planner: {
            name: "Planner",
            description: "Tapşırıqları oxumaq, yaratmaq və yeniləmək.",
          },
          research: {
            name: "Deep Research Access",
            description: "Araşdırmaları başlatmaq və nəticələri götürmək.",
          },
          ask: {
            name: "Ask",
            description: "Ask tarixçəsini və fərdiləşdirmə qeydlərini oxumaq.",
          },
        },
      },
      codingHandoff: {
        question: "Bu problemin həlli üçün kodlaşdırma agentinə əmr hazırlamağımı istəyirsən?",
        confirm: "Bəli",
        promptWithRepo: "\"{repo}\" reposunda tapılan ciddi kod problemi ({summary}) üçün kodlaşdırma agentinə (Antigravity/Codex) birbaşa yapışdırılacaq hazır, icraediləbilən prompt hazırla. Konkret fayl yollarını, sətir və funksiya adlarını, kök səbəbi və test tələblərini aydın qeyd et.",
        promptWithoutRepo: "Tapılan ciddi kod problemi ({summary}) üçün kodlaşdırma agentinə (Antigravity/Codex) birbaşa yapışdırılacaq hazır, icraediləbilən prompt hazırla. Konkret fayl yollarını, sətir və funksiya adlarını, kök səbəbi və test tələblərini aydın qeyd et.",
      },
      largeSourceNotice: {
        github: "Repo həddən artıq böyükdür. Oxunması gözləniləndən çox vaxt ala bilər, bu səhifəni tərk edib daha sonra nəticəni elə buradan yoxlaya bilərsən.",
        googleDrive: "Bu qovluq həddən artıq böyükdür. Oxunması gözləniləndən çox vaxt ala bilər, bu səhifəni tərk edib daha sonra nəticəni elə buradan yoxlaya bilərsən.",
      },
      recoveryBanner: {
        lead: "Sonuncu tapşırıq uğursuz oldu.",
        prompt: "Yenidən cəhd edək?",
        retry: "Davam et",
        closeLabel: "Bağla",
      },
      guest: {
        title: "Helmer Agent üçün daxil olun",
        description: "Tapşırıq icrası, təsdiq kartları və təcrid olunmuş Fəaliyyət tarixçəsi hesabınızla qorunur.",
        action: "Daxil ol",
      },
      personalizationGate: {
        title: "Fərdiləşdirmə tələb olunur",
        description: "Helmer Agent-dən istifadə etmək üçün Fərdiləşdirmə (Personalization) aktiv olmalıdır.",
        action: "Ayarlar / Fərdiləşdirmə",
      },
      errors: {
        runFailed: "İcra zamanı xəta baş verdi. Yenidən cəhd edə bilərsiniz.",
        stoppedMessage: "İcra dayandırıldı. İstəsəniz yenidən başlada bilərsiniz.",
        loadFailed: "Məlumatları yükləmək mümkün olmadı.",
        approvalFailed: "Qərarı tətbiq etmək mümkün olmadı. Yenidən cəhd edin.",
        ambiguousMutation: "Bu əməliyyat əvvəlki cəhddə başladılmış ola bilər. Dublikat göndərmə/yaratma riskinin qarşısını almaq üçün avtomatik təkrarlanmadı — zəhmət olmasa Gmail/Notion-da nəticəni yoxlayın.",
        approvalExpired: "Təsdiq pəncərəsinin müddəti bitib. Davam etmək üçün sorğunu yenidən göndərin.",
      },
    },

    // ── User Profile Menu ──────────────────────────────────────────────────
    profileMenu: {
      ariaLabel: "İstifadəçi profil menyusu",
      openAccount: "{name} · Hesab tənzimləmələrini aç",
      personalize: "Fərdiləşdir",
      support: "Dəstək",
      adminTelemetry: "Admin və telemetriya",
      legalPrivacy: "Hüquq və məxfilik",
      signOut: "Çıxış",
      profile: "Profil",
      security: "Təhlükəsizlik",
      legal: "Hüquqi",
      guestUser: "Qonaq İstifadəçi",
    },


    // ── Keyboard Shortcuts ───────────────────────────────────────────────────
    shortcuts: {
      title: "Klaviatura qısayolları",
      subtitle: "{platform} üçün sürətli idarəetmə",
      closeAria: "Qısayollar pəncərəsini bağla",
      hint: "Qısayollar mətn sahəsində yazarkən də işləyir. Bu siyahını açmaq üçün ⌘/Ctrl + / və ya ? bas.",
      or: "və",
      items: {
        newStrategyOrChat: "Yeni strategiya və ya söhbət",
        home: "Başlanğıc",
        archive: "Arxiv",
        planner: "Planlaşdırılanlar",
        settings: "Parametrlər",
        toggleMode: "Build və Ask rejimi arasında keçid",
        closeModal: "Bu pəncərəni bağla",
      },
    },

    // ── Build Intake (Home) ──────────────────────────────────────────────────
    intake: {
      neonUnavailable: "Müvəqqəti əlçatan deyil",
      title: "Biznes məqsədini strategiyaya çevir.",
    },

    // ── Clarification ────────────────────────────────────────────────────────
    clarification: {
      questionCounter: "Sual {current} / {total}",
    },


    // ── Strategy Workspace ───────────────────────────────────────────────────
    strategy: {
      versionBadge: "v{version}",
    },

    // ── Ask Workspace (Chat) ─────────────────────────────────────────────────
    ask: {
      title: "Marketinq və biznes suallarını araşdır.",
      contextSheet: {
        title: "Kontekst əlavə et",
        files: "Fayllar",
        filesDesc: "PDF və sənədlər",
        photos: "Şəkillər / Kamera",
        photosDesc: "Vizual analiz üçün",
        strategies: "Strategiyalarım",
        strategiesDesc: "Yadda saxlanılan strategiyaları kontekstə əlavə et",
        tasks: "Planlaşdırılanlar",
        tasksDesc: "Aktiv taskı kontekst kimi seç",
        deepResearch: "Dərin Araşdırma",
        deepResearchDesc: "Bazar və rəqib analizi hesabatı",
        promptTemplates: "Hazır sual",
        promptTemplatesDesc: "Başlamaq üçün hazır prompt şablonları",
        personalIntelligence: "Personal Intelligence",
        personalIntelligenceOn: "Aktivdir",
        personalIntelligenceOff: "Qeyri-aktivdir",
        clearContext: "Konteksti sil",
        back: "Geri",
        briefPrefix: "Brif",
        emptyStrategies: "Arxiv hələ boşdur.",
        emptyTasks: "Aktiv planlaşdırılan task yoxdur.",
        groundedBriefHint: "Veb araşdırmalı — yalnız brif seçilə bilər",
        groundedBriefToast: "Veb araşdırmalı strategiyanın yalnız orijinal brifi kontekst kimi seçildi.",
        briefNoTextToast: "Bu qeyd üçün orijinal brif tapılmadı.",
      },
      contextActions: {
        ariaToolbar: "Kontekst üzrə sürətli əməliyyatlar",
        analyze: "Analiz et",
        analyzePrompt: "Bu strategiyanı ətraflı analiz et: əsas güclü və zəif tərəflərini, kritik riskləri və ən vacib inkişaf imkanlarını prioritetləşdir.",
        briefAnalyzePrompt: "Bu brifi ətraflı analiz et: əsas güclü və zəif tərəflərini, kritik riskləri və ən vacib inkişaf imkanlarını prioritetləşdir.",
        prosAndCons: "Müsbət və mənfi tərəflərini araşdır",
        prosAndConsPrompt: "Bu strategiyanın bütün müsbət və mənfi cəhətlərini obyektiv araşdır, potensial təhlükələri və alternativ yanaşmaları qiymətləndir.",
        briefProsAndConsPrompt: "Bu brifin əsasında bütün müsbət və mənfi cəhətləri obyektiv araşdır, potensial təhlükələri və alternativ yanaşmaları qiymətləndir.",
        roadmap: "İcra xəritəsi hazırla",
        roadmapPrompt: "Bu strategiyanın uğurla icrası üçün mərhələli fəaliyyət xəritəsi hazırla: addım-addım prioritetlər, zaman qrafiki və əsas KPI-lar daxil olsun.",
        briefRoadmapPrompt: "Bu brif əsasında uğurlu icra üçün mərhələli fəaliyyət xəritəsi hazırla: addım-addım prioritetlər, zaman qrafiki və əsas KPI-lar daxil olsun.",
        bottlenecks: "Darboğaz və riskləri tap",
        bottlenecksPrompt: "Bu strategiyanın həyata keçirilməsində yarana biləcək əsas darboğazları, resurs çatışmazlıqlarını və uğursuzluq risklərini stress-test et.",
        briefBottlenecksPrompt: "Bu brif üzrə həyata keçirmə zamanı yarana biləcək əsas darboğazları, resurs çatışmazlıqlarını və uğursuzluq risklərini stress-test et.",
        taskPlan: "İcra planı qur",
        taskPlanPrompt: "Bu tapşırığı uğurla və operativ icra etmək üçün addım-addım konkret plan və ən yaxşı təcrübələri təqdim et.",
        taskBlockers: "Maneə və riskləri tap",
        taskBlockersPrompt: "Bu tapşırığın icrası zamanı hansı maneələr və risklər yarana bilər? Onları necə qabaqlamaq olar?",
        taskEffort: "Resurs və zaman bölgüsü",
        taskEffortPrompt: "Bu tapşırıq üçün tələb olunan təxmini vaxt, zəruri resurslar və uğur meyarlarını strukturlaşdır.",
        taskSteps: "Hərəkətə keçmə addımları",
        taskStepsPrompt: "Bu tapşırığa dərhal başlamaq üçün ilk 3 ən vacib praktik addımı sırala.",
      },
      heroGreeting: {
        morning: "Sabahın xeyir, {name}",
        morningAnon: "Sabahın xeyir",
        afternoon: "Hər vaxtın xeyir, {name}",
        afternoonAnon: "Hər vaxtın xeyir",
        evening: "Axşamın xeyir, {name}",
        eveningAnon: "Axşamın xeyir",
        hello: "Salam, {name}",
        helloAnon: "Salam",
        welcome: "Xoş gördük, {name}",
        welcomeAnon: "Xoş gördük",
      },
      modelSheet: {
        title: "Model seçimi",
        autoTitle: "Auto",
        autoDesc: "Avtomatik intellektual rejim",
        thirdPartyModels: "Üçüncü tərəf modelləri",
      },
    },

    // ── Archive ──────────────────────────────────────────────────────────────
    archive: {
      workspaceTitle: "Arxiviniz.",
      workspaceSubtitle: "Yaratdığınız hər şey bir yerdə.",
      buildSomethingNew: "Yeni bir şey qur",
      viewAll: "Hamısına bax",
      recentStrategies: "Son strategiyalar",
      noStrategiesYet: "Hələ strategiya yoxdur",
    },

    backgroundLimits: {
      buildRunningTitle: "Artıq aktiv Build tapşırığı icra olunur",
      buildRunningBody: "Eyni anda arxa planda yalnız bir Build tapşırığı icra edə bilərsiniz.",
      researchRunningTitle: "Artıq aktiv araşdırma tapşırığı icra olunur",
      researchRunningBody: "Eyni anda arxa planda yalnız bir Deep Research tapşırığı icra edə bilərsiniz.",
      hourlyLimitTitle: "Arxa fon tapşırıq limitinə çatıldı",
      hourlyLimitBody: "Saatda maksimum 8 Build və Deep Research arxa fon tapşırığı icra edə bilərsiniz. Zəhmət olmasa daha sonra yenidən cəhd edin.",
      nextAvailable: "Növbəti əlçatan vaxt: {time}.",
      continueInBackground: "İşi arxa planda davam etdir",
      runningInBackground: "Arxa planda icra olunur",
      researchBackgroundStarted: "Araşdırma arxa planda davam edir. Nəticə hazır olduqda bu söhbətdə saxlanılacaq.",
      backgroundUnavailableTitle: "Arxa fon icrası müvəqqəti əlçatan deyil",
      backgroundUnavailableBody: "Arxa fon icra xidməti hazırda əlçatan deyil. Ön planda gözləyə və ya bir qədər sonra yenidən cəhd edə bilərsiniz.",
    },

    // ── Planner ──────────────────────────────────────────────────────────────
    planner: {
      workspaceViews: "İş sahələri",
      tasksLabel: "Tapşırıqlar",
      filtersLabel: "Tapşırıq filtrləri",
      reminderSaveError: "Xatırlatma ayarını saxlamaq mümkün olmadı.",
      heroTitle: "Növbəti addımın.",
      heroSubtitle: "Önəmli işlərdə irəlilə.",
      capturePlaceholder: "Helmer-dən tapşırıq əlavə etməsini istə…",
      newTask: "Yeni tapşırıq",
      timeframeLabel: "Tapşırığın vaxt aralığı",
      savingTask: "Saxlanılır…",
      taskAdded: "Tapşırıq əlavə edildi.",
      saveTaskError: "Tapşırığı əlavə etmək mümkün olmadı.",
      updateTaskError: "Tapşırığı yeniləmək mümkün olmadı.",
      loadTasksError: "Tapşırıqları yükləmək mümkün olmadı.",
      loadingTasks: "Tapşırıqlar yüklənir…",
      retryTasks: "Yenidən cəhd et",
      progress: "Ümumi irəliləyiş",
      progressCaption: "{total} tapşırıqdan {done} tamamlanıb",
      labels: { active: "Aktiv", completed: "Tamamlanmış", priority: "Prioritet", archive: "Arxiv" },
      searchTasks: "Tapşırıqlarda axtar",
      searchPlaceholder: "Tapşırıqlarda axtar…",
      closeSearch: "Axtarışı bağla",
      searchEmpty: "Axtarışa uyğun tapşırıq yoxdur.",
      emptyFilters: {
        active: "Aktiv tapşırıq yoxdur.",
        completed: "Tamamlanmış tapşırıq yoxdur.",
        priority: "Prioritet tapşırıq yoxdur.",
        archive: "Arxivdə tapşırıq yoxdur.",
      },
      emptyCapture: "İlk tapşırığını yuxarıdan əlavə et.",
      timeframes: {
        today: "Bu gün", hours48: "Növbəti 48 saat", hours72: "Növbəti 72 saat",
        days7: "Növbəti 7 gün", days14: "Növbəti 14 gün", days30: "Növbəti 30 gün",
        days60: "Növbəti 60 gün", general: "Ümumi",
      },
      groups: {
        overdue: "Gecikmiş", today: "Bu gün", hours48: "Növbəti 48 saat", hours72: "Növbəti 72 saat",
        days7: "Növbəti 7 gün", week: "Bu həftə", days14: "Növbəti 14 gün", days30: "Növbəti 30 gün",
        days60: "Növbəti 60 gün", general: "Ümumi", completed: "Tamamlanmış", spotlight: "Əsas prioritetlər",
      },
      expandGeneral: "Ümumi tapşırıqları aç",
      collapseGeneral: "Ümumi tapşırıqları bağla",
      activeInGroup: "{count} aktiv",
      completedInGroup: "{count} tamamlanıb",
      selectGroup: "Bu qrupdakı aktiv tapşırıqları seç",
      selectTask: "Tapşırığı seç",
      markActive: "Yenidən aktiv et",
      markCompleted: "Tamamlandı kimi işarələ",
      priorityTask: "Yüksək prioritetli tapşırıq",
      executeTooltip: "Tapşırığı Ask rejimində aç",
      actions: "Əməliyyatlar",
      source: "Mənbə",
      added: "Əlavə edilib",
      dateAdded: "Əlavə edilmə tarixi",
      statusCompleted: "Tamamlanıb",
      statusInProgress: "İcradadır",
      statusReady: "İcraya hazır",
      priorityMarked: "Tapşırıq prioritet edildi.",
      priorityRemoved: "Tapşırıq prioritetdən çıxarıldı.",
      deleteConfirm: "Bu tapşırığı silmək istədiyindən əminsən?",
      deleteAction: "Sil",
      deleteError: "Tapşırığı silmək mümkün olmadı.",
      feedbackRemoved: "Rəy silindi.",
      feedbackError: "Rəyi qeyd etmək mümkün olmadı.",
      prioritizeError: "Prioritetləri ayırmaq mümkün olmadı.",
      registrationRequired: "Qeydiyyat tələb olunur",
      signUp: "Qeydiyyatdan keç",
      title: "Planlaşdırılanlar",
      agentMigrationNotice: "Planlaşdırılanlar bölməsi yaxın zamanda Helmer Agent-ın daxilinə köçürüləcək. Beləliklə, artıq əllə tapşırıq əlavə etməyə məcbur olmayacaqsan. Tapşırıqlarını Agent ilə tam avtomatlaşdırılmış şəkildə bir mərkəzdən idarə et.",
      addButton: "Əlavə et",
      taskCompletedToast: "Tapşırıq tamamlandı.",
      taskReopenedToast: "Tapşırıq yenidən aktiv edildi.",
      taskDeletedToast: "Tapşırıq silindi.",
      selectAll: "Hamısını seç",
      deselectAll: "Seçimi ləğv et",
      executeTask: "İcra et",
      generateRoadmap: "İcra xəritəsi hazırla",
      tasksSelected: "{count} tapşırıq seçildi",
      priorityBannerTitle: "AI ilə ayrılmış prioritetlər",
      priorityBannerSubtitle: "Biznesin inkişafı və kritik icra üçün ən yüksək təsirə malik tapşırıqlar.",
      reprioritizeWithLuna: "Yenidən ayır (AI)",
      prioritizingWithLuna: "Tapşırıqlar təhlil edilir və ayrılır...",
      prioritizeSuccess: "{count} prioritet tapşırıq ayrıldı ✓",
      noPriorityTasks: "Hələ prioritet tapşırıq yoxdur",
      noPriorityDesc: "Tapşırıqlarınızdan yüksək təsirli olanları avtomatik ayırmaq üçün AI modelini işə salın.",
      prioritizeBtn: "Prioritetləri ayır",
      markPriority: "Prioritet et",
      unmarkPriority: "Prioritetdən çıxar",
      notifications: "Bildirişlər",
      notificationsTooltip: "Planlaşdırılanlar bildirişləri",
      notifWindowSubtitle: "İcra gözləyən prioritet tapşırıqlar",
      notifRemindLater: "Daha sonra xatırlat",
      notifReviewTasks: "Nəzərdən keçir",
      notifDeactivate: "Deaktiv et",
      notifRemindersActive: "Xatırlatmalar aktivdir",
      notifAllCaughtUp: "Hər şey qaydasındadır",
      notifAllCaughtUpDesc: "İcra gözləyən prioritet tapşırıq yoxdur ✓",
      notifSnoozedToast: "Xatırlatma 2 saatlıq təxirə salındı",
      notifDisabledToast: "Planlaşdırılanlar bildirişləri deaktiv edildi",
      notifEnabledToast: "Planlaşdırılanlar bildirişləri aktiv edildi",
      taskHelpfulQuestion: "Bu tapşırıq faydalı oldu?",
      taskHelpfulYes: "Faydalı oldu",
      taskHelpfulNo: "Faydalı olmadı",
      taskFeedbackRecorded: "Rəyiniz qeydə alındı ✓",
    },


    // ── Limits & Usage ───────────────────────────────────────────────────────
    limits: {
      title: "İstifadə və Limitlər",
      subtitle: "Cari dövr üçün istifadə statistikası və hesab imkanları.",
    },

    // ── Settings ─────────────────────────────────────────────────────────────
    settings: {
      kicker: "WORKSPACE",
      title: "Parametrlər",
      subtitle: "Hesab məlumatlarını, fərdiləşdirməni və interfeys parametrlərini idarə et.",
      guestTitle: "Gedişatını qoruyun",
      guestSubtitle: "Hesabsız istifadə edə bilərsən. Hesab yaratdıqda bu cihazdakı strategiyaların profilinə köçürüləcək və başqa cihazlardan da əlçatan olacaq.",
      guestPanelTitle: "Hesab məcburi deyil",
      guestPanelIntro: "Hazırkı işlərin bu brauzerdə saxlanılır. Cihaz dəyişdikdə itirməmək üçün pulsuz hesab yaratmağı tövsiyə edirik.",
      guestSignupBtn: "Hesab yarat",
      guestLoginBtn: "Daxil ol",
      navigation: {
        label: "Hesab parametrləri",
        back: "İş mühitinə qayıt",
        workspace: "İş mühiti",
        mobileAccount: "Profil",
        personalAccount: "Şəxsi hesab",
        guestAccount: "Qonaq sessiyası",
        guestName: "Qonaq iş mühiti",
      },
      tabs: {
        account: "Hesab",
        experience: "Fərdiləşdirmə",
        security: "Təhlükəsizlik",
        legal: "Hüquqi & Məxfilik",
      },
      languageSelector: {
        title: "İnterfeys dili",
        hint: "İnterfeys üçün istifadə etmək istədiyiniz dili seçin.",
        az: "Azərbaycan dili",
        en: "English",
        tr: "Türkçe",
        es: "Español",
        ru: "Русский",
        toastChanged: "İnterfeys dili dəyişdirildi.",
      },
      account: {
        title: "Hesabınız.",
        description: "Profil məlumatlarınızı və seçimlərinizi idarə edin.",
        information: "Hesab məlumatları",
        emailAddress: "E-poçt ünvanı",
        memberSince: "Üzvlük tarixi",
        memberSinceDate: "{month} {year}",
        membershipMonths: [
          "yanvar", "fevral", "mart", "aprel", "may", "iyun",
          "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr",
        ],
        notAvailable: "Məlumat yoxdur",
        preferences: "Seçimlər",
        editProfile: "Profili redaktə et",
        cancel: "Ləğv et",
        noEmail: "E-poçt ünvanı əlavə edilməyib",
        verifyNewEmail: "Yeni e-poçtu təsdiqlə: {email}",
        verificationHint: "Yeni e-poçt ünvanınıza göndərilən 6 rəqəmli kodu daxil edin.",
        verificationCode: "6 rəqəmli kod",
        confirmEmail: "E-poçtu təsdiqlə",
        resendCode: "Kodu yenidən göndər",
        codeResent: "Təsdiq kodu yenidən göndərildi.",
        codeSent: "{email} ünvanına təsdiq kodu göndərildi.",
        emailVerified: "E-poçt ünvanı yeniləndi və təsdiqləndi.",
        guestSyncTitle: "Bulud Strategiya Arxivi və Sinxronizasiya",
        guestSyncDescription: "Hazırladığınız marketinq strategiyaları, brend təlimatları və qeydləriniz bu brauzerdə saxlanılır. Keçmişinizi itirməmək və istənilən cihazdan daxil olmaq üçün pulsuz hesab açın.",
        guestSignup: "Hesab yarat",
        guestLogin: "Daxil ol",
        fullName: "Ad və soyad",
        username: "İstifadəçi adı",
        email: "E-poçt",
        saveBtn: "Dəyişiklikləri saxla",
        saving: "Saxlanılır…",
        successToast: "Hesab məlumatları yeniləndi.",
        dangerZoneTitle: "Təhlükəli Zona",
        deleteAccountBtn: "Hesabı sil",
        deleteAccountIntro: "Hesabınızı və bütün məlumatlarınızı 14 günlük təhlükəsizlik müddəti ilə silin.",
      },
      experience: {
        editorial: {
          title: "Sənin Helmer-in.",
          intro: "Helmer-i öz iş tərzinə uyğunlaşdır.",
          master: "Personal Intelligence",
          masterDescription: "Brendinə, üslubuna və yaddaş qeydlərinə uyğun cavablar.",
          intelligence: "İntellekt",
          identity: "Brend kimliyi",
          workspace: "İş mühiti",
          memory: "Yaddaş",
          memoryTitle: "Helmer səni tanıyır.",
          memoryDescription: "Seçimlərin, kontekstin və sənin üçün vacib olanlar.",
          memoryOne: "{count} yaddaş qeydi",
          memoryCount: "{count} yaddaş qeydi",
          migrationTitle: "Yaddaşını köçür",
          migrationDescription: "Sıfırdan başlamadan davam et.",
          context: "Fərdiləşdirilmiş kontekst",
          askDescription: "Söhbətlərdə uyğun şəxsi kontekstdən istifadə et.",
          askUnavailable: "Avtomatik kontekst üçün modelin təkmilləşdirilməsi aktiv olmalıdır.",
          buildDescription: "Strategiyaları brend profilinə və üslubuna uyğunlaşdır.",
          profile: "Biznes profili",
          style: "Ünsiyyət üslubu",
          styleDescription: "Helmer-in fikirlərini necə ifadə etməsini seç.",
          preferences: "İş mühiti parametrləri",
          defaultMode: "İlkin iş rejimi",
          defaultModeDescription: "Helmer-i açanda hansı rejimdə başlayacağını seç.",
          guestMemoryTitle: "Yaddaşın hesabınla birlikdə saxlanılır.",
          guestMemoryDescription: "Brend profilini və yaddaş qeydlərini saxlamaq üçün hesab yarat və ya daxil ol.",
          signUp: "Hesab yarat",
          logIn: "Daxil ol",
          appearance: "Görünüş",
          light: "Açıq",
          dark: "Qaranlıq",
          themeNotice: "Mövzu {theme} olaraq təyin edildi.",
        },
        brandName: "Brend / Layihə adı",
        industry: "Fəaliyyət sahəsi / Sənaye",
        primaryMarket: "Əsas bazar / Coğrafiya",
        targetAudience: "Hədəf kütlə",
        unsavedChanges: "Yadda saxlanılmamış dəyişikliklər var",
        masterSyncNote: "Qeyd: Fərdiləşdirilmiş AI və \"Model inkişafına töhfə\" parametrləri əlaqəlidir — birini söndürdükdə digəri də avtomatik deaktiv edilir.",
        scopeAutoSaveTitle: "Build Arxivləmə",
        buildEmailsTitle: "Build tamamlandıqda e-poçt bildirişi",
        buildEmailsDesc: "Arxa planda işləyən Build tapşırıqlarınız tamamlandıqda e-poçtla bildiriş alın.",
        scopeAutoSaveDesc: "Build rejimində hazırlanan strategiyaları avtomatik olaraq arxivə köçürür və saxlayır.",
        autoSaveToastActive: "Build rejimində avtomatik arxivləmə aktiv edildi.",
        autoSaveToastInactive: "Build rejimində avtomatik arxivləmə deaktiv edildi.",
        plannerNotifTitle: "Planlaşdırılanlar Xatırlatmaları",
        plannerNotifToggleDesc: "Sayta hər dəfə daxil olduqda icra gözləyən prioritet tapşırıqlar barədə bildiriş göstərilsin.",
        saveBtn: "Dəyişiklikləri saxla",
      },
      security: {
        title: "Təhlükəsizlik və giriş.",
        intro: "Hesabınıza və məlumatlarınıza nəzarət edin.",
        authentication: "Giriş və sessiyalar",
        dataPrivacy: "Məlumatlar və məxfilik",
        accountActions: "Hesab əməliyyatları",
        passwordTitle: "Şifrə",
        passwordDesc: "Hesabınıza giriş üçün istifadə etdiyiniz şifrəni idarə edin.",
        openPasswordBtn: "Şifrəni dəyiş",
        sessionsTitle: "Aktiv sessiyalar",
        sessionsDesc: "Digər cihazlarda açıq olan Helmer sessiyalarını bağlayın.",
        protectionTitle: "Təhlükəsizlik və məlumatların qorunması",
        protectionDesc: "Helmer-in hesabınızı necə qoruduğunu öyrənin.",
        connectionTitle: "Şifrələnmiş əlaqə",
        connectionDesc: "Brauzer və sistem arasındakı məlumat mübadiləsi HTTPS protokolu ilə qorunur.",
        sessionSafetyTitle: "Sessiya və giriş təhlükəsizliyi",
        sessionSafetyDesc: "Hesabınızı qorumaq üçün təhlükəsiz sessiya kukilərindən istifadə edilir.",
        dataControlTitle: "Məlumatlara nəzarət",
        dataControlDesc: "Saxlanılan strategiyalarınızı, hesab məlumatlarınızı və iş mühiti yaddaşını idarə edə bilərsiniz.",
        currentPassword: "Cari şifrə",
        newPassword: "Yeni şifrə",
        confirmPassword: "Yeni şifrəni təkrarla",
        updatePasswordBtn: "Şifrəni yenilə",
        changePasswordBtn: "Şifrəni yenilə",
        updatingPassword: "Yenilənir…",
        passwordUpdatedToast: "Şifrəniz uğurla yeniləndi.",
        signOutTitle: "Bu cihazdan çıx",
        signOutDesc: "Helmer sessiyanı təhlükəsiz şəkildə bağlayacaq.",
        signOutBtn: "Çıxış et",
        logoutBtn: "Çıxış et",
        deleteAccountTitle: "Hesabı sil",
        deleteAccountDesc: "Birdəfəlik silinmədən əvvəl hesabınızı bərpa etmək üçün 14 gününüz var.",
        deleteAccountBtn: "Hesabı sil",
        modelImprovementTitle: "Helmer-i təkmilləşdirin",
        modelImprovementDesc: "Modellərin və sistemin təkmilləşməsinə töhfə verin. Fərdiləşdirmə aktiv olmalıdır.",
        modelImprovementInfoBtn: "Ətraflı məlumat",
        modelImprovementInfoDetails: "Aktivləşdirmək üçün fərdiləşdirmə açıq olmalıdır. Bu seçimi söndürdükdə fərdiləşdirmə açıq qala bilər, lakin yeni qarşılıqlı əlaqələrin məzmunu model inkişafına daxil edilmir; yalnız zəruri əməliyyat məlumatları saxlanılır.",
        guestModelImprovementInfoDetails: "Bu seçimi aktivləşdirmək üçün Fərdiləşdirməni açın. Qonaq sessiyasında bu seçimi söndürmək Fərdiləşdirməni də söndürür. Yeni qarşılıqlı əlaqələrin məzmunu model inkişafı üçün istifadə edilmir.",
        modelImprovementDeactivatedToast: "Modelin inkişafına töhfə deaktivləşdirildi.",
        modelImprovementActivatedToast: "Modelin inkişafına töhfə aktivləşdirildi.",
      },
      legal: {
        title: "Hüquqi məlumatlar və məxfilik.",
        intro: "Şəffaflıq, etimad və hüquqlarınız.",
        documents: "Hüquqi sənədlər",
        termsTitle: "İstifadə şərtləri",
        termsDesc: "Helmer-dən istifadə şərtləri ilə tanış olun.",
        privacyTitle: "Məxfilik siyasəti",
        privacyDesc: "Məlumatlarınızı necə emal etdiyimiz və qoruduğumuz barədə öyrənin.",
        reporting: "Müraciətlər",
        reportTitle: "Bir problem var?",
        reportDesc: "Məxfilik, müəllif hüquqları və ya gözlənilməz sistem davranışı barədə bizə bildirin.",
        reportAction: "Müraciət göndər",
        contactSupport: "Dəstək ilə əlaqə",
        viewTerms: "İstifadə şərtlərini oxu",
        viewPrivacy: "Məxfilik siyasətini oxu",
        reportIssueTitle: "Problem və ya hüquqi bildiriş göndər",
        reportIssueIntro: "Sistem cavablarında müəllif hüququ, qeyri-etik məzmun və ya texniki nasazlıq gördükdə bizə bildirin.",
        issueType: "Problem növü",
        issueTypeSelect: "Problem növünü seçin",
        issueTypes: {
          copyright: "Müəllif hüquqları və əqli mülkiyyət pozuntusu",
          privacy: "Fərdi məlumatlar və məxfilik pozuntusu",
          harmful: "Zərərli, qeyri-etik və ya aldadıcı məzmun",
          incorrect: "Faktiki ciddi səhv və ya dezinformasiya",
          other: "Digər hüquqi və ya texniki problem",
        },
        issueDesc: "Problemin ətraflı təsviri",
        issueDescPlaceholder: "Problemi və rast gəldiyiniz vəziyyəti ətraflı izah edin...",
        issueEmail: "Əlaqə e-poçtunuz (istəyə bağlı)",
        submitReportBtn: "Bildirişi göndər",
        submittingReport: "Göndərilir…",
        reportSuccessToast: "Müraciətiniz qeydə alındı. Təşəkkür edirik!",
        report: {
          title: "Problem barədə bildirin.",
          intro: "Nə baş verdiyini bizə danışın. Sizi dinləməyə hazırıq.",
          close: "Bağla",
          notice: "Süni intellekt cavablarında qeyri-dəqiqlik və ya səhvlər ola bilər və onlar peşəkar məsləhət kimi qəbul edilməməlidir. Ətraflı məlumat üçün {terms} ilə tanış olun.",
          referencedResponse: "İstinad edilən cavab",
          aiResponse: "AI Cavabı",
          model: "Model: {model}",
          category: "Sizi nə narahat edir?",
          categoryLabels: ["Müəllif hüquqları", "Məxfilik", "Zərərli və ya yanlış cavab", "Ticarət nişanı", "Digər hüquqi məsələ"],
          categories: [
            "Müəllif hüquqları və əqli mülkiyyət pozuntusu",
            "Fərdi məlumatlar və məxfilik pozuntusu",
            "Yanlış, zərərli və ya təhlükəli hüquqi məlumat",
            "Ticarət nişanı və ya brend hüquqlarının pozulması",
            "Digər hüquqi problem",
          ],
          description: "Ətraflı məlumat",
          descriptionPlaceholder: "Nə baş verdiyini təsvir edin...",
          email: "Əlaqə e-poçtu",
          optional: "İstəyə bağlı",
          emailPlaceholder: "ad@example.com",
          emailHint: "Müraciətinizlə bağlı sizinlə əlaqə saxlaya bilək.",
          cancel: "İmtina et",
          categoryError: "Zəhmət olmasa problem növünü seçin.",
          descriptionError: "Zəhmət olmasa problem haqqında ən azı 5 simvoldan ibarət ətraflı məlumat daxil edin.",
          submitError: "Müraciət göndərilmədi. Yenidən cəhd edin.",
          submit: "Müraciəti göndər",
          submitting: "Göndərilir…",
          received: "Müraciətiniz alındı.",
          thanks: "Bu məsələni diqqətimizə çatdırdığınız üçün təşəkkür edirik.",
          done: "Hazırdır",
          emailError: "Etibarlı e-poçt ünvanı daxil edin və ya sahəni boş saxlayın.",
          rateLimitError: "Çox sayda müraciət göndərilib. Bir az sonra yenidən cəhd edin.",
        },
      },
    },

    // ── Authentication Screens ───────────────────────────────────────────────
    auth: {
      or: "və ya",
      progress: "Addım {step} / 3",
      guest: "Hesabsız davam et",
      showPassword: "Şifrəni göstər",
      hidePassword: "Şifrəni gizlət",
      consent: {
        intro: "Yeni hesab üçün ən azı 18 yaşımın olduğunu, fəaliyyət qabiliyyətimə malik olduğumu və düzgün məlumat təqdim etdiyimi təsdiqləyirəm. ",
        terms: "İstifadəçi Razılaşmasını",
        between: " qəbul edirəm və ",
        privacy: "Məxfilik Siyasəti",
        end: " ilə tanış olduğumu bildirirəm.",
      },
      pendingRegistration: {
        title: "Qeydiyyatı təsdiqləyin",
        subtitle: "Google hesabınızla yeni Helmer hesabı yaratmaq üçün yaş və hüquqi şərtləri təsdiqləyin.",
        accountLabel: "Google hesabı",
        statementTitle: "Yaş və hüquqi razılıq",
        confirmBtn: "Təsdiqlə və davam et",
        confirming: "Hesab yaradılır…",
        cancelBtn: "Ləğv et",
        cancelling: "Ləğv edilir…",
        loading: "Təsdiq sessiyası yoxlanılır…",
        expiredTitle: "Təsdiq sessiyası bitib",
        expiredNotice: "Qeydiyyat təsdiq sessiyası tapılmadı və ya müddəti bitib. İstənilən vaxt Google ilə yenidən cəhd edə bilərsiniz.",
        retryBtn: "Qeydiyyata qayıt",
      },
      login: {
        title: "Daxil ol",
        heading: "Helmer-ə daxil ol",
        identifierLabel: "E-poçt və ya istifadəçi adı",
        passwordLabel: "Şifrə",
        forgotPasswordLink: "Şifrəni unutmusan?",
        submitBtn: "Daxil ol",
        submitting: "Daxil olunur…",
        googleBtn: "Google ilə daxil ol",
        noAccountPrompt: "Hesabın yoxdur?",
        signupLink: "Qeydiyyatdan keç",
      },
      signup: {
        title: "Hesab yarat",
        fullNameLabel: "Ad və soyad",
        usernameLabel: "İstifadəçi adı",
        emailLabel: "E-poçt",
        passwordLabel: "Şifrə",
        passwordRequirements: "Ən azı 10 simvol, hərf və rəqəm daxil olmalıdır.",
        submitBtn: "Qeydiyyatdan keç",
        submitting: "Hesab yaradılır…",
        googleBtn: "Google ilə qeydiyyat",
        hasAccountPrompt: "Artıq hesabın var?",
        loginLink: "Daxil ol",
      },
      onboarding: {
        welcomeTitle: "Salam, {name}",
        subtitle: "Helmer-i iş axınınıza uyğunlaşdırmaq üçün qısa məlumat verin.",
        roleLabel: "Rol və ya fəaliyyət sahəniz:",
        roles: {
          marketing: { title: "Marketinq", desc: "Rəqəmsal marketinq, brend və böyümə" },
          startup: { title: "Startap / Təsisçi", desc: "Məhsul inkişafı və bazar açılışı" },
          business: { title: "Biznes İdarəetmə", desc: "Rəhbərlik, əməliyyatlar və strategiya" },
          ecommerce: { title: "E-ticarət", desc: "Onlayn mağaza, satış və pərakəndə" },
          freelance: { title: "Freelance", desc: "Müstəqil mütəxəssis və ya agentlik" },
          other: { title: "Digər", desc: "Fərqli fəaliyyət sahəsi və ya layihə" },
        },
        goalLabel: "Əsas istifadə məqsədiniz:",
        goals: {
          strategy: { title: "Strategiya qurmaq", desc: "Bazar analizi, mövqelənmə və yol xəritəsi" },
          content: { title: "Məzmun yaratmaq", desc: "Kampaniya konsepsiyaları və kreativ mesajlar" },
          execution: { title: "İcra və analiz", desc: "Tapşırıqların icrası, KPI və nəticələrin analizi" },
        },
        continueBtn: "Davam et",
        skipBtn: "Keç",
        submitting: "Yadda saxlanılır…",
      },
      overview: {
        title: "Helmer Workspace-ə xoş gəldiniz",
        subtitle: "Strateji idarəetmə, süni intellektlə icra və güclü iş axını bir məkanda.",
        cards: {
          strategy: {
            title: "Strateji İdarəetmə",
            desc: "Dəqiq biznes hədəfləri, bazar analizi, rəqib araşdırması və addım-addım böyümə yol xəritələri.",
          },
          execution: {
            title: "Süni İntellektlə İcra",
            desc: "Dərin süni intellekt kopiloti, avtomatlaşdırılmış kampaniyalar və sürətli kreativ məzmun.",
          },
          workflow: {
            title: "Vahid İş Axını",
            desc: "Tapşırıq planlayıcısı, PDF/DOCX sənəd ixracı və real-vaxt performans nəticələri.",
          },
        },
        enterBtn: "Workspace-ə daxil ol",
      },
      forgotPassword: {
        title: "Şifrənin bərpası",
        subtitle: "E-poçt ünvanınızı daxil edin. Şifrəni sıfırlamaq üçün keçid göndərəcəyik.",
        emailLabel: "E-poçt ünvanı",
        submitBtn: "Bərpa linki göndər",
        submitting: "Göndərilir…",
        backToLogin: "Giriş səhifəsinə qayıt",
        sentNotice: "Əgər bu e-poçtla hesab varsa, bərpa linki göndərildi. Gələnlər qutusunu yoxlayın.",
      },
      resetPassword: {
        title: "Yeni şifrə təyin et",
        subtitle: "Hesabınız üçün yeni təhlükəsiz şifrə daxil edin.",
        newPasswordLabel: "Yeni şifrə",
        confirmPasswordLabel: "Yeni şifrənin təkrarı",
        submitBtn: "Şifrəni yenilə",
        submitting: "Yenilənir…",
        successNotice: "Şifrəniz uğurla yeniləndi. İndi yeni şifrənizlə daxil ola bilərsiniz.",
      },
      verifyEmail: {
        title: "E-poçtu təsdiqləyin",
        subtitle: "{email} ünvanına göndərilən 6 rəqəmli təsdiq kodunu daxil edin.",
        codeLabel: "6 rəqəmli təsdiq kodu",
        submitBtn: "Təsdiqlə",
        submitting: "Təsdiqlənir…",
        resendBtn: "Kodu yenidən göndər",
        resendSuccess: "Təsdiq kodu yenidən göndərildi.",
      },
      migration: {
        prompt: "Bu brauzerdəki {count} strategiya hesabınıza köçürülsün?",
        confirmBtn: "Köçür və daxil ol",
        skipBtn: "Köçürmədən davam et",
      },
    },

    // ── Delete Account Modal ─────────────────────────────────────────────────
    deleteAccountModal: {
      title: "Hesabın silinməsini təsdiqləyirsiniz?",
      subtitle: "14 günlük təhlükəsizlik və gözləmə müddəti",
      closeAria: "Bağla",
      callout: "Hesabınız dərhal silinmir. 14 günlük təhlükəsiz gözləmə müddəti tətbiq olunur.",
      rule1Title: "Dərhal deaktivasiya:",
      rule1Desc: "Təsdiq etdiyiniz an cari sessiyanız bağlanacaq və hesabınız təhlükəsiz gözləmə rejiminə keçəcək.",
      rule2Title: "14 gün ərzində avtomatik bərpa:",
      rule2Desc: "14 gün ərzində fikrinizi dəyişsəniz, sadəcə hesabınıza yenidən daxil olmaqla silinməni ləğv edə və hesabınızı tam bərpa edə bilərsiniz.",
      rule3Title: "14 gündən sonra tam silinmə:",
      rule3Desc: "14 gün ərzində daxil olmasanız, bütün strategiyalarınız, söhbətləriniz və fərdi məlumatlarınız bazadan həmişəlik silinəcək.",
      confirmInputLabel: 'Təsdiq üçün "SIL" və ya "DELETE" yazın:',
      confirmInputPlaceholder: "SIL və ya DELETE",
      confirmBtn: "Hesabı deaktiv et və silməyə qoy",
      canceling: "Ləğv edilir…",
      cancelBtn: "İmtina et",
    },

    // ── Common UI / Toasts / Errors ──────────────────────────────────────────
    common: {
      disclaimer: "Helmer səhv edə bilər.",
      save: "Yadda saxla",
      cancel: "Ləğv et",
      delete: "Sil",
      edit: "Redaktə et",
      close: "Bağla",
      copy: "Kopyala",
      copied: "Kopyalandı",
      loading: "Yüklənir…",
      success: "Uğurlu əməliyyat",
      error: "Xəta baş verdi",
      retry: "Yenidən cəhd et",
      back: "Geri",
      continue: "Davam et",
      all: "Hamısı",
      search: "Axtar",
      filter: "Filtr",
      sort: "Sırala",
      actions: "Əməliyyatlar",
      notAvailable: "Mövcud deyil",
      genericError: "Sorğunu tamamlamaq mümkün olmadı. Zəhmət olmasa bir az sonra yenidən cəhd edin.",
      networkError: "İnternet bağlantınızı yoxlayın.",
      sessionExpired: "Sessiyanız bitmişdir. Zəhmət olmasa yenidən daxil olun.",
    },


    // ── Install App (PWA) Modal ──────────────────────────────────────────────
    installModal: {
      title: "Helmer tətbiqini quraşdırın",
      subtitle: "Daha sürətli daxilolma və tam ekran təcrübəsi üçün Helmer-i cihazınıza əlavə edin.",
      installedSuccess: "Tətbiq uğurla quraşdırıldı ✓",
      alreadyInstalledToast: "Tətbiq artıq cihazınızda aktivdir ✓",
      closeAria: "Pəncərəni bağla",
      understandBtn: "Anladım",
      iosBadge: "iOS (Safari)",
      iosStep1Title: "Paylaş menyusuna toxunun",
      iosStep1Desc: "Safari-nin aşağı panelindəki 'Paylaş' (kvadratdan yuxarı ox çıxan) ikonuna toxunun.",
      iosStep2Title: "'Ana ekrana əlavə et' seçin",
      iosStep2Desc: "Aşağı sürüşdürərək 'Ana ekrana əlavə et' (+) bəndini tapın.",
      iosStep3Title: "'Əlavə et' düyməsini sıxın",
      iosStep3Desc: "Yuxarı sağ küncdəki 'Əlavə et' düyməsinə klikləyərək tamamlayın.",
      androidBadge: "Android & Chromium",
      androidStep1Title: "Brauzer menyusunu açın",
      androidStep1Desc: "Yuxarı sağdakı brauzer menyusuna (üç nöqtə ⋮) klikləyin.",
      androidStep2Title: "'Tətbiqi quraşdırın' seçin",
      androidStep2Desc: "'Tətbiqi quraşdırın' və ya 'Ana ekrana əlavə edin' seçimini tapın.",
      androidStep3Title: "Quraşdırmanı təsdiqləyin",
      androidStep3Desc: "Açılan pəncərədə 'Quraşdır' düyməsini sıxaraq təsdiqləyin.",
      desktopBadge: "Masaüstü (Desktop)",
      desktopStep1Title: "Ünvan sətrinə baxın",
      desktopStep1Desc: "Brauzerin yuxarı ünvan sətrindəki (URL bar) 'Quraşdır' ikonuna klikləyin.",
      desktopStep2Title: "'Quraşdır' seçimini edin",
      desktopStep2Desc: "'Helmer tətbiqini quraşdırın' sorğusunu təsdiqləyin.",
      desktopStep3Title: "Tətbiqdən zövq alın",
      desktopStep3Desc: "Helmer ayrıca müstəqil masaüstü tətbiqi pəncərəsində açılacaqdır.",
    },

    // ── Helmer 5 Launch Intro ────────────────────────────────────────────────
    releaseIntro: {
      title: "Introducing Helmer 5",
      subtitle: "Sürət, dərin düşüncə və paralel iş axını — Helmer-in yeni nəsil iş təcrübəsi artıq istifadənizdədir.",
      cta: "Explore Helmer 5",
      closeAria: "Helmer 5 təqdimatını bağla",
      bannerAlt: "Helmer 5",
    },



    // ── Changelog / What's New ────────────────────────────────────────────────
    changelog: {
      title: "Yeniliklər",
      "readMore": "Davamı",
      "moreVersions": "Digər versiyalar",
      closeAria: "Yeniliklər pəncərəsini bağla",
      feedbackBtn: "Rəy bildir",
      feedbackSubject: "Helmer Rəyi və Təklifi",
      versions: [
        {
          version: "v5.0",
          name: "Helmer 5",
          subtitle: "Ritm dəyişir.",
          summary: "Daha güclü süni intellekt modelləri, paralel iş üçün qurulmuş iş sahəsi və aparıcı provayderlərdən daha çox yeni model yolda. Helmer 5 artıq əlçatandır.",
          date: "Noyabr 2026",
          highlights: [
            {
              title: "Desktop Split View və mobil Dual View",
              desc: "Desktop-da Ask və Build-i yan-yana açaraq eyni anda işləyin, mobildə isə Dual View ilə iki rejim arasında axıcı keçid edin və Build-in canlı statusunu izləyin.",
            },
            {
              title: "Paralel söhbətlər və arxa planda Build",
              desc: "Bir neçə Ask söhbətini eyni anda aparın; Build strategiya generasiyası isə səhifədən ayrılsanız və ya yenidən qoşulsanız belə arxa planda fasiləsiz davam edir.",
            },
            {
              title: "OpenAI flagship modelləri və çevik düşünmə",
              desc: "Helmer-ə OpenAI-ın flagship modelləri — GPT-6.2 Sol və GPT-6.3 Astra əlavə edildi. Ask-da sürət və dərinlik balansını tənzimləyin, Build-də isə adaptiv marşrutlama və hədəfli redaktə ilə daha güclü strategiyalar qurun.",
            },
            {
              title: "Daha dəqiq canlı veb axtarışı və təsdiqlənmiş mənbələr",
              desc: "Aktual suallarda canlı veb axtarışı daha sürətli işləyir və təsdiqlənmiş mənbələr cavabın mənbə detallarında təmiz şəkildə təqdim olunur.",
            },
            {
              title: "Gücləndirilmiş təhlükəsizlik və yüksəldilmiş sabitlik",
              desc: "Google və e-poçt girişində gücləndirilmiş qoruma, daha etibarlı sessiya idarəetməsi və gündəlik işdə daha hamar interfeys.",
            },
          ],
        },
        {
          version: "v4.5",
          subtitle: "Helmer-i ciddi məhsul səviyyəsinə gətirdik",
          summary: "Daha sürətli cavablar, yenilənmiş interfeys və gündəlik işdə tam etibarlılıq.",
          date: "Noyabr 2026",
          highlights: [
            {
              title: "Yenilənmiş naviqasiya və Planner",
              desc: "Daha təmiz yan panel, yenilənmiş Planner görünüşü, cilalanmış qaranlıq rejim və mobil ekranlara tam uyğunlaşdırma.",
            },
            {
              title: "Daha sürətli və axıcı cavablar",
              desc: "Ask və Build rejimlərində cavabların gecikmədən, axıcı şəkildə yazılması və paralel söhbət dəstəyi.",
            },
            {
              title: "Daha ağıllı axtarış və fokus",
              desc: "Veb axtarışının yalnız lazım olduqda işə düşməsi, kontekst tövsiyələri və artıq bildirişlərdən təmizlənmiş iş sahəsi.",
            },
            {
              title: "Sorunsuz giriş və hesab qorunması",
              desc: "Google ilə daha rahat giriş, hesablararası tam məxfilik və tapşırıqların itmədən yadda saxlanması.",
            },
          ],
        },
        {
          version: "v4.0",
          subtitle: "Müasir təməl arxitektura və yüksək təhlükəsizlik",
          date: "Oktyabr 2026",
          highlights: [
            {
              title: "Zero-trust təməl arxitektura",
              desc: "Ciddi tenant izolasiyası, worker thread sandbox mühiti və qorunan sistem bütövlüyü.",
            },
            {
              title: "Ask Deep Research",
              desc: "Build rejiminin tam ekvivalenti olan sürətli və strukturlaşdırılmış bazar araşdırma mühərriki.",
            },
            {
              title: "Ask daxilində sənəd ixracı",
              desc: "Birbaşa söhbət içindən Word (.docx), Excel (.xlsx), PDF və PowerPoint (.pptx) generasiyası.",
            },
            {
              title: "Build-də Search Grounding",
              desc: "Canlı veb axtarış ilə real bazar məlumatlarına və faktlara əsaslanan strategiyalar.",
            },
            {
              title: "Yüksək çıxış keyfiyyəti",
              desc: "Analitik dəqiqliyi və strateji dərinliyi artıran sərtləşdirilmiş sistem təlimatları.",
            },
            {
              title: "Çoxmodeli kollektiv icra",
              desc: "Bir sorğu üzərində bir neçə ixtisaslaşmış modelin koordinasiyalı və sinxron çalışması.",
            },
          ],
        },
        {
          version: "v3.5",
          subtitle: "Dərin Kalibrasiya & Yerli Bazar Mühərriki",
          date: "Sentyabr 2026",
          highlights: [
            {
              title: "Dərin model kalibrasiyası",
              desc: "Faktiki dəqiqlik, hallüsinasiya risklərinin azaldılması və canlı web search grounding.",
            },
            {
              title: "Azerbaijan Market Engine",
              desc: "Yerli istehlakçı psixologiyası, ödənişlər və B2C/B2B bazar reallıqları üzrə adaptasiya.",
            },
            {
              title: "İnterfeys təkmilləşdirmələri",
              desc: "UI/UX cilalanması, sistem sabitliyi və qarşılıqlı əlaqə xətalarının aradan qaldırılması.",
            },
          ],
        },
        {
          version: "v3.0",
          subtitle: "Avtonom Planlama & Çoxmərhələli İş Axınları",
          date: "Avqust 2026",
          highlights: [
            {
              title: "Avtonom iş axınları",
              desc: "Çoxmərhələli iş axınları və dərindən strukturlaşdırılmış icra planlaması.",
            },
          ],
        },
        {
          version: "v2.0",
          subtitle: "Avtonom İş Rejimi & Dinamik Strategiya",
          date: "Noyabr 2025",
          highlights: [
            {
              title: "Dinamik strategiya generasiyası",
              desc: "Avtonom iş rejiminə keçid və dinamik strategiya generasiyası.",
            },
          ],
        },
        {
          version: "v1.0",
          subtitle: "Təməl Arxitektura & MVP",
          date: "Dekabr 2024",
          highlights: [
            {
              title: "İlkin MVP buraxılışı",
              desc: "İlkin təməl arxitektura və platformanın ilk istifadəyə verilməsi.",
            },
          ],
        },
      ],
    },

    starterGuide: {
      buildCardTitle: "Build rejimi",
      buildCardSubtitle: "Strategiya necə qurulur?",
      buildCardBadge: "Yol xəritəsi",
      askCardTitle: "Ask rejimi",
      askCardSubtitle: "Sual və analiz necə edilir?",
      askCardBadge: "Canlı məsləhət",
      ariaRegion: "Başlanğıc bələdçisi kartları",
      buildCardAria: "Build rejimi başlanğıc bələdçisini aç",
      askCardAria: "Ask rejimi başlanğıc bələdçisini aç",
      modalTitleBuild: "Build rejimi",
      modalTitleAsk: "Ask rejimi",
      tabBuild: "Build",
      tabAsk: "Ask",
      principleHeading: "Əsas imkanlar",
      buildPrinciple: "Biznes məqsədinizi strukturlaşdırılmış bazar analizi, rəqabət mövqeyi və icra yol xəritəsinə çevirir. Hazır strategiyanı Word, Excel, PowerPoint və ya PDF kimi ixrac edə, addımları isə Planner-ə göndərə bilərsiniz.",
      askPrinciple: "Canlı Google axtarışı, sənəd təhlili (PDF, Excel, Word, şəkil) və saxlanılmış strategiya/Planner konteksti ilə ani strateji məsləhət verir.",
      stepsHeading: "İş axını",
      buildStep1Title: "Məqsədi daxil edin",
      buildStep1Desc: "Məhsul, bazar və ya hədəfi 1–2 cümlə ilə yazın.",
      buildStep2Title: "Parametrləri dəqiqləşdirin",
      buildStep2Desc: "Lazım gəldikdə büdcə, auditoriya və coğrafiya üzrə qısa sualları cavablayın.",
      buildStep3Title: "İxrac və icra",
      buildStep3Desc: "Yol xəritəsini sənəd kimi yükləyin və ya Planner lövhəsində izləyin.",
      askStep1Title: "Sual verin və ya fayl əlavə edin",
      askStep1Desc: "İstənilən biznes sualını yazın və ya analiz üçün sənəd yükləyin.",
      askStep2Title: "Kontekst əlavə edin",
      askStep2Desc: "Arxiv strategiyasını və ya Planner tapşırığını qoşun.",
      askStep3Title: "Düşünmə səviyyəsini seçin",
      askStep3Desc: "Mürəkkəb qərarlar üçün dərin təhlil (High) rejimini aktivləşdirin.",
      examplesHeading: "Nümunə sorğular",
      buildExample1: "B2B SaaS məhsulu üçün 6 aylıq bazara çıxış (Go-to-market) strategiyası",
      buildExample2: "Bakıda premium qəhvə çatdırılması startapı üçün icra planı və rəqib analizi",
      buildExample3: "Yerli geyim brendi üçün satışları 2 dəfə artıracaq marketinq strategiyası",
      askExample1: "Müştəri qazanma dəyərini (CAC) keyfiyyət itirmədən necə 25% azalda bilərik?",
      askExample2: "Dominant rəqiblərlə qiymət müharibəsinə girmədən necə fərqlənə bilərik?",
      askExample3: "Startap üçün toxum (seed) investisiya təqdimatında hansı metriklər vacibdir?",
      btnStartBuild: "Build rejimində başla",
      btnStartAsk: "Ask rejimində başla",
      modalCloseAria: "Bağla",
      dismissAria: "Bir daha göstərmə",
    },
  },

  en: {
    securityUi: security.en, ui: ui.en,
    buildModels,
    buildEfforts: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high" },
    askEfforts: { none: "Instant", low: "Fast", medium: "Balanced", high: "Deep" },
    askEffortDescriptions: {
      none: "Fastest response",
      low: "Fast and efficient",
      medium: "Balanced depth",
      high: "More detailed analysis",
    },
    memoryImport: {
      label: "Import memory",
      back: "Back",
      close: "Close",
      returnToSummary: "Return to Memory Summary",
      step: "Step {step} of 4",
      intro: {
        title: "Bring your memory.",
        description: "Continue with Helmer without starting from scratch.",
        action: "Continue",
      },
      paste: {
        title: "Make yourself known.",
        description: "Paste the reply from your AI assistant.",
        action: "Analyze memory",
      },
      analyzing: {
        title: "Analyzing your memory…",
        description: "Helmer is looking for details you might want to keep.",
      },
      review: {
        title: "Make it yours.",
        description: "Choose what you’d like Helmer to remember.",
        action: "Import selected memories",
      },
      done: {
        title: "You're ready.",
        description: "A more personal Helmer experience starts here.",
        action: "Done",
      },
      sendPrompt: "Copy this prompt and send it to your current AI assistant.",
      copyPrompt: "Copy prompt",
      copied: "Prompt copied",
      copyError: "Copy the prompt from the text box.",
      control: "You’re in control of what gets imported.",
      placeholder: "Paste your AI response here…",
      beforeSave: "Nothing is added to memory until you confirm.",
      invalid: "Paste a reply that contains readable text.",
      tooLong: "This reply is too long. Shorten it and try again.",
      excluded: "Helmer skipped sensitive details or instructions that don’t belong in memory.",
      nothingFound: "Helmer didn’t find any details to remember. Go back and try a more complete reply.",
      duplicate: "Already in memory or repeated in the reply.",
      conflict: "Conflicting detail. It will be skipped.",
      replaceProfile: "Selecting this will replace the current profile value.",
      current: "Currently in Helmer: {value}",
      selected: "{count} selected",
      capacity: "You can add up to {count} more memory notes. Adjust your selection or free up space in Memory Summary.",
      personalize: "Use my memories to personalize Helmer",
      personalizeDetail: "Helmer will use your profile and memories to tailor its responses. You can turn this off in Settings.",
      privacy: "Privacy Policy",
      saving: "Importing…",
      saved: "Your selected memories were imported.",
      importedOne: "1 detail imported",
      imported: "{count} details imported",
      offline: "You’re offline. Reconnect and try again.",
      busy: "Helmer is working on another request. Try again once it finishes.",
      tryLater: "You’ve reached a request limit. Try again later.",
      analysisError: "Helmer couldn’t analyze this reply. Your text is still here. Try again.",
      saveError: "Helmer couldn’t confirm the import. Try again to check whether your selection was saved.",
      reviewAgain: "Your review expired or your memory changed. Analyze your reply again to see what’s still new.",
      fields: {
        brandName: "Brand",
        industry: "Industry",
        primaryMarket: "Market",
        targetAudience: "Audience",
        tone: "Response style",
        customInstructions: "Custom instructions",
      },
      tones: {
        professional: "Professional",
        direct: "Direct",
        creative: "Creative",
        executive: "Executive",
        concise: "Concise",
        friendly: "Friendly",
        data_driven: "Data-driven",
      },
      prompt: "I’m moving to Helmer. Review the conversations and saved memories you can access and summarize the lasting details that would help my new assistant get to know me. Include my personal preferences, preferred language and communication style, the projects I’m working on, my goals, routines and relevant constraints. Include work and business context where it’s useful. State one specific detail per sentence or bullet in plain language. Preserve the meaning and any important qualifications. Use only information I’ve explicitly shared. Leave out guesses, uncertain or outdated details, and one-off events. Never include passwords, passphrases, API keys, authentication tokens, verification or recovery codes, login credentials, phone numbers, exact home addresses, financial account details or other sensitive personal information. Write in English in natural language so I can review it before importing.",
    },
    split: {
      open: "Open Ask and Build side by side",
      openMobile: "Open Ask and Build in Dual View",
      openMenu: "Open split view",
      openMenuMobile: "Open Dual View",
      mobileUnavailable: "This feature is currently available only on desktop at helmeros.com. It will be available on mobile devices soon.",
      closeLabel: "Close",
      askEmptyTitle: "Ask a question",
      askEmptyBody: "Explore an idea or ask about the work in Build.",
      awaitingBuildTitle: "Start with a Build brief first",
      awaitingBuildBody: "Once you submit a brief in Build, Ask activates automatically with live strategy context.",
      awaitingBuildBanner: "Submit a brief in Build first to activate Ask.",
      focusBuild: "Focus Build",
      buildTaskFallback: "Active Build task",
      openBuildPane: "Switch to Build view",
      mobileTabsLabel: "Ask and Build views",
      unreadUpdate: "New update",
      buildEmptyTitle: "Draft a brief",
      buildEmptyBody: "Describe the goal and requirements for your strategy.",
      close: "Close split view",
      closeMobile: "Close Dual View",
      railNewChat: "Back to home",
      closeConfirmTitle: "Close Split View?",
      closeConfirmDesc: "Split View will close and you will return to the main page.",
      closeConfirmCancel: "Cancel",
      closeConfirmSubmit: "Close and continue",
      askBusy: "You can switch chats when the current Ask reply finishes.",
      buildBusy: "You can switch Build sessions when the current run finishes.",
      resize: "Resize the Ask and Build panes",
      linked: "Context linked",
      restricted: "Web result kept in Build",
      contextPending: "Awaiting Build context",
      linkRequired: "Check the context connection and send again.",
      awaiting: "Awaiting brief",
      linking: "Checking context",
      revoked: "Context link expired",
      unavailable: "Build status cannot be verified right now",
      disconnected: "The monitoring connection dropped. Reconnecting.",
      retry: "Reconnect",
      follow: "Follow stages",
      stop: "Stop following",
      following: "Following Build",
      followIntro: "I'm following the Build process. I'll let you know whenever a new stage is recorded.",
      followStopped: "Live following stopped.",
      heartbeat: "I'm still here and continuing to follow.",
      eta: "When will it be ready?",
      etaUnknown: "A reliable finish time is unavailable.",
      elapsed: "Elapsed: {time}",
      status: "What is the current status?",
      understanding: "How was the task understood?",
      clarifications: "What needs clarification?",
      summary: "Summarize the result",
      risks: "Evaluate the main strategic risks in the result",
      decisions: "Explain the main decisions",
      improve: "What can be improved?",
      autoModel: "The model is selected automatically.",
      draft: "No Build run has been confirmed for this session.",
      assessing: "The brief was accepted for assessment.",
      generating: "Brief generation started.",
      refining: "The confirmed refinement was accepted.",
      provider_started: "The model request for the Build result started.",
      search_started: "Web search started.",
      validating_output: "Build is validating the structured output.",
      retrying: "Build is preparing to retry.",
      clarification_required: "The clarification questions are ready.",
      assessment_ready: "The brief was assessed and is ready for generation.",
      assessment_incomplete: "The brief was assessed and requires more information.",
      completed: "The Build result is ready.",
      failed: "The current Build run ended with an error.",
      cancelled: "The Build run was cancelled.",
      unknown: "Build status cannot be verified right now.",
    },
    // ── Global & Brand ────────────────────────────────────────────────────────
    brand: {
      personalAccount: "Personal Account",
      guestAccount: "Guest Workspace",
      homeAriaLabel: "Helmer Homepage",
    },

    // ── Navigation & Rail ─────────────────────────────────────────────────────
    nav: {
      skipToMain: "Skip to main content",
      menu: "Menu",
      openMenu: "Open workspace menu",
      closeMenu: "Close menu",
      home: "Home",
      askChat: "Chat",
      archive: "Archive",
      planner: "Planner",
      deepResearch: "Deep Research",
      agent: "Agent",
      soonBadge: "Soon",
      installApp: "Install App",
      whatsNew: "What's new",
      faq: "FAQ",
      about: "About",
      search: "Search",
      searchChats: "Search",
      newChat: "New Chat",
      recentWork: "Recent Work",
      chatHistory: "Chat History",
      more: "More",
      modeSwitchAria: "Workspace mode",
      quickNavAria: "Quick Navigation",
      mainNavAria: "Main navigation",
      shortcuts: "Shortcuts",
      terms: "Terms of Service",
      privacy: "Privacy Policy",
      languageToggle: "Türkçe (TR)",
      languageToggleAria: "Switch interface language to Turkish",
      themeToggleDark: "Switch to Dark Mode",
      themeToggleLight: "Switch to Light Mode",
      accountSettings: "Account Settings",
      openAccountSettings: "Open account settings",
    },

    // ── Deep Research Page ─────────────────────────────────────────────────
    deepResearch: {
      badge: "Deep Research",
      welcomeTitle: "What should we research in depth today?",
      welcomeSubtitle: "Generate source-backed market dynamics, competitor intelligence, and structured analytical briefs.",
      placeholder: "Describe the topic or question you want researched in depth...",
      newResearch: "New research",
      exitThread: "Back",
      historyTitle: "History",
      historyShowAll: "Show all",
      historyShowLess: "Top 3",
      historyEmpty: "No research history yet.",
      statusCompleted: "Completed",
      statusRunning: "In progress",
      statusFailed: "Failed",
      guestRequiredNotice: "Sign in or create an account to run Deep Research.",
      sendLabel: "Start research",
      customizationsTitle: "Customizations",
      googleSearchLabel: "Google Search",
      googleSearchDesc: "Search live web sources",
      progressStatusRunning: "In progress",
      progressStatusCompleted: "Complete",
      progressStatusFailed: "Failed",
      progressTitleRunning: "Research in progress.",
      progressTitleCompleted: "Research complete.",
      progressTitleFailed: "Research interrupted.",
      progressSubtitleRunning: "Exploring evidence, comparing perspectives, and building a comprehensive report.",
      progressSubtitleCompleted: "All research stages verified and synthesized into your report.",
      progressStagesCaption: "{done} of {total} research stages completed",
      progressSourcesCollected: "{count} sources collected",
      progressSourcesCollecting: "Collecting live sources…",
      progressShowDetails: "Show research details",
      progressHideDetails: "Hide research details",
      navNewBadge: "New",
      modelUpgradeNotice: "Deep Research now uses GPT-6.2 Sol.",
      deprecationNotice: "Deep Research will be discontinued soon. It will continue operating fully autonomously inside the new \"Helmer Agent\". We always value your suggestions and feedback—you can share your thoughts by contacting Helmer at {email}. We're just getting started!",
    },

    // ── Helmer Agent ────────────────────────────────────────────────────────
    agent: {
      title: "Helmer Agent",
      navNewBadge: "New",
      navBetaBadge: "Beta",
      zeroTitle: "What should we get done today?",
      zeroSubtitle: "Plan, coordinate, and manage your outcomes.",
      zeroAppsCardTitle: "Bring your favorite apps to agent",
      zeroCards: {
        planner: {
          title: "Tasks",
          fallback: "Set your priorities",
          fallbackPrompt: "Set my priority tasks for today and draft a concise plan",
          priorityCount: {
            one: "{count} priority task waiting",
            few: "{count} priority tasks waiting",
            many: "{count} priority tasks waiting",
            other: "{count} priority tasks waiting",
          },
          priorityPrompt: "List my priority tasks and build an ordered execution plan for today",
          openCount: {
            one: "{count} open task",
            few: "{count} open tasks",
            many: "{count} open tasks",
            other: "{count} open tasks",
          },
          openPrompt: "Review my open tasks and help prioritize them",
        },
        research: {
          title: "Research",
          fallback: "Start new research",
          fallbackPrompt: "Start focused market research for this week",
          topicSubtitle: "Latest on {topic}",
          topicPrompt: "Research the latest updates on {topic} and share a concise brief",
        },
        build: {
          title: "Briefs",
          fallback: "Continue current work",
          fallbackPrompt: "Review my active brief and suggest next steps",
          continueBrief: "Continue {name}",
          continuePrompt: "Review the {name} brief and suggest concrete next improvements",
        },
      },
      placeholder: "Describe a task…",
      followUpPlaceholder: "Write a follow-up…",
      mobilePlaceholder: "Describe a task…",
      mobileFollowUpPlaceholder: "Write a follow-up…",
      autoLabel: "Auto",
      autoTooltip: "The right model is chosen automatically for each step.",
      send: "Run",
      stop: "Stop",
      retry: "Try again",
      newTask: "New task",
      newChat: "New chat",
      plusMenuLabel: "More options",
      directExecuted: "Applied directly",
      back: "Back",
      copy: "Copy",
      copied: "Copied",
      starters: {
        roadmap: "List my priority tasks and create a roadmap",
        research: "Start market research for this week",
        briefReview: "Review my active brief",
      },
      status: {
        idle: "Idle",
        queued: "Queued",
        retry_pending: "Retrying",
        working: "Working",
        awaiting_approval: "Needs you",
        completed: "Done",
        stopped: "Stopped",
        failed: "Error",
      },
      planTitle: "Execution plan",
      stepsTitle: "Activity steps",
      summaryTitle: "Summary",
      backgroundBadge: "Running in background",
      workingHint: "Responding…",
      statusHints: {
        responding: "Responding…",
        readingHistory: "Checking your chat history",
        usingPersonalization: "Using your personalization",
        readingPlanner: "Checking your Planner tasks",
        readingBuild: "Checking your Build briefs",
        readingResearch: "Checking research notes",
        readingGithub: "Checking your GitHub repositories",
        readingGoogleDrive: "Checking your Google Drive files",
        readingNotion: "Checking your Notion workspace",
      },
      stepsCount: {
        one: "{count} step",
        few: "{count} steps",
        many: "{count} steps",
        other: "{count} steps",
      },
      stepsDone: {
        one: "{count} step completed",
        few: "{count} steps completed",
        many: "{count} steps completed",
        other: "{count} steps completed",
      },
      openActiveRun: "Open active run",
      tools: {
        planner_read_tasks: "Checked Planner tasks",
        build_list_briefs: "Checked Build briefs",
        build_read_brief: "Read Build brief",
        ask_read_history: "Checked chat history",
        ask_read_personalization: "Used personalization",
        deep_research_start: "Completed market research",
        deep_research_read: "Read research records",
        github_list_repos: "Checked GitHub repositories",
        github_get_repo_tree: "Read GitHub repository tree",
        github_read_file: "Read GitHub file",
        github_list_commits: "Checked GitHub commits",
        github_list_issues: "Checked GitHub issues",
        github_list_pull_requests: "Checked GitHub pull requests",
        github_request_repo_selection: "Requested GitHub repository selection",
        google_drive_list_files: "Checked Google Drive files",
        google_drive_read_file: "Read Google Drive file",
        google_drive_request_files: "Requested Google Drive file selection",
        gmail_get_profile: "Checked Gmail profile",
        gmail_fetch_emails: "Checked Gmail emails",
        gmail_get_message: "Read Gmail message",
        gmail_get_thread: "Read Gmail thread",
        gmail_list_threads: "Checked Gmail threads",
        gmail_list_drafts: "Checked Gmail drafts",
        gmail_list_labels: "Checked Gmail labels",
        gmail_create_draft: "Proposed Gmail draft",
        gmail_send_email: "Proposed sending a Gmail email",
        gmail_reply_to_thread: "Proposed Gmail reply",
        notion_search: "Searched Notion pages and databases",
        notion_get_page: "Read Notion page",
        notion_get_block_children: "Read Notion page content",
        notion_query_database: "Queried Notion database",
        notion_create_page: "Proposed creating a Notion page",
        notion_update_page: "Proposed updating a Notion page",
        notion_append_blocks: "Proposed appending Notion blocks",
        planner_add_tasks: "Proposed new Planner tasks",
        planner_update_task: "Proposed Planner task update",
        planner_delete_task: "Proposed Planner task removal",
        build_update_brief: "Proposed Build brief update",
        count: {
          one: "{count} item",
          few: "{count} items",
          many: "{count} items",
          other: "{count} items",
        },
        showDetails: "Show details",
        hideDetails: "Hide details",
        durationMs: "{ms} ms",
        durationSec: "{sec}s",
      },
      approvals: {
        badge: "Needs you",
        approvedBadge: "Approved & applied",
        rejectedBadge: "Declined",
        approve: "Approve",
        reject: "Decline",
        approving: "Applying…",
        notePlaceholder: "Optional note…",
        changesPreview: "Change preview",
        before: "Before",
        after: "After",
        newTaskLabel: "Task to add",
        removeTaskLabel: "Task to remove",
        priorityHigh: "Priority",
        priorityNormal: "Standard",
        titles: {
          plannerAdd: "Add {count} new tasks to Planner?",
          plannerUpdate: "Update task “{title}”?",
          plannerDelete: "Remove task “{title}”?",
          briefUpdate: "Update {count} sections in “{title}”?",
        },
        fields: {
          title: "Title",
          brief: "Brief",
          summary: "Summary",
          timeframe: "Timeframe",
          status: "Status",
          priority: "Priority",
        },
        approvedToast: "Change approved and applied.",
        rejectedToast: "Proposed change declined.",
        externalTitle: "Use {integration} for this answer?",
        externalApprove: "Allow",
        externalReject: "Decline",
        externalApproving: "Allowing…",
        externalApprovedStatus: "Allowed {integration} access",
        externalExecutingStatus: "Executing {integration}…",
        externalFailedStatus: "{integration} action failed",
        externalUnknownOutcomeStatus: "{integration} outcome uncertain — please verify in provider",
        externalExpiredStatus: "{integration} approval expired",
        externalRejectedStatus: "Declined",
        gmailWrite: {
          approve: "Approve",
          cancel: "Cancel",
          approving: "Executing…",
          approvedStatus: "Gmail action approved and executed",
          executingStatus: "Gmail action is executing…",
          failedStatus: "Gmail action failed — a new approval is required to retry",
          unknownOutcomeStatus: "Gmail action outcome is uncertain — not retried automatically to avoid duplicates",
          expiredStatus: "Gmail approval card expired",
          cancelledStatus: "Gmail action cancelled · run stopped",
          fields: {
            to: "To",
            cc: "Cc",
            bcc: "Bcc",
            subject: "Subject",
            preview: "Preview",
            thread: "Thread",
          },
          actions: {
            createDraft: "Create draft",
            sendEmail: "Send email",
            reply: "Reply",
            forward: "Forward",
            archive: "Archive",
            delete: "Delete",
            modifyLabels: "Update labels",
          },
        },
        notionWrite: {
          approve: "Approve",
          cancel: "Cancel",
          approving: "Executing…",
          approvedStatus: "Notion action approved and executed",
          executingStatus: "Notion action is executing…",
          failedStatus: "Notion action failed — a new approval is required to retry",
          unknownOutcomeStatus: "Notion action outcome is uncertain — not retried automatically to avoid duplicates",
          expiredStatus: "Notion approval card expired",
          cancelledStatus: "Notion action cancelled · run stopped",
          fields: {
            target: "Target",
            title: "Title",
            changes: "Changes",
            preview: "Preview",
          },
          changeSummary: {
            newChildPage: "New child page",
            newDatabaseRow: "New database row",
            withProperties: "with properties",
            plusBlocks: "+{count} block(s)",
            updatePage: "Update page",
            updateWithFields: "Update: {fields}",
            fieldTitle: "title",
            fieldProperties: "properties",
            fieldArchive: "archive",
            fieldRestore: "restore",
            appendBlocks: "Append {count} block(s)",
          },
          actions: {
            createPage: "Create Notion page",
            updatePage: "Update Notion page",
            appendBlocks: "Append Notion blocks",
          },
        },
        batchTitle: "Allow {count} {integration} actions for this answer?",
        batchSelectAll: "Select all",
        batchApproveAll: "Allow all",
        batchApproveSelected: "Allow selected ({count})",
        batchRejectAll: "Decline",
        batchSelectedCount: "{selected}/{total} selected",
        batchApprovedStatus: "Allowed {count} {integration} actions",
        batchPartialStatus: "{approved} allowed, {rejected} declined",
        batchRejectedStatus: "Declined {count} {integration} actions",
        batchItemAria: "{label} — select to allow",
        externalDetails: {
          githubListRepos: "Check only the names of repositories you authorized",
          githubListReposQuery: "Search for “{query}” in repositories you authorized",
          githubRepoTree: "Read file tree · {repo}",
          githubReadFile: "Read file · {repo} · {path}",
          githubListCommits: "List recent commits · {repo}",
          githubListIssues: "List issues · {repo}",
          githubListPullRequests: "List pull requests · {repo}",
          githubSelectRepo: "Select repository",
          githubSelectRepoQuery: "Select repository · {query}",
          driveListFiles: "Check only the names of files you already selected — your full Drive isn't read",
          driveListFilesQuery: "Search for “{query}” only in files you already selected — your full Drive isn't read",
          driveReadFile: "Read file · {name}",
        },
      },
      a2ui: {
        streamingBlock: "Preparing structured block…",
        openLink: "Opens in new tab",
        actionsHeading: "Which direction should we take?",
        progressAria: "Progress: {percent}%",
        chartTotal: "Total",
        chartFallbackNote: "Chart data is incomplete, shown as a compact table.",
        copyPrompt: "Copy",
        copiedPrompt: "Copied",
        promptLabel: "Ready prompt",
        openDetails: "View details",
        closeModal: "Close dialog",
        sortBy: "Sort by {column}",
        submitSelection: "Send",
        selectionSent: "Sent",
        selectionReply: "{title}: {value}",
        selectDate: "Select a date",
        fallbackNote: "Data is incomplete, shown in a simplified view.",
        statusLabels: {
          todo: "Pending",
          in_progress: "In progress",
          done: "Done",
        },
      },
      artifacts: {
        roadmap: "Roadmap",
        task_summary: "Task summary",
        research_report: "Research report",
        brief_review: "Brief review",
        highlights: "Key findings",
        gaps: "Gaps",
        recommendations: "Recommendations",
        sources: "Sources",
        openSource: "Open source",
      },
      activity: {
        title: "Activity",
        toggle: "Activity panel",
        close: "Close Activity panel",
        liveSection: "Current run",
        historySection: "History",
        searchPlaceholder: "Search history…",
        emptyHistory: "No saved tasks yet.",
        emptySearch: "No matching results.",
        deleteThread: "Delete",
        deletedToast: "Task deleted from Activity.",
        loading: "Loading…",
        openRun: "Open",
        pendingCount: "{count} pending",
        backgroundActive: "{count} active",
        noLiveRun: "No active run.",
        threadDefault: "New task",
        groups: {
          today: "Today",
          yesterday: "Yesterday",
          earlier: "Earlier",
        },
      },
      sidebar: {
        label: "Agent navigation",
        collapse: "Collapse sidebar",
        expand: "Expand sidebar",
        openMenu: "Open menu",
        closeMenu: "Close menu",
        more: "More",
        recentRuns: "Recent runs",
        viewAllActivity: "View all activity",
        emptyGuest: "Sign in to see your Agent run history.",
        lightMode: "Light mode",
        darkMode: "Dark mode",
      },
      connectors: {
        title: "Permissions & Connectors",
        subtitle: "You decide what Agent can see and do.",
        summaryNone: "No apps connected yet",
        connectCardTitle: "Connect an app",
        connectCardDescription: "Connect the apps you use so Agent can do more for you.",
        summaryNote: "Changes and sending in external apps need your approval.",
        capabilitiesTitle: "What Agent can do",
        capabilities: {
          githubRead: "Read repositories",
          githubWrite: "Change code",
          driveRead: "Read selected files",
          driveWrite: "Change files",
          gmailRead: "Read emails",
          gmailSend: "Send emails",
          notionRead: "Read pages",
          notionWrite: "Create and update pages",
        },
        permission: {
          allowed: "Allowed",
          ask: "Ask first",
          unavailable: "Not possible",
        },
        access: {
          gmail: "Read and send with approval",
          notion: "Read · Update with approval",
        },
        backgroundNote: "Background operations are enabled by default in Agent.",
        openButton: "Permissions & Connectors",
        activeCount: "{active}/{total}",
        enabled: "Active",
        disabled: "Off",
        comingSoon: "Coming soon",
        connectAction: "Connect",
        disconnectAction: "Disconnect",
        connected: "Connected",
        notConnected: "Not connected",
        connectHint: "Click to connect",
        githubConnectedToast: "GitHub connected.",
        githubDisconnectedToast: "GitHub disconnected. To uninstall completely, you can remove the App in GitHub settings.",
        githubConnectError: "Could not complete GitHub connection.",
        githubDisconnectError: "Could not disconnect GitHub.",
        manageAction: "Manage",
        reconnectAction: "Reconnect",
        needsReauth: "Re-authorization required",
        googleDriveConnectedToast: "Google Drive connected.",
        googleDriveDisconnectedToast: "Google Drive disconnected.",
        googleDriveConnectError: "Could not complete Google Drive connection.",
        googleDriveDisconnectError: "Could not disconnect Google Drive.",
        gmailConnectedToast: "Gmail connected.",
        gmailDisconnectedToast: "Gmail disconnected.",
        gmailConnectError: "Could not complete Gmail connection.",
        gmailDisconnectError: "Could not disconnect Gmail.",
        notionConnectedToast: "Notion workspace connected.",
        notionDisconnectedToast: "Notion disconnected.",
        notionConnectError: "Could not complete Notion connection.",
        notionDisconnectError: "Could not disconnect Notion.",
        googleDriveManageTitle: "Google Drive",
        googleDriveManageSubtitle: "Only the files you select here can be read (read-only) by Agent.",
        googleDriveAddFiles: "Add files",
        googleDriveAddingFiles: "Opening…",
        googleDriveSelectedFiles: "Selected files",
        googleDriveNoFiles: "No files selected yet.",
        googleDriveLoadingFiles: "Loading files…",
        googleDriveRemoveFile: "Remove {name} from list",
        googleDriveFilesAddedToast: "Selected files added.",
        googleDriveFileRemovedToast: "File removed from list.",
        googleDrivePickerError: "Could not open Google Picker.",
        googleDriveFilesError: "Could not update Google Drive files.",
        googleDriveNeedsReauthHint: "Access has expired or was revoked. Reconnect to continue.",
        googleDriveFileTooLargeError: "File exceeds the maximum allowed size.",
        googleDriveUnsupportedFileError: "This file type is not supported.",
        readOnlyBadge: "Read-only",
        privacyNote: "Read requests are used only to fulfill your prompt; changes and sends in Gmail or Notion run only with your explicit approval. Connector data is never written to internal memory.",
        privacyPolicyLink: "Privacy Policy",
        termsLink: "Terms of Service",
        manageReposAction: "Manage repositories",
        githubScopeAll: "All repositories",
        githubScopeSelected: "Selected repositories",
        googleDriveFilesCount: {
          one: "{count} file selected",
          few: "{count} files selected",
          many: "{count} files selected",
          other: "{count} files selected",
        },
        closeModal: "Close",
        inline: {
          connectGoogleDriveTitle: "Google Drive is not connected",
          connectGoogleDriveDesc: "Connect your account for read-only access to selected files.",
          connectGoogleDriveBtn: "Connect Google Drive",
          reconnectGoogleDriveTitle: "Reconnect Google Drive",
          reconnectGoogleDriveDesc: "Access expired or was revoked. Reconnect to continue.",
          reconnectGoogleDriveBtn: "Reconnect Google Drive",
          connectGithubTitle: "GitHub is not connected",
          connectGithubDesc: "Connect your account for read-only repository access.",
          connectGithubBtn: "Connect GitHub",
          reconnectGithubTitle: "Reconnect GitHub",
          reconnectGithubDesc: "Access expired or was revoked. Reconnect to continue.",
          reconnectGithubBtn: "Reconnect GitHub",
          connectGmailTitle: "Gmail is not connected",
          connectGmailDesc: "Connect via Composio to read emails and draft or send with your approval.",
          connectGmailBtn: "Connect Gmail",
          reconnectGmailTitle: "Reconnect Gmail",
          reconnectGmailDesc: "Access expired or was revoked. Reconnect to continue.",
          reconnectGmailBtn: "Reconnect Gmail",
          connectNotionTitle: "Notion is not connected",
          connectNotionDesc: "Connect your Notion workspace to read pages and update with your approval.",
          connectNotionBtn: "Connect Notion",
          reconnectNotionTitle: "Reconnect Notion",
          reconnectNotionDesc: "Access expired or was revoked. Reconnect to continue.",
          reconnectNotionBtn: "Reconnect Notion",
          selectDriveFilesTitle: "Select Google Drive files",
          selectDriveFilesDesc: "Choose the files to read for this request right here.",
          selectDriveFilesBtn: "Select files",
          selectingDriveFilesBtn: "Opening…",
          chooseDriveFileQuestion: "Would you like to check one of your existing files, or add a new one?",
          addDriveFileTileLabel: "New file",
          addDriveFileTileAria: "Add a new file from Google Drive",
          driveFilesSelected: "Selected: {names}",
          driveFilesSelectedCount: "{count} files selected",
          selectGithubRepoTitle: "Select a GitHub repository",
          selectGithubRepoDesc: "Pick the repository to inspect for this request.",
          selectGithubRepoFilter: "Filter repositories…",
          selectGithubRepoEmpty: "No authorized repositories found.",
          selectGithubRepoUpdateAccess: "Update access",
          githubRepoPrivate: "Private",
          githubRepoSelected: "Selected: {repo}",
        },
        mentionMenuLabel: "Connectors menu",
        removeConnector: "Remove {name} connector",
        connectedApps: {
          one: "Connected {count} app",
          few: "Connected {count} apps",
          many: "Connected {count} apps",
          other: "Connected {count} apps",
        },
        connectedAppsMenuLabel: "Connected apps",
        sections: {
          connected: "Connected",
          helmer: "Inside Helmer",
          thirdParty: "Available to add",
        },
        thirdParty: {
          github: {
            name: "GitHub",
            description: "Read-only access to repositories, commits, issues, and PRs.",
          },
          googleDrive: {
            name: "Google Drive",
            description: "Read and reference Docs, Sheets, and brief files.",
          },
          gmail: {
            name: "Gmail",
            description: "Read and search emails, and draft or send with your approval.",
            viaComposio: "Connected via Composio",
          },
          notion: {
            name: "Notion",
            description: "Search and read pages and databases, and create or update with your approval.",
          },
          microsoftWord: {
            name: "Microsoft Word",
            description: "Read and reference Word documents (.docx).",
          },
          microsoftExcel: {
            name: "Microsoft Excel",
            description: "Read spreadsheets, tables, and structured data (.xlsx).",
          },
        },
        disableAction: "Disable",
        accessToggle: "Module access",
        approvalTitle: "Before acting",
        approvalOnTitle: "Always ask",
        approvalOnDesc: "Show an approval card in chat before write or edit actions.",
        approvalOffTitle: "Automatic",
        approvalOffDesc: "Run actions in this module directly without waiting for confirmation.",
        savedToast: "Permission updated.",
        saveError: "Could not save permission setting.",
        blockedNotice: "{names} is currently off. Enable it in Connectors to run this action.",
        items: {
          build: {
            name: "Build",
            description: "Read briefs and edit sections when allowed.",
          },
          planner: {
            name: "Planner",
            description: "Read, create, and update your tasks.",
          },
          research: {
            name: "Deep Research Access",
            description: "Start research runs and read their findings.",
          },
          ask: {
            name: "Ask",
            description: "Read Ask chat history and personalization notes.",
          },
        },
      },
      codingHandoff: {
        question: "Want me to prepare a prompt for your coding agent to fix this issue?",
        confirm: "Yes",
        promptWithRepo: "Prepare a ready-to-paste, executable prompt for a coding agent (Antigravity/Codex) to fix the serious code issue found in \"{repo}\" ({summary}). Include exact file paths, line and function names, root cause, and test requirements.",
        promptWithoutRepo: "Prepare a ready-to-paste, executable prompt for a coding agent (Antigravity/Codex) to fix the serious code issue found ({summary}). Include exact file paths, line and function names, root cause, and test requirements.",
      },
      largeSourceNotice: {
        github: "This repository is very large. Reading it may take longer than expected, so you can leave this page and check the result right here later.",
        googleDrive: "This folder is very large. Reading it may take longer than expected, so you can leave this page and check the result right here later.",
      },
      recoveryBanner: {
        lead: "Your last task failed.",
        prompt: "Try again?",
        retry: "Continue",
        closeLabel: "Close",
      },
      guest: {
        title: "Sign in to use Helmer Agent",
        description: "Task execution, approval cards, and isolated Activity history are protected by your account.",
        action: "Sign in",
      },
      personalizationGate: {
        title: "Personalization is required",
        description: "Personalization must be turned on to use Helmer Agent.",
        action: "Open Personalization",
      },
      errors: {
        runFailed: "Something went wrong during execution. You can try again.",
        stoppedMessage: "Execution was stopped. You can run it again anytime.",
        loadFailed: "Could not load Activity data.",
        approvalFailed: "Could not apply this decision. Please try again.",
        ambiguousMutation: "This action may have started on a previous attempt. To avoid duplicate sends or writes, it was not retried automatically — please check Gmail/Notion before trying again.",
        approvalExpired: "This approval request expired. Send the prompt again to continue.",
      },
    },

    // ── User Profile Menu ──────────────────────────────────────────────────
    profileMenu: {
      ariaLabel: "User profile menu",
      openAccount: "{name} · Open account settings",
      personalize: "Personalize",
      support: "Support",
      adminTelemetry: "Admin & Telemetry",
      legalPrivacy: "Legal & Privacy",
      signOut: "Sign out",
      profile: "Profile",
      security: "Security",
      legal: "Legal",
      guestUser: "Guest",
    },


    // ── Keyboard Shortcuts ───────────────────────────────────────────────────
    shortcuts: {
      title: "Keyboard Shortcuts",
      subtitle: "Quick navigation and actions for {platform}",
      closeAria: "Close keyboard shortcuts window",
      hint: "Shortcuts are accessible globally across the workspace. Press ⌘/ or ? anytime.",
      or: "or",
      items: {
        newStrategyOrChat: "New strategy or chat",
        home: "Home",
        archive: "Archive",
        planner: "Planner",
        settings: "Settings",
        toggleMode: "Toggle between Build and Ask modes",
        closeModal: "Close dialog or modal",
      },
    },

    // ── Build Intake (Home) ──────────────────────────────────────────────────
    intake: {
      neonUnavailable: "Temporarily unavailable",
      title: "Turn your business goal into an execution strategy.",
    },

    // ── Clarification ────────────────────────────────────────────────────────
    clarification: {
      questionCounter: "Question {current} of {total}",
    },


    // ── Strategy Workspace ───────────────────────────────────────────────────
    strategy: {
      versionBadge: "v{version}",
    },

    // ── Ask Workspace (Chat) ─────────────────────────────────────────────────
    ask: {
      title: "Strategic Marketing Copilot",
      contextSheet: {
        title: "Add context",
        files: "Files",
        filesDesc: "PDF & documents",
        photos: "Images / Camera",
        photosDesc: "For visual analysis",
        strategies: "My Strategies",
        strategiesDesc: "Add a saved strategy to context",
        tasks: "Planner Tasks",
        tasksDesc: "Select an active task as context",
        deepResearch: "Deep Research",
        deepResearchDesc: "Market & competitor analysis report",
        promptTemplates: "Prompt Templates",
        promptTemplatesDesc: "Starter prompt templates",
        personalIntelligence: "Personal Intelligence",
        personalIntelligenceOn: "Active",
        personalIntelligenceOff: "Disabled",
        clearContext: "Clear context",
        back: "Back",
        briefPrefix: "Brief",
        emptyStrategies: "Archive is currently empty.",
        emptyTasks: "No active tasks in Planner.",
        groundedBriefHint: "Web researched — original brief only",
        groundedBriefToast: "Selected original brief only because this strategy used web research.",
        briefNoTextToast: "Original brief is not available for this item.",
      },
      contextActions: {
        ariaToolbar: "Context quick actions",
        analyze: "Analyze",
        analyzePrompt: "Analyze this strategy in detail: identify core strengths, weaknesses, critical risks, and highest-impact growth opportunities.",
        briefAnalyzePrompt: "Analyze this brief in detail: identify core strengths, weaknesses, critical risks, and highest-impact opportunities.",
        prosAndCons: "Explore pros & cons",
        prosAndConsPrompt: "Critically evaluate the pros and cons of this strategy, highlighting potential pitfalls, trade-offs, and alternative approaches.",
        briefProsAndConsPrompt: "Critically evaluate the pros and cons based on this brief, highlighting potential pitfalls, trade-offs, and alternative approaches.",
        roadmap: "Build execution roadmap",
        roadmapPrompt: "Create a step-by-step execution roadmap for this strategy: include phased milestones, timeline, and key performance indicators.",
        briefRoadmapPrompt: "Create a step-by-step execution roadmap based on this brief: include phased milestones, timeline, and key performance indicators.",
        bottlenecks: "Find bottlenecks & risks",
        bottlenecksPrompt: "Stress-test this strategy to uncover potential execution bottlenecks, resource constraints, and strategic risks.",
        briefBottlenecksPrompt: "Stress-test this brief to uncover potential execution bottlenecks, resource constraints, and key risks.",
        taskPlan: "Create action plan",
        taskPlanPrompt: "Provide a concrete step-by-step action plan and best practices to execute this task efficiently.",
        taskBlockers: "Identify blockers & risks",
        taskBlockersPrompt: "Identify potential blockers and risks during the execution of this task, along with mitigation strategies.",
        taskEffort: "Effort & timeline",
        taskEffortPrompt: "Structure the estimated effort, required resources, and clear success criteria for completing this task.",
        taskSteps: "Immediate steps",
        taskStepsPrompt: "List the first 3 highest-priority, immediate action items to get started on this task right away.",
      },
      heroGreeting: {
        morning: "Good morning, {name}",
        morningAnon: "Good morning",
        afternoon: "Good afternoon, {name}",
        afternoonAnon: "Good afternoon",
        evening: "Good evening, {name}",
        eveningAnon: "Good evening",
        hello: "Hello, {name}",
        helloAnon: "Hello",
        welcome: "Welcome back, {name}",
        welcomeAnon: "Welcome back",
      },
      modelSheet: {
        title: "Select Model",
        autoTitle: "Auto",
        autoDesc: "Automatic routing",
        thirdPartyModels: "Third-party models",
      },
    },

    // ── Archive ──────────────────────────────────────────────────────────────
    archive: {
      workspaceTitle: "Your archive.",
      workspaceSubtitle: "Everything you've built, in one place.",
      buildSomethingNew: "Build something new",
      viewAll: "View all",
      recentStrategies: "Recent strategies",
      noStrategiesYet: "No strategies yet",
    },

    backgroundLimits: {
      buildRunningTitle: "A Build task is already running",
      buildRunningBody: "You can run one Build task in the background at a time.",
      researchRunningTitle: "A research task is already running",
      researchRunningBody: "You can run one Deep Research task in the background at a time.",
      hourlyLimitTitle: "Background task limit reached",
      hourlyLimitBody: "You can run up to 8 Build and Deep Research background tasks per hour. Please try again later.",
      nextAvailable: "Next available at {time}.",
      continueInBackground: "Continue in background",
      runningInBackground: "Running in background",
      researchBackgroundStarted: "Research is continuing in the background and will remain in this chat when finished.",
      backgroundUnavailableTitle: "Background execution unavailable",
      backgroundUnavailableBody: "Background execution is temporarily unavailable. Keep this tab open to finish in foreground.",
    },

    // ── Planner ──────────────────────────────────────────────────────────────
    planner: {
      workspaceViews: "Workspace views",
      tasksLabel: "Tasks",
      filtersLabel: "Task filters",
      reminderSaveError: "Couldn’t save the reminder setting.",
      heroTitle: "Your next move.",
      heroSubtitle: "Make progress on what matters.",
      capturePlaceholder: "Ask Helmer to add anything…",
      newTask: "New task",
      timeframeLabel: "Task timeframe",
      savingTask: "Saving task…",
      taskAdded: "Task added.",
      saveTaskError: "Couldn’t add the task.",
      updateTaskError: "Couldn’t update the task.",
      loadTasksError: "Couldn’t load tasks.",
      loadingTasks: "Loading tasks…",
      retryTasks: "Try again",
      progress: "Overall progress",
      progressCaption: "{done} of {total} tasks completed",
      labels: { active: "Active", completed: "Completed", priority: "Priority", archive: "Archive" },
      searchTasks: "Search tasks",
      searchPlaceholder: "Search tasks…",
      closeSearch: "Close search",
      searchEmpty: "No tasks match your search.",
      emptyFilters: {
        active: "No active tasks.",
        completed: "No completed tasks.",
        priority: "No priority tasks.",
        archive: "No tasks in the archive.",
      },
      emptyCapture: "Add your first task above.",
      timeframes: {
        today: "Today", hours48: "Next 48 Hours", hours72: "Next 72 Hours",
        days7: "Next 7 Days", days14: "Next 14 Days", days30: "Next 30 Days",
        days60: "Next 60 Days", general: "General Tasks",
      },
      groups: {
        overdue: "Overdue", today: "Today", hours48: "Next 48 hours", hours72: "Next 72 hours",
        days7: "Next 7 days", week: "This week", days14: "Next 14 days", days30: "Next 30 days",
        days60: "Next 60 days", general: "General", completed: "Completed", spotlight: "Top priorities",
      },
      expandGeneral: "Expand general tasks",
      collapseGeneral: "Collapse general tasks",
      activeInGroup: "{count} active",
      completedInGroup: "{count} completed",
      selectGroup: "Select all active tasks in this group",
      selectTask: "Select task",
      markActive: "Mark active",
      markCompleted: "Mark completed",
      priorityTask: "High priority task",
      executeTooltip: "Open this task in Ask",
      actions: "Actions",
      source: "Source",
      added: "Added",
      dateAdded: "Date added",
      statusCompleted: "Completed",
      statusInProgress: "In progress",
      statusReady: "Ready",
      priorityMarked: "Task marked as priority.",
      priorityRemoved: "Task removed from priorities.",
      deleteConfirm: "Are you sure you want to delete this task?",
      deleteAction: "Delete",
      deleteError: "Couldn’t delete the task.",
      feedbackRemoved: "Feedback removed.",
      feedbackError: "Couldn’t record feedback.",
      prioritizeError: "Couldn’t prioritize tasks.",
      registrationRequired: "Registration required",
      signUp: "Sign up",
      title: "Planner",
      agentMigrationNotice: "Planner is moving into Helmer Agent soon. You’ll no longer need to add tasks manually. Manage your tasks automatically from one place with Agent.",
      addButton: "Add Task",
      taskCompletedToast: "Task marked as completed.",
      taskReopenedToast: "Task marked as active.",
      taskDeletedToast: "Task deleted.",
      selectAll: "Select All",
      deselectAll: "Deselect All",
      executeTask: "Execute",
      generateRoadmap: "Prepare execution map",
      tasksSelected: "{count} tasks selected",
      priorityBannerTitle: "Priorities classified by AI",
      priorityBannerSubtitle: "High-leverage tasks isolated for immediate breakthrough and execution.",
      reprioritizeWithLuna: "Re-prioritize",
      prioritizingWithLuna: "Analyzing and separating tasks...",
      prioritizeSuccess: "Separated {count} priority tasks ✓",
      noPriorityTasks: "No priority tasks yet",
      noPriorityDesc: "Run the AI model to automatically isolate your high-impact strategic tasks.",
      prioritizeBtn: "Prioritize tasks",
      markPriority: "Mark as priority",
      unmarkPriority: "Remove from priority",
      notifications: "Notifications",
      notificationsTooltip: "Planner notifications",
      notifWindowSubtitle: "Pending priority tasks",
      notifRemindLater: "Remind me later",
      notifReviewTasks: "Review tasks",
      notifDeactivate: "Deactivate",
      notifRemindersActive: "Reminders active",
      notifAllCaughtUp: "All caught up",
      notifAllCaughtUpDesc: "No pending priority tasks waiting for execution ✓",
      notifSnoozedToast: "Reminder snoozed for 2 hours",
      notifDisabledToast: "Planner notifications disabled",
      notifEnabledToast: "Planner notifications enabled",
      taskHelpfulQuestion: "Was this task helpful?",
      taskHelpfulYes: "Helpful",
      taskHelpfulNo: "Not helpful",
      taskFeedbackRecorded: "Feedback recorded ✓",
    },


    // ── Limits & Usage ───────────────────────────────────────────────────────
    limits: {
      title: "Usage & Limits",
      subtitle: "Monitor your workspace activity and tier allowances.",
    },

    // ── Settings ─────────────────────────────────────────────────────────────
    settings: {
      kicker: "WORKSPACE",
      title: "Settings",
      subtitle: "Manage your account, brand intelligence, and security preferences.",
      guestTitle: "Save Your Progress",
      guestSubtitle: "You can use Helmer as a guest. Creating a free account syncs your strategies across all devices.",
      guestPanelTitle: "Account is Optional",
      guestPanelIntro: "Your work is currently saved locally in this browser. Create a free account to access it anywhere.",
      guestSignupBtn: "Create Free Account",
      guestLoginBtn: "Sign In",
      navigation: {
        label: "Account settings",
        back: "Back to workspace",
        workspace: "Workspace",
        mobileAccount: "Account",
        personalAccount: "Personal account",
        guestAccount: "Guest session",
        guestName: "Guest workspace",
      },
      tabs: {
        account: "Account",
        experience: "Personalization",
        security: "Security",
        legal: "Legal & Privacy",
      },
      languageSelector: {
        title: "Interface language",
        hint: "Choose your preferred interface language.",
        az: "Azərbaycan dili",
        en: "English",
        tr: "Türkçe",
        es: "Español",
        ru: "Русский",
        toastChanged: "Interface language updated.",
      },
      account: {
        title: "Your account.",
        description: "Manage your identity and preferences.",
        information: "Account information",
        emailAddress: "Email address",
        memberSince: "Member since",
        memberSinceDate: "{month} {year}",
        membershipMonths: [
          "January", "February", "March", "April", "May", "June",
          "July", "August", "September", "October", "November", "December",
        ],
        notAvailable: "Not available",
        preferences: "Preferences",
        editProfile: "Edit profile",
        cancel: "Cancel",
        noEmail: "No email address added",
        verifyNewEmail: "Verify your new email: {email}",
        verificationHint: "Enter the 6-digit code sent to your new email address.",
        verificationCode: "6-digit code",
        confirmEmail: "Confirm email",
        resendCode: "Resend code",
        codeResent: "Verification code resent.",
        codeSent: "Verification code sent to {email}.",
        emailVerified: "Email address updated and verified.",
        guestSyncTitle: "Cloud Strategy Vault & Device Sync",
        guestSyncDescription: "Your campaigns, personas, and custom instructions are saved in this browser. Create a free account to back them up securely and access your work anywhere.",
        guestSignup: "Create account",
        guestLogin: "Log in",
        fullName: "Full Name",
        username: "Username",
        email: "Email",
        saveBtn: "Save changes",
        saving: "Saving…",
        successToast: "Account information updated.",
        dangerZoneTitle: "Danger Zone",
        deleteAccountBtn: "Delete Account",
        deleteAccountIntro: "Permanently delete your account and workspace data with a 14-day recovery window.",
      },
      experience: {
        editorial: {
          title: "Your Helmer.",
          intro: "Make Helmer work the way you do.",
          master: "Personal Intelligence",
          masterDescription: "Personalized to you.",
          intelligence: "Intelligence",
          identity: "Identity",
          workspace: "Workspace",
          memory: "Memory",
          memoryTitle: "Helmer knows you.",
          memoryDescription: "Your preferences, context and the things that matter to you.",
          memoryOne: "{count} memory",
          memoryCount: "{count} memories",
          migrationTitle: "Bring your memory",
          migrationDescription: "Continue without starting from scratch.",
          context: "Personalized context",
          askDescription: "Use relevant personal context in conversations.",
          askUnavailable: "Auto-context requires model improvement to be enabled.",
          buildDescription: "Adapt strategies to your brand profile and tone.",
          profile: "Business profile",
          style: "Communication style",
          styleDescription: "Choose how Helmer communicates your ideas.",
          preferences: "Workspace preferences",
          defaultMode: "Default workspace",
          defaultModeDescription: "Choose where you start when you open Helmer.",
          guestMemoryTitle: "Keep your memory with your account.",
          guestMemoryDescription: "Create an account or sign in to save your brand profile and memory notes.",
          signUp: "Create account",
          logIn: "Log in",
          appearance: "Appearance",
          light: "Light",
          dark: "Dark",
          themeNotice: "Theme set to {theme}.",
        },
        brandName: "Brand / Company Name",
        industry: "Industry / Vertical",
        primaryMarket: "Primary Market / Geography",
        targetAudience: "Target Audience",
        unsavedChanges: "Unsaved changes",
        masterSyncNote: "Note: Personalized AI and \"Model Improvement\" are linked — turning off either one automatically disables the other.",
        scopeAutoSaveTitle: "Build Auto-Save",
        buildEmailsTitle: "Build completion emails",
        buildEmailsDesc: "Receive an email when your background Build tasks are completed.",
        scopeAutoSaveDesc: "Automatically saves and archives strategies generated in Build mode.",
        autoSaveToastActive: "Strategy auto-save enabled.",
        autoSaveToastInactive: "Strategy auto-save disabled.",
        plannerNotifTitle: "Planner Priority Reminders",
        plannerNotifToggleDesc: "Display reminders about pending priority tasks each time you open the workspace.",
        saveBtn: "Save Changes",
      },
      security: {
        title: "Security & access.",
        intro: "Stay in control of your account and data.",
        authentication: "Authentication",
        dataPrivacy: "Data & privacy",
        accountActions: "Account actions",
        passwordTitle: "Password",
        passwordDesc: "Manage your sign-in credentials.",
        openPasswordBtn: "Change password",
        sessionsTitle: "Active sessions",
        sessionsDesc: "Manage access from your other devices.",
        protectionTitle: "Security & data protection",
        protectionDesc: "How Helmer protects your information.",
        connectionTitle: "Encrypted connection",
        connectionDesc: "HTTPS protects data sent between your browser and the workspace.",
        sessionSafetyTitle: "Session & account safety",
        sessionSafetyDesc: "Helmer uses secure session cookies to protect your account.",
        dataControlTitle: "Data control",
        dataControlDesc: "You can manage your saved strategies, account data, and workspace memory.",
        currentPassword: "Current Password",
        newPassword: "New Password",
        confirmPassword: "Confirm New Password",
        updatePasswordBtn: "Update Password",
        changePasswordBtn: "Update Password",
        updatingPassword: "Updating…",
        passwordUpdatedToast: "Password updated successfully.",
        signOutTitle: "Sign out",
        signOutDesc: "End your current session.",
        signOutBtn: "Sign out",
        logoutBtn: "Log Out",
        deleteAccountTitle: "Delete account",
        deleteAccountDesc: "14-day recovery period before permanent deletion.",
        deleteAccountBtn: "Delete account",
        modelImprovementTitle: "Improve Helmer",
        modelImprovementDesc: "Contribute to model and system improvement. Requires Personalization.",
        modelImprovementInfoBtn: "More information",
        modelImprovementInfoDetails: "Personalization must be on to enable this option. Turning this option off allows personalization to stay on, but excludes new interaction content from model improvement; only necessary operational data is retained.",
        guestModelImprovementInfoDetails: "Turn on Personalization to enable this option. In a guest session, turning this option off also turns off Personalization. New interaction content is then excluded from model improvement.",
        modelImprovementDeactivatedToast: "Contribution to model improvement deactivated.",
        modelImprovementActivatedToast: "Contribution to model improvement enabled.",
      },
      legal: {
        title: "Legal & privacy.",
        intro: "Transparency, trust, and your rights.",
        documents: "Legal documents",
        termsTitle: "Terms of Service",
        termsDesc: "Understand the terms of using Helmer.",
        privacyTitle: "Privacy Policy",
        privacyDesc: "How we handle and protect your data.",
        reporting: "Reporting",
        reportTitle: "Something not right?",
        reportDesc: "Report a privacy concern, copyright issue, or unexpected behavior.",
        reportAction: "Submit a report",
        contactSupport: "Contact support",
        viewTerms: "Read Terms of Service",
        viewPrivacy: "Read Privacy Policy",
        reportIssueTitle: "Report an Issue / Legal Notice",
        reportIssueIntro: "Report copyright concerns, sensitive content, or system inaccuracies.",
        issueType: "Issue Category",
        issueTypeSelect: "Select issue category",
        issueTypes: {
          copyright: "Copyright or intellectual property infringement",
          privacy: "Personal data or privacy violation",
          harmful: "Harmful, unethical, or misleading content",
          incorrect: "Critical factual inaccuracy or misinformation",
          other: "Other legal or technical issue",
        },
        issueDesc: "Detailed Description",
        issueDescPlaceholder: "Describe the issue and where you encountered it...",
        issueEmail: "Contact Email (optional)",
        submitReportBtn: "Submit Report",
        submittingReport: "Submitting…",
        reportSuccessToast: "Your report has been submitted. Thank you for helping keep Helmer safe.",
        report: {
          title: "Report an issue.",
          intro: "Tell us what happened. We're here to listen.",
          close: "Close",
          notice: "AI responses may contain inaccuracies and should not be construed as professional legal or financial advice. For more details, review our {terms}.",
          referencedResponse: "Referenced Response",
          aiResponse: "AI Response",
          model: "Model: {model}",
          category: "What is your concern?",
          categoryLabels: ["Copyright", "Privacy", "Harmful or inaccurate advice", "Trademark", "Other legal concern"],
          categories: [
            "Copyright or intellectual property infringement",
            "Personal data and privacy violation",
            "Inaccurate, harmful, or dangerous legal advice",
            "Trademark or brand right violation",
            "Other legal or compliance issue",
          ],
          description: "Tell us more",
          descriptionPlaceholder: "Describe what happened...",
          email: "Contact email",
          optional: "Optional",
          emailPlaceholder: "you@example.com",
          emailHint: "So we can follow up on your report.",
          cancel: "Cancel",
          categoryError: "Please select an issue category.",
          descriptionError: "Please provide a detailed description (at least 5 characters).",
          submitError: "Your report couldn’t be sent. Please try again.",
          submit: "Submit report",
          submitting: "Submitting…",
          received: "Report received.",
          thanks: "Thank you for bringing this to our attention.",
          done: "Done",
          emailError: "Enter a valid email address or leave this field blank.",
          rateLimitError: "Too many reports were submitted. Please try again later.",
        },
      },
    },

    // ── Authentication Screens ───────────────────────────────────────────────
    auth: {
      or: "or",
      progress: "Step {step} / 3",
      guest: "Continue as guest",
      showPassword: "Show password",
      hidePassword: "Hide password",
      consent: {
        intro: "For a new account, I confirm that I am at least 18, have legal capacity and provide accurate information. I accept the ",
        terms: "Terms of Service",
        between: " and acknowledge the ",
        privacy: "Privacy Policy",
        end: ".",
      },
      pendingRegistration: {
        title: "Confirm registration",
        subtitle: "Confirm your age and legal terms to finish creating your new Helmer account with Google.",
        accountLabel: "Google account",
        statementTitle: "Age and legal consent",
        confirmBtn: "Confirm and continue",
        confirming: "Creating account…",
        cancelBtn: "Cancel",
        cancelling: "Cancelling…",
        loading: "Checking registration session…",
        expiredTitle: "Confirmation session expired",
        expiredNotice: "Your registration confirmation session was not found or has expired. You can try again with Google anytime.",
        retryBtn: "Back to sign up",
      },
      login: {
        title: "Sign In",
        heading: "Sign in to Helmer",
        identifierLabel: "Email or username",
        passwordLabel: "Password",
        forgotPasswordLink: "Forgot password?",
        submitBtn: "Sign In",
        submitting: "Signing in…",
        googleBtn: "Sign in with Google",
        noAccountPrompt: "Don't have an account?",
        signupLink: "Create account",
      },
      signup: {
        title: "Create Account",
        fullNameLabel: "Full Name",
        usernameLabel: "Username",
        emailLabel: "Email",
        passwordLabel: "Password",
        passwordRequirements: "At least 10 characters, including letters and numbers.",
        submitBtn: "Create Account",
        submitting: "Creating account…",
        googleBtn: "Sign up with Google",
        hasAccountPrompt: "Already have an account?",
        loginLink: "Sign in",
      },
      onboarding: {
        welcomeTitle: "Welcome, {name}",
        subtitle: "Briefly customize Helmer for your specific workflow.",
        roleLabel: "Your role or field:",
        roles: {
          marketing: { title: "Marketing", desc: "Digital marketing, brand & growth" },
          startup: { title: "Startup / Founder", desc: "Product development & go-to-market" },
          business: { title: "Business Management", desc: "Leadership, operations & strategy" },
          ecommerce: { title: "E-Commerce", desc: "Online store, retail & direct sales" },
          freelance: { title: "Freelance", desc: "Independent consultant or agency" },
          other: { title: "Other", desc: "Other custom domain or project" },
        },
        goalLabel: "Primary purpose / goal:",
        goals: {
          strategy: { title: "Build Strategy", desc: "Market analysis, positioning & roadmap" },
          content: { title: "Create Content", desc: "Campaign concepts & creative messaging" },
          execution: { title: "Execution & Analytics", desc: "Task execution, KPIs & performance tracking" },
        },
        continueBtn: "Continue",
        skipBtn: "Skip",
        submitting: "Saving…",
      },
      overview: {
        title: "Welcome to Helmer Workspace",
        subtitle: "Strategic management, AI execution, and unified workflows in one place.",
        cards: {
          strategy: {
            title: "Strategic Management",
            desc: "Clear business objectives, market research, competitive insights, and step-by-step growth roadmaps.",
          },
          execution: {
            title: "AI-Powered Execution",
            desc: "AI-powered deep copilot for rapid campaign concepts, creative copy, and execution.",
          },
          workflow: {
            title: "Unified Workflows",
            desc: "Built-in task planner, instant PDF/DOCX exports, and real-time performance tracking.",
          },
        },
        enterBtn: "Enter Workspace",
      },
      forgotPassword: {
        title: "Reset Password",
        subtitle: "Enter your email address and we will send you a reset link.",
        emailLabel: "Email address",
        submitBtn: "Send Reset Link",
        submitting: "Sending…",
        backToLogin: "Back to sign in",
        sentNotice: "If an account exists for this email, a reset link has been sent. Please check your inbox.",
      },
      resetPassword: {
        title: "Set New Password",
        subtitle: "Enter a strong new password for your account.",
        newPasswordLabel: "New Password",
        confirmPasswordLabel: "Confirm New Password",
        submitBtn: "Update Password",
        submitting: "Updating…",
        successNotice: "Your password has been updated. You can now sign in with your new password.",
      },
      verifyEmail: {
        title: "Verify Your Email",
        subtitle: "Enter the 6-digit verification code sent to {email}.",
        codeLabel: "6-digit verification code",
        submitBtn: "Verify Code",
        submitting: "Verifying…",
        resendBtn: "Resend code",
        resendSuccess: "Verification code resent.",
      },
      migration: {
        prompt: "Transfer {count} strategies from this browser to your account?",
        confirmBtn: "Transfer & Continue",
        skipBtn: "Continue without transferring",
      },
    },

    // ── Delete Account Modal ─────────────────────────────────────────────────
    deleteAccountModal: {
      title: "Confirm Account Deletion",
      subtitle: "14-Day Recovery Window",
      closeAria: "Close",
      callout: "Your account is not permanently erased immediately. A 14-day recovery window is provided.",
      rule1Title: "Immediate Access Revocation:",
      rule1Desc: "Your active session ends immediately and your account enters protected deactivation status.",
      rule2Title: "Effortless 14-Day Restoration:",
      rule2Desc: "Changed your mind? Simply sign in within 14 days to cancel deletion and restore all workspace data.",
      rule3Title: "Permanent Data Erasure:",
      rule3Desc: "After 14 days without login, all strategies, conversations, and account records will be permanently deleted.",
      confirmInputLabel: 'Type "DELETE" or "SIL" to confirm:',
      confirmInputPlaceholder: "DELETE or SIL",
      confirmBtn: "Deactivate & Schedule Deletion",
      canceling: "Canceling…",
      cancelBtn: "Cancel",
    },

    // ── Common UI / Toasts / Errors ──────────────────────────────────────────
    common: {
      disclaimer: "Helmer may produce inaccurate information. Verify important strategic decisions.",
      save: "Save",
      cancel: "Cancel",
      delete: "Delete",
      edit: "Edit",
      close: "Close",
      copy: "Copy",
      copied: "Copied",
      loading: "Loading…",
      success: "Success",
      error: "An error occurred",
      retry: "Retry",
      back: "Back",
      continue: "Continue",
      all: "All",
      search: "Search",
      filter: "Filter",
      sort: "Sort",
      actions: "Actions",
      notAvailable: "N/A",
      genericError: "Unable to complete request. Please try again in a moment.",
      networkError: "Please check your internet connection.",
      sessionExpired: "Your session has expired. Please sign in again.",
    },


    // ── Install App (PWA) Modal ──────────────────────────────────────────────
    installModal: {
      title: "Install Helmer App",
      subtitle: "Add Helmer to your device for instant access and a full-screen app experience.",
      installedSuccess: "App installed successfully ✓",
      alreadyInstalledToast: "App is already installed on your device ✓",
      closeAria: "Close dialog",
      understandBtn: "Got it",
      iosBadge: "iOS (Safari)",
      iosStep1Title: "Tap the Share button",
      iosStep1Desc: "Tap the 'Share' icon (square with upward arrow) in Safari's bottom toolbar.",
      iosStep2Title: "Select 'Add to Home Screen'",
      iosStep2Desc: "Scroll down and tap 'Add to Home Screen' (+).",
      iosStep3Title: "Confirm by tapping 'Add'",
      iosStep3Desc: "Tap 'Add' in the top-right corner to complete installation.",
      androidBadge: "Android & Chromium",
      androidStep1Title: "Open browser menu",
      androidStep1Desc: "Tap the three dots (⋮) menu in the top right corner of your browser.",
      androidStep2Title: "Select 'Install app'",
      androidStep2Desc: "Tap 'Install app' or 'Add to Home screen'.",
      androidStep3Title: "Confirm installation",
      androidStep3Desc: "Tap 'Install' on the confirmation prompt to add Helmer.",
      desktopBadge: "Desktop",
      desktopStep1Title: "Look at the address bar",
      desktopStep1Desc: "Click the 'Install' icon located on the right side of the address bar.",
      desktopStep2Title: "Click 'Install'",
      desktopStep2Desc: "Confirm the prompt to install Helmer on your computer.",
      desktopStep3Title: "Launch Helmer",
      desktopStep3Desc: "Helmer will open in its own distraction-free app window.",
    },

    // ── Helmer 5 Launch Intro ────────────────────────────────────────────────
    releaseIntro: {
      title: "Introducing Helmer 5",
      subtitle: "Speed, deeper reasoning, and parallel workflows — the next generation of Helmer is here.",
      cta: "Explore Helmer 5",
      closeAria: "Close Helmer 5 introduction",
      bannerAlt: "Helmer 5",
    },



    // ── Changelog / What's New ────────────────────────────────────────────────
    changelog: {
      title: "What's new",
      "readMore": "Continue",
      "moreVersions": "More versions",
      closeAria: "Close What's new dialog",
      feedbackBtn: "Send Feedback",
      feedbackSubject: "Helmer Feedback & Suggestions",
      versions: [
        {
          version: "v5.0",
          name: "Helmer 5",
          subtitle: "The pace is changing.",
          summary: "More capable AI models, a workspace built for parallel work, and even more models from leading providers on the horizon. This is Helmer 5.",
          date: "November 2026",
          highlights: [
            {
              title: "Desktop Split View and mobile Dual View",
              desc: "Work across Ask and Build side by side on desktop, or switch fluidly in mobile Dual View while following live Build progress.",
            },
            {
              title: "Parallel chats and background Build",
              desc: "Run multiple Ask conversations simultaneously while Build strategy generation continues reliably in the background even if you navigate away or reconnect.",
            },
            {
              title: "OpenAI flagship models and adaptive reasoning",
              desc: "Powered by OpenAI's flagship GPT-6.2 Sol and GPT-6.3 Astra models. Balance speed and reasoning depth directly in Ask, while Build adapts to complexity with smarter routing and targeted refinement.",
            },
            {
              title: "Sharper live web search and verified sources",
              desc: "Real-time web research responds faster with verified citations presented cleanly inside each response's source details.",
            },
            {
              title: "Stronger security and elevated reliability",
              desc: "Hardened Google and email sign-in, stronger session stability, and a more responsive everyday workspace.",
            },
          ],
        },
        {
          version: "v4.5",
          subtitle: "Bringing Helmer to a serious product standard",
          summary: "Faster responses, a refreshed interface, and rock-solid reliability in everyday work.",
          date: "November 2026",
          highlights: [
            {
              title: "Refreshed navigation and Planner",
              desc: "Cleaner sidebar, redesigned Planner view, polished dark mode, and smoother mobile screens.",
            },
            {
              title: "Faster, smoother responses",
              desc: "Near-instant response start, fluid streaming in Ask and Build, and parallel chat support.",
            },
            {
              title: "Smarter search and focus",
              desc: "Web search triggers only when needed, paired with context suggestions and a clutter-free workspace.",
            },
            {
              title: "Seamless sign-in and account safety",
              desc: "Smoother Google sign-in, strict account privacy, and reliable task saving without lost edits.",
            },
          ],
        },
        {
          version: "v4.0",
          subtitle: "Modern foundational architecture meeting high security standards",
          date: "October 2026",
          highlights: [
            {
              title: "Zero-trust foundational architecture",
              desc: "Strict tenant isolation, worker thread sandboxing, and immutable system integrity.",
            },
            {
              title: "Ask Deep Research",
              desc: "Full equivalent of Build mode deep research delivering ultra-fast market intelligence.",
            },
            {
              title: "Direct document export in Ask",
              desc: "Create and export Word (.docx), Excel (.xlsx), PDF, and PowerPoint (.pptx) files directly in chat.",
            },
            {
              title: "Search Grounding in Build mode",
              desc: "Real-time web search grounding strategies in live market data and verified facts.",
            },
            {
              title: "Enhanced model output quality",
              desc: "Rigorous instruction tuning maximizing analytical depth and actionable clarity.",
            },
            {
              title: "Multi-model collaborative execution",
              desc: "Coordinated orchestration where specialized models collaborate concurrently on one query.",
            },
          ],
        },
        {
          version: "v3.5",
          subtitle: "Deep Calibration & Local Market Engine",
          date: "September 2026",
          highlights: [
            {
              title: "Deep model calibration",
              desc: "Epistemic humility, factual accuracy, reduced hallucination risk, and live web grounding.",
            },
            {
              title: "Azerbaijan Market Engine",
              desc: "Adapted for local consumer psychology, payment rails, and B2C/B2B market realities.",
            },
            {
              title: "Interface enhancements",
              desc: "UI/UX refinement, system stabilization, and interaction polish.",
            },
          ],
        },
        {
          version: "v3.0",
          subtitle: "Autonomous Planning & Multi-step Workflows",
          date: "August 2026",
          highlights: [
            {
              title: "Autonomous workflows",
              desc: "Multi-step workflows and deeply structured execution planning.",
            },
          ],
        },
        {
          version: "v2.0",
          subtitle: "Autonomous Mode & Dynamic Strategy",
          date: "November 2025",
          highlights: [
            {
              title: "Dynamic strategy generation",
              desc: "Transition to autonomous execution mode and dynamic strategy generation.",
            },
          ],
        },
        {
          version: "v1.0",
          subtitle: "Foundational Architecture & MVP",
          date: "December 2024",
          highlights: [
            {
              title: "Initial MVP launch",
              desc: "Foundational architecture and initial MVP platform launch.",
            },
          ],
        },
      ],
    },

    starterGuide: {
      buildCardTitle: "Build mode",
      buildCardSubtitle: "How to build a strategy?",
      buildCardBadge: "Roadmap",
      askCardTitle: "Ask mode",
      askCardSubtitle: "How to ask & research?",
      askCardBadge: "Live consult",
      ariaRegion: "Getting started guide cards",
      buildCardAria: "Open Build mode getting started guide",
      askCardAria: "Open Ask mode getting started guide",
      modalTitleBuild: "Build mode",
      modalTitleAsk: "Ask mode",
      tabBuild: "Build",
      tabAsk: "Ask",
      principleHeading: "Overview",
      buildPrinciple: "Turns your business objective into structured market analysis, competitive positioning, and an execution roadmap. Export the finished strategy to Word, Excel, PowerPoint, or PDF, or send tasks directly to Planner.",
      askPrinciple: "Delivers real-time strategic guidance powered by live Google Search, document analysis (PDF, Excel, Word, images), and your saved strategies or Planner context.",
      stepsHeading: "Workflow",
      buildStep1Title: "Define the goal",
      buildStep1Desc: "Describe your product, market, or target in 1–2 sentences.",
      buildStep2Title: "Refine parameters",
      buildStep2Desc: "Answer brief follow-ups on audience, budget, and geography when prompted.",
      buildStep3Title: "Export & execute",
      buildStep3Desc: "Download formatted deliverables or track action items in Planner.",
      askStep1Title: "Ask or attach files",
      askStep1Desc: "Submit any business question or upload documents for review.",
      askStep2Title: "Attach context",
      askStep2Desc: "Attach a saved strategy or a Planner task.",
      askStep3Title: "Select reasoning depth",
      askStep3Desc: "Switch to High thinking for multi-angle strategic trade-offs.",
      examplesHeading: "Examples",
      buildExample1: "6-month go-to-market strategy for a B2B SaaS product",
      buildExample2: "Execution roadmap & competitor analysis for a premium coffee delivery startup",
      buildExample3: "Omnichannel marketing strategy to double retail clothing sales",
      askExample1: "How can we reduce customer acquisition cost (CAC) by 25% without sacrificing quality?",
      askExample2: "How to differentiate from dominant competitors without engaging in price wars?",
      askExample3: "What key metrics must be highlighted in an early-stage seed pitch deck?",
      btnStartBuild: "Start in Build mode",
      btnStartAsk: "Start in Ask mode",
      modalCloseAria: "Close",
      dismissAria: "Don't show again",
    },
  },
  tr: { ...trCore, ...trSettings, securityUi: security.tr, ui: ui.tr },
  es: { ...esCore, ...esSettings, securityUi: security.es, ui: ui.es },
  ru: { ...ruCore, ...ruSettings, securityUi: security.ru, ui: ui.ru },
};

/**
 * Legal documents in Azerbaijani and English.
 */
export const LEGAL_DOCS_I18N = {
  az: {
    terms: {
      title: "İstifadə Şərtləri",
      subtitle: "Helmer Strategy OS platformasının istifadə qaydaları və hüquqi şərtləri",
      html: `
        <table class="legal-table">
          <thead>
            <tr>
              <th>Sənəd Rekvizitləri</th>
              <th>Təfsilat</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Qüvvəyə minmə tarixi</strong></td>
              <td>13 noyabr 2026</td>
            </tr>
            <tr>
              <td><strong>Xidmət operatoru</strong></td>
              <td>Innova Group Azerbaijan</td>
            </tr>
            <tr>
              <td><strong>Rəsmi internet informasiya ehtiyatı</strong></td>
              <td><a href="https://helmeros.com">helmeros.com</a></td>
            </tr>
            <tr>
              <td><strong>Hüquqi və texniki əlaqə ünvanı</strong></td>
              <td><a href="mailto:support@helmeros.com">support@helmeros.com</a></td>
            </tr>
          </tbody>
        </table>

        <div class="legal-highlight-box">
          <strong>✦ Preambula və Süni İntellekt İnfrastrukturu</strong>
          <p>Helmer Strategy OS platforması analitik tədqiqatların aparılması, biznes strategiyalarının modelləşdirilməsi, bazar araşdırmaları və strukturlaşdırılmış analitik məlumatların hasil edilməsi məqsədilə süni intellekt alqoritmlərindən, böyük dil modellərindən (LLM), tətbiqi proqramlaşdırma interfeyslərindən (API) və üçüncü tərəf hesablama texnologiyalarından istifadə edir. İstifadə olunan sistem modelləri, texniki provayderlər və arxitektur həllər platformanın əməliyyat zərurətlərinə müvafiq qaydada Innova Group Azerbaijan tərəfindən birtərəfli şəkildə dəyişdirilə və ya yenilənə bilər.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 1. Ümumi Müddəalar və Tərəflərin Razılığı</h3>
          <p>1.1. Bu İstifadə Şərtləri (“Şərtlər”) Innova Group Azerbaijan tərəfindən idarə olunan Helmer Strategy OS platformasına (“Helmer Strategy OS”, “Helmer”, “Platforma”, “Xidmət”) giriş və ondan istifadə qaydalarını, eləcə də tərəflərin hüquq və vəzifələrini tənzimləyir.</p>
          <p>1.2. Platformadan hər hansı formada istifadə edilməsi, o cümlədən hesabın qeydiyyatdan keçirilməsi və ya sistemə sorğuların göndərilməsi istifadəçinin bu Şərtlərlə tam tanış olduğunu, onların hüquqi qüvvəsini anladığını və icrasına dair qeyd-şərtsiz razılıq verdiyini təsdiq edir. Bu Şərtlərlə razılaşmayan şəxslərin Platformadan istifadə hüququ yoxdur.</p>
          <p>1.3. Helmer Strategy OS strateji və biznes təhlillərinə yardımçı xarakterli rəqəmsal proqram təminatı mühitidir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 2. Yaş Həddi və Hüquqi Fəaliyyət Qabiliyyəti</h3>
          <p>2.1. Azərbaycan Respublikasının Mülki Məcəlləsinin müvafiq tələblərinə uyğun olaraq, Platforma yalnız tam fəaliyyət qabiliyyətli və 18 yaşına çatmış şəxslərin istifadəsi üçün nəzərdə tutulur.</p>
          <p>2.2. Platformadan istifadə edən hər bir şəxs ən azı 18 yaşının tamam olduğunu, müqavilə bağlamaq və öhdəlik götürmək üçün zəruri hüquq və fəaliyyət qabiliyyətinə malik olduğunu rəsmi qaydada bəyan və təsdiq edir.</p>
          <p>2.3. Platformanın 18 yaşına çatmamış şəxslər tərəfindən istifadə edildiyi aşkar edildikdə, Innova Group Azerbaijan xəbərdarlıq etmədən müvafiq hesaba xidmət göstərilməsini dərhal və birtərəfli qaydada dayandırmaq və ya xitam vermək hüququnu özündə saxlayır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 3. Peşəkar Məsləhətin İstisnası və Etibarlılıq Qadağası (Non-Reliance)</h3>
          <p>3.1. Platforma vasitəsilə təqdim olunan bütün analitik strukturlar, biznes modelləri, bazar təhlilləri, büdcə bölgüləri və fəaliyyət planları sırf yardımçı, konseptual və məlumatlandırıcı xarakter daşıyır.</p>
          <p>3.2. Platformanın fəaliyyəti və təqdim etdiyi nəticələr peşəkar hüquqi, maliyyə, investisiya, vergi və ya lisenziyalaşdırılan digər sahələr üzrə ekspert rəyini əvəz etmir. İstifadəçi ilə Innova Group Azerbaijan arasında heç bir fiduciar, konsaltinq və ya digər peşəkar vəkillik münasibəti formalaşmır.</p>
          <p>3.3. Süni intellekt texnologiyalarının təbiəti etibarilə sistem tərəfindən hasil edilən çıxışların qeyri-dəqiq, natamam, köhnəlmiş və ya təhrif olunmuş faktlar ehtiva etməsi mümkündür (alqoritmik hallusinasiya riski). İstifadəçi Platformanın məlumatlarına əsaslanan hər hansı kommersiya, əməliyyat, maliyyə və ya hüquqi qərar qəbul etməzdən əvvəl həmin məlumatların düzgünlüyünü müstəqil ixtisaslaşmış mütəxəssislər vasitəsilə yoxlamaq məsuliyyətini şəxsən daşıyır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 4. Əqli Mülkiyyət, Məzmun və Fərdiləşdirmə / Model İnkişafı Asılılığı</h3>
          <p>4.1. <strong>İstifadəçi Məzmunu:</strong> İstifadəçi tərəfindən sistemə daxil edilən fərdi biznes təsvirləri, briflər, təhlil sənədləri və digər materiallar (“İstifadəçi Məzmunu”) üzərindəki hüquqlar tam olaraq istifadəçiyə məxsus olaraq qalır. İstifadəçi bu materialları sistemə daxil etməklə Innova Group Azerbaijan-a yalnız Xidmətin texniki icrasının və funksiyalarının təmin edilməsi üçün zəruri olan həcmdə məhdud emal icazəsi verir.</p>
          <p>4.2. <strong>Modellərin Təkmilləşdirilməsi Funksionallığı (Opt-In):</strong> Yeni yaradılan hesablarda fərdiləşdirilmiş xidmət rejimi və modellərin təkmilləşdirilməsi funksionallığı ilkin olaraq qeyri-aktiv (deaktiv) vəziyyətdə təqdim olunur. İstifadəçi şəxsi profil parametrləri bölməsindən bu funksionallıqları öz açıq iradəsi ilə aktivləşdirmək (opt-in) və ya istədiyi vaxt sərbəst şəkildə deaktiv etmək (opt-out) hüququna malikdir.</p>
          <p>4.3. <strong>Avtomatik Kontekst və Modelin Təkmilləşdirilməsi:</strong> Modellərin təkmilləşdirilməsi funksionallığını aktivləşdirmək üçün fərdiləşdirilmiş xidmət rejimi (yaddaş konteksti) aktiv olmalıdır. İstifadəçi fərdiləşdirilmiş xidmət rejimini deaktiv etdikdə modellərin təkmilləşdirilməsi funksionallığı da sistem tərəfindən avtomatik və dərhal dayandırılır. Modelin təkmilləşdirilməsi söndürüldükdə əvvəlki söhbətlərdən və strategiyalardan avtomatik kontekst seçimi dayanır. Bu halda yeni sorğuların məzmunu model təkmilləşdirilməsinə cəlb olunmur və yalnız zəruri əməliyyat qeydləri saxlanılır.</p>
          <p>4.4. <strong>Generasiya Edilən Çıxışlar:</strong> Qanunvericiliyin və tərəfdaş provayderlərin icazə verdiyi hüdudlarda istifadəçi öz sorğuları nəticəsində formalaşmış analitik çıxışlardan kommersiya və qeyri-kommersiya məqsədləri üçün sərbəst istifadə edə bilər. Alqoritmik sistemlərin ümumi təbiətinə müvafiq olaraq, oxşar sorğu daxil edən digər şəxslər üçün bənzər nəticələrin hasil edilməsi mümkündür və bu hal çıxışların unikallığına dair iddia irəli sürmək hüququ yaratmır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 5. Zəmanətlərin İstisnası və Biznes Qərarları</h3>
          <p>5.1. Xidmət və onun bütün funksional imkanları “olduğu kimi” (“as is”) və “mövcud olduğu dərəcədə” (“as available”) prinsipi ilə təqdim edilir.</p>
          <p>5.2. Innova Group Azerbaijan hər hansı kommersiya uğuruna, satış dövriyyəsinin və ya gəlirliliyin artırılmasına, bazar payının qazanılmasına, investisiyaların cəlb edilməsinə və ya Platformanın təqdim etdiyi analitik təkliflərin reallaşmasına dair heç bir birbaşa və ya dolayısı zəmanət vermir. Platformanın məlumatlarına əsaslanaraq həyata keçirilən bütün fəaliyyətin riskləri və iqtisadi nəticələri birbaşa istifadəçinin şəxsi məsuliyyətindədir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 6. Qadağan Olunmuş İstifadə</h3>
          <p>6.1. Platformadan qanunvericiliyin tələblərini pozan məqsədlər üçün istifadə edilməsi, kibertəhlükəsizlik baryerlərinin aşılmasına yönəlmiş müdaxilələr (o cümlədən prompt injection, model dekompilyasiyası, arxitekturanın tərsinə mühəndisliyi), sistem resurslarının kütləvi sorğularla həddən artıq yüklənməsi və üçüncü tərəflərin qanuni hüquqlarının pozulması qadağandır.</p>
          <p>6.2. İstifadə qaydalarının pozulması faktı aşkar edildikdə, Innova Group Azerbaijan istifadəçinin Platformaya giriş hüququnu xəbərdarlıq etmədən dayandırmaq və ya birdəfəlik ləğv etmək hüququna malikdir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 7. Zərərlərin Əvəzinin Ödənilməsi (Təqsirə Əsaslanan Məsuliyyət)</h3>
          <p>İstifadəçinin bu Şərtləri qəsdən və ya kobud şəkildə pozması, Platformadan qanunsuz məqsədlər üçün istifadə etməsi və ya sistemə daxil etdiyi materiallarla üçüncü şəxslərin hüquqlarını (o cümlədən əqli mülkiyyət və ya məxfilik hüquqlarını) təqsirli şəkildə pozması nəticəsində Innova Group Azerbaijan-a, onun vəzifəli şəxslərinə və texnoloji tərəfdaşlarına qarşı üçüncü tərəflər tərəfindən irəli sürülmüş əsaslı iddialar üzrə vurulmuş birbaşa zərərin və rəsmi məhkəmə xərclərinin əvəzi qanunvericiliklə müəyyən edilmiş qaydada təqsirkar istifadəçi tərəfindən kompensasiya edilir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 8. Məsuliyyətin Hədləri və Qanuni İstisnalar</h3>
          <p>8.1. <strong>Dolayı Zərərlər üzrə:</strong> Qanunvericiliyin yol verdiyi hədlərdə Innova Group Azerbaijan Platformadan istifadə və ya ondan istifadənin qeyri-mümkünlüyü, habelə sistem nəticələrinə istinad edilməsi ilə əlaqədar yaranan dolayı zərərlərə, qaçırılmış faydaya, itirilmiş mənfəətə və ya biznesin dayanması nəticəsində yaranan itkilərə görə məsuliyyət daşımır.</p>
          <p>8.2. <strong>Məsuliyyətin Həcmi:</strong> Xidmətin təmənnasız göstərildiyi nəzərə alınaraq, Innova Group Azerbaijan-ın Platforma ilə bağlı yarana biləcək birbaşa məsuliyyəti tətbiq olunan qanunvericiliyin yol verdiyi ağlabatan və minimum hədlə məhdudlaşır; ödənişli xidmətlər təqdim edildiyi halda isə bu məsuliyyət istifadəçinin iddia anından əvvəlki son 12 (on iki) ay ərzində müvafiq xidmət üçün faktiki ödədiyi məbləğdən artıq ola bilməz.</p>
          <p>8.3. <strong>Məhdudlaşdırılması Mümkün Olmayan Hallar:</strong> Bu Şərtlərin heç bir müddəası Innova Group Azerbaijan-ın qəsd və ya kobud ehtiyatsızlığı nəticəsində dəyən zərərə, həyat və sağlamlığa vurulmuş ziyana, habelə Azərbaycan Respublikasının qanunvericiliyi (o cümlədən istehlakçıların hüquqlarının müdafiəsi və mülki hüquq normaları) ilə məhdudlaşdırılması və ya istisna edilməsi qadağan olunan digər məsuliyyət hallarına şamil edilmir və onları aradan qaldırmır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 9. Xidmətin Fəaliyyəti və Texniki Dəyişikliklər</h3>
          <p>9.1. Platformanın işində texniki profilaktika, qlobal infrastruktur yeniləmələri və ya asılı xarici şəbəkələrin fəaliyyəti ilə əlaqədar fasilələrin və ya gecikmələrin yaranması mümkündür. Innova Group Azerbaijan sistemin tam fasiləsiz işləməsinə dair zəmanət vermir.</p>
          <p>9.2. Innova Group Azerbaijan Platformanın funksional imkanlarını, təqdim olunan modelləri, texniki limitləri və interfeys parametrlərini zərurət olduqda birtərəfli qaydada dəyişdirmək hüququnu saxlayır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 10. Hesab Təhlükəsizliyi</h3>
          <p>İstifadəçi öz hesabının giriş vasitələrinin və aktiv sessiya açarlarının konfidensiallığını qorumağa görə şəxsən cavabdehdir. Hesaba icazəsiz müdaxilə və ya təhlükəsizlik pozuntusu şübhəsi yarandıqda istifadəçi dərhal Platformanın dəstək xidmətinə məlumat verməlidir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 11. Şərtlərin Dəyişdirilməsi və Müstəqil Qüvvə</h3>
          <p>11.1. Innova Group Azerbaijan bu Şərtləri zərurət olduqda birtərəfli qaydada yeniləyə bilər. Yenilənmiş Şərtlər Platformada dərc edildiyi andan qüvvəyə minir.</p>
          <p>11.2. Bu Şərtlərin hər hansı müddəasının məhkəmə tərəfindən etibarsız və ya icraedilməz hesab edilməsi digər bəndlərin hüquqi qüvvəsinə təsir göstərmir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 12. Mübahisələrin Həlli və Tətbiq Olunan Hüquq</h3>
          <p>12.1. Bu Şərtlər Azərbaycan Respublikasının maddi və prosessual qanunvericiliyinə uyğun olaraq tənzimlənir və şərh edilir.</p>
          <p>12.2. Tərəflər arasında yaranan bütün fikir ayrılıqları qarşılıqlı danışıqlar yolu ilə həll edilir. Razılıq əldə edilmədikdə, mübahisələr Azərbaycan Respublikasının müvafiq yurisdiksiyaya malik səlahiyyətli məhkəmələri tərəfindən araşdırılır.</p>
        </div>
      `,
    },
    privacy: {
      title: "Məxfilik Siyasəti",
      subtitle: "Fərdi və konfidensial məlumatların toplanması, emalı, saxlanması və mühafizəsi qaydaları",
      html: `
        <table class="legal-table">
          <thead>
            <tr>
              <th>Sənəd Göstəriciləri</th>
              <th>Təfsilat</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Son yenilənmə tarixi</strong></td>
              <td>3 oktyabr 2026</td>
            </tr>
            <tr>
              <td><strong>Qüvvəyə minmə tarixi</strong></td>
              <td>13 noyabr 2026</td>
            </tr>
            <tr>
              <td><strong>Xidmət operatoru</strong></td>
              <td>Innova Group Azerbaijan</td>
            </tr>
            <tr>
              <td><strong>Rəsmi internet informasiya ehtiyatı</strong></td>
              <td><a href="https://helmeros.com">helmeros.com</a></td>
            </tr>
            <tr>
              <td><strong>Məxfilik məsələləri üzrə əlaqə</strong></td>
              <td><a href="mailto:support@helmeros.com">support@helmeros.com</a></td>
            </tr>
            <tr>
              <td><strong>Hüquqi status</strong></td>
              <td>Təmənnasız, qeyri-kommersiya əsaslı rəqəmsal xidmət</td>
            </tr>
          </tbody>
        </table>

        <div class="legal-highlight-box">
          <strong>✦ Google API İstifadəçi Məlumatları Siyasətinə Uyğunluq (Limited Use Tələbi)</strong>
          <p>Helmer Strategy OS platformasının Google API-lərindən əldə edilmiş məlumatlardan istifadəsi və onları hər hansı digər tətbiqə ötürməsi, Məhdud İstifadə (Limited Use) tələbləri də daxil olmaqla, <a href="https://developers.google.com/terms/api-services-user-data-policy#limited-use" target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a> şərtlərinə tam şəkildə uyğundur.</p>
        </div>

        <div class="legal-doc-section">
          <p><strong>Preambula</strong></p>
          <p>Bu Məxfilik Siyasəti (“Siyasət”) Innova Group Azerbaijan tərəfindən idarə olunan Helmer Strategy OS platformasında (“Helmer Strategy OS”, “Platforma”, “Xidmət”, “Məlumat Sahibi / İdarəçi”) istifadəçilərə aid fərdi və konfidensial məlumatların toplanması, emalı, saxlanması, mühafizəsi və ötürülməsi qaydalarını müəyyən edir.</p>
          <p>Platformadan istifadə edilməsi ilə istifadəçi Azərbaycan Respublikasının “Fərdi məlumatlar haqqında” Qanununa və tətbiq olunan digər qanunvericilik aktlarına uyğun olaraq, öz fərdi məlumatlarının bu Siyasətdə təsbit edilmiş şərtlər və hədlər çərçivəsində toplanmasına və emal edilməsinə razılığını ifadə etmiş olur.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 1. Əsas Prinsiplər və Qeyri-Kommersiya Xarakteri</h3>
          <p>1.1. Platforma qeyri-kommersiya tədqiqat və strateji idarəetmə təşəbbüsü kimi fəaliyyət göstərir və təmənnasız təqdim edilir.</p>
          <p>1.2. İstifadəçilərin fərdi məlumatları birbaşa və ya dolayısı ilə kommersiya gəliri əldə etmək məqsədilə üçüncü şəxslərə satılmır, reklam şəbəkələrinə və ya məlumat brokerlərinə ötürülmür.</p>
          <p>1.3. Məlumatların emalı qanunilik, konfidensiallıq, məqsədəuyğunluq və məlumatların minimallaşdırılması prinsiplərinə əsaslanır; yalnız Xidmətin texniki və funksional fəaliyyəti üçün zəruri olan minimum məlumat həcmi emala cəlb olunur.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 2. Emal Edilən Məlumat Kateqoriyaları</h3>
          <p>Platforma xidmətlərin göstərilməsi və sistem təhlükəsizliyinin təmin olunması məqsədilə aşağıdakı kateqoriyalar üzrə məlumatları emal edir:</p>
          <p><strong>2.1. İdentifikasiya və Giriş Göstəriciləri:</strong> İstifadəçinin adı, soyadı, istifadəçi adı, elektron poçt ünvanı və təhlükəsiz şəkildə kriptoqrafik heşlənmiş daxili identifikasiya parametrləri (User ID).</p>
          <p><strong>2.2. Google Giriş Göstəriciləri (Google OAuth 2.0):</strong> İstifadəçi Platformaya vahid giriş texnologiyası vasitəsilə daxil olduqda, autentifikasiya təminatçısı tərəfindən yalnız icazə verilmiş baza profil məlumatları (istifadəçinin adı, soyadı, e-poçt ünvanı, profil təsvirinin internet ünvanı və sistem təhlükəsizlik tokeni) qəbul edilir. İstifadəçinin xarici platforma şifrələrinə, kontaktlar siyahısına, bulud saxlancına və ya digər fərdi sənədlərinə heç bir halda çıxış əldə olunmur və saxlanılmır.</p>
          <p><strong>2.3. Biznes və Məzmun Konteksti:</strong> İstifadəçi tərəfindən sistemə daxil edilən strateji briflər, bazar təhlili parametrləri, suallar (Giriş Məlumatları), sistem tərəfindən hasil edilən analitik planlar, generasiya olunmuş hesabatlar (Çıxış Məlumatları), qarşılıqlı əlaqə tarixçəsi və layihə qeydləri.</p>
          <p><strong>2.4. Texniki və Şəbəkə Təhlükəsizliyi Göstəriciləri:</strong> Şəbəkə təhlükəsizliyinin auditi və texniki nasazlıqların aradan qaldırılması üçün sessiya açarları, IP ünvanları, əməliyyat sistemi göstəriciləri, brauzer növü və sistem hadisələrinin qeydiyyat jurnalları (server logları).</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 3. Fərdiləşdirilmiş Rejim, Modellərin Təkmilləşdirilməsi və Avtomatik Kontekst</h3>
          <p>Platformada məlumatların istifadə tərzinə nəzarət edən aşağıdakı mexanizmlər tətbiq olunur:</p>
          <p><strong>3.1. Fərdiləşdirilmiş Təcrübə Rejimi:</strong> Platforma cavabların istifadəçinin fərdi biznes strukturuna, üslubuna və layihə kontekstinə uyğunlaşdırılması məqsədilə konfiqurasiya edilə bilən fərdiləşdirilmiş yaddaş rejimini təqdim edir.</p>
          <p><strong>3.2. Modellərin Təkmilləşdirilməsi Funksionallığı (Opt-In):</strong> Yeni yaradılan istifadəçi hesablarında həm fərdiləşdirilmiş təcrübə rejimi, həm də modellərin təkmilləşdirilməsi funksionallığı ilkin olaraq qeyri-aktiv (deaktiv) vəziyyətdə təqdim olunur. İstifadəçi şəxsi profil parametrləri bölməsindən bu funksionallıqları açıq razılıqla aktivləşdirmək (opt-in) və ya istədiyi vaxt sərbəst şəkildə deaktiv etmək (opt-out) hüququna malikdir.</p>
          <p><strong>3.3. Avtomatik Kontekst və Deaktivasiya Qaydası:</strong> Modellərin təkmilləşdirilməsi funksionallığını aktivləşdirmək üçün fərdiləşdirilmiş təcrübə rejimi açıq olmalıdır. İstifadəçi fərdiləşdirilmiş təcrübə rejimini deaktiv etdikdə modellərin təkmilləşdirilməsi funksionallığı da sistem tərəfindən dərhal və avtomatik qaydada dayandırılır. Modelin təkmilləşdirilməsi söndürüldükdə əvvəlki söhbətlərdən və strategiyalardan avtomatik kontekst seçimi dayanır. Bu halda yeni sorğuların və cavabların məzmunu model təkmilləşdirilməsinə daxil edilmir, mövcud təlim namizədləri silinir və yalnız zəruri əməliyyat məlumatları saxlanılır.</p>
          <p><strong>3.4. Anonimləşdirmə Tədbirləri:</strong> Modellərin təkmilləşdirilməsi prosesinə yönləndirilən məlumatların şəxsi göstəricilərdən təmizlənməsi (sanitization / de-identification) məqsədilə avtomatlaşdırılmış süzgəclər tətbiq olunur; birbaşa identifikasiya detalları kənarlaşdırılır və məlumatlar istifadəçi profilindən ayrılmış şəkildə emal edilir. Bununla belə, sərbəst daxil edilən mətnlərin daxili xüsusiyyətlərinə görə bütün fərdi detalların kənarlaşdırılmasına mütləq zəmanət verilə bilməz və istifadəçilərə sistemə həssas məlumatları daxil etməmək tövsiyə olunur.</p>
          <p><strong>3.5. İmtinanın Texniki Sərhədi:</strong> Funksionallıq deaktiv edildikdən sonra yeni daxil edilən sorğuların modellərin təkmilləşdirilməsi məqsədilə toplanması dərhal dayandırılır, davam edən icralar dayandırılır və mövcud təlim namizədləri eksport siyahısından çıxarılır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 4. Həssas Məlumatlar və İstifadəçinin Fərdi Məsuliyyəti</h3>
          <p>4.1. Helmer Strategy OS biznes və strateji təhlil platformasıdır; sistemin funksional fəaliyyəti üçün xüsusi kateqoriyalı və ya yüksək həssaslıqlı fərdi məlumatların toplanmasına zərurət yoxdur.</p>
          <p>4.2. Aşağıdakı məlumatların Platformaya daxil edilməməsi qətiyyətlə tələb olunur:</p>
          <ul>
            <li>Bank kartı rekvizitləri, CVV/CVC kodları və maliyyə hesabı sirləri;</li>
            <li>Şəxsiyyəti təsdiq edən sənədlərin seriya, nömrə və fərdi identifikasiya nömrələri (FİN);</li>
            <li>Biometrik, genetik və ya sağlamlıq göstəriciləri;</li>
            <li>Konfidensial giriş açarları və sistem şifrələri.</li>
          </ul>
          <p>4.3. İstifadəçi bu tələbə zidd olaraq öz təşəbbüsü ilə qeyd olunan məlumatları sistemə daxil etdiyi təqdirdə, onların avtomatlaşdırılmış emala məruz qalması riskini və bundan doğan bütün məsuliyyəti şəxsən daşıyır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 5. Süni İntellekt İnfrastrukturu və Transsərhəd Ötürülmə</h3>
          <p>5.1. Platforma analitik təhlil, canlı veb axtarış (Grounding) və strukturlaşdırılmış mətn generasiyası funksiyalarını icra etmək üçün rəsmi korporativ API şəbəkələrindən və sub-prosessorlardan — o cümlədən <strong>Google Cloud (Vertex AI / Gemini API, Google Search Grounding)</strong> və <strong>OpenAI</strong> infrastrukturundan — istifadə edir.</p>
          <p>5.2. Məlumat axını təhlükəsiz TLS/HTTPS şifrələmə standartları vasitəsilə həyata keçirilir və sorğular cari generasiya sessiyasının texniki icrası üçün zəruri olan həcmdə emal edilir.</p>
          <p>5.3. İstifadəçilərin biznes sorğuları və fərdi göstəriciləri üçüncü tərəflərin ümumi kütləvi modellərinin açıq təlimi (public training) üçün istifadə edilmir.</p>
          <p>5.4. Xidmətin hesablama qovşaqları Azərbaycan Respublikasının hüdudlarından kənarda yerləşə bilər. İstifadəçi Platformadan istifadə etməklə Xidmətin icrası üçün zəruri olan texniki məlumatların Azərbaycan Respublikasının “Fərdi məlumatlar haqqında” Qanununun tələblərinə və beynəlxalq şifrələmə protokollarına müvafiq olaraq xaricdə yerləşən serverlərdə tranzit emalına razılıq verir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 6. Google API və Google Search Grounding Məlumatları Siyasətinə Uyğunluq</h3>
          <p>6.1. <strong>Məhdud İstifadə Bəyannaməsi:</strong> Platformanın Google API-ləri vasitəsilə əldə edilmiş məlumatlardan istifadəsi və onları hər hansı digər tətbiqə ötürməsi, Məhdud İstifadə (Limited Use) tələbləri də daxil olmaqla, <a href="https://developers.google.com/terms/api-services-user-data-policy#limited-use" target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a> və <a href="https://cloud.google.com/terms/service-terms" target="_blank" rel="noopener noreferrer">Google Cloud Service Specific Terms</a> şərtlərinə tam şəkildə uyğundur.</p>
          <p>6.2. <strong>Modellərin Təlimində və Üçüncü Tərəf Ötürülməsində İstifadə Qadağası:</strong> Google API-ləri vasitəsilə əldə edilən istifadəçi məlumatları (o cümlədən ad, e-poçt ünvanı və profil göstəriciləri), eləcə də Google Search Grounding vasitəsilə əldə edilən axtarış nəticələri (Grounded Results) və axtarış təklifləri (Search Suggestions) heç bir halda süni intellekt və maşın öyrənməsi modellərinin təlimi (training, fine-tuning), təlim datasetlərinin eksportu və ya qeyri-Google üçüncü tərəf modellərinə ötürülməsi üçün istifadə edilmir.</p>
          <p>6.3. <strong>Satış və Reklam Qadağası:</strong> Google istifadəçi məlumatları heç bir halda reklam şəbəkələrinə, məlumat alverçilərinə satılmır, icarəyə verilmir və hədəfli reklam nümayişi məqsədilə emal olunmur.</p>
          <p>6.4. <strong>İcazələrin Ləğvi:</strong> İstifadəçilər Platformaya verilmiş Google icazələrini istənilən vaxt birbaşa öz <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">Google Hesabının təhlükəsizlik parametrləri</a> bölməsindən ləğv edə bilərlər.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 7. Məlumatların Saxlanması, İnfrastruktur və İnformasiya Təhlükəsizliyi</h3>
          <p>7.1. Məlumatların bütövlüyü və konfidensiallığı müasir bulud saxlanc infrastrukturları (Cloudflare R2), operativ keşləmə qovşaqları (Redis) və beynəlxalq sertifikatlaşdırılmış server mühiti vasitəsilə təmin olunur.</p>
          <p>7.2. Məlumat bazalarına icazəsiz girişin, məlumat sızmasının və ya təhrif olunmasının qarşısını almaq üçün Azərbaycan Respublikasının “İnformasiya, informasiyalaşdırma və informasiyanın mühafizəsi haqqında” Qanununun tələblərinə uyğun təşkilati və proqram-texniki mühafizə tədbirləri tətbiq edilir.</p>
          <p>7.3. Fərdi məlumatlar istifadəçinin aktiv hesabı mövcud olduğu müddətdə saxlanılır. Hesab ləğv edildikdə fərdi məlumatlar aktiv sistemlərdən kənarlaşdırılır. Texniki loglar şəbəkə təhlükəsizliyi məqsədilə rotasiya qaydalarına uyğun olaraq müəyyən müddətdən sonra avtomatik silinir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 8. Yetkinlik Yaşına Çatmayan Şəxslərin Məlumatlarının Qorunması</h3>
          <p>8.1. Azərbaycan Respublikasının Mülki Məcəlləsinin fəaliyyət qabiliyyətinə dair müddəalarına uyğun olaraq, Helmer Strategy OS yalnız 18 yaşına çatmış şəxslərin istifadəsi üçün nəzərdə tutulur və 18 yaşından aşağı şəxslərdən bilərəkdən fərdi məlumat toplamır.</p>
          <p>8.2. 18 yaşına çatmamış şəxsə aid fərdi məlumatların Platformaya daxil edildiyi aşkar edildikdə və ya bu barədə müraciət daxil olduqda, həmin məlumatlar və əlaqəli profil aktiv sistemlərdən kənarlaşdırılır.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 9. İstifadəçinin Qanuni Hüquqları və Hesabın Silinməsi Qaydası</h3>
          <p>Azərbaycan Respublikasının “Fərdi məlumatlar haqqında” Qanununa əsasən, istifadəçi aşağıdakı hüquqlara malikdir:</p>
          <ul>
            <li>Öz fərdi məlumatlarının emal edilib-edilməməsi barədə məlumat almaq və onların tərkibi ilə tanış olmaq;</li>
            <li>Saxlanılan biznes təhlillərini, qarşılıqlı əlaqə tarixçəsini və fərdiləşdirmə yaddaşını Platformanın interfeysi vasitəsilə istənilən vaxt silmək;</li>
            <li>Şəxsi parametrlər vasitəsilə fərdiləşdirilmiş rejim və modellərin təkmilləşdirilməsi seçimlərini idarə etmək və ya söndürmək;</li>
            <li>Profilinin və fərdi məlumatlarının aktiv sistemlərdən tam silinməsini tələb etmək.</li>
          </ul>
          <p>Hesabın silinməsi və hüquqların həyata keçirilməsi üzrə rəsmi müraciətlər <a href="mailto:support@helmeros.com">support@helmeros.com</a> elektron poçt ünvanına göndərilir. Qanunvericiliklə nəzərdə tutulmuş digər saxlama tələbi olmadığı təqdirdə, sorğu 30 təqvim günü ərzində icra edilir.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Maddə 10. Siyasətin Dəyişdirilməsi və Əlaqə Rekvizitləri</h3>
          <p>10.1. Innova Group Azerbaijan qanunvericilikdəki dəyişikliklər və ya Platformanın texniki arxitekturasındakı yeniliklərlə əlaqədar bu Siyasətə birtərəfli qaydada dəyişikliklər etmək hüququnu özündə saxlayır. Yenilənmiş Siyasət Platformada dərc edildiyi andan qüvvəyə minir.</p>
          <p>10.2. Hüquqi və Texniki Əlaqə:</p>
          <ul>
            <li><strong>Xidmət operatoru:</strong> Innova Group Azerbaijan, Bakı, Azərbaycan</li>
            <li><strong>Platforma:</strong> Helmer Strategy OS</li>
            <li><strong>Rəsmi internet informasiya ehtiyatı:</strong> <a href="https://helmeros.com">helmeros.com</a></li>
            <li><strong>Məxfilik və hüquqi məsələlər üzrə əlaqə:</strong> <a href="mailto:support@helmeros.com">support@helmeros.com</a></li>
          </ul>
          <p>© 2026 Innova Group Azerbaijan / Helmer Strategy OS. Bütün hüquqlar qorunur.</p>
        </div>
      `,
    },
  },
  en: {
    terms: {
      title: "Terms of Service",
      subtitle: "Terms and conditions governing access to and use of Helmer Strategy OS",
      html: `
        <table class="legal-table">
          <thead>
            <tr>
              <th>Document Details</th>
              <th>Specifics</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Effective Date</strong></td>
              <td>November 13, 2026</td>
            </tr>
            <tr>
              <td><strong>Service Operator</strong></td>
              <td>Innova Group Azerbaijan</td>
            </tr>
            <tr>
              <td><strong>Official Internet Information Resource</strong></td>
              <td><a href="https://helmeros.com">helmeros.com</a></td>
            </tr>
            <tr>
              <td><strong>Legal & Technical Contact Address</strong></td>
              <td><a href="mailto:support@helmeros.com">support@helmeros.com</a></td>
            </tr>
          </tbody>
        </table>

        <div class="legal-highlight-box">
          <strong>✦ Preamble and Artificial Intelligence Infrastructure</strong>
          <p>Helmer Strategy OS platform utilizes artificial intelligence algorithms, large language models (LLMs), application programming interfaces (APIs), and third-party computing technologies for conducting analytical research, business strategy modeling, market research, and producing structured analytical intelligence. The system models, technical providers, and architectural solutions utilized may be unilaterally modified or updated by Innova Group Azerbaijan in accordance with the operational necessities of the platform.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 1. General Provisions and Parties' Consent</h3>
          <p>1.1. These Terms of Service (“Terms”) govern the access to and use of the Helmer Strategy OS platform (“Helmer Strategy OS”, “Helmer”, “Platform”, “Service”) operated by Innova Group Azerbaijan, as well as the rights and obligations of the parties.</p>
          <p>1.2. Any form of use of the Platform, including account registration or submitting queries to the system, confirms that the user has fully reviewed these Terms, understands their legal binding force, and gives unconditional consent to their performance. Persons who do not agree with these Terms have no right to use the Platform.</p>
          <p>1.3. Helmer Strategy OS is a digital software environment of an auxiliary nature designed for strategic and business analyses.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 2. Age Limit and Legal Capacity</h3>
          <p>2.1. In accordance with the relevant requirements of the Civil Code of the Republic of Azerbaijan, the Platform is intended for use solely by fully capable individuals who have reached 18 years of age.</p>
          <p>2.2. Each individual using the Platform officially declares and confirms that they are at least 18 years of age and possess the necessary legal capacity and authority to enter into contracts and undertake obligations.</p>
          <p>2.3. If it is determined that the Platform is being used by individuals under 18 years of age, Innova Group Azerbaijan reserves the right to immediately and unilaterally suspend or terminate service to the respective account without prior notice.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 3. Non-Reliance and Exclusion of Professional Advice</h3>
          <p>3.1. All analytical structures, business models, market analyses, budget allocations, and action plans provided through the Platform are purely auxiliary, conceptual, and informational in nature.</p>
          <p>3.2. The Platform’s operations and provided outputs do not substitute for expert opinions in professional legal, financial, investment, tax, or other licensed domains. No fiduciary, consulting, or other professional agency relationship is established between the user and Innova Group Azerbaijan.</p>
          <p>3.3. By the nature of artificial intelligence technologies, outputs generated by the system may contain inaccurate, incomplete, outdated, or distorted facts (algorithmic hallucination risk). The user personally bears the responsibility to independently verify the accuracy of such information through specialized professionals before making any commercial, operational, financial, or legal decisions based on the Platform’s data.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 4. Intellectual Property, Content, and Personalization / Model Improvement Dependency</h3>
          <p>4.1. <strong>User Content:</strong> Rights to individual business descriptions, briefs, analysis documents, and other materials submitted by the user to the system (“User Content”) remain fully owned by the user. By submitting these materials to the system, the user grants Innova Group Azerbaijan a limited processing license solely to the extent necessary to ensure the technical execution and functions of the Service.</p>
          <p>4.2. <strong>Model Improvement Functionality (Opt-In):</strong> For newly created accounts, both the personalized service mode and the model improvement functionality are disabled (inactive) by default. The user has the right to explicitly enable (opt in) or freely deactivate (opt out) these functionalities at any time from their personal profile settings.</p>
          <p>4.3. <strong>Automatic Context and Model Improvement:</strong> Personalized service mode (memory context) must be active in order to enable the model improvement functionality. When the personalized service mode is deactivated by the user, the model improvement functionality is also automatically and immediately discontinued by the system. Turning off model improvement also disables automatic context retrieval from earlier chats and strategies. In that case, new interaction content is excluded from model improvement and only necessary operational records are retained.</p>
          <p>4.4. <strong>Generated Outputs:</strong> Within the limits permitted by applicable law and partner providers, the user may freely use analytical outputs generated as a result of their queries for commercial and non-commercial purposes. In accordance with the general nature of algorithmic systems, similar results may be generated for other individuals submitting similar queries, and this circumstance does not grant the right to assert claims regarding the uniqueness of the outputs.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 5. Disclaimer of Warranties and Business Decisions</h3>
          <p>5.1. The Service and all its functional capabilities are provided on an “as is” and “as available” basis.</p>
          <p>5.2. Innova Group Azerbaijan provides no direct or implied warranty regarding any commercial success, increase in sales turnover or profitability, acquisition of market share, attracting investments, or the implementation of analytical proposals presented by the Platform. All risks and economic outcomes of activities conducted on the basis of the Platform’s data are the direct personal responsibility of the user.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 6. Prohibited Use</h3>
          <p>6.1. Using the Platform for purposes that violate statutory requirements, interventions aimed at bypassing cybersecurity barriers (including prompt injection, model decompilation, reverse engineering of architecture), overloading system resources with mass queries, and infringing upon the lawful rights of third parties are strictly prohibited.</p>
          <p>6.2. When a violation of usage rules is detected, Innova Group Azerbaijan has the right to suspend or permanently terminate the user’s access to the Platform without prior notice.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 7. Indemnification of Damages (Fault-Based Liability)</h3>
          <p>In the event that the user intentionally or grossly violates these Terms, uses the Platform for unlawful purposes, or culpably infringes third-party rights (including intellectual property or privacy rights) with materials submitted to the system, the direct damages and official court expenses incurred by Innova Group Azerbaijan, its officers, and technology partners as a result of substantiated claims brought by third parties shall be compensated by the culpable user in accordance with applicable legislation.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 8. Limitations of Liability and Statutory Exceptions</h3>
          <p>8.1. <strong>Indirect Damages:</strong> To the extent permitted by law, Innova Group Azerbaijan bears no liability for indirect damages, lost profits, loss of anticipated revenue, loss of earnings, or losses resulting from business interruption arising out of the use or inability to use the Platform, or reliance upon system results.</p>
          <p>8.2. <strong>Scope of Liability:</strong> Considering that the Service is provided free of charge, Innova Group Azerbaijan’s direct liability arising in connection with the Platform is limited to the reasonable and minimum threshold permitted by applicable law; in cases where paid services are provided, such liability shall not exceed the actual amount paid by the user for the respective service during the preceding 12 (twelve) months prior to the claim.</p>
          <p>8.3. <strong>Non-Excludable Statutory Liabilities:</strong> No provision of these Terms shall apply to or eliminate liability for damages caused by the intent or gross negligence of Innova Group Azerbaijan, harm to life and health, or other liability cases whose limitation or exclusion is prohibited by the legislation of the Republic of Azerbaijan (including consumer protection and civil law norms).</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 9. Service Operations and Technical Modifications</h3>
          <p>9.1. Interruptions or delays may occur in the operation of the Platform due to technical maintenance, global infrastructure updates, or the operation of dependent external networks. Innova Group Azerbaijan does not guarantee uninterrupted operation of the system.</p>
          <p>9.2. Innova Group Azerbaijan reserves the right to unilaterally modify the Platform’s functional capabilities, provided models, technical limits, and interface parameters whenever necessary.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 10. Account Security</h3>
          <p>The user is personally responsible for maintaining the confidentiality of their account credentials and active session keys. The user must immediately notify the Platform’s support service upon suspecting unauthorized access to the account or a security breach.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 11. Amendments to Terms and Severability</h3>
          <p>11.1. Innova Group Azerbaijan may unilaterally update these Terms when necessary. Updated Terms take effect from the moment of their publication on the Platform.</p>
          <p>11.2. If any provision of these Terms is deemed invalid or unenforceable by a court, this shall not affect the legal validity of the remaining provisions.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 12. Dispute Resolution and Applicable Law</h3>
          <p>12.1. These Terms are governed by and construed in accordance with the substantive and procedural laws of the Republic of Azerbaijan.</p>
          <p>12.2. All disagreements arising between the parties shall be resolved through mutual negotiations. If an agreement cannot be reached, disputes shall be adjudicated by the competent courts possessing jurisdiction in the Republic of Azerbaijan.</p>
        </div>

        <div class="legal-doc-precedence">
          <p><strong>Governing Language Precedence:</strong> This document is translated from the original Azerbaijani version for convenience. In the event of any conflict, discrepancy, ambiguity, or dispute between this English translation and the original Azerbaijani text, the original Azerbaijani version shall govern and prevail.</p>
        </div>
      `,
    },
    privacy: {
      title: "Privacy Policy",
      subtitle: "Rules and standards for the collection, processing, retention, and protection of personal data",
      html: `
        <table class="legal-table">
          <thead>
            <tr>
              <th>Document Metrics</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Last Updated Date</strong></td>
              <td>October 3, 2026</td>
            </tr>
            <tr>
              <td><strong>Effective Date</strong></td>
              <td>November 13, 2026</td>
            </tr>
            <tr>
              <td><strong>Service Operator</strong></td>
              <td>Innova Group Azerbaijan</td>
            </tr>
            <tr>
              <td><strong>Official Internet Information Resource</strong></td>
              <td><a href="https://helmeros.com">helmeros.com</a></td>
            </tr>
            <tr>
              <td><strong>Privacy Matters Contact</strong></td>
              <td><a href="mailto:support@helmeros.com">support@helmeros.com</a></td>
            </tr>
            <tr>
              <td><strong>Legal Status</strong></td>
              <td>Gratuitous, non-commercial digital service</td>
            </tr>
          </tbody>
        </table>

        <div class="legal-highlight-box">
          <strong>✦ Google API User Data Policy Compliance (Limited Use Requirement)</strong>
          <p>Helmer Strategy OS platform's use and transfer to any other app of information received from Google APIs will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy#limited-use" target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
        </div>

        <div class="legal-doc-section">
          <p><strong>Preamble</strong></p>
          <p>This Privacy Policy (“Policy”) governs the rules for the collection, processing, storage, protection, and cross-border transfer of personal and confidential data belonging to users within the Helmer Strategy OS platform (“Helmer Strategy OS”, “Platform”, “Service”, “Data Controller / Administrator”) operated by Innova Group Azerbaijan.</p>
          <p>By using the Platform, the user expresses their consent to the collection and processing of their personal data within the conditions and limits established in this Policy, in accordance with the Law of the Republic of Azerbaijan “On Personal Data” and other applicable legislative acts.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 1. Core Principles and Non-Commercial Character</h3>
          <p>1.1. The Platform operates as a non-commercial research and strategic governance initiative and is provided free of charge.</p>
          <p>1.2. Users' personal data is not sold to third parties, advertising networks, or data brokers for the purpose of obtaining direct or indirect commercial profit.</p>
          <p>1.3. Data processing is based on the principles of legality, confidentiality, purposefulness, and data minimization; only the minimum volume of data necessary for the technical and functional operation of the Service is involved in processing.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 2. Categories of Processed Data</h3>
          <p>The Platform processes data under the following categories for the purpose of providing services and ensuring system security:</p>
          <p><strong>2.1. Identification and Access Metrics:</strong> User's first name, last name, username, email address, and internal identification parameters securely hashed via cryptography (User ID).</p>
          <p><strong>2.2. Google Sign-In Metrics (Google OAuth 2.0):</strong> When a user accesses the Platform via single sign-on technology, only permitted base profile data (user's first name, last name, email address, profile photo URL, and system security token) provided by the authentication provider is accepted. Under no circumstances are the user's external platform passwords, contacts list, cloud storage, or other personal documents accessed or stored.</p>
          <p><strong>2.3. Business and Content Context:</strong> Strategic briefs, market analysis parameters, queries (Input Data) submitted to the system by the user, and analytical plans, generated reports (Output Data), interaction history, and project notes produced by the system.</p>
          <p><strong>2.4. Technical and Network Security Metrics:</strong> Session keys, IP addresses, operating system metrics, browser type, and system event logs (server logs) for cybersecurity auditing and troubleshooting.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 3. Personalized Mode, Model Improvement, and Automatic Context</h3>
          <p>The following mechanisms governing how data is used are implemented on the Platform:</p>
          <p><strong>3.1. Personalized Experience Mode:</strong> The Platform offers a configurable personalized memory mode to adapt responses to the user's individual business structure, style, and project context.</p>
          <p><strong>3.2. Model Improvement Functionality (Opt-In):</strong> For newly created user accounts, both the personalized experience mode and the model improvement functionality are disabled (inactive) by default. The user has the right to explicitly enable (opt in) or freely deactivate (opt out) these functionalities at any time via personal profile settings.</p>
          <p><strong>3.3. Automatic Context and Deactivation:</strong> The personalized experience mode must be active in order to enable the model improvement functionality. When the user deactivates the personalized experience mode from profile settings, the model improvement functionality is also immediately and automatically stopped by the system. Turning off model improvement also disables automatic context retrieval from earlier chats and strategies. In that case, newly submitted queries and outputs are excluded from model improvement, existing training candidates are purged, and only necessary operational records are retained.</p>
          <p><strong>3.4. Anonymization Measures:</strong> Automated filters are applied for sanitizing/de-identifying data transmitted to the model improvement process; direct identification details are removed and data is processed detached from the user profile. Nonetheless, due to the inherent nuances of free-form text input, absolute removal of all personal details cannot be unconditionally guaranteed, and users are strongly advised not to enter sensitive data into the system.</p>
          <p><strong>3.5. Technical Boundary of Opt-Out:</strong> Upon deactivating the functionality, collection of newly submitted queries for model improvement purposes ceases immediately, in-flight executions are halted, and existing training candidates are removed from export eligibility.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 4. Sensitive Data and User's Personal Responsibility</h3>
          <p>4.1. Helmer Strategy OS is a business and strategic analysis platform; there is no necessity for collecting special categories of or highly sensitive personal data for the system's operations.</p>
          <p>4.2. It is strictly requested not to input the following data into the Platform:</p>
          <ul>
            <li>Bank card credentials, CVV/CVC codes, and financial account secrets;</li>
            <li>Identity document series, numbers, and personal identification numbers (FIN);</li>
            <li>Biometric, genetic, or health data;</li>
            <li>Confidential access keys and system passwords.</li>
          </ul>
          <p>4.3. If the user, contrary to this recommendation, inputs such information into the system on their own initiative, they personally bear the risk of its exposure to automated processing and all liability arising therefrom.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 5. Artificial Intelligence Infrastructure and Cross-Border Transfer</h3>
          <p>5.1. The Platform utilizes official enterprise API networks and AI subprocessors — including <strong>Google Cloud (Vertex AI / Gemini API, Google Search Grounding)</strong> and <strong>OpenAI</strong> — to execute analytical research, live web grounding, and structured text generation functions.</p>
          <p>5.2. Data transfer is conducted via secure TLS/HTTPS encryption standards, and queries are processed solely to the extent necessary for the technical execution of the active generation session.</p>
          <p>5.3. Users' business queries and personal metrics are not used for public training of third parties' general public foundation models.</p>
          <p>5.4. The Service's computing nodes may be located outside the borders of the Republic of Azerbaijan. By using the Platform, the user consents to the transit processing on servers located abroad of technical data necessary for executing the Service, in accordance with the requirements of the Law of the Republic of Azerbaijan “On Personal Data” and international encryption protocols.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 6. Google API and Google Search Grounding Data Policy Compliance</h3>
          <p>6.1. <strong>Limited Use Disclosure:</strong> The Platform's use and transfer to any other app of information received from Google APIs will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy#limited-use" target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a> and the <a href="https://cloud.google.com/terms/service-terms" target="_blank" rel="noopener noreferrer">Google Cloud Service Specific Terms</a>, including the Limited Use requirements.</p>
          <p>6.2. <strong>Prohibition on Model Training and Third-Party Transfer:</strong> User data received via Google APIs (including name, email address, and profile metrics), as well as search results (Grounded Results) and search queries/suggestions (Search Suggestions) obtained via Google Search Grounding, are strictly never used to train (training, fine-tuning) artificial intelligence or machine learning models, never exported in training datasets, and never transferred to non-Google third-party models.</p>
          <p>6.3. <strong>Prohibition on Sale and Advertising:</strong> Google user data is under no circumstances sold or leased to advertising networks or data brokers, nor processed for serving targeted advertisements.</p>
          <p>6.4. <strong>Revocation of Permissions:</strong> Users may revoke Google permissions granted to the Platform at any time directly from the security settings section of their <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">Google Account</a>.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 7. Data Storage, Infrastructure, and Information Security</h3>
          <p>7.1. Data integrity and confidentiality are ensured through modern cloud storage infrastructures (Cloudflare R2), high-performance caching nodes (Redis), and an internationally certified server environment.</p>
          <p>7.2. Organizational and software-technical protection measures are implemented in compliance with the Law of the Republic of Azerbaijan “On Information, Informatization, and Protection of Information” to prevent unauthorized access to databases, data leaks, or tampering.</p>
          <p>7.3. Personal data is retained while the user's active account exists. Upon account termination, personal data is removed from active systems. Technical logs are automatically renewed or cleared after a specified period in accordance with cybersecurity rotation rules.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 8. Protection of Minors' Data</h3>
          <p>8.1. In accordance with the provisions on legal capacity under the Civil Code of the Republic of Azerbaijan, Helmer Strategy OS is intended for use solely by individuals who have reached 18 years of age and does not knowingly collect personal data from individuals under 18 years of age.</p>
          <p>8.2. If personal data belonging to an individual under 18 years of age is detected to have been entered into the Platform or upon receipt of an inquiry regarding this, such data and the associated profile are removed from active systems.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 9. Statutory Rights of the User and Account Deletion Procedure</h3>
          <p>Under the Law of the Republic of Azerbaijan “On Personal Data”, the user has the following rights:</p>
          <ul>
            <li>To receive information regarding whether their personal data is being processed and to inspect its composition;</li>
            <li>To delete stored business analyses, interaction history, and personalization memory through the Platform’s interface at any time;</li>
            <li>To manage or disable personalized mode and model improvement preferences via personal settings;</li>
            <li>To request complete deletion of their profile and personal data from active systems.</li>
          </ul>
          <p>Official requests regarding account deletion and exercising statutory rights are sent to the email address <a href="mailto:support@helmeros.com">support@helmeros.com</a>. Unless there is another retention requirement provided by law, the request is executed within 30 calendar days.</p>
        </div>

        <div class="legal-doc-section">
          <h3>Article 10. Amendments to Policy and Contact Details</h3>
          <p>10.1. Innova Group Azerbaijan reserves the right to make unilateral changes to this Policy in connection with legislative changes or technical architecture updates of the Platform. The updated Policy enters into force from the moment it is published on the Platform.</p>
          <p>10.2. Legal and Technical Contact:</p>
          <ul>
            <li><strong>Service Operator:</strong> Innova Group Azerbaijan, Baku, Azerbaijan</li>
            <li><strong>Platform:</strong> Helmer Strategy OS</li>
            <li><strong>Official Internet Information Resource:</strong> <a href="https://helmeros.com">helmeros.com</a></li>
            <li><strong>Privacy and Legal Affairs Contact:</strong> <a href="mailto:support@helmeros.com">support@helmeros.com</a></li>
          </ul>
          <p>© 2026 Innova Group Azerbaijan / Helmer Strategy OS. All rights reserved.</p>
        </div>

        <div class="legal-doc-precedence">
          <p><strong>Governing Language Precedence:</strong> This document is translated from the original Azerbaijani version for convenience. In the event of any conflict, discrepancy, ambiguity, or dispute between this English translation and the original Azerbaijani text, the original Azerbaijani version shall govern and prevail.</p>
        </div>
      `,
    },
  },
};

/**
 * Get active interface language.
 */
export function getLanguage() {
  if (typeof window === "undefined") return DEFAULT_LANGUAGE;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && SUPPORTED_LANGUAGES.has(stored)) {
      return stored;
    }
  } catch { }
  return DEFAULT_LANGUAGE;
}

/**
 * Set active language code and dispatch change event. Unsupported codes use the default.
 * @param {string} [lang]
 * @param {boolean} [persist=true]
 */
export function setLanguage(lang, persist = true) {
  const target = SUPPORTED_LANGUAGES.has(lang) ? lang : DEFAULT_LANGUAGE;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, target);
    } catch { }
  }
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = target;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("helmer:language-change", { detail: { language: target } }));
  }
  return target;
}

/**
 * Lookup a localized string by key with dot-notation and parameter replacement.
 * Example: t('strategy.versionBadge', { version: 2 })
 * @param {string} key
 * @param {Record<string, any>} [params]
 * @param {string} [lang]
 * @returns {string}
 */
export function t(key, params = {}, lang = null) {
  const currentLang = lang && SUPPORTED_LANGUAGES.has(lang) ? lang : getLanguage();
  const dict = TRANSLATIONS[currentLang] || TRANSLATIONS[DEFAULT_LANGUAGE];
  const fallbackDict = TRANSLATIONS[DEFAULT_LANGUAGE];

  const value = resolveKey(dict, key) ?? resolveKey(fallbackDict, key) ?? key;

  if (typeof value !== "string") {
    return String(value ?? key);
  }

  return interpolate(value, params);
}

function resolveKey(obj, path) {
  if (!obj || typeof obj !== "object") return null;
  const parts = path.split(".");
  let current = obj;
  for (const part of parts) {
    if (current && typeof current === "object" && Object.hasOwn(current, part)) {
      current = current[part];
    } else {
      return null;
    }
  }
  return current;
}

function interpolate(text, params) {
  if (!params || typeof params !== "object") return text;
  return text.replace(/\{(\w+)\}/g, (match, paramName) => {
    return Object.hasOwn(params, paramName) ? String(params[paramName]) : match;
  });
}

/**
 * Localized date formatter.
 * @param {Date | string | number} date
 * @param {Intl.DateTimeFormatOptions} [options]
 * @param {string} [lang]
 * @returns {string}
 */
export function formatDate(date, options = {}, lang = null) {
  if (!date) return "";
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "";

  const resolvedLang = typeof options === "string" ? options : lang;
  const resolvedOpts = typeof options === "object" && options !== null ? options : {};

  const currentLang = resolvedLang && SUPPORTED_LANGUAGES.has(resolvedLang) ? resolvedLang : getLanguage();
  const locale = localeFor(currentLang);

  /** @type {Intl.DateTimeFormatOptions} */
  const defaultOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
  };

  return new Intl.DateTimeFormat(locale, { ...defaultOptions, ...resolvedOpts }).format(d);
}

/**
 * Localized time formatter.
 * @param {Date | string | number} date
 * @param {Intl.DateTimeFormatOptions | string} [options]
 * @param {string} [lang]
 * @returns {string}
 */
export function formatTime(date, options = {}, lang = null) {
  if (!date) return "";
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "";

  const resolvedLang = typeof options === "string" ? options : lang;
  const resolvedOpts = typeof options === "object" && options !== null ? options : {};

  const currentLang = resolvedLang && SUPPORTED_LANGUAGES.has(resolvedLang) ? resolvedLang : getLanguage();
  const locale = localeFor(currentLang);

  /** @type {Intl.DateTimeFormatOptions} */
  const defaultOptions = {
    hour: "2-digit",
    minute: "2-digit",
  };

  return new Intl.DateTimeFormat(locale, { ...defaultOptions, ...resolvedOpts }).format(d);
}

/**
 * Number formatter with active locale.
 * @param {number} num
 * @param {Intl.NumberFormatOptions | string} [options]
 * @param {string} [lang]
 * @returns {string}
 */
export function formatNumber(num, options = {}, lang = null) {
  const resolvedLang = typeof options === "string" ? options : lang;
  const resolvedOpts = typeof options === "object" && options !== null ? options : {};

  const currentLang = resolvedLang && SUPPORTED_LANGUAGES.has(resolvedLang) ? resolvedLang : getLanguage();
  const locale = localeFor(currentLang);
  return new Intl.NumberFormat(locale, resolvedOpts).format(Number(num) || 0);
}

// Initialize html lang attribute on module load
try {
  const activeLang = getLanguage();
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = activeLang;
    if (typeof window !== "undefined") window.helmerI18n = Object.freeze({ t, getLanguage });
  }
} catch { }
