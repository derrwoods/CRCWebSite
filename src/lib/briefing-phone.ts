export function formatBriefingPhone(value: string): string {
  const compact = value.replace(/[ ().-]/g, '');
  const match = /^(\+?1)?([2-9]\d{2})([2-9]\d{2})(\d{4})$/.exec(compact);
  if (!match) return value;

  const [, countryCode, areaCode, exchange, subscriber] = match;
  const local = `(${areaCode}) ${exchange}-${subscriber}`;
  return countryCode ? `+1 ${local}` : local;
}
