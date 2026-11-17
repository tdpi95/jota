import { LanguageDescription } from '@codemirror/language';
import { highlightCode, tagHighlighter, tags as t } from '@lezer/highlight';
import type { Tag } from '@lezer/highlight';
import { useSyncExternalStore } from 'react';

import { codeLanguages } from './codeLanguages';

/**
 * Which Lezer tags get which color class — the single source for both the
 * editor (`MarkdownEditor`'s `codeHighlightStyle`, colored via
 * `var(--code-<group>)`) and the rendered preview (`tok-<group>` classes in
 * app.css, same variables), so a fenced block looks the same in both.
 */
export const CODE_TOKEN_GROUPS = {
  keyword: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword, t.operatorKeyword, t.modifier, t.self, t.tagName],
  string: [t.string, t.regexp, t.character, t.attributeValue, t.special(t.string)],
  number: [t.number, t.bool, t.null, t.atom, t.attributeName],
  fn: [t.function(t.variableName), t.function(t.propertyName), t.propertyName, t.macroName],
  type: [t.typeName, t.className, t.namespace, t.definition(t.typeName)],
} satisfies Record<string, Tag[]>;

const highlighter = tagHighlighter([
  ...Object.entries(CODE_TOKEN_GROUPS).map(([group, tags]) => ({ tag: tags, class: `tok-${group}` })),
  { tag: t.comment, class: 'tok-comment' },
]);

// Bumped whenever a grammar finishes loading, so a preview that rendered a
// fence plain (the grammar wasn't there yet) re-renders and picks it up.
let loadedVersion = 0;
const listeners = new Set<() => void>();
const requested = new WeakSet<LanguageDescription>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Subscribes a component to code-grammar loads: call it in any component
 * that renders markdown HTML via `renderMarkdownToHtml`. */
export function useCodeGrammarLoads(): number {
  return useSyncExternalStore(subscribe, () => loadedVersion);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The inner HTML of a fenced block's `<code>`, with token `<span>`s, for the
 * language named by the fence's info string — or '' (markdown-it then falls
 * back to the plain escaped text) when the language isn't one of
 * `codeLanguages` or its grammar isn't loaded yet. Rendering is synchronous
 * but grammars load lazily: the first fence of a language starts the load
 * and returns '', and `useCodeGrammarLoads` re-renders once it lands.
 */
export function highlightFence(code: string, info: string): string {
  const name = info.trim().split(/\s+/)[0];
  if (!name) return '';
  const desc = LanguageDescription.matchLanguageName(codeLanguages, name, true);
  if (!desc) return '';
  if (!desc.support) {
    if (!requested.has(desc)) {
      requested.add(desc);
      void desc.load().then(
        () => {
          loadedVersion++;
          listeners.forEach((listener) => listener());
        },
        (err) => console.error(`failed to load the ${desc.name} grammar:`, err),
      );
    }
    return '';
  }
  const tree = desc.support.language.parser.parse(code);
  let html = '';
  highlightCode(
    code,
    tree,
    highlighter,
    (text, classes) => {
      html += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text);
    },
    () => {
      html += '\n';
    },
  );
  return html;
}
