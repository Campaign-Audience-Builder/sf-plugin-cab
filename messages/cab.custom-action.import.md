# summary

Import Custom Actions from JSON files.

# description

Creates or updates a Custom Action for each file. The API name identifies the action. The command shows a plan, and changes nothing until you confirm.

The import creates missing Data Studio items after you agree. It never changes a Data Studio item that exists. A new action is unavailable, unless you use --available. An update keeps the availability.

The Apex class or the flow must be in the org before the import. Before an update, the command writes a backup file.

# examples

- Show the plan, and change nothing:

  <%= config.bin %> <%= command.id %> --target-org prod --file custom-actions/Send_To_Partner.json --dry-run

- Import two files in a pipeline, with no questions:

  <%= config.bin %> <%= command.id %> --target-org prod --file a.json --file b.json --missing-data-studio create --different-data-studio fail --yes

# flags.file.summary

Path of a Custom Action file. Use the flag again for more files.

# flags.dry-run.summary

Show the plan, and change nothing.

# flags.yes.summary

Do not ask for the final confirmation.

# flags.available.summary

Make new actions available. An update keeps the current setting.

# flags.fail-fast.summary

Stop after the first action that fails.

# flags.missing-data-studio.summary

What to do if the org does not have a Data Studio item: create it, or fail.

# flags.different-data-studio.summary

What to do if a Data Studio item is different in the org: use the version of the org, or fail.
