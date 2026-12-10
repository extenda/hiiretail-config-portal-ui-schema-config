import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SYNCED_DIRS = ['ui-schema', 'navigationbar'];
const REQUEST_TIMEOUT_MS = 60_000;

function listJsonFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => join(dir, entry.name));
}

function toResource(file) {
  return {
    path: file.slice(0, -'.json'.length),
    content: JSON.parse(readFileSync(file, 'utf8')),
  };
}

function collectResources() {
  return SYNCED_DIRS.flatMap(listJsonFiles).sort().map(toResource);
}

async function putResources({ apiUrl, token, dryRun }, body) {
  const url = `${apiUrl.replace(/\/+$/, '')}/api/v1/internal/ui-resources?dryRun=${dryRun}`;
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`PUT ${url} answered ${response.status}: ${text}`);
  }

  return JSON.parse(text);
}

function printReport({ report }) {
  for (const { id, success, performedAction, error } of report) {
    const line = `${id}: ${performedAction ?? '-'}`;
    if (success) {
      console.log(line);
    } else {
      console.log(`::error::${line} ${error ?? ''}`.trim());
    }
  }
}

function summaryMarkdown({ report, success }, { apiUrl, dryRun }) {
  const title = `${dryRun ? 'Dry run' : 'Sync'} against ${apiUrl}: ${success ? 'success' : 'failed'}`;
  const counts = new Map();
  for (const { performedAction = 'failed' } of report) {
    counts.set(performedAction, (counts.get(performedAction) ?? 0) + 1);
  }
  const rows = report
    .filter((item) => item.performedAction !== 'unchanged')
    .map(
      ({ id, performedAction, error }) =>
        `| \`${id}\` | ${performedAction ?? 'failed'} | ${error ?? ''} |`,
    );
  const table = rows.length
    ? ['| Path | Action | Error |', '|---|---|---|', ...rows]
    : ['No changes.'];

  const totals = [...counts].map(([action, n]) => `${action}: ${n}`).join(', ');

  return [`### ${title}`, '', totals, '', ...table, ''].join('\n');
}

function writeSummary(result, options) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    appendFileSync(summaryFile, summaryMarkdown(result, options));
  }
}

function readOptions() {
  const { CCC_API_URL, CCC_TOKEN, DRY_RUN } = process.env;
  if (!CCC_API_URL || !CCC_TOKEN) {
    throw new Error('CCC_API_URL and CCC_TOKEN must be set');
  }

  return { apiUrl: CCC_API_URL, token: CCC_TOKEN, dryRun: DRY_RUN !== 'false' };
}

async function main() {
  const options = readOptions();
  const resources = collectResources();
  console.log(
    `${options.dryRun ? 'Dry run' : 'Sync'} of ${resources.length} resources to ${options.apiUrl}`,
  );
  const result = await putResources(options, JSON.stringify({ resources }));
  printReport(result);
  writeSummary(result, options);
  if (!result.success) {
    throw new Error('CCC reported a failed sync');
  }
}

main().catch((error) => {
  console.log(`::error::${error.message}`);
  process.exitCode = 1;
});
