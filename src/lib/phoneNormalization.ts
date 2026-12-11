import { getCountries, getCountryCallingCode, getExampleNumber, parsePhoneNumberFromString, type CountryCode, type Examples } from 'libphonenumber-js';
import examples from 'libphonenumber-js/examples.mobile.json';

export const DEFAULT_PHONE_COUNTRY: CountryCode = 'GM';
const GAMBIAN_MIGRATIONS = [
  { prefix: '83', legacy: (value: string) => /^(3|5[0-5]|5[7-9])/.test(value) },
  { prefix: '86', legacy: (value: string) => /^(6|8[4-7])/.test(value) },
  { prefix: '87', legacy: (value: string) => /^(2|7|40|41|45)/.test(value) },
  { prefix: '89', legacy: (value: string) => /^9/.test(value) },
  { prefix: '44', legacy: (value: string) => /^4[2-46-9]/.test(value) },
] as const;

function digitsOnly(value: string): string {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('220')) digits = digits.slice(3);
  return digits;
}

export function normalizeGambianPhoneNumber(value: string): string | null {
  const national = digitsOnly(value);
  if (national.length === 9) {
    const migration = GAMBIAN_MIGRATIONS.find((item) => national.startsWith(item.prefix));
    if (migration && migration.legacy(national.slice(2))) return `+220${national}`;
    return null;
  }
  if (national.length !== 7) return null;
  const migration = GAMBIAN_MIGRATIONS.find((item) => item.legacy(national));
  return migration ? `+220${migration.prefix}${national}` : null;
}

export function normalizePhoneToE164(value: string, country: CountryCode = DEFAULT_PHONE_COUNTRY): string | null {
  if (String(value).trim().startsWith('+') || String(value).replace(/\D/g, '').startsWith('00')) {
    const parsedInternational = parsePhoneNumberFromString(value);
    if (parsedInternational?.country === 'GM') return normalizeGambianPhoneNumber(value);
    return parsedInternational?.isValid() ? parsedInternational.number : null;
  }
  if (country === 'GM' || String(value).replace(/\D/g, '').startsWith('220')) return normalizeGambianPhoneNumber(value);
  const parsed = parsePhoneNumberFromString(value, country);
  return parsed?.isValid() ? parsed.number : null;
}

export function getPhonePlaceholder(country: CountryCode = DEFAULT_PHONE_COUNTRY): string {
  if (country === 'GM') return 'XX-XXX-XXXX';
  const example = getExampleNumber(country, examples as Examples);
  if (!example) return 'XXX-XXX-XXXX';
  return example.formatNational().replace(/\d/g, 'X').replace(/[^X]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

export function getPhoneInputDigits(value: string, country: CountryCode = DEFAULT_PHONE_COUNTRY): string {
  let digits = String(value ?? '').replace(/\D/g, '');
  const callingCode = getCountryCallingCode(country);
  if (digits.startsWith(`00${callingCode}`)) digits = digits.slice(callingCode.length + 2);
  else if (digits.startsWith(callingCode) && digits.length > getPhonePlaceholder(country).replace(/X/g, '').length) digits = digits.slice(callingCode.length);
  return digits;
}

export function formatPhoneInput(value: string, country: CountryCode = DEFAULT_PHONE_COUNTRY): string {
  const mask = getPhonePlaceholder(country);
  const digits = getPhoneInputDigits(value, country);
  let index = 0;
  return mask.replace(/X/g, () => digits[index++] ?? 'X');
}

export function cleanPhoneDisplay(value: string): string {
  return String(value ?? '').replace(/[\s\-().]/g, '');
}

export function getPhoneCountries(): Array<{ code: CountryCode; name: string; callingCode: string; flag: string }> {
  const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
  return getCountries().map((code) => ({ code, name: displayNames.of(code) || code, callingCode: `+${getCountryCallingCode(code)}`, flag: String.fromCodePoint(...code.split('').map((letter) => 127397 + letter.charCodeAt(0))) })).sort((a, b) => a.name.localeCompare(b.name));
}

export function isValidPhoneNumber(value: string, country: CountryCode = DEFAULT_PHONE_COUNTRY): boolean {
  return normalizePhoneToE164(value, country) !== null;
}
