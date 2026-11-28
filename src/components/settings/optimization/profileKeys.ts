/**
 * Chaves dos perfis de cliente (Normal, Auto Rejoin Main, Auto Rejoin Alt),
 * as mesmas do Rust (`profile_key` em commands/launch_shared.rs e
 * `optimization_prefix` em platform/windows/optimization.rs). Moram aqui porque
 * o tamanho de janela (grátis) e os perfis de otimização (PRO) usam as duas.
 */
export type OptimizationProfileId = "Normal" | "BottingPlayer" | "BottingBot";

export interface ProfileOption {
  id: OptimizationProfileId;
  label: string;
}

/** Seção `General`: o perfil Normal não tem prefixo. */
export function generalKey(profile: OptimizationProfileId, suffix: string): string {
  if (profile === "Normal") return suffix;
  return `${profile}${suffix}`;
}

/** Seção `Optimization`: todo perfil tem prefixo, o Normal também. */
export function optimizationKey(profile: OptimizationProfileId, suffix: string): string {
  return `${profile}${suffix}`;
}
