import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Messages } from '@salesforce/core';
import type { SfCommand } from '@salesforce/sf-plugins-core';
import { safeAlias, timestamp } from '../exporter.js';
import type { Status } from '../importer.js';
import { exitCodeOf } from '../importFlow.js';
import { CabOrg, isProduction, orgLabel, orgLine } from '../org.js';
import { isInteractive, limitLines } from '../ux.js';
import { fileNameOf } from './exportFlow.js';
import { serializeFile } from './format.js';
import { ACTION_OBJECTS, checkFieldAccess, checkWriteVersion, DATA_STUDIO_OBJECTS } from './org.js';
import { ActionPlan, buildImportPlan, ImportPlan, InputFile, ItemPlan, openItems, stop } from './plan.js';
import { ActionResult, ImportWriter, ItemResult, resultOf, WriteRun } from './writer.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'customActionImport');

type Ui = Pick<SfCommand<unknown>, 'log' | 'warn' | 'spinner' | 'confirm'>;

export type ActionImportOptions = {
  dryRun: boolean;
  yes: boolean;
  available: boolean;
  failFast: boolean;
  missingDataStudio?: 'create' | 'fail';
  differentDataStudio?: 'use-target' | 'fail';
  verbose: boolean;
  json: boolean;
};

export type ActionImportOutcome = {
  target: { org: string; username: string; production: boolean };
  dryRun: boolean;
  counts: Record<Status, number>;
  actions: ActionResult[];
  dataStudio: { missing: string[]; different: string[]; results: ItemResult[] };
  warnings: string[];
  backupFiles: string[];
  exitCode: 0 | 1 | 68;
};

const isWrite = (a: ActionPlan): boolean => a.action === 'create' || a.action === 'update';

/** The custom permission that Data Studio needs for a new item. Undefined if the org does not give an answer. */
async function canManageDataStudio(cab: CabOrg): Promise<boolean | undefined> {
  const user = cab.username.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  try {
    const result = await cab.conn.query(
      "SELECT Id FROM SetupEntityAccess WHERE SetupEntityType = 'CustomPermission' AND SetupEntityId IN " +
        "(SELECT Id FROM CustomPermission WHERE DeveloperName = 'ManageDataAttributes') AND ParentId IN " +
        `(SELECT PermissionSetId FROM PermissionSetAssignment WHERE Assignee.Username = '${user}') LIMIT 1`
    );
    return result.records.length > 0;
  } catch {
    // CAB checks the permission again for each new item.
    return undefined;
  }
}

function itemLine(item: ItemPlan): string {
  const detail = item.detail.length ? `: ${item.detail.join(', ')}` : '';
  return `  ${item.ref.key} (${item.ref.type})${detail}`;
}

/** The plan screen. No line has a hidden value. */
export function renderActionPlan(plan: ImportPlan, available: boolean, verbose: boolean): string[] {
  const lines = [messages.getMessage('plan.target', [orgLine(plan.target)]), ''];
  for (const a of plan.actions) {
    const state =
      a.action === 'create' ? messages.getMessage(available ? 'plan.createAvailable' : 'plan.create') : a.action;
    lines.push(`${a.file.name} (${a.file.apiName}): ${state}`);
    lines.push(...limitLines(a.changes, verbose).map((c) => `  ${c}`));
    lines.push(...a.problems.map((p) => `  ✗ ${p}`));
    lines.push(...a.warnings.map((w) => `  ! ${w}`));
  }
  const missing = openItems(plan, 'missing');
  const different = openItems(plan, 'different');
  if (missing.length)
    lines.push('', messages.getMessage('plan.missing'), ...limitLines(missing.map(itemLine), verbose));
  if (different.length)
    lines.push('', messages.getMessage('plan.different'), ...limitLines(different.map(itemLine), verbose));
  return lines;
}

