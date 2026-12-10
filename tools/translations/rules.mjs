export const KEY_PATTERN = /^[a-zA-Z0-9#][a-zA-Z0-9._/#-]{0,511}$/;
export const MODULE_ID_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;
export const RESERVED_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));
export const ENTRY_FIELDS = new Set(['value', 'description', 'parameters', 'plural']);

export const TRANSLATIONS_DIR = 'translations';
export const SOURCE_FILE = 'en-US.json';
export const RENAMED_KEYS_FILE = 'renamed-keys.json';

export function moduleIdOf(kind) {
  return `ccc-${kind.replaceAll('.', '-')}`;
}

export function isValidKey(key) {
  return KEY_PATTERN.test(key) && !RESERVED_KEYS.has(key);
}

export function escapeBraces(text) {
  return text.replace(/[{}]/g, (brace) => brace + brace);
}

// Mirrors the Translation Service tokenizer: `{{`/`}}` are literal braces, `{name}` is a placeholder,
// any other brace is unmatched.
export function tokenize(text) {
  const tokens = [];
  let index = 0;

  while (index < text.length) {
    const pair = text.slice(index, index + 2);

    if (pair === '{{' || pair === '}}') {
      tokens.push({ kind: 'literal' });
      index += 2;
      continue;
    }

    if (text[index] === '{') {
      const close = placeholderClose(text, index);

      if (close !== -1) {
        tokens.push({ kind: 'argument', parameter: text.slice(index + 1, close).split(',')[0].trim() });
        index = close + 1;
        continue;
      }
    }

    if (text[index] === '{' || text[index] === '}') {
      tokens.push({ kind: 'brace' });
      index += 1;
      continue;
    }

    index += 1;
  }

  return tokens;
}

function placeholderClose(text, open) {
  for (let index = open + 1; index < text.length; index += 1) {
    if (text[index] === '}') {
      return index;
    }

    if (text[index] === '{') {
      return -1;
    }
  }

  return -1;
}
