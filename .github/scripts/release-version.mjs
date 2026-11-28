// Número da próxima release, separado do prepare-release.mjs para ser testado
// (release-version.test.mjs, suíte `release`).
//
// A série é o major do package.json: tags de outro major não contam (as v4.x,
// herdadas do número do projeto original, ficam fora da série 0.x).
// - Versão do package.json acima de todas as tags da série: sai como está. É
//   assim que se abre uma série (0.1.0) ou se escolhe um número (1.0.0).
// - Senão, soma patch/minor a partir da tag mais alta. O workflow não commita
//   o número de volta: o package.json fica parado e são as tags que sobem.
export function nextReleaseVersion({ current, tags, bump }) {
  const base = parseVersion(current);
  if (!base) {
    throw new Error(`Invalid current version in package.json: ${current}`);
  }

  const series = tags
    .map((tag) => tagVersion(tag))
    .filter(Boolean)
    .filter((version) => version.major === base.major);

  const highest = series.length > 0 ? highestOf(series) : null;
  const previousTag = highest?.tag || "";

  // Só o núcleo conta: a tag v0.1.0-beta já ocupa o número 0.1.0.
  if (!highest || compareCore(base, highest) > 0) {
    // Número escolhido à mão (série nova, como a 2.0.0): a anterior é a release
    // mais alta ABAIXO dele, de qualquer série — senão as notas técnicas e o
    // intervalo de contribuidores ficam sem base de comparação.
    const below = tags
      .map((tag) => tagVersion(tag))
      .filter(Boolean)
      .filter((version) => compareCore(version, base) < 0);
    const previous = below.length > 0 ? highestOf(below) : null;
    return { version: coreOf(base), previousTag: previous?.tag || "" };
  }

  const next =
    bump === "minor"
      ? { major: highest.major, minor: highest.minor + 1, patch: 0 }
      : { major: highest.major, minor: highest.minor, patch: highest.patch + 1 };
  return { version: coreOf(next), previousTag };
}

// Troca a versao do [package] no Cargo.toml. Mesma versao nao e erro: a
// primeira release de uma serie sai com o numero que ja esta no arquivo.
export function setCargoPackageVersion(cargoToml, version) {
  const line = /^version\s*=\s*".*"$/m;
  if (!line.test(cargoToml)) {
    throw new Error("Could not find the package version in Cargo.toml");
  }
  return cargoToml.replace(line, `version = "${version}"`);
}

// --- Leitura e ordem das versões -------------------------------------------
//
// Uma versão vira { major, minor, patch, pre, tag }. `pre` é a posição dentro
// do mesmo núcleo: a estável vale Number.POSITIVE_INFINITY (fica acima de
// todo beta), "-beta" sem número vale 0 e "-beta.N" vale N. Aceita só
// "X.Y.Z", "X.Y.Z-beta" e "X.Y.Z-beta.N", com espaço nas pontas ignorado.

const STABLE = Number.POSITIVE_INFINITY;

function parseVersion(raw) {
  const text = String(raw).trim();
  const dash = text.indexOf("-");
  const corePart = dash === -1 ? text : text.slice(0, dash);
  const suffix = dash === -1 ? null : text.slice(dash + 1);

  const numbers = corePart.split(".");
  if (numbers.length !== 3 || !numbers.every(isDigits)) return null;

  let pre = STABLE;
  if (suffix !== null) {
    if (suffix === "beta") pre = 0;
    else if (suffix.startsWith("beta.") && isDigits(suffix.slice(5))) pre = Number(suffix.slice(5));
    else return null;
  }

  const [major, minor, patch] = numbers.map(Number);
  return { major, minor, patch, pre };
}

function isDigits(part) {
  return part.length > 0 && [...part].every((ch) => ch >= "0" && ch <= "9");
}

// Tag de release = "v" + versão válida. Qualquer outra tag devolve null.
function parseTag(tag) {
  if (typeof tag !== "string" || tag[0] !== "v") return null;
  const version = parseVersion(tag.slice(1));
  return version ? { ...version, tag } : null;
}

const tagVersion = parseTag;

// Diferença do primeiro campo que não empata, na ordem dada.
function compareBy(fields, a, b) {
  for (const field of fields) {
    const diff = Math.sign(a[field] - b[field]);
    if (diff !== 0) return diff;
  }
  return 0;
}

const CORE_FIELDS = ["major", "minor", "patch"];
const ALL_FIELDS = [...CORE_FIELDS, "pre"];

function compareCore(a, b) {
  return compareBy(CORE_FIELDS, a, b);
}

function compareVersions(a, b) {
  return compareBy(ALL_FIELDS, a, b);
}

function coreOf({ major, minor, patch }) {
  return `${major}.${minor}.${patch}`;
}

function pickLatest(versions) {
  return versions.reduce((best, v) => (compareVersions(v, best) > 0 ? v : best));
}

const highestOf = pickLatest;
