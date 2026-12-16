import { getLanguage } from "./i18n.js";
import { normalizeLanguage } from "./languages.js";

export const PRESET_PROMPTS_BY_LOCALE = {
  az: {
    ask: [
      { title: "Performansı analiz et", text: "Bu strategiyanın əsas güclü və zəif tərəflərini analiz et, ən vacib 3 inkişaf imkanını prioritetləşdir." },
      { title: "Bazar araşdırması", text: "Bu biznes üçün bazarı, hədəf auditoriyanı və əsas trendləri araşdırmaq üçün strukturlaşdırılmış yanaşma təklif et." },
      { title: "Rəqib müqayisəsi", text: "Əsas rəqiblərlə müqayisədə fərqlənmə imkanlarını və nəzərə alınmalı riskləri müəyyən et." },
      { title: "Büdcəni optimallaşdır", text: "Mövcud marketinq büdcəsini kanallar, məqsədlər və gözlənilən təsir üzrə necə optimallaşdırmaq olar?" },
      { title: "Növbəti addımları seç", text: "Bu strategiya üçün ən yüksək təsirli növbəti addımları 30 günlük praktik plan kimi sırala." },
    ],
    build: [
      { title: "Marketinq strategiyası", text: "Biznesim üçün hədəf auditoriya, mövqelənmə, kanallar, büdcə və KPI-ları əhatə edən marketinq strategiyası hazırla." },
      { title: "Kampaniya planı", text: "Yeni məhsul üçün məqsəd, mesaj, kanallar, zaman xətti, büdcə və ölçmə çərçivəsi ilə kampaniya planı qur." },
      { title: "Kontent planı", text: "Hədəf auditoriyaya uyğun 30 günlük kontent planı yarat: mövzular, formatlar, paylaşım ritmi və CTA-lar daxil olsun." },
      { title: "Go-to-market planı", text: "Məhsulu bazara çıxarmaq üçün mərhələli go-to-market planı hazırla: hədəf seqmentlər, təklif, kanallar və ilk 90 günün addımları." },
      { title: "Böyümə planı", text: "Ölçülə bilən hədəflər, test ideyaları, kanallar və həftəlik yoxlama nöqtələri ilə growth planı qur." },
    ],
  },
  en: {
    ask: [
      { title: "Analyze Performance", text: "Analyze the core strengths and weaknesses of this strategy and prioritize the top 3 growth opportunities." },
      { title: "Market Research", text: "Propose a structured methodology to research the target market, ideal customer profile, and current industry trends." },
      { title: "Competitor Comparison", text: "Identify key differentiation opportunities and strategic risks relative to main market competitors." },
      { title: "Optimize Budget", text: "How should our current marketing budget be allocated across channels, milestones, and expected ROI for maximum efficiency?" },
      { title: "Prioritize Next Steps", text: "Outline the highest-impact action items for this strategy as a concrete 30-day execution roadmap." },
    ],
    build: [
      { title: "Marketing Strategy", text: "Develop an end-to-end marketing strategy covering target audience, market positioning, acquisition channels, budget allocation, and core KPIs." },
      { title: "Campaign Roadmap", text: "Create a complete product launch campaign with clear objectives, messaging architecture, channels, timeline, budget, and measurement framework." },
      { title: "Content Plan", text: "Generate an actionable 30-day content roadmap tailored to our target audience, including themes, creative formats, posting cadences, and CTAs." },
      { title: "Go-to-Market Strategy", text: "Structure a phased go-to-market strategy covering target customer segments, value proposition, channel validation, and key 90-day deliverables." },
      { title: "Growth Strategy", text: "Design a scalable growth roadmap with measurable milestones, channel experimentation backlog, and weekly review checkpoints." },
    ],
  },
  tr: {
    ask: [
      { title: "Performansı analiz et", text: "Bu stratejinin güçlü ve zayıf yönlerini analiz et ve en önemli 3 büyüme fırsatını öncelik sırasına koy." },
      { title: "Pazar araştırması", text: "Hedef pazarı, ideal müşteri profilini ve sektördeki güncel eğilimleri araştırmak için adım adım bir yöntem öner." },
      { title: "Rakipleri karşılaştır", text: "Pazardaki başlıca rakiplerimize göre hangi alanlarda farklılaşabileceğimizi ve hangi stratejik riskleri dikkate almamız gerektiğini belirle." },
      { title: "Bütçeyi optimize et", text: "Hedeflerimizi ve beklenen yatırım getirisini dikkate alarak mevcut pazarlama bütçemizi kanallar arasında en verimli şekilde nasıl dağıtabiliriz?" },
      { title: "Öncelikleri belirle", text: "Bu strateji için en etkili adımları belirle ve 30 günlük somut bir uygulama planı hazırla." },
    ],
    build: [
      { title: "Pazarlama stratejisi", text: "Hedef kitleyi, pazardaki konumumuzu, müşteri kazanım kanallarını, bütçe dağılımını ve temel performans göstergelerini kapsayan bir pazarlama stratejisi geliştir." },
      { title: "Kampanya planı", text: "Yeni bir ürünün lansmanı için hedefleri, ana mesajları, kanalları, takvimi, bütçeyi ve başarı ölçütlerini içeren bir kampanya planı oluştur." },
      { title: "İçerik planı", text: "Hedef kitlemize uygun 30 günlük bir içerik planı hazırla. Konuları, içerik formatlarını, paylaşım sıklığını ve harekete geçirici mesajları belirt." },
      { title: "Pazara giriş stratejisi", text: "Hedef müşteri segmentlerini, değer önerisini, satış kanallarının nasıl test edileceğini ve ilk 90 günde elde edilecek sonuçları içeren aşamalı bir pazara giriş stratejisi hazırla." },
      { title: "Büyüme stratejisi", text: "Ölçülebilir ara hedefleri, farklı kanallarda denenecek fikirleri ve haftalık değerlendirmeleri içeren ölçeklenebilir bir büyüme planı oluştur." },
    ],
  },
  es: {
    ask: [
      { title: "Analizar el rendimiento", text: "Analiza las fortalezas y debilidades de esta estrategia y ordena por prioridad las 3 principales oportunidades de crecimiento." },
      { title: "Estudiar el mercado", text: "Propón un método estructurado para investigar el mercado objetivo, el perfil del cliente ideal y las tendencias actuales del sector." },
      { title: "Comparar competidores", text: "Identifica las principales oportunidades de diferenciación y los riesgos estratégicos frente a nuestros competidores más importantes." },
      { title: "Optimizar el presupuesto", text: "¿Cómo podemos distribuir mejor el presupuesto actual de marketing entre los canales según las metas y el retorno de la inversión esperado?" },
      { title: "Priorizar los próximos pasos", text: "Organiza las acciones de mayor impacto para esta estrategia en un plan de ejecución concreto de 30 días." },
    ],
    build: [
      { title: "Estrategia de marketing", text: "Desarrolla una estrategia de marketing que incluya el público objetivo, el posicionamiento, los canales de adquisición, la distribución del presupuesto y los KPI principales." },
      { title: "Plan de campaña", text: "Crea un plan de campaña para lanzar un producto. Incluye objetivos claros, mensajes clave, canales, cronograma, presupuesto y un método para medir los resultados." },
      { title: "Plan de contenidos", text: "Prepara un plan de contenidos de 30 días adaptado a nuestro público objetivo. Incluye temas, formatos, frecuencia de publicación y llamados a la acción." },
      { title: "Estrategia de lanzamiento", text: "Diseña una estrategia de entrada al mercado por etapas. Incluye segmentos de clientes, propuesta de valor, validación de canales y resultados previstos para los primeros 90 días." },
      { title: "Estrategia de crecimiento", text: "Diseña un plan de crecimiento escalable con metas medibles, una lista de pruebas por canal y revisiones semanales." },
    ],
  },
  ru: {
    ask: [
      { title: "Оценить эффективность", text: "Проанализируй сильные и слабые стороны этой стратегии и расставь по приоритету 3 главные возможности для роста." },
      { title: "Исследовать рынок", text: "Предложи пошаговый подход к изучению целевого рынка, портрета идеального клиента и текущих тенденций отрасли." },
      { title: "Сравнить конкурентов", text: "Определи, чем мы можем выделиться на фоне основных конкурентов и какие стратегические риски нужно учесть." },
      { title: "Оптимизировать бюджет", text: "Как эффективнее распределить текущий маркетинговый бюджет по каналам с учётом промежуточных целей и ожидаемой окупаемости вложений?" },
      { title: "Расставить приоритеты", text: "Выбери самые результативные действия для этой стратегии и составь конкретный план на 30 дней." },
    ],
    build: [
      { title: "Маркетинговая стратегия", text: "Разработай маркетинговую стратегию с описанием целевой аудитории, позиционирования, каналов привлечения клиентов, распределения бюджета и основных KPI." },
      { title: "План кампании", text: "Составь план кампании по запуску продукта с чёткими целями, ключевыми сообщениями, каналами, графиком, бюджетом и методикой оценки результатов." },
      { title: "Контент-план", text: "Составь контент-план на 30 дней для нашей целевой аудитории. Укажи темы, форматы, частоту публикаций и призывы к действию." },
      { title: "Стратегия выхода на рынок", text: "Разработай поэтапную стратегию выхода на рынок. Опиши сегменты клиентов, ценностное предложение, проверку каналов и ключевые результаты первых 90 дней." },
      { title: "Стратегия роста", text: "Разработай масштабируемый план роста с измеримыми целями, списком экспериментов по каналам и еженедельной оценкой результатов." },
    ],
  },
};

export function getPresetPrompts(mode, lang = null) {
  const currentLang = normalizeLanguage(lang || getLanguage());
  const prompts = PRESET_PROMPTS_BY_LOCALE[currentLang];
  return Object.hasOwn(prompts, mode) ? prompts[mode] : prompts.build;
}

export const PRESET_PROMPTS = new Proxy(PRESET_PROMPTS_BY_LOCALE.az, {
  get(target, prop) {
    const lang = getLanguage();
    const localized = PRESET_PROMPTS_BY_LOCALE[lang] || PRESET_PROMPTS_BY_LOCALE.az;
    return localized[prop] || target[prop];
  },
});
