# planning

Checking the Custom Actions against %s

# importing

Importing

# stopping

Stopping after the current action. Press Ctrl+C again to stop now.

# plan.target

Target: %s

# plan.create

create, unavailable (use --available to make it available)

# plan.createAvailable

create, available

# plan.missing

New Data Studio items:

# plan.different

Data Studio items that are different in this org. The import uses the version of this org:

# change.input

input %s: %s changed

# change.added

input %s added

# change.removed

input %s removed

# dryRun

Dry run: nothing was changed, and no backup file was written.

# dryRun.flag

To accept this without a question, add %s.

# nothing

Nothing to import: all actions are unchanged.

# nothingBlocked

Nothing to import: all actions are unchanged or blocked. Fix the problems above. Then run the import again.

# question.missing

Create %s Data Studio items?

# question.different

Use the version of this org for %s Data Studio items?

# confirm

Import %s Custom Actions into %s as %s?

# declined

Nothing was changed in %s.

# backup

Backup of %s actions: %s

# backup.hidden

The backup includes hidden values: %s. Do not add it to version control.

# summary

%s created, %s updated, %s unchanged, %s blocked, %s failed

# summary.notProcessed

%s not processed. Run the command again to continue.

# summary.items

Data Studio items created: %s

# summary.unavailable

New actions are unavailable. Make them available in Setup after a check.

# summary.restore

To restore an action, import its backup file, for example: %s

# warning.permission

The custom permission %s is not available in this org. No user can run the action without it.

# warning.keptRecords

The action keeps the Salesforce record of this org for: %s

# warning.audienceRows

The action keeps these inputs, which receive all audience records: %s

# warning.ids

These values look like record Ids: %s

# warning.oldRows

Old inputs are still in the org. %s

# problem.class

The Apex class %s is not available in this org. Deploy it with its test: %s

# problem.flow

The flow %s is not available in this org. Deploy it: %s

# problem.flow.activate

Then activate the flow in Setup, because production can deploy a flow as inactive.

# problem.flowInactive

The flow %s is not active. Activate it in Setup.

# problem.flowType

The flow %s is not an autolaunched flow without a trigger.

# problem.delta

The class %s implements lb.CustomAction.Delta, but "apex.changesOnly" is not true in the file.

# problem.noDelta

"apex.changesOnly" is true in the file, but the class %s does not implement lb.CustomAction.Delta.

# problem.type

The action in this org is an action of type %s, and the file has type %s. An import cannot change the type.

# problem.current

The action in this org has no backup, so the import does not change it. %s

# problem.record

A Salesforce record is necessary for: %s. Import this file in Setup to choose the record.

# problem.object

The object %s is not available in this org.

# problem.field

The field %s is not available in this org.

# problem.startObject

A Data Studio item starts at %s, but the input reads it from %s.

# problem.unfit

The Data Studio item %s of this org does not fit. It has %s.

# error.sameAction

Two files hold the action %s: %s and %s. Nothing was changed.

# error.conflict

Two files define the Data Studio item %s differently: %s and %s. Nothing was changed.

# error.missingFail

These Data Studio items are not available in the target org, and --missing-data-studio is "fail": %s. Nothing was changed.

# error.differentFail

These Data Studio items are different in the target org, and --different-data-studio is "fail": %s. Nothing was changed.

# error.noManage

Your user does not have the permission "Manage Data Attributes". Ask a Data Studio admin to create these items first: %s. Nothing was changed.

# error.needFlag

%s Data Studio items need an answer. Add %s %s, or fail. Nothing was changed.

# error.needYes

The import would change %s Custom Actions in %s, but the command cannot ask here. Check the plan. Then add --yes. Nothing was changed.

# error.changed

The action changed after the plan. Run the import again.

# error.tooLarge

The action needs more than %s records, so one transaction cannot hold it.

# error.item

The Data Studio item %s was not created. %s

# error.noItem

The Data Studio item %s is not available in this org.

# error.read

The file %s cannot be read.

# error.size

The file %s is larger than %s KB.

# error.json

The file %s is not valid JSON.

# error.format

The file %s is not a Custom Action file. "format" must be "cab-custom-action".

# error.newer

A newer version of the plugin made the file %s.

# error.newer.action

Update the plugin: sf plugins update

# error.invalid

The file %s is not correct:
%s
