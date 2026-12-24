import { Messages } from '@salesforce/core';
import { Flags } from '@salesforce/sf-plugins-core';
import { ActionImportOutcome, runActionImport } from '../../../cab/customAction/importFlow.js';
import { withActionObjects } from '../../../cab/customAction/org.js';
import { readActionFile } from '../../../cab/customAction/readFile.js';
import { CabCommand } from '../../../cab/command.js';
import { targetOrgFlag, verboseFlag } from '../../../cab/flags.js';
import { connectCab } from '../../../cab/org.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'cab.custom-action.import');

/** The flags of an import without the files, also for migrate. */
export const actionImportFlags = {
  'dry-run': Flags.boolean({ char: 'd', summary: messages.getMessage('flags.dry-run.summary'), default: false }),
  yes: Flags.boolean({ char: 'y', summary: messages.getMessage('flags.yes.summary'), default: false }),
  available: Flags.boolean({ summary: messages.getMessage('flags.available.summary'), default: false }),
  'fail-fast': Flags.boolean({ summary: messages.getMessage('flags.fail-fast.summary'), default: false }),
  'missing-data-studio': Flags.option({
    options: ['create', 'fail'] as const,
    summary: messages.getMessage('flags.missing-data-studio.summary'),
  })(),
  'different-data-studio': Flags.option({
    options: ['use-target', 'fail'] as const,
    summary: messages.getMessage('flags.different-data-studio.summary'),
  })(),
};

export default class CustomActionImport extends CabCommand<ActionImportOutcome> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = {
    'target-org': targetOrgFlag,
    file: Flags.file({
      char: 'f',
      summary: messages.getMessage('flags.file.summary'),
      required: true,
      multiple: true,
      exists: true,
    }),
    ...actionImportFlags,
    verbose: verboseFlag,
  };

  public async run(): Promise<ActionImportOutcome> {
    const { flags } = await this.parse(CustomActionImport);
    const files = await Promise.all(flags.file.map(async (path) => ({ path, file: await readActionFile(path) })));
    const cab = await withActionObjects(await connectCab(flags['target-org']));
    const outcome = await runActionImport(this, cab, files, {
      dryRun: flags['dry-run'],
      yes: flags.yes,
      available: flags.available,
      failFast: flags['fail-fast'],
      missingDataStudio: flags['missing-data-studio'],
      differentDataStudio: flags['different-data-studio'],
      verbose: flags.verbose,
      json: this.jsonEnabled(),
    });
    process.exitCode = outcome.exitCode;
    return outcome;
  }
}
