import { useMemo, useState } from "react";
import { Button } from "../../../ui/Button.jsx";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as ankiTagsStore from "../../../stores/ankiObjectiveTags.js";
import { ankiSearchFor } from "../../../engine/ankiSearch.js";

/**
 * Copies an Anki search for these objectives' cards (Proper Learning tags).
 * Paste it into Anki's Browse search (unsuspend with Cmd+J) or Tools → Create Filtered Deck.
 */
export function AnkiSearchButton({ userId, objectives = [], label = "objectives" }) {
  const tags = useStoreResource(ankiTagsStore, userId);
  const search = useMemo(() => ankiSearchFor(objectives, tags.data), [objectives, tags.data]);
  const [copied, setCopied] = useState(false);
  if (tags.loading || !objectives.length) return null;
  if (!search.query) return <p className="text-xs text-text-3">◇ No tagged Anki cards for these {label}.</p>;
  const copy = async () => {
    try { await navigator.clipboard.writeText(search.query); setCopied(true); }
    catch { setCopied(false); }
  };
  return <div className="flex flex-col gap-1 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" className="px-3 py-1 text-xs" onClick={copy}>⧉ Copy Anki search · {search.matched.length} {label}</Button>
      {copied && <span role="status">✓ Copied. In Anki Browse, paste into the search bar; select all and press Cmd+J to unsuspend any still suspended. Or Tools → Create Filtered Deck to review just these.</span>}
    </div>
    {search.missing.length > 0 && <span className="text-text-3">○ {search.missing.length} without tagged Anki cards</span>}
    <details><summary className="cursor-pointer text-text-3">Show search</summary><code className="block break-all rounded bg-bg px-2 py-1 font-mono text-[11px]">{search.query}</code></details>
  </div>;
}
