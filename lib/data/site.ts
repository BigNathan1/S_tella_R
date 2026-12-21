/**
 * Public site metadata and contact endpoints.
 *
 * Contact addresses default to the domain's real legal/privacy inboxes and can
 * be overridden per deployment via NEXT_PUBLIC_PRIVACY_EMAIL and
 * NEXT_PUBLIC_LEGAL_EMAIL — never @example.com placeholders.
 */
const DEFAULT_WHATSAPP_NUMBER = "2349043580863";
const DEFAULT_PRIVACY_EMAIL = "privacy@tella.cash";
const DEFAULT_LEGAL_EMAIL = "legal@tella.cash";

/** The NEXT_PUBLIC_* values SITE is derived from. */
export interface SiteEnv {
  telegramBotUsername?: string;
  whatsappNumber?: string;
  stellarNetwork?: string;
  privacyEmail?: string;
  legalEmail?: string;
}

/** An unset or placeholder override falls back to the real inbox. */
function contactEmail(raw: string | undefined, fallback: string): string {
  const value = raw?.trim();
  return value && !/@(.+\.)?example\.(com|net|org)$/i.test(value) ? value : fallback;
}

/**
 * Env-dependent half of SITE, split out so it can be tested without reloading
 * the module under a different environment.
 */
export function resolveSiteEnv(env: SiteEnv) {
  const botUsername = (env.telegramBotUsername ?? "").trim().replace(/^@+/, "");

  // wa.me takes digits only, so "+234 904 ..." has to lose more than the "+".
  const whatsappNumber =
    (env.whatsappNumber ?? "").replace(/\D/g, "") || DEFAULT_WHATSAPP_NUMBER;

  // Anything other than an explicit PUBLIC is testnet.
  const stellarNetwork: "PUBLIC" | "TESTNET" =
    env.stellarNetwork?.trim().toUpperCase() === "PUBLIC" ? "PUBLIC" : "TESTNET";

  return {
    stellarNetwork,
    isMainnet: stellarNetwork === "PUBLIC",
    whatsappNumber,
    whatsappLink: `https://wa.me/${whatsappNumber}?text=${encodeURIComponent("Hi tella")}`,
    telegramLink: botUsername ? `https://t.me/${botUsername}` : null,
    privacyEmail: contactEmail(env.privacyEmail, DEFAULT_PRIVACY_EMAIL),
    legalEmail: contactEmail(env.legalEmail, DEFAULT_LEGAL_EMAIL),
  };
}

export const SITE = {
  brandName: "tella",
  legalName: "TELLA CORE LTD",
  repoUrl: "https://github.com/tella-cash/S_tella_R",
  // Each variable is spelled out because Next.js only inlines NEXT_PUBLIC_*
  // values into the client bundle for literal `process.env.X` reads.
  ...resolveSiteEnv({
    telegramBotUsername: process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME,
    whatsappNumber: process.env.NEXT_PUBLIC_WHATSAPP_NUMBER,
    stellarNetwork: process.env.NEXT_PUBLIC_STELLAR_NETWORK,
    privacyEmail: process.env.NEXT_PUBLIC_PRIVACY_EMAIL,
    legalEmail: process.env.NEXT_PUBLIC_LEGAL_EMAIL,
  }),

  // Social links are omitted rather than pointed at dead URLs. Set these to
  // real profiles to render the footer icons.
  twitterUrl: null as string | null,
  facebookUrl: null as string | null,

  termsUrl: "/terms",
  privacyUrl: "/privacy",
  dataDeletionUrl: "/data-deletion",
} as const;

export const NAV_LINKS = [
  { label: "Use Cases", href: "/#use-cases" },
  { label: "Features", href: "/#features" },
  { label: "Security", href: "/#security" },
  { label: "P30 Sandbox", href: "/demo" },
  { label: "FAQ", href: "/#faqs" },
] as const;
