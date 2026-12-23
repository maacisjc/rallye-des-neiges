export function plural(
  count: number,
  singular: string,
  pluralForm?: string
): string {
  const form = count > 1 ? (pluralForm ?? `${singular}s`) : singular;
  return `${count} ${form}`;
}

export function formatShortToken(token: string, length = 8): string {
  return token.replace(/-/g, '').slice(0, length).toUpperCase();
}
