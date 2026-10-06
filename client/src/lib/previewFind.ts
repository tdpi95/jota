/**
 * Text matching behind `PreviewFind` (Cmd/Ctrl+F in a note's/journal entry's
 * rendered Preview). Matches against the rendered text the user sees, not
 * the markdown source, and turns each match into a DOM `Range` for the CSS
 * Custom Highlight API — the preview's HTML is never modified, so React's
 * `dangerouslySetInnerHTML` stays the only thing that writes to it.
 * Query semantics mirror `@codemirror/search`'s `SearchQuery` (what Edit
 * mode's find panel uses): case-insensitive by default, optional whole-word
 * and regex modes.
 */

export interface PreviewFindQuery {
  search: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
}

/** Past this many, the count stops and the rest aren't highlighted — a
 * one-character search in a long entry shouldn't stall the page. */
export const MAX_MATCHES = 5000;

// Inline elements a match may run across ("foo **bar**" matches "foo bar").
// Any other element starts a new block, which inserts a "\n" separator so a
// plain search can't match across two paragraphs or list items.
const INLINE_TAGS = new Set([
  'A', 'ABBR', 'B', 'BDI', 'BDO', 'BUTTON', 'CITE', 'CODE', 'DEL', 'DFN', 'EM', 'I', 'INS', 'KBD', 'LABEL', 'MARK',
  'Q', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'VAR',
]);

const WORD_CHAR = /[\p{L}\p{N}_]/u;

interface TextIndex {
  text: string;
  nodes: Text[];
  /** `starts[i]` is where `nodes[i]`'s data begins inside `text`. */
  starts: number[];
}

function blockOf(node: Node, root: Element): Element {
  let el = node.parentElement;
  while (el && el !== root && INLINE_TAGS.has(el.tagName)) el = el.parentElement;
  return el ?? root;
}

function indexText(root: Element): TextIndex {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  let prevBlock: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      // A <br> (a markdown hard break) is a line break on screen too.
      if (node.tagName === 'BR') text += '\n';
      continue;
    }
    const data = (node as Text).data;
    // markdown-it's "\n" between block tags — not visible text.
    if (/^\s*$/.test(data) && data.includes('\n')) continue;
    const block = blockOf(node, root);
    if (prevBlock && block !== prevBlock) text += '\n';
    prevBlock = block;
    starts.push(text.length);
    nodes.push(node as Text);
    // Outside <pre>, a newline in the text (a markdown soft break) renders
    // as a space, so "end of line one start" should match across it. Same
    // length, so offsets still line up with the node.
    text += node.parentElement?.closest('pre') ? data : data.replace(/\n/g, ' ');
  }
  return { text, nodes, starts };
}

/** `null` for an empty search or an invalid regex (shown as no results). */
function buildRegExp(query: PreviewFindQuery): RegExp | null {
  if (!query.search) return null;
  const source = query.regexp ? query.search : query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(source, `gmu${query.caseSensitive ? '' : 'i'}`);
  } catch {
    return null;
  }
}

function isWholeWord(text: string, from: number, to: number): boolean {
  const isWord = (i: number) => i >= 0 && i < text.length && WORD_CHAR.test(text[i]);
  return !(isWord(from - 1) && isWord(from)) && !(isWord(to - 1) && isWord(to));
}

/** Last node index whose start is `<= offset` (or `< offset` for a range
 * end, so an end exactly on a node boundary stays in the earlier node). */
function nodeAt(index: TextIndex, offset: number, isEnd: boolean): number {
  let lo = 0;
  let hi = index.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (isEnd ? index.starts[mid] < offset : index.starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function findRanges(root: Element, query: PreviewFindQuery): Range[] {
  const re = buildRegExp(query);
  if (!re) return [];
  const index = indexText(root);
  if (index.nodes.length === 0) return [];

  const ranges: Range[] = [];
  for (let m = re.exec(index.text); m && ranges.length < MAX_MATCHES; m = re.exec(index.text)) {
    const from = m.index;
    const to = from + m[0].length;
    if (to === from) {
      re.lastIndex++;
      continue;
    }
    if (query.wholeWord && !isWholeWord(index.text, from, to)) continue;
    const startNode = nodeAt(index, from, false);
    const endNode = nodeAt(index, to, true);
    const range = document.createRange();
    // Clamped: an offset on a block separator ("\n") belongs to no node.
    range.setStart(index.nodes[startNode], Math.min(from - index.starts[startNode], index.nodes[startNode].length));
    range.setEnd(index.nodes[endNode], Math.min(to - index.starts[endNode], index.nodes[endNode].length));
    ranges.push(range);
  }
  return ranges;
}

function isScrollable(el: Element): boolean {
  const { overflowY } = getComputedStyle(el);
  return (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
}

/** Centers `range` in each scrollable ancestor it's outside of (the preview
 * box itself once resized smaller than its content, then the page's `.main`
 * column) — `Element.scrollIntoView` would center the whole paragraph,
 * which for a long one can leave the match itself off screen. `margin`
 * keeps a match from counting as visible while it's under the floating
 * find panel. */
export function scrollRangeIntoView(range: Range, margin = 60) {
  for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
    if (!isScrollable(el)) continue;
    const rect = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (rect.top >= box.top + margin && rect.bottom <= box.bottom - 16) continue;
    el.scrollTop += rect.top - (box.top + box.height / 2);
  }
}
