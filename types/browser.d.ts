// Browser integrations installed by the application shell and optional sign-in widgets.
interface Navigator { readonly standalone?: boolean }
interface Window {
  navigation?: { activation?: { from?: { url?: string }, entry?: { url?: string } } }
  helmerI18n?: Pick<typeof import("../public/i18n.js"), "t" | "getLanguage">
  _helmerPlannerDocClick?: (event: MouseEvent) => void
  helmerSecurity?: {
    revisions: Map<string, number>
    rememberChat(chat: { id: string, revision?: number }): void
    getRevision(chatId: string): number
    reauthenticate(): Promise<unknown>
    idempotencyKey(): string
    getCsrfToken?(): string | undefined
    setTurnstileToken(token: string): void
    getTurnstileToken(): string | null
  }
  turnstile?: {
    render(container: HTMLElement, options: object): string
    reset(id: string): void
    remove(id: string): void
    getResponse(id: string): string
  }
  gapi?: {
    load(api: string, options: object): void
  }
  google?: {
    accounts: { id: {
      initialize(config: object): void
      renderButton(container: HTMLElement, options: object): void
      prompt(listener?: (notification: {isNotDisplayed?(): boolean, isSkippedMoment?(): boolean, isDismissedMoment?(): boolean}) => void): void
      cancel(): void
      disableAutoSelect(): void
    } }
    picker?: any
  }
}

// Cache-busted browser imports have the same exports as the source modules.
declare module "*/auth.js?v=1.1" {
  export const authRequest: typeof import("../public/auth.js").authRequest
  export const cancelGoogleOneTap: typeof import("../public/auth.js").cancelGoogleOneTap
  export const initializeAuthentication: typeof import("../public/auth.js").initializeAuthentication
  export const logout: typeof import("../public/auth.js").logout
}
declare module "*/i18n.js?v=8.16" {
  export const t: typeof import("../public/i18n.js").t
  export const getLanguage: typeof import("../public/i18n.js").getLanguage
  export const LANGUAGES: typeof import("../public/i18n.js").LANGUAGES
  export const nextLanguage: typeof import("../public/i18n.js").nextLanguage
  export const isLanguage: typeof import("../public/i18n.js").isLanguage
  export const localeFor: typeof import("../public/i18n.js").localeFor
  export const setLanguage: typeof import("../public/i18n.js").setLanguage
  export const formatDate: typeof import("../public/i18n.js").formatDate
  export const formatTime: typeof import("../public/i18n.js").formatTime
  export const TRANSLATIONS: typeof import("../public/i18n.js").TRANSLATIONS
}
declare module "*/agent.js?v=1.3" {
  export const createAgentWorkspace: typeof import("../public/agent.js").createAgentWorkspace
}
declare module "*/faq.js?locales" {}
