import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkbox } from '@inquirer/prompts';
import { Messages, SfError } from '@salesforce/core';
import type { SfCommand } from '@salesforce/sf-plugins-core';
import { CabOrg, orgLine } from '../org.js';
import { Raw, str } from '../read.js';
import { isInteractive, limitLines } from '../ux.js';
import { DataStudio, loadDataStudio } from './dataStudio.js';
import { sameName } from './dataStudioRules.js';
import { serializeFile } from './format.js';
import type { ActionFile } from './model.js';
import { ACTION_OBJECTS, checkFieldAccess, checkReadVersion, DATA_STUDIO_OBJECTS } from './org.js';
import { idLikePlaces, loadActionHeaders, loadDeltaClasses, loadStoredActions, readAction } from './reader.js';
import { ActionProblem, audienceRows, exportProblem, FLOW_TYPE } from './records.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'customAction');

type Ui = Pick<SfCommand<unknown>, 'log' | 'warn' | 'spinner'>;

export type ExportOptions = {
  all?: boolean;
  names?: string[];
  outputDir: string;
  overwrite: boolean;
  verbose: boolean;
  json: boolean;
};

export type ExportedAction = { apiName: string; name: string; type: 'Apex' | 'Flow'; file: string };
export type SkippedAction = { apiName: string | null; name: string; reason: string };
export type ExportOutcome = {
  actions: ExportedAction[];
  files: Array<{ path: string; file: ActionFile }>;
  skipped: SkippedAction[];
  warnings: string[];
};

export const actionType = (action: Raw): 'Apex' | 'Flow' => (action.MetadataType__c === FLOW_TYPE ? 'Flow' : 'Apex');

/** The file name comes only from the API name. Each other character than a letter, a digit, _ or - becomes _. */
export function fileNameOf(apiName: string): string {
  return `${apiName.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)}.json`;
}

export async function loadActions(cab: CabOrg): Promise<Raw[]> {
  checkReadVersion(cab);
  checkFieldAccess(cab, ACTION_OBJECTS, 'read');
  const headers = await loadActionHeaders(cab);
  return headers.sort((a, b) => (str(a.Name) ?? '').localeCompare(str(b.Name) ?? ''));
}

async function select(cab: CabOrg, headers: Raw[], opts: ExportOptions): Promise<Raw[]> {
  if (opts.all) return headers;
  if (opts.names?.length) {
    const found = new Map<string, Raw>();
    const missing: string[] = [];
    for (const name of opts.names) {
      const byApiName = headers.filter((h) => sameName(str(h.ApiName__c) ?? '', name));
      const hits = byApiName.length ? byApiName : headers.filter((h) => sameName(str(h.Name) ?? '', name));
      if (hits.length > 1) throw new SfError(messages.getMessage('error.ambiguous', [name]), 'AmbiguousName');
      if (hits.length) found.set(hits[0].Id, hits[0]);
      else missing.push(name);
    }
    if (missing.length)
      throw new SfError(messages.getMessage('error.notFound', [cab.orgName, missing.join(', ')]), 'ActionNotFound', [
        messages.getMessage('error.notFound.action', [cab.alias]),
      ]);
    return [...found.values()];
  }
  if (!isInteractive(opts.json))
    throw new SfError(messages.getMessage('error.noSelection'), 'NoSelection', [
      messages.getMessage('error.noSelection.action'),
    ]);
  return checkbox({
    message: messages.getMessage('select'),
    choices: headers.map((h) => ({
      name: `${str(h.Name) ?? ''} (${str(h.ApiName__c) ?? '-'})`,
      value: h,
      disabled: exportProblem(h) ?? false,
    })),
    required: true,
  });
}

async function readStudio(cab: CabOrg): Promise<DataStudio> {
  checkFieldAccess(cab, DATA_STUDIO_OBJECTS, 'read');
  return loadDataStudio(cab);
}

