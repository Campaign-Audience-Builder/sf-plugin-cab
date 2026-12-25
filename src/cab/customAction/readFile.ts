import { readFile, stat } from 'node:fs/promises';
import { Messages, SfError } from '@salesforce/core';
import { canonicalFile, fileProblems, isNewerFormat } from './format.js';
import { ActionFile, FORMAT, MAX_FILE_BYTES } from './model.js';
import { isObject } from './shape.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'customActionImport');

const MAX_PROBLEMS = 20;

/** Checks the text of a file. The result has the canonical form. */
export function parseActionFile(text: string, path: string): ActionFile {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    // The message of the JSON parser can repeat a part of the file, and the file can have hidden values.
    throw new SfError(messages.getMessage('error.json', [path]), 'InvalidFile');
  }
  if (!isObject(data) || data.format !== FORMAT)
    throw new SfError(messages.getMessage('error.format', [path]), 'InvalidFile');
  if (isNewerFormat(data))
    throw new SfError(messages.getMessage('error.newer', [path]), 'NewerFormat', [
      messages.getMessage('error.newer.action'),
    ]);
  const problems = fileProblems(data);
  if (problems.length) {
    const shown = problems.slice(0, MAX_PROBLEMS).map((p) => `  ${p}`);
    if (problems.length > MAX_PROBLEMS) shown.push(`  … ${problems.length - MAX_PROBLEMS} more`);
    throw new SfError(messages.getMessage('error.invalid', [path, shown.join('\n')]), 'InvalidFile');
  }
  return canonicalFile(data as ActionFile);
}

export async function readActionFile(path: string): Promise<ActionFile> {
  let text: string;
  try {
    if ((await stat(path)).size > MAX_FILE_BYTES)
      throw new SfError(messages.getMessage('error.size', [path, MAX_FILE_BYTES / 1024]), 'InvalidFile');
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof SfError) throw error;
    throw new SfError(messages.getMessage('error.read', [path]), 'FileNotReadable');
  }
  return parseActionFile(text, path);
}
