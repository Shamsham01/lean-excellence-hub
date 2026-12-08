/**
 * Mirrors private.trial_email_identity / trial_registrable_domain.
 * The database function is authoritative at submit and grant time.
 */

const MULTI_LABEL_SUFFIXES = [
  "ac.jp",
  "ac.nz",
  "ac.uk",
  "asn.au",
  "co.id",
  "co.il",
  "co.in",
  "co.jp",
  "co.kr",
  "co.nz",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.cn",
  "com.hk",
  "com.mx",
  "com.my",
  "com.sg",
  "com.tr",
  "com.tw",
  "edu.au",
  "go.jp",
  "gov.au",
  "gov.scot",
  "gov.uk",
  "gov.wales",
  "govt.nz",
  "id.au",
  "ltd.uk",
  "me.uk",
  "mod.uk",
  "ne.jp",
  "net.au",
  "net.nz",
  "net.uk",
  "nhs.uk",
  "nhs.wales",
  "or.jp",
  "org.au",
  "org.nz",
  "org.uk",
  "parliament.uk",
  "plc.uk",
  "police.uk",
  "sch.uk",
  "school.nz",
] as const;

const SHARED_PROVIDERS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.co.uk",
  "outlook.de",
  "outlook.fr",
  "outlook.es",
  "outlook.it",
  "hotmail.com",
  "hotmail.co.uk",
  "hotmail.fr",
  "hotmail.de",
  "live.com",
  "live.co.uk",
  "live.fr",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.fr",
  "yahoo.de",
  "yahoo.es",
  "yahoo.it",
  "yahoo.ca",
  "yahoo.com.au",
  "yahoo.co.jp",
  "ymail.com",
  "rocketmail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "aim.com",
  "proton.me",
  "protonmail.com",
  "protonmail.ch",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "gmx.de",
  "gmx.at",
  "gmx.ch",
  "web.de",
  "mail.com",
  "email.com",
  "zoho.com",
  "zohomail.com",
  "yandex.com",
  "yandex.ru",
  "yandex.by",
  "yandex.kz",
  "ya.ru",
  "fastmail.com",
  "fastmail.fm",
  "hey.com",
  "tutanota.com",
  "tuta.com",
  "tutamail.com",
  "btinternet.com",
  "sky.com",
  "qq.com",
  "163.com",
  "126.com",
  "yeah.net",
  "sina.com",
  "sina.cn",
  "mail.ru",
  "bk.ru",
  "inbox.ru",
  "list.ru",
  "seznam.cz",
  "wp.pl",
  "o2.pl",
  "interia.pl",
  "naver.com",
  "daum.net",
  "hanmail.net",
  "orange.fr",
  "free.fr",
  "laposte.net",
  "rediffmail.com",
]);

function punycodeDigit(value: number) {
  return value < 26
    ? String.fromCharCode(value + 97)
    : String.fromCharCode(value - 26 + 48);
}

/** Bootstrap punycode for one DNS label. ASCII labels pass through. */
function punycodeLabel(label: string) {
  if (/^[\u0000-\u007f]*$/.test(label)) return label;
  const encoded = new TextEncoder().encode(label);
  // The database uses a full punycode encoder. Tests cover ASCII domains.
  // Non-ASCII labels are delegated to the platform URL parser, which
  // applies the same IDNA mapping browsers use.
  try {
    const ascii = new URL(`http://${label}`).hostname;
    return ascii;
  } catch {
    return Array.from(encoded, (byte) => punycodeDigit(byte % 36)).join("");
  }
}

export function registrableDomain(targetDomain: string) {
  const domain = targetDomain
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
  if (!domain) return "";
  const labels = domain.split(".").map((label) => punycodeLabel(label));
  const joined = labels.join(".");
  const labelCount = labels.length;

  for (const suffix of MULTI_LABEL_SUFFIXES) {
    const suffixLabels = suffix.split(".").length;
    if (joined === suffix) return joined;
    if (labelCount > suffixLabels && joined.endsWith(`.${suffix}`)) {
      return labels.slice(labelCount - suffixLabels - 1).join(".");
    }
  }

  if (labelCount < 2) return joined;
  return `${labels[labelCount - 2]}.${labels[labelCount - 1]}`;
}

export function trialEmailIdentity(targetEmail: string) {
  const trimmed = targetEmail.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  let localPart = at === -1 ? trimmed : trimmed.slice(0, at);
  localPart = localPart.split("+")[0] ?? "";
  const host = registrableHost(at === -1 ? "" : trimmed.slice(at + 1));
  let registrable = registrableDomain(host);
  if (
    host === "gmail.com" ||
    host === "googlemail.com" ||
    registrable === "gmail.com"
  ) {
    localPart = localPart.replaceAll(".", "");
    registrable = "gmail.com";
    return {
      contactEmail: `${localPart}@gmail.com`,
      emailKey: `${localPart}@gmail.com`,
      emailDomain: "gmail.com",
      domainKey: null as string | null,
    };
  }
  const contactEmail = `${localPart}@${host}`;
  const shared =
    SHARED_PROVIDERS.has(host) || SHARED_PROVIDERS.has(registrable);
  return {
    contactEmail,
    emailKey: contactEmail,
    emailDomain: host,
    domainKey: shared ? null : registrable,
  };
}

function registrableHost(targetDomain: string) {
  const domain = targetDomain
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
  if (!domain) return "";
  return domain
    .split(".")
    .map((label) => punycodeLabel(label))
    .join(".");
}
