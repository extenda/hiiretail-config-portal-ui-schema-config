import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkTranslations } from './check.mjs';

function translationsDir(modules, renamedKeys) {
  const dir = mkdtempSync(join(tmpdir(), 'translations-'));

  for (const [moduleId, content] of Object.entries(modules)) {
    mkdirSync(join(dir, moduleId));
    writeFileSync(join(dir, moduleId, 'en-US.json'), typeof content === 'string' ? content : JSON.stringify(content));
  }

  if (renamedKeys) {
    writeFileSync(join(dir, 'renamed-keys.json'), JSON.stringify(renamedKeys));
  }

  return dir;
}

const errorsFor = (entries) => checkTranslations(translationsDir({ 'ccc-kind-v1': entries }));

test('accepts the committed translations', () => {
  assert.deepEqual(checkTranslations('translations'), []);
});

test('accepts doubled braces as literal braces', () => {
  assert.deepEqual(errorsFor({ 'a.b': { value: 'e.g. \\d{{6}} or }}{{' } }), []);
});

test('accepts a placeholder its entry declares', () => {
  assert.deepEqual(errorsFor({ greeting: { value: 'Hello, {name}', parameters: ['name'] } }), []);
});

test('rejects a placeholder no parameter declares', () => {
  assert.match(errorsFor({ hint: { value: 'e.g. \\d{6}' } }).join(), /undeclared parameter \{6\}/);
});

for (const value of ['open {', 'close }', 'nested {{6}', '{a{b}}']) {
  test(`rejects an unmatched brace in ${JSON.stringify(value)}`, () => {
    assert.match(errorsFor({ hint: { value } }).join(), /unmatched brace/);
  });
}

test('rejects an unmatched brace in a plural form', () => {
  assert.match(
    errorsFor({ items: { value: 'items', plural: { forms: { one: 'item {', other: 'items' } } } }).join(),
    /plural\.forms\.one has an unmatched brace/,
  );
});

for (const key of ['Mobile POS', '.leading-dot', 'a'.repeat(513), '__proto__']) {
  test(`rejects the key ${JSON.stringify(key.slice(0, 20))}`, () => {
    assert.match(checkTranslations(translationsDir({ 'ccc-kind-v1': `{${JSON.stringify(key)}:{"value":"x"}}` })).join(), /translation key rule/);
  });
}

test('accepts keys with # and / up to 512 characters', () => {
  assert.deepEqual(errorsFor({ '#/properties/pos': { value: 'x' }, ['a'.repeat(512)]: { value: 'y' } }), []);
});

test('rejects an entry that is not an object with a string value', () => {
  assert.match(errorsFor({ a: 'text' }).join(), /must be an object/);
  assert.match(errorsFor({ a: { value: 1 } }).join(), /value must be a string/);
});

test('rejects an unknown entry field', () => {
  assert.match(errorsFor({ a: { value: 'x', sourceHash: 'h' } }).join(), /sourceHash is not a known field/);
});

test('rejects a file that is not valid JSON', () => {
  assert.equal(checkTranslations(translationsDir({ 'ccc-kind-v1': '{"a":' })).length, 1);
});

test('rejects an invalid module id', () => {
  assert.match(checkTranslations(translationsDir({ 'ccc.kind.v1': {} })).join(), /module id does not match/);
});

test('rejects a renamed key whose new id is not in its module', () => {
  const dir = translationsDir(
    { 'ccc-kind-v1': { 'label.mobile-pos': { value: 'Mobile POS' } } },
    { 'ccc-kind-v1': { 'Mobile POS': 'label.mobile-pos', 'Kiosk mode': 'label.kiosk-mode' }, 'ccc-gone-v1': {} },
  );

  assert.deepEqual(checkTranslations(dir).length, 2);
});