/** Loads what is necessary to turn the Apex actions of an org into files. Flow actions use no Data Studio item. */
export async function loadReadContext(
  cab: CabOrg,
  needed: boolean
): Promise<{ studio: DataStudio; delta: Set<string> }> {
  if (!needed) return { studio: new DataStudio([], [], []), delta: new Set() };
  const [studio, delta] = await Promise.all([
    readStudio(cab),
    loadDeltaClasses(cab).catch(() => {
      throw new SfError(messages.getMessage('error.classes', [cab.username, cab.orgName]), 'MissingPermission');
    }),
  ]);
  return { studio, delta };
}

export async function runActionExport(ui: Ui, cab: CabOrg, opts: ExportOptions): Promise<ExportOutcome> {
  ui.spinner.start(messages.getMessage('reading'));
  const headers = await loadActions(cab);
  ui.spinner.stop();
  if (!headers.length) throw new SfError(messages.getMessage('noActions', [cab.orgName]), 'NoActions');
  const selected = await select(cab, headers, opts);
  ui.spinner.start(messages.getMessage('reading'));
  const { studio, delta } = await loadReadContext(
    cab,
    selected.some((h) => actionType(h) === 'Apex')
  );
  const stored = await loadStoredActions(cab, selected);
  ui.spinner.stop();

  const outcome: ExportOutcome = { actions: [], files: [], skipped: [], warnings: [] };
  const texts = new Map<string, string>();
  for (const s of stored) {
    const name = str(s.action.Name) ?? '';
    const apiName = str(s.action.ApiName__c);
    try {
      const read = readAction(s, studio, delta);
      const path = join(opts.outputDir, fileNameOf(read.file.apiName));
      if ([...texts.keys()].some((p) => sameName(p, path)))
        throw new ActionProblem(messages.getMessage('error.sameFile', [path]));
      texts.set(path, serializeFile(read.file));
      outcome.files.push({ path, file: read.file });
      outcome.actions.push({ apiName: read.file.apiName, name, type: actionType(s.action), file: path });
      if (read.hiddenDefaults.length)
        outcome.warnings.push(messages.getMessage('warning.hidden', [name, read.hiddenDefaults.join(', ')]));
      if (read.recordDefaults.length)
        outcome.warnings.push(
          messages.getMessage('warning.records', [name, read.recordDefaults.map((r) => r.apiName).join(', ')])
        );
      const rows = audienceRows(s).map((r) => str(r.InputDeveloperName__c) ?? '');
      if (rows.length) outcome.warnings.push(messages.getMessage('warning.audienceRows', [name, rows.join(', ')]));
      const ids = idLikePlaces(read.file, cab.keyPrefixes);
      if (ids.length)
        outcome.warnings.push(messages.getMessage('warning.ids', [name, limitLines(ids, opts.verbose).join('; ')]));
    } catch (error) {
      if (!(error instanceof ActionProblem)) throw error;
      outcome.skipped.push({ apiName, name, reason: error.message });
    }
  }
  if (!outcome.files.length)
    throw new SfError(
      messages.getMessage('error.nothingExported', [outcome.skipped.map((s) => `${s.name}: ${s.reason}`).join('\n  ')]),
      'NothingExported'
    );
  await writeFiles(texts, opts);

  ui.log(orgLine(cab));
  outcome.actions.forEach((a) => ui.log(messages.getMessage('exported', [a.name, a.file])));
  outcome.skipped.forEach((s) => ui.warn(messages.getMessage('skipped', [s.name, s.reason])));
  outcome.warnings.forEach((w) => ui.warn(w));
  return outcome;
}

/** Writes all files, or no file: a file with other content stops the export before the first write. */
async function writeFiles(texts: Map<string, string>, opts: ExportOptions): Promise<void> {
  if (!opts.overwrite) {
    const different: string[] = [];
    for (const [path, text] of texts) {
      // eslint-disable-next-line no-await-in-loop
      if (existsSync(path) && (await readFile(path, 'utf8')).replace(/\r\n/g, '\n') !== text) different.push(path);
    }
    if (different.length)
      throw new SfError(messages.getMessage('error.fileExists', [different.join('\n  ')]), 'FileExists', [
        messages.getMessage('error.fileExists.action'),
      ]);
  }
  await mkdir(opts.outputDir, { recursive: true });
  await Promise.all([...texts].map(([path, text]) => writeFile(path, text, 'utf8')));
}
