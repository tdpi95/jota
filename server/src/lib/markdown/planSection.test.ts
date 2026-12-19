import assert from 'node:assert/strict';
import { test } from 'node:test';

import { extractPlan, planTaskIds, replacePlan, withoutPlan } from './planSection.js';

// Milestone 45 (PLAN.md "Daily plan"): the `## Plan` section of a journal body.

test('replacePlan adds the section at the top, ended by ---, when there is no heading', () => {
  assert.equal(replacePlan('', '- [[t_aaaa1111]]'), '## Plan\n\n- [[t_aaaa1111]]\n\n---\n');
  assert.equal(
    replacePlan('Slept badly.\n\nGym later.\n', '- Write the report\n'),
    '## Plan\n\n- Write the report\n\n---\n\nSlept badly.\n\nGym later.\n',
  );
  // Leading blank lines of the old body don't pile up under the plan.
  assert.equal(replacePlan('\n\nNotes\n', 'x'), '## Plan\n\nx\n\n---\n\nNotes\n');
});

test('text written under the plan later is not part of it, so the next plan keeps it', () => {
  let body = replacePlan('', '- first plan');
  body += '\nWrote this in the evening.\n';
  assert.equal(extractPlan(body), '- first plan');
  body = replacePlan(body, '- second plan');
  assert.equal(body, '## Plan\n\n- second plan\n\n---\n\nWrote this in the evening.\n');
  assert.equal(withoutPlan(body), 'Wrote this in the evening.\n');
});

test('replacePlan replaces a section in the middle and leaves the headings after it alone', () => {
  const body = 'Morning pages.\n\n## Plan\n\n- old one\n- old two\n\n## Notes\n\nKept as is.\n';
  const next = replacePlan(body, '- new');
  assert.equal(next, 'Morning pages.\n\n## Plan\n\n- new\n\n## Notes\n\nKept as is.\n');
  assert.equal(extractPlan(next), '- new');
});

test('the plan keeps its own ### headings and ends at the next # or ## heading', () => {
  const body = '## Plan\n\n### Work\n- a\n### Home\n- b\n# Evening\nDone.\n';
  assert.equal(extractPlan(body), '### Work\n- a\n### Home\n- b');
  assert.equal(replacePlan(body, '- c'), '## Plan\n\n- c\n\n# Evening\nDone.\n');
});

test('a hand-written section at the end of the body gets a --- when replaced', () => {
  const body = 'Text.\n\n## plan ##\n- one\n';
  assert.equal(extractPlan(body), '- one');
  // The heading line is kept as written.
  assert.equal(replacePlan(body, '- two'), 'Text.\n\n## plan ##\n\n- two\n\n---\n');
});

test('*** and ___ end the plan too, and the break is rewritten with it', () => {
  const body = '## Plan\n- a\n\n* * *\n\nThe day.\n';
  assert.equal(extractPlan(body), '- a');
  assert.equal(replacePlan(body, '- b'), '## Plan\n\n- b\n\n---\n\nThe day.\n');
  assert.equal(extractPlan('## Plan\n- a\n___\nrest'), '- a');
});

test('headings and breaks inside fenced code are not section boundaries', () => {
  const body = '```md\n## Plan\nnot this\n```\n\n## Plan\n\n- real\n~~~\n## Notes inside a fence\n---\n~~~\n- still the plan\n\n## After\n';
  assert.equal(extractPlan(body), '- real\n~~~\n## Notes inside a fence\n---\n~~~\n- still the plan');
  assert.equal(replacePlan(body, 'x'), '```md\n## Plan\nnot this\n```\n\n## Plan\n\nx\n\n## After\n');
});

test('an empty plan removes the heading, section and its ---, and is a no-op without one', () => {
  assert.equal(replacePlan('## Plan\n\n- a\n\n## Notes\nn\n', ''), '## Notes\nn\n');
  assert.equal(replacePlan('Before.\n\n## Plan\n- a\n', '  \n'), 'Before.\n');
  assert.equal(replacePlan('Before.\n\n## Plan\n- a\n\n## Notes\nn\n', ''), 'Before.\n\n## Notes\nn\n');
  assert.equal(replacePlan('## Plan\n\n- a\n\n---\n\nThe day.\n', ''), 'The day.\n');
  assert.equal(replacePlan('', ''), '');
  assert.equal(replacePlan('No plan here.\n', ''), 'No plan here.\n');
  assert.equal(withoutPlan('## Plan\n- a\n\n## Day\nWhat happened.\n'), '## Day\nWhat happened.\n');
});

test('extractPlan is null without a heading and only the first ## Plan counts', () => {
  assert.equal(extractPlan('Just text.\n## Planning ahead\n'), null);
  assert.equal(extractPlan('## Plan\n'), '');
  assert.equal(extractPlan('## Plan\nfirst\n## Plan\nsecond\n'), 'first');
});

test('replacePlan copes with CRLF bodies', () => {
  const body = 'Intro\r\n\r\n## Plan\r\n- a\r\n\r\n## Notes\r\nn\r\n';
  assert.equal(extractPlan(body), '- a');
  assert.equal(extractPlan(replacePlan(body, '- b')), '- b');
  assert.match(replacePlan(body, '- b'), /^Intro\r?\n\n## Plan\n\n- b\n\n## Notes\r\nn\r\n$/);
});

test('planTaskIds lists linked task ids in order, once, ignoring code', () => {
  assert.deepEqual(
    planTaskIds('1. [[t_aaaa1111]] first\n2. [[ t_bbbb2222 |Call the bank]]\n3. [[t_aaaa1111]] again\n`[[t_cccc3333]]`\n[[some-note]]'),
    ['t_aaaa1111', 't_bbbb2222'],
  );
});