function backupDir(file: string, alias: string, now: Date): string {
  const base = join(dirname(resolve(file)), `cab-backup-${safeAlias(alias)}-${timestamp(now)}`);
  let path = base;
  for (let n = 2; existsSync(path); n++) path = `${base}-${n}`;
  return path;
}

/** Writes the current definition of each action that the import updates, in the format of an export. */
async function writeBackups(updates: ActionPlan[], dir: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  return Promise.all(
    updates.map(async (a) => {
      const path = join(dir, fileNameOf(a.current!.file.apiName));
      // Only the user can read the file, because it can have hidden values.
      await writeFile(path, serializeFile(a.current!.file), { encoding: 'utf8', mode: 0o600 });
      return path;
    })
  );
}

/** Asks about the Data Studio items, or takes the answer of the flag. Each other answer than "yes" stops. */
async function answerItems(ui: Ui, plan: ImportPlan, opts: ActionImportOptions, interactive: boolean): Promise<void> {
  const missing = openItems(plan, 'missing');
  const different = openItems(plan, 'different');
  const questions = [
    {
      items: missing,
      flag: '--missing-data-studio',
      value: 'create',
      answer: opts.missingDataStudio,
      text: messages.getMessage('question.missing', [missing.length]),
      failed: 'error.missingFail',
    },
    {
      items: different,
      flag: '--different-data-studio',
      value: 'use-target',
      answer: opts.differentDataStudio,
      text: messages.getMessage('question.different', [different.length]),
      failed: 'error.differentFail',
    },
  ].filter((q) => q.items.length);
  const refused = questions.filter((q) => q.answer === 'fail');
  if (refused.length)
    throw stop(
      refused.map((q) => messages.getMessage(q.failed, [q.items.map((i) => i.ref.key).join(', ')])).join('\n')
    );
  if (missing.length && (await canManageDataStudio(plan.target)) === false)
    throw stop(messages.getMessage('error.noManage', [missing.map((i) => i.ref.key).join(', ')]));
  const open = questions.filter((q) => !q.answer);
  if (open.length && !interactive)
    throw stop(open.map((q) => messages.getMessage('error.needFlag', [q.items.length, q.flag, q.value])).join('\n'));
  for (const q of open) {
    // eslint-disable-next-line no-await-in-loop
    if (!(await ui.confirm({ message: q.text, defaultAnswer: false })))
      throw stop(messages.getMessage('declined', [plan.target.orgName]));
  }
}

