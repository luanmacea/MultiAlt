import { highlightParts, type SettingsSearchResult } from "./settingsSearch";
import { useTr } from "../../i18n/text";

/** Id de cada resultado, para o `aria-activedescendant` do campo de busca. */
export function settingsResultId(index: number): string {
  return `settings-search-result-${index}`;
}

export const SETTINGS_RESULTS_ID = "settings-search-results";

function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightParts(text, query).map((part, index) =>
        part.hit ? (
          <mark key={index} className="set-search-mark">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  );
}

/**
 * A lista que toma o lugar do conteúdo enquanto há texto na busca. Cada
 * resultado diz onde a opção mora (seção › grupo), o nome e a ajuda, com o que
 * casou destacado; clicar leva até ela (`onPick`).
 */
export function SettingsSearchResults({
  query,
  results,
  activeIndex,
  onPick,
  onHover,
}: {
  query: string;
  results: SettingsSearchResult[];
  activeIndex: number;
  onPick: (result: SettingsSearchResult) => void;
  onHover: (index: number) => void;
}) {
  const t = useTr();
  if (results.length === 0) {
    return (
      <div className="set-search-empty" role="status">
        <p className="set-search-empty-title">{t("No settings match “{{query}}”", { query: query.trim() })}</p>
        <p className="set-search-empty-hint">
          {t("Try other words, or describe what the option does — for example “close Roblox” or “start with Windows”.")}
        </p>
      </div>
    );
  }
  return (
    <div>
      <p className="set-search-count" role="status">
        {t("{{count}} setting(s) found", { count: results.length })}
      </p>
      <ul id={SETTINGS_RESULTS_ID} role="listbox" aria-label={t("Search results")} className="set-search-list">
        {results.map((result, index) => {
          const { entry } = result;
          const selected = index === activeIndex;
          return (
            <li
              key={index}
              id={settingsResultId(index)}
              role="option"
              aria-selected={selected}
              data-active={selected || undefined}
              className="set-search-result"
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onHover(index)}
              onClick={() => onPick(result)}
            >
              <span className="set-search-path">
                {entry.tab}
                {entry.group ? <span aria-hidden="true"> › </span> : null}
                {entry.group ? <span>{entry.group}</span> : null}
              </span>
              <span className="set-search-label">
                <span>
                  <Marked text={entry.label} query={query} />
                </span>
                {entry.pro ? <span className="ui-chip set-search-pro">PRO</span> : null}
              </span>
              {entry.hint ? (
                <span className="set-search-hint">
                  <Marked text={entry.hint} query={query} />
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
