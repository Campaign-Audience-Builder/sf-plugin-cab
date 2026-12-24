import { Messages, SfError } from '@salesforce/core';
import { Flags } from '@salesforce/sf-plugins-core';
import { runActionExport, SkippedAction } from '../../../cab/customAction/exportFlow.js';
import { ActionImportOutcome, runActionImport } from '../../../cab/customAction/importFlow.js';
import { checkWriteVersion, withActionObjects } from '../../../cab/customAction/org.js';
import { CabCommand } from '../../../cab/command.js';
import { safeAlias, timestamp } from '../../../cab/exporter.js';
import { orgFlag, verboseFlag } from '../../../cab/flags.js';
import { connectCab } from '../../../cab/org.js';
import { selectionFlags } from './export.js';
import { actionImportFlags } from './import.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'cab.custom-action.migrate');

export type CustomActionMigrateResult = ActionImportOutcome & {
  files: string[];
  skipped: SkippedAction[];
  exportWarnings: string[];
};

export default class CustomActionMigrate extends CabCommand<CustomActionMigrateResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = {
    'source-org': orgFlag({ summary: messages.getMessage('flags.source-org.summary'), required: true }),
    'target-org': orgFlag({ char: 'o', summary: messages.getMessage('flags.target-org.summary'), required: true }),
    ...selectionFlags,
    'output-dir': Flags.directory({ summary: messages.getMessage('flags.output-dir.summary') }),
    ...actionImportFlags,
    verbose: verboseFlag,
  };

  public async run(): Promise<CustomActionMigrateResult> {
    const { flags } = await this.parse(CustomActionMigrate);
    const [source, target] = await Promise.all(
      [flags['source-org'], flags['target-org']].map(async (org) => withActionObjects(await connectCab(org)))
    );
    if (source.orgId === target.orgId)
      throw new SfError(messages.getMessage('error.sameOrg'), 'SameOrg', messages.getMessages('error.sameOrg.actions'));
    // An old target org stops the command before it writes files.
    checkWriteVersion(target);
    const exported = await runActionExport(this, source, {
      all: flags.all,
      names: flags.name,
      outputDir: flags['output-dir'] ?? `custom-actions-${safeAlias(source.alias)}-${timestamp(new Date())}`,
      overwrite: false,
      verbose: flags.verbose,
      json: this.jsonEnabled(),
    });
    this.log('');
    const outcome = await runActionImport(this, target, exported.files, {
      dryRun: flags['dry-run'],
      yes: flags.yes,
      available: flags.available,
      failFast: flags['fail-fast'],
      missingDataStudio: flags['missing-data-studio'],
      differentDataStudio: flags['different-data-studio'],
      verbose: flags.verbose,
      json: this.jsonEnabled(),
    });
    // An action that the export skipped is not in the target org, so the result is not complete.
    process.exitCode = exported.skipped.length && outcome.exitCode === 0 ? 68 : outcome.exitCode;
    return {
      ...outcome,
      files: exported.files.map((f) => f.path),
      skipped: exported.skipped,
      exportWarnings: exported.warnings,
    };
  }
}
