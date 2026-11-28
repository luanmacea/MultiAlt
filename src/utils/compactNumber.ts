/** "1.2K", "412K", "3.1M": o número curto que o app do Roblox mostra no card. */
export function compactNumber(n: number): string {
  const short = (value: number, digits: number) => value.toFixed(digits).replace(/\.0$/, "");
  if (n >= 1_000_000) return `${short(n / 1_000_000, 1)}M`;
  if (n >= 100_000) return `${short(n / 1000, 0)}K`;
  if (n >= 1000) return `${short(n / 1000, 1)}K`;
  return String(n);
}
