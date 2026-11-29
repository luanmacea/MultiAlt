import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * O MSI e o unico instalador publicado desde 03/10/2026 (o setup NSIS saiu:
 * levava marcacao heuristica no VirusTotal). O manifesto do updater, entao, so
 * carrega a chave `windows-x86_64-msi`.
 *
 * - O tauri-action escreve tambem a chave generica `windows-x86_64` apontando
 *   para o MSI. Ela e a que o updater usa quando o app nao sabe o proprio
 *   formato — o portatil, ou um NSIS antigo — e mandar o MSI para esses
 *   instalaria uma **segunda copia** ao lado da atual. Sai.
 * - Quem instalou pelo setup NSIS deixa de receber atualizacao (decisao do dono,
 *   03/10/2026): o README orienta a instalar o MSI uma vez.
 */

/** Nome fixo do MSI na release: o botao de download do README aponta para ele. */
export const STABLE_MSI_NAME = "MultiAlt-Setup.msi";

/**
 * Um setup só na release (pedido do dono, 03/10/2026): o `MultiAlt_<v>_x64_en-US.msi`
 * que o tauri-action sobe é byte a byte o `MultiAlt-Setup.msi` (o "en-US" é só o
 * idioma da janela do instalador). A cópia com versão sai da release, então o
 * updater baixa o de nome fixo da mesma tag; a assinatura é do conteúdo e vale
 * igual. O MSI da edição completa (`MultiAlt-Full-Setup.msi`, um arquivo só desde a 3.0.1) é outro arquivo e fica.
 */
export function toStableMsiUrl(url) {
  return url.replace(/\/MultiAlt_[^/]*_x64_en-US\.msi$/, `/${STABLE_MSI_NAME}`);
}

export function msiOnlyPlatforms(platforms) {
  // Com um formato so, o tauri-action pode escrever apenas a chave generica;
  // se ela aponta para um .msi, e a do MSI.
  const msi = platforms?.["windows-x86_64-msi"] ?? platforms?.["windows-x86_64"];
  if (!msi) {
    throw new Error("update manifest has no windows-x86_64-msi entry");
  }
  if (!String(msi.url || "").toLowerCase().endsWith(".msi")) {
    throw new Error(`windows-x86_64-msi must point at an .msi, got ${msi.url}`);
  }
  return { "windows-x86_64-msi": { ...msi, url: toStableMsiUrl(String(msi.url)) } };
}

/**
 * Canais do updater de cada edicao gratis (`resolve_manifest_channel` em
 * src-tauri/src/commands/updater.rs). Desde 15/11/2026 **toda** release
 * escreve os quatro: o app novo so consulta um canal, mas instalacoes antigas
 * ainda leem `stable` ou `beta` (e os pares `-nexus-ws` da completa). Se um
 * canal ficasse apontando para uma release antiga, apagar essa release
 * deixaria quem le aquele canal sem atualizacao. O canal da release
 * (beta/stable) continua no titulo e na tag, mas nao escolhe mais o manifesto.
 */
const EDITION_CHANNELS = {
  standard: ["stable", "beta"],
  full: ["stable-nexus-ws", "beta-nexus-ws"],
};

export const ALL_UPDATE_MANIFEST_CHANNELS = Object.freeze([
  ...EDITION_CHANNELS.standard,
  ...EDITION_CHANNELS.full,
]);

export function updateManifestChannels(edition) {
  const channels = EDITION_CHANNELS[String(edition || "").toLowerCase()];
  if (!channels) {
    throw new Error(`Unknown release edition "${edition}" (expected standard or full)`);
  }
  return [...channels];
}

/**
 * Grava o mesmo `latest.json` em `<root>/<canal>/latest.json` para cada canal
 * e devolve os caminhos relativos gravados.
 */
export function writeChannelManifests(rootDir, channels, manifest) {
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new Error("writeChannelManifests needs at least one channel");
  }
  const text = JSON.stringify(manifest, null, 2) + "\n";
  return channels.map((channel) => {
    const dir = join(rootDir, channel);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "latest.json"), text);
    return `${channel}/latest.json`;
  });
}

/**
 * Endereço público e definitivo de um anexo: é o que o app instalado baixa.
 * Rascunho de release guarda os anexos num endereço `untagged-<hash>` que deixa
 * de existir quando a release é publicada; o manifesto nunca pode citá-lo.
 */
export function finalDownloadUrl(repository, tag, name) {
  return `https://github.com/${repository}/releases/download/${tag}/${name}`;
}

/** Reescreve a URL de cada plataforma para o endereço final da release (mesmo nome de arquivo). */
export function withFinalDownloadUrls(platforms, repository, tag) {
  return Object.fromEntries(
    Object.entries(platforms).map(([key, entry]) => {
      const name = decodeURIComponent(String(entry.url).split("?")[0].split("/").pop());
      return [key, { ...entry, url: finalDownloadUrl(repository, tag, name) }];
    })
  );
}

/**
 * Manifesto de uma edição, pronto para gravar: a base (o `latest.json` do
 * tauri-action ou o montado pelo workflow) com a versão da tag, só o MSI, as
 * URLs finais e o texto da release.
 */
export function buildEditionManifest({ base, repository, tag, release }) {
  const manifest = { ...base };
  manifest.version = tag.replace(/^v/, "");
  manifest.platforms = withFinalDownloadUrls(msiOnlyPlatforms(base.platforms), repository, tag);
  manifest.notes = release?.body || base.notes || "";
  manifest.pub_date = base.pub_date || release?.published_at || new Date().toISOString();
  return manifest;
}

/**
 * Refaz o manifesto de uma edição só com o que a release publicada guarda: o
 * MSI e a assinatura dele (o `zz-<msi>.sig`). Serve para reescrever os
 * manifestos depois de uma falha, sem refazer a release. A assinatura da
 * padrão é a do `MultiAlt_<v>_x64_en-US.msi`, que é o mesmo arquivo do
 * `MultiAlt-Setup.msi`.
 */
export function rebuildBaseManifest({ edition, repository, tag, signature, publishedAt }) {
  const core = tag.replace(/^v/, "").replace(/-.*$/, "");
  // A completa num arquivo só desde a 3.0.1 (29/11/2026), com nome fixo como a padrão.
  const file = String(edition) === "full" ? "MultiAlt-Full-Setup.msi" : STABLE_MSI_NAME;
  return {
    version: core,
    notes: "",
    pub_date: publishedAt || undefined,
    platforms: { "windows-x86_64-msi": { signature: signature.trim(), url: finalDownloadUrl(repository, tag, file) } },
  };
}

/** Nome do anexo com a assinatura que `rebuildBaseManifest` usa. */
export function signatureAssetName(edition, tag) {
  const core = tag.replace(/^v/, "").replace(/-.*$/, "");
  return String(edition) === "full" ? `zz-MultiAlt_${core}_Full-Setup.msi.sig` : `zz-MultiAlt_${core}_x64_en-US.msi.sig`;
}
