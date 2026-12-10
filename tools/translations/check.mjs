#!/usr/bin/env node
// Checks translations/<module>/en-US.json and translations/renamed-keys.json against the rules the
// Translation Service applies on publish. Prints every error; exit code 0 = valid, 1 = errors.
// Usage, from the repository root: node tools/translations/check.mjs [translations-dir]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENTRY_FIELDS,
  isValidKey,
  MODULE_ID_PATTERN,
  RENAMED_KEYS_FILE,
  SOURCE_FILE,
  TRANSLATIONS_DIR,
  tokenize,
} from './rules.mjs';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

function textViolations(where, text, declared) {
  const tokens = tokenize(text);

  if (tokens.some((token) => token.kind === 'brace')) {
    return [`${where} has an unmatched brace (write a literal brace as {{ or }})`];
  }

  return tokens
    .filter((token) => token.kind === 'argument' && !declared.includes(token.parameter))
    .map((token) => `${where} references undeclared parameter {${token.parameter}}`);
}

function shapeViolations(where, entry) {
  const errors = Object.keys(entry)
    .filter((field) => !ENTRY_FIELDS.has(field))
    .map((field) => `${where}.${field} is not a known field`);

  if (typeof entry.value !== 'string') {
    errors.push(`${where}.value must be a string`);
  }

  if (entry.description !== undefined && typeof entry.description !== 'string') {
    errors.push(`${where}.description must be a string`);
  }

  if (entry.parameters !== undefined && !isStringArray(entry.parameters)) {
    errors.push(`${where}.parameters must be an array of strings`);
  }

  if (entry.plural !== undefined && !isObject(entry.plural?.forms)) {
    errors.push(`${where}.plural.forms must be an object`);
  }

  return errors;
}

function segmentsOf(where, entry) {
  const forms = Object.entries(entry.plural?.forms ?? {}).map(([category, text]) => ({
    where: `${where}.plural.forms.${category}`,
    text,
  }));

  return [{ where: `${where}.value`, text: entry.value }, ...forms];
}

function entryViolations(where, key, entry) {
  if (!isValidKey(key)) {
    return [`${where} key does not match the translation key rule`];
  }

  if (!isObject(entry)) {
    return [`${where} must be an object with a value`];
  }

  const shape = shapeViolations(where, entry);

  if (shape.length > 0) {
    return shape;
  }

  const declared = entry.parameters ?? [];

  return segmentsOf(where, entry).flatMap(({ where: path, text }) =>
    typeof text === 'string' ? textViolations(path, text, declared) : [`${path} must be a string`],
  );
}

function readJson(path, errors) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    errors.push(`${path}: ${error.message}`);

    return undefined;
  }
}

function readModule(dir, moduleId) {
  const path = join(dir, moduleId, SOURCE_FILE);

  if (!MODULE_ID_PATTERN.test(moduleId)) {
    return { errors: [`${moduleId}: module id does not match ${MODULE_ID_PATTERN}`] };
  }

  if (!existsSync(path)) {
    return { errors: [`${path}: missing`] };
  }

  const errors = [];
  const entries = readJson(path, errors);

  if (errors.length > 0) {
    return { errors };
  }

  if (!isObject(entries)) {
    return { errors: [`${path}: must be an object of entries`] };
  }

  return {
    entries,
    errors: Object.entries(entries).flatMap(([key, entry]) =>
      entryViolations(`${path}: ${JSON.stringify(key)}`, key, entry),
    ),
  };
}

function renamedKeysViolations(dir, modules) {
  const path = join(dir, RENAMED_KEYS_FILE);

  if (!existsSync(path)) {
    return [];
  }

  const errors = [];
  const renamed = readJson(path, errors);

  if (errors.length > 0) {
    return errors;
  }

  if (!isObject(renamed)) {
    return [`${path}: must be an object of modules`];
  }

  return Object.entries(renamed).flatMap(([moduleId, keys]) => {
    if (!modules.has(moduleId)) {
      return [`${path}: module ${moduleId} has no ${SOURCE_FILE}`];
    }

    const { entries } = modules.get(moduleId);

    if (!entries) {
      return [];
    }

    return Object.entries(isObject(keys) ? keys : {})
      .filter(([, id]) => typeof id !== 'string' || !Object.hasOwn(entries, id))
      .map(([oldKey, id]) => `${path}: ${moduleId} ${JSON.stringify(oldKey)} -> ${JSON.stringify(id)} is not a key of the module`);
  });
}

export function checkTranslations(dir) {
  const modules = new Map(
    readdirSync(dir)
      .filter((name) => statSync(join(dir, name)).isDirectory())
      .sort()
      .map((moduleId) => [moduleId, readModule(dir, moduleId)]),
  );
  const moduleErrors = [...modules.values()].flatMap(({ errors }) => errors);

  return [...moduleErrors, ...renamedKeysViolations(dir, modules)];
}

function main() {
  const dir = process.argv[2] ?? TRANSLATIONS_DIR;
  const errors = checkTranslations(dir);

  for (const error of errors) {
    console.error(`ERROR ${error}`);
  }

  if (errors.length > 0) {
    process.exit(1);
  }

  console.log(`${dir}: ok`);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main();
}
