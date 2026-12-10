#!/usr/bin/env node
// Converts every i18n/<kind>/en.json into translations/ccc-<kind>/en-US.json (Translation Service format)
// and records renamed keys in translations/renamed-keys.json.
// Usage, from the repository root: node tools/translations/convert.mjs
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  escapeBraces,
  isValidKey,
  moduleIdOf,
  RENAMED_KEYS_FILE,
  SOURCE_FILE,
  TRANSLATIONS_DIR,
} from './rules.mjs';

const I18N_DIR = 'i18n';
const ENGLISH_FILE = 'en.json';

function slugOf(key) {
  return key
    .normalize('NFKD')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join('-');
}

function renamedId(key, taken) {
  const slug = slugOf(key);

  if (!slug) {
    throw new Error(`no slug can be made from key ${JSON.stringify(key)}`);
  }

  const base = `label.${slug}`;
  let id = base;

  for (let suffix = 2; taken.has(id); suffix += 1) {
    id = `${base}-${suffix}`;
  }

  return id;
}

function convertModule(english) {
  const taken = new Set(Object.keys(english).filter(isValidKey));
  const entries = {};
  const renamed = {};

  for (const [key, value] of Object.entries(english)) {
    if (typeof value !== 'string') {
      throw new Error(`${key}: expected a string value, got ${typeof value}`);
    }

    const id = isValidKey(key) ? key : renamedId(key, taken);

    if (id !== key) {
      taken.add(id);
      renamed[key] = id;
    }

    entries[id] = { value: escapeBraces(value) };
  }

  return { entries, renamed };
}

function kindsWithEnglish() {
  return readdirSync(I18N_DIR)
    .filter((kind) => existsSync(join(I18N_DIR, kind, ENGLISH_FILE)))
    .sort();
}

function writeJson(path, data) {
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

function convertKind(kind) {
  const english = JSON.parse(readFileSync(join(I18N_DIR, kind, ENGLISH_FILE), 'utf8'));
  const moduleId = moduleIdOf(kind);
  const { entries, renamed } = convertModule(english);
  const dir = join(TRANSLATIONS_DIR, moduleId);

  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, SOURCE_FILE), entries);

  return { moduleId, renamed };
}

function main() {
  const renamedKeys = {};

  for (const kind of kindsWithEnglish()) {
    const { moduleId, renamed } = convertKind(kind);

    if (Object.keys(renamed).length > 0) {
      renamedKeys[moduleId] = renamed;
    }
  }

  writeJson(join(TRANSLATIONS_DIR, RENAMED_KEYS_FILE), renamedKeys);
}

main();
