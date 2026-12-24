import { Messages } from '@salesforce/core';
import { Flags } from '@salesforce/sf-plugins-core';
import { ExportedAction, runActionExport, SkippedAction } from '../../../cab/customAction/exportFlow.js';
import { withActionObjects } from '../../../cab/customAction/org.js';
import { CabCommand } from '../../../cab/command.js';
import { targetOrgFlag, verboseFlag } from '../../../cab/flags.js';
import { connectCab } from '../../../cab/org.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'cab.custom-action.export');

export type CustomActionExportResult = {
  actions: ExportedAction[];
  skipped: SkippedAction[];
  warnings: string[];
};

/** The flags that select actions, also for migrate. */
export const selectionFlags = {
  all: Flags.boolean({ summary: messages.getMessage('flags.all.summary'), exclusive: ['name'] }),
  name: Flags.string({ char: 'n', summary: messages.getMessage('flags.name.summary'), multiple: true }),
};

export default class CustomActionExport extends CabCommand<CustomActionExportResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = {
    'target-org': targetOrgFlag,
    ...selectionFlags,
    'output-dir': Flags.directory({
      summary: messages.getMessage('flags.output-dir.summary'),
      default: 'custom-actions',
    }),
    overwrite: Flags.boolean({ summary: messages.getMessage('flags.overwrite.summary'), default: false }),
    verbose: verboseFlag,
  };

  public async run(): Promise<CustomActionExportResult> {
    const { flags } = await this.parse(CustomActionExport);
    const cab = await withActionObjects(await connectCab(flags['target-org']));
    const outcome = await runActionExport(this, cab, {
      all: flags.all,
      names: flags.name,
      outputDir: flags['output-dir'],
      overwrite: flags.overwrite,
      verbose: flags.verbose,
      json: this.jsonEnabled(),
    });
    // Exit code 68: the command could not export some of the selected actions.
    if (outcome.skipped.length) process.exitCode = 68;
    return { actions: outcome.actions, skipped: outcome.skipped, warnings: outcome.warnings };
  }
}
