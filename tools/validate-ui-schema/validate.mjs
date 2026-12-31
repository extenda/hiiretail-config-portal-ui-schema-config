#!/usr/bin/env node
// Validates a UI schema against the JSON schema of its kind.
// Usage: node tools/validate-ui-schema/validate.mjs <schema.json> <ui-schema.json> [i18n/<kind>/en.json] [--unique-by-id=true|false]
// <schema.json> is the kind's JSON Schema, or the CCC kind definition (GET /api/v1/config/<kind>), whose
// schemaValue is used as the schema and whose enforceArrayItemUniquenessById drives the uniqueBy checks.
// --unique-by-id overrides that flag when only a bare schema is available.
// Exit code 0 = no errors (coverage gaps and missing translations are listed as warnings), 1 = errors.
import { readFileSync } from 'node:fs';

const UNIQUE_FLAG_ARG = '--unique-by-id=';
const args = process.argv.slice(2);
const uniqueArg = args.find((a) => a.startsWith(UNIQUE_FLAG_ARG));
const [schemaPath, uiPath, i18nPath] = args.filter((a) => !a.startsWith('--'));
if (!schemaPath || !uiPath) {
  console.error('Usage: validate.mjs <schema.json|kind.json> <ui-schema.json> [en.json] [--unique-by-id=true|false]');
  process.exit(2);
}
const load = (p) => JSON.parse(readFileSync(p, 'utf8'));
const errors = [];
const warnings = [];
let root;
let ui;
let i18n;
try {
  root = load(schemaPath);
  ui = load(uiPath);
  i18n = i18nPath ? load(i18nPath) : null;
} catch (e) {
  console.error(`ERROR invalid JSON: ${e.message}`);
  process.exit(1);
}

// enforceArrayItemUniquenessById: true | false | undefined (unknown). A CCC kind definition wraps the
// schema in schemaValue; a bare schema may carry the flag at its top level.
let uniqueById;
if (root && typeof root.schemaValue === 'object' && root.schemaValue !== null) {
  uniqueById = root.enforceArrayItemUniquenessById;
  root = root.schemaValue;
} else if (typeof root?.enforceArrayItemUniquenessById === 'boolean') {
  uniqueById = root.enforceArrayItemUniquenessById;
}
if (uniqueArg) uniqueById = uniqueArg.slice(UNIQUE_FLAG_ARG.length) === 'true';
if (typeof uniqueById !== 'boolean') uniqueById = undefined;

