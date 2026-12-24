import { Messages } from '@salesforce/core';
import { actionType, loadActions } from '../../../cab/customAction/exportFlow.js';
import { withActionObjects } from '../../../cab/customAction/org.js';
import { exportProblem } from '../../../cab/customAction/records.js';
import { CabCommand } from '../../../cab/command.js';
import { targetOrgFlag, verboseFlag } from '../../../cab/flags.js';
import { connectCab, orgLine } from '../../../cab/org.js';
import { str } from '../../../cab/read.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'cab.custom-action.list');
const shared = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'customAction');

export type CustomActionRow = {
  name: string;
  apiName: string | null;
  type: 'Apex' | 'Flow';
  metadataName: string | null;
  available: boolean;
  exportable: boolean;
  reason?: string;
  id?: string;
};
export type CustomActionListResult = { org: string; actions: CustomActionRow[] };

export default class CustomActionList extends CabCommand<CustomActionListResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = { 'target-org': targetOrgFlag, verbose: verboseFlag };

  public async run(): Promise<CustomActionListResult> {
    const { flags } = await this.parse(CustomActionList);
    this.spinner.start(shared.getMessage('reading'));
    const cab = await withActionObjects(await connectCab(flags['target-org']));
    const headers = await loadActions(cab);
    this.spinner.stop();
    const actions = headers.map((h): CustomActionRow => {
      const reason = exportProblem(h);
      return {
        name: str(h.Name) ?? '',
        apiName: str(h.ApiName__c),
        type: actionType(h),
        metadataName: str(h.MetadataApiName__c),
        available: h.IsActive__c === true,
        exportable: !reason,
        ...(reason ? { reason } : {}),
        ...(flags.verbose ? { id: h.Id } : {}),
      };
    });
    this.log(orgLine(cab));
    if (!actions.length) {
      this.log(shared.getMessage('noActions', [cab.orgName]));
      return { org: cab.orgName, actions };
    }
    this.table({
      data: actions.map((a) => ({
        Name: a.name,
        'API name': a.apiName ?? '',
        Type: a.type,
        'Class or flow': a.metadataName ?? '',
        Available: a.available ? 'yes' : 'no',
        'Can be exported': a.exportable ? 'yes' : 'no',
        Problem: a.reason ?? '',
        ...(flags.verbose ? { Id: a.id } : {}),
      })),
    });
    const blocked = actions.filter((a) => !a.exportable).length;
    this.log(messages.getMessage('summaryLine', [actions.length, cab.orgName, blocked]));
    return { org: cab.orgName, actions };
  }
}