export async function runActionImport(
  ui: Ui,
  cab: CabOrg,
  files: InputFile[],
  opts: ActionImportOptions
): Promise<ActionImportOutcome> {
  const warnings = checkWriteVersion(cab);
  checkFieldAccess(cab, ACTION_OBJECTS, 'write');
  ui.spinner.start(messages.getMessage('planning', [cab.orgName]));
  const plan = await buildImportPlan(cab, files);
  ui.spinner.stop();
  const missing = openItems(plan, 'missing');
  const different = openItems(plan, 'different');
  warnings.forEach((w) => ui.warn(w));
  renderActionPlan(plan, opts.available, opts.verbose).forEach((l) => ui.log(l));

  const outcome = (run: WriteRun | undefined, backupFiles: string[] = []): ActionImportOutcome => {
    const actions = run?.actions ?? plan.actions.map(resultOf);
    const counts: Record<Status, number> = {
      created: 0,
      updated: 0,
      unchanged: 0,
      blocked: 0,
      failed: 0,
      skipped: 0,
      notProcessed: 0,
    };
    actions.forEach((a) => counts[a.status]++);
    return {
      target: { org: cab.orgName, username: cab.username, production: isProduction(cab) },
      dryRun: opts.dryRun,
      counts,
      actions,
      dataStudio: {
        missing: missing.map((i) => i.ref.key),
        different: different.map((i) => i.ref.key),
        results: run?.items ?? [],
      },
      warnings,
      backupFiles,
      exitCode: exitCodeOf(counts),
    };
  };

  if (opts.dryRun) {
    if (missing.length) ui.log(messages.getMessage('dryRun.flag', ['--missing-data-studio create']));
    if (different.length) ui.log(messages.getMessage('dryRun.flag', ['--different-data-studio use-target']));
    ui.log('');
    ui.log(messages.getMessage('dryRun'));
    return { ...outcome(undefined), exitCode: 0 };
  }

  const writes = plan.actions.filter(isWrite);
  if (!writes.length) {
    ui.log('');
    ui.log(messages.getMessage(plan.actions.some((a) => a.action === 'blocked') ? 'nothingBlocked' : 'nothing'));
    return outcome(undefined);
  }
  const interactive = isInteractive(opts.json);
  await answerItems(ui, plan, opts, interactive);
  if (missing.length) checkFieldAccess(cab, DATA_STUDIO_OBJECTS, 'create');
  if (!opts.yes) {
    if (!interactive) throw stop(messages.getMessage('error.needYes', [writes.length, cab.orgName]));
    const ok = await ui.confirm({
      message: messages.getMessage('confirm', [writes.length, orgLabel(cab), cab.username]),
      defaultAnswer: false,
    });
    if (!ok) throw stop(messages.getMessage('declined', [cab.orgName]));
  }

  const updates = writes.filter((a) => a.action === 'update');
  let backupFiles: string[] = [];
  if (updates.length) {
    const dir = backupDir(files[0].path, cab.alias, new Date());
    backupFiles = await writeBackups(updates, dir);
    ui.log(messages.getMessage('backup', [updates.length, dir]));
    if (updates.some((a) => a.current!.hiddenDefaults.length)) ui.warn(messages.getMessage('backup.hidden', [dir]));
  }

  // Ctrl+C stops after the current action. A second Ctrl+C stops the command.
  let stopRequested = false;
  const onSigint = (): void => {
    if (stopRequested) process.exit(130);
    stopRequested = true;
    ui.spinner.status = messages.getMessage('stopping');
  };
  process.on('SIGINT', onSigint);
  ui.spinner.start(messages.getMessage('importing'));
  let run: WriteRun;
  try {
    run = await new ImportWriter(plan, {
      available: opts.available,
      failFast: opts.failFast,
      verbose: opts.verbose,
      onProgress: (done, total, label): void => {
        ui.spinner.status = `${done}/${total} · ${label}`;
      },
      shouldStop: (): boolean => stopRequested,
    }).run();
  } finally {
    process.off('SIGINT', onSigint);
    ui.spinner.stop();
  }
  const result = outcome(run, backupFiles);
  summary(result, opts).forEach((l) => ui.log(l));
  return result;
}

function summary(result: ActionImportOutcome, opts: ActionImportOptions): string[] {
  const c = result.counts;
  const lines = ['', messages.getMessage('summary', [c.created, c.updated, c.unchanged, c.blocked, c.failed])];
  if (c.notProcessed) lines.push(messages.getMessage('summary.notProcessed', [c.notProcessed]));
  const items = result.dataStudio.results.filter((i) => i.status === 'created').map((i) => i.key);
  if (items.length) lines.push(messages.getMessage('summary.items', [items.join(', ')]));
  for (const a of result.actions)
    if (a.status === 'failed' || a.status === 'blocked') lines.push(`  ✗ ${a.name} (${a.apiName}): ${a.reason ?? ''}`);
    else if (a.status === 'updated')
      a.warnings.filter((w) => w.startsWith(OLD_ROWS)).forEach((w) => lines.push(`  ! ${a.name}: ${w}`));
  if (c.created && !opts.available) lines.push(messages.getMessage('summary.unavailable'));
  if (result.backupFiles.length) lines.push(messages.getMessage('summary.restore', [result.backupFiles[0]]));
  return lines;
}

const OLD_ROWS = messages.getMessage('warning.oldRows', ['']);