const deref = (node, seen = new Set()) => {
  while (node && typeof node.$ref === 'string') {
    if (seen.has(node.$ref)) return node;
    seen.add(node.$ref);
    const target = node.$ref.replace(/^#\/?/, '').split('/').filter(Boolean)
      .reduce((n, k) => (n ? n[k] : undefined), root);
    if (!target) return undefined;
    node = target;
  }
  return node;
};

// Branch schemas whose properties are reachable from `node` (oneOf/anyOf/allOf/then/else).
const branches = (node) => {
  const n = deref(node);
  if (!n) return [];
  const out = [n];
  for (const k of ['allOf', 'oneOf', 'anyOf']) for (const b of n[k] ?? []) out.push(...branches(b));
  for (const k of ['then', 'else']) if (n[k]) out.push(...branches(n[k]));
  return out;
};

const child = (node, key) => {
  for (const b of branches(node)) if (b.properties && key in b.properties) return deref(b.properties[key]);
  return undefined;
};

// Resolve a "#/properties/a/properties/b" scope; "items" segments are followed too.
const resolve = (ctx, scope) => {
  if (scope === '#') return ctx;
  const parts = scope.replace(/^#\//, '').split('/');
  let node = ctx;
  for (let i = 0; i < parts.length && node; i++) {
    if (parts[i] === 'properties') node = child(node, parts[++i]);
    else if (parts[i] === 'items') node = deref(deref(node)?.items);
    else return undefined;
  }
  return node;
};

const leafPointers = (ctx, prefix = '#', depth = 0) => {
  const out = [];
  if (depth > 6) return out;
  const seen = new Set();
  for (const b of branches(ctx)) {
    for (const [k, v] of Object.entries(b.properties ?? {})) {
      if (seen.has(k)) continue;
      seen.add(k);
      const p = `${prefix}/properties/${k}`;
      const n = deref(v);
      if (n && n.type === 'object' && n.properties) out.push(...leafPointers(n, p, depth + 1));
      else out.push(p);
    }
  }
  return out;
};

const covered = new Set();
const checkScope = (ctx, scope, where) => {
  if (typeof scope !== 'string' || !scope.startsWith('#')) {
    errors.push(`${where}: scope "${scope}" is not a JSON pointer starting with #`);
    return undefined;
  }
  const node = resolve(ctx, scope);
  if (!node) errors.push(`${where}: scope "${scope}" does not resolve in the schema`);
  return node;
};

// Expected uniqueBy key for an array: its `x-primary-key`, else `id` when the items have an id.
const expectedUniqueKey = (node) => {
  if (node?.type !== 'array') return undefined;
  const primaryKey = node['x-primary-key'];
  if (typeof primaryKey === 'string' && primaryKey !== '') return primaryKey;
  const items = deref(node.items);
  return items && child(items, 'id') !== undefined ? 'id' : undefined;
};

// options.uniqueBy (HII-15085): true (x-primary-key, else id) or the key field of the array items.
const checkUniqueBy = (el, node, here) => {
  const uniqueBy = el.options?.uniqueBy;
  if (uniqueBy !== undefined) {
    if (uniqueBy !== true && (typeof uniqueBy !== 'string' || uniqueBy.trim() === '')) {
      errors.push(`${here}: options.uniqueBy must be true or the key field name`);
    } else if (node && node.type !== 'array') {
      errors.push(`${here}: options.uniqueBy is only valid on an array control`);
    } else if (node && typeof uniqueBy === 'string') {
      const keyPath = `#/properties/${uniqueBy.split('.').join('/properties/')}`;
      if (!resolve(deref(node.items), keyPath)) {
        errors.push(`${here}: options.uniqueBy "${uniqueBy}" is not a property of the array items`);
      }
    }
    const expected = expectedUniqueKey(node);
    if (typeof uniqueBy === 'string' && expected && uniqueBy !== expected) {
      warnings.push(`${here}: options.uniqueBy "${uniqueBy}" differs from the expected key "${expected}" (x-primary-key, else id)`);
    }
    if (uniqueById === false) {
      warnings.push(`${here}: options.uniqueBy is set but the kind has enforceArrayItemUniquenessById: false`);
    }
  } else if (uniqueById === true && expectedUniqueKey(node)) {
    warnings.push(`${here}: the kind enforces array item uniqueness; add options.uniqueBy: "${expectedUniqueKey(node)}" (x-primary-key, else id)`);
  }
};

// Options the portal reads, per element type: the same table as `schemaNotes/knownOptions.ts` in the
// portal (hiiretail-frontend, apps/configuration-portal). An option that is not here has no effect.
const KNOWN_OPTIONS = {
  Control: [
    'defaultExpanded', 'deletable', 'detail', 'elementLabelProp', 'emptyText', 'maxItems', 'softDelete', 'sortable', 'uniqueBy',
    'hideRequiredAsterisk', 'readOnly', 'readonly', 'showUnfocusedDescription',
    'autocomplete', 'checkbox', 'enumSource', 'enumTenants', 'format', 'multi', 'restrict', 'slider', 'toggle', 'trim',
    'editGuard', 'imagePreview', 'mask', 'preview', 'previewDebounceMs', 'showFilePreview', 'viewable',
    'ampm', 'dateFormat', 'dateSaveFormat', 'dateTimeFormat', 'dateTimeSaveFormat', 'displayFormat', 'saveFormat',
    'timeFormat', 'timeSaveFormat', 'views',
  ],
  Group: ['collapsible', 'defaultExpanded', 'deletable', 'divider', 'showTitle'],
  HorizontalLayout: [],
  VerticalLayout: [],
  ListWithDetail: ['detail', 'elementLabelProp', 'hideRequiredAsterisk', 'softDelete', 'uniqueBy'],
  TreeWithDetail: ['childrenProp', 'detail', 'hideRequiredAsterisk', 'idProp', 'labelProp', 'nodeTypes', 'rootFilter'],
  Action: ['placement'],
};

const hasChoices = (node) => ['enum', 'oneOf', 'anyOf'].some((k) => Array.isArray(deref(node)?.[k]));

// Arrays of fixed choices that the portal draws as checkboxes instead of a list of items.
const isChoiceSet = (el, node, items) => {
  const softDelete = el.options?.softDelete ?? node['x-softDelete'];
  const props = items.properties ?? {};
  if (typeof softDelete?.property === 'string') {
    const idProp = softDelete.idProperty ?? 'id';
    const flagged = [items, ...(items.oneOf ?? items.anyOf ?? []).map((b) => deref(b))]
      .find((b) => deref(b?.properties?.[softDelete.property])?.type === 'boolean');
    if (flagged && Array.isArray(deref(flagged.properties[idProp])?.enum)) return true;
  }
  return node.uniqueItems === true && Object.keys(props).join() === 'id' && hasChoices(props.id);
};

// True for an array Control that the portal draws as a list of items (Repeating items).
const isItemList = (el, ctx) => {
  if (el?.type !== 'Control' || typeof el.scope !== 'string') return false;
  const node = resolve(ctx, el.scope);
  if (node?.type !== 'array' || Array.isArray(node.items)) return false;
  const items = deref(node.items);
  if (!items || !(items.type === 'object' || items.oneOf || items.anyOf || items.allOf)) return false;
  return !isChoiceSet(el, node, items);
};

const findItemList = (elements, ctx) => {
  for (const el of elements ?? []) {
    const found = isItemList(el, ctx) ? el : el?.type !== 'Control' && findItemList(el?.elements, ctx);
    if (found) return found;
  }
  return undefined;
};

// A save sends items with an id one by one, so a new order is lost.
const itemsHaveId = (node) => branches(node).some((b) => b.properties && 'id' in b.properties);

const isMarkedCollapsible = (el) =>
  el?.type === 'Group' && el.options?.collapsible === true && el.options.showTitle !== false;

// `nest`: where the element sits, as far as opening and closing goes.
const TOP = { insideCard: false, insideCollapsible: false, inOpenGroup: false };

// Options the portal ignores in this place; it shows the same in its "Schema notes". Returns the
// `nest` of the element's children.
const checkIgnoredOptions = (el, ctx, here, nest) => {
  const options = el.options ?? {};
  for (const option of Object.keys(options)) {
    if (KNOWN_OPTIONS[el.type] && !KNOWN_OPTIONS[el.type].includes(option)) {
      warnings.push(`${here}: options.${option} is not known to the portal on a ${el.type}; check the spelling, or remove it`);
    }
  }
  if (el.type === 'Group') {
    const list = findItemList(el.elements, ctx);
    const collapses = isMarkedCollapsible(el) && !nest.insideCollapsible && !list;
    const ignored = (why) => warnings.push(`${here} "${el.label ?? ''}": options.collapsible is ignored: ${why}`);
    if (options.collapsible === true && !collapses) {
      if (options.showTitle === false) ignored('with showTitle: false there is no header to click');
      else if (nest.insideCollapsible) ignored('it is inside something that already opens and closes, and only one level can');
      else ignored(`the group holds a list (${list.label ?? list.scope}), so the items of the list collapse instead`);
    } else if ('defaultExpanded' in options && !collapses) {
      warnings.push(`${here} "${el.label ?? ''}": options.defaultExpanded is ignored: the group is not collapsible`);
    }
    if (options.deletable === true && !/^#\/properties\/./.test(el.scope ?? '')) {
      warnings.push(`${here} "${el.label ?? ''}": options.deletable is ignored: the group needs a scope that points to an optional object`);
    }
    const insideCollapsible = nest.insideCollapsible || collapses;
    return { insideCard: true, insideCollapsible, inOpenGroup: !insideCollapsible };
  }
  if (el.type === 'HorizontalLayout' && nest.inOpenGroup && !el.rule && el.elements?.some(isMarkedCollapsible)) {
    warnings.push(`${here}: the layout holds collapsible groups, so its elements are stacked, one per row`);
    return nest;
  }
  if (isItemList(el, ctx)) {
    const node = resolve(ctx, el.scope);
    if (options.sortable === true && itemsHaveId(node.items)) {
      warnings.push(`${here}: options.sortable is ignored: the items have an id, and a save cannot keep a new order for those`);
    }
    if (typeof options.maxItems === 'number' && options.maxItems > node.maxItems) {
      warnings.push(`${here}: options.maxItems is ignored: the kind allows at most ${node.maxItems}`);
    }
    return { insideCard: true, insideCollapsible: true, inOpenGroup: false };
  }
  if (el.type === 'Control') {
    // An object: a card that collapses at the top level, a plain section inside a card.
    const collapses = !nest.insideCard && !findItemList([options.detail], resolve(ctx, el.scope));
    const insideCollapsible = nest.insideCollapsible || collapses;
    return { insideCard: true, insideCollapsible, inOpenGroup: !insideCollapsible };
  }
  if (el.type === 'ListWithDetail' || el.type === 'TreeWithDetail') {
    return { ...nest, insideCard: true, inOpenGroup: false };
  }
  return { ...nest, inOpenGroup: false };
};

const walk = (el, ctx, path, ctxId, seenControls, nest = TOP) => {
  if (!el || typeof el !== 'object') return;
  const here = `${path}${el.type ? `<${el.type}>` : ''}`;
  const inner = checkIgnoredOptions(el, ctx, here, nest);
  if (el.rule) {
    const cs = el.rule.condition?.scope;
    const target = checkScope(ctx, cs, `${here} rule.condition`);
    if (target && (target.type === 'object' || target.type === 'array') && !el.rule.condition?.schema) {
      errors.push(`${here}: rule.condition.scope "${cs}" must point to a leaf property`);
    }
    if (!['SHOW', 'HIDE', 'ENABLE', 'DISABLE'].includes(el.rule.effect)) {
      errors.push(`${here}: rule.effect "${el.rule.effect}" is not SHOW/HIDE/ENABLE/DISABLE`);
    }
  }
  const elp = el.options?.elementLabelProp;
  if (elp !== undefined) {
    const paths = Array.isArray(elp) ? elp : [elp];
    if (paths.length === 0 || paths.some((p) => typeof p !== 'string' || p.trim() === '')) {
      errors.push(`${here}: options.elementLabelProp must be a property path or a list of them`);
    }
  }
  for (const flag of ['mask', 'editGuard', 'viewable', 'deletable', 'readonly']) {
    if (el.options?.[flag] !== undefined && typeof el.options[flag] !== 'boolean') {
      errors.push(`${here}: options.${flag} must be true or false`);
    }
  }
  if (el.type === 'Action') {
    if (typeof el.action !== 'string' || el.action === '') errors.push(`${here}: Action needs an "action" id (string)`);
    const placement = el.options?.placement;
    if (placement !== undefined && placement !== 'header') {
      errors.push(`${here}: Action options.placement must be "header" (or omitted for inline)`);
    }
    if (el.params === null || typeof el.params !== 'object' || Array.isArray(el.params)) {
      errors.push(`${here}: Action needs "params" (object)`);
    } else {
      for (const [i, f] of (el.params.fields ?? []).entries()) {
        checkScope(ctx, f?.scope, `${here} params.fields[${i}]`);
        covered.add(`${ctxId}|${f?.scope}`);
      }
    }
    return;
  }
  if (el.type === 'Control') {
    const node = checkScope(ctx, el.scope, here);
    const key = `${ctxId}|${el.scope}`;
    if (seenControls.has(key)) errors.push(`${here}: duplicate control for scope "${el.scope}"`);
    seenControls.add(key);
    covered.add(key);
    checkUniqueBy(el, node, here);
    const es = el.options?.enumSource;
    if (es?.type === 'formField' && typeof es.path === 'string') {
      const formPath = `#/properties/${es.path.split('.').join('/properties/')}`;
      if (!resolve(ctx, formPath) && !resolve(deref(root.type === 'array' ? root.items : root), formPath)) {
        errors.push(`${here}: enumSource.path "${es.path}" does not resolve in the schema`);
      }
    }
    if (el.options?.detail && node) {
      const detailCtx = node.type === 'array' ? deref(node.items) : node;
      const id = `${ctxId}>${el.scope}`;
      walk(el.options.detail, detailCtx, `${here}.detail`, id, new Set(), inner);
    }
    return;
  }
  if (el.type === 'ListWithDetail' || el.type === 'TreeWithDetail') {
    const scope = el.scope ?? '#';
    const node = checkScope(ctx, scope, here);
    covered.add(`${ctxId}|${scope}`);
    if (el.options?.detail && node) {
      const detailCtx = node.type === 'array' ? deref(node.items) : node;
      walk(el.options.detail, detailCtx, `${here}.detail`, `${ctxId}>${scope}`, new Set(), inner);
    }
    if (el.type === 'TreeWithDetail' && Array.isArray(el.options?.nodeTypes) && node) {
      const rootItemCtx = node.type === 'array' ? deref(node.items) : node;
      const childrenProp = el.options.childrenProp ?? 'content';
      const childArrSchema = rootItemCtx ? child(rootItemCtx, childrenProp) : undefined;
      const childItemCtx = childArrSchema?.type === 'array' ? deref(childArrSchema.items) : undefined;
      for (const [idx, nt] of el.options.nodeTypes.entries()) {
        if (!nt?.detail) continue;
        let ntCtx = rootItemCtx;
        if (nt.role !== 'root' && childItemCtx) {
          ntCtx = childItemCtx;
          if (nt.discriminator) {
            const matched = branches(childItemCtx).find(
              (b) => deref(b.properties?.[nt.discriminator.field])?.const === nt.discriminator.value,
            );
            if (matched) ntCtx = matched;
          }
        }
        walk(nt.detail, ntCtx, `${here}.nodeTypes[${idx}].detail`, `${ctxId}>${scope}#nt${idx}`, new Set(), inner);
      }
    }
    return;
  }
  for (const [i, c] of (el.elements ?? []).entries()) walk(c, ctx, `${here}[${i}]`, ctxId, seenControls, inner);
};

// x-autoFill scopes live at the top of the UI schema (object root) or on the root Control (array root).
const checkAutoFill = (rules, ctx, where) => {
  for (const [i, r] of (rules ?? []).entries()) {
    checkScope(ctx, r.when?.scope, `${where}.x-autoFill[${i}].when`);
    for (const s of r.set ?? []) checkScope(ctx, s.scope, `${where}.x-autoFill[${i}].set`);
  }
};

const rootCtx = deref(root);
const seen = new Set();
walk(ui, rootCtx, 'root', 'root', seen);
const detailCtx = ui.type === 'Control' && ui.scope === '#' && ui.options?.detail
  ? (rootCtx.type === 'array' ? deref(rootCtx.items) : rootCtx) : rootCtx;
checkAutoFill(ui['x-autoFill'], detailCtx, 'root');

// Coverage: leaf properties of the form root not reached by any Control (a Control on an ancestor covers its subtree).
const isCovered = (ctxId, p, ctxScopes) => ctxScopes.some((s) => s === '#' || p === s || p.startsWith(`${s}/`));
const scopesFor = (id) => [...covered].filter((k) => k.startsWith(`${id}|`)).map((k) => k.slice(id.length + 1));
let formCtx = rootCtx;
let formId = 'root';
if (ui.type === 'Control' && ui.scope === '#' && ui.options?.detail) {
  formCtx = rootCtx.type === 'array' ? deref(rootCtx.items) : rootCtx;
  formId = 'root>#';
}
const scopes = scopesFor(formId);
for (const p of leafPointers(formCtx)) {
  if (!isCovered(formId, p, scopes)) warnings.push(`not covered by any control: ${p} (cover it or list it as intentionally omitted)`);
}

if (i18n) {
  const prefix = rootCtx.type === 'array' ? '#/items' : '#';
  for (const p of leafPointers(formCtx, prefix)) {
    if (!(`${p}.label` in i18n)) warnings.push(`i18n: missing "${p}.label"`);
  }
  const titles = [];
  const collect = (el) => {
    if (!el || typeof el !== 'object') return;
    if ((el.type === 'Category' || el.type === 'Group') && (el.label || el.i18n)) {
      titles.push(el.i18n ? `${el.i18n}.label` : el.label);
    }
    if (el.type === 'Label' && (el.text || el.i18n)) {
      titles.push(el.i18n ? `${el.i18n}.text` : el.text);
    }
    if (el.type === 'Action') {
      if (el.label) titles.push(el.label);
      const { title, note, overwriteWarning, fields } = el.params ?? {};
      for (const t of [title, note, overwriteWarning, ...(fields ?? []).map((f) => f?.label)]) if (typeof t === 'string') titles.push(t);
    }
    if (el.type === 'Control' && el.i18n) titles.push(`${el.i18n}.label`);
    (el.elements ?? []).forEach(collect);
    if (el.options?.detail) collect(el.options.detail);
    if (Array.isArray(el.options?.nodeTypes)) {
      el.options.nodeTypes.forEach((nt) => {
        if (nt?.label) titles.push(nt.label);
        if (nt?.detail) collect(nt.detail);
      });
    }
  };
  collect(ui);
  for (const t of titles) {
    if (t && !(t in i18n)) warnings.push(`i18n: missing raw-text key "${t}"`);
  }
}

const flagText = uniqueById === undefined ? 'unknown (pass the kind definition or --unique-by-id)' : uniqueById;
console.log(`kind enforceArrayItemUniquenessById: ${flagText}`);
for (const e of errors) console.log(`ERROR   ${e}`);
for (const w of warnings) console.log(`WARNING ${w}`);
console.log(`\n${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
