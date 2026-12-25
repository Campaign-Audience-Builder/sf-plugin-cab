# summary

Copy Custom Actions from one org to another.

# description

Exports the selected Custom Actions from the source org, and imports the files into the target org. The result is the same as "sf cab custom-action export" and then "sf cab custom-action import". The command keeps the files.

The command does not deploy Apex classes or flows. If one is missing, the plan shows the command to deploy it.

# examples

- Show the plan for a copy of one action:

  <%= config.bin %> <%= command.id %> --source-org uat --target-org prod --name Send_To_Partner --dry-run

- Copy all Custom Actions:

  <%= config.bin %> <%= command.id %> --source-org uat --target-org prod --all

# flags.source-org.summary

Username or alias of the org to copy the Custom Actions from.

# flags.target-org.summary

Username or alias of the org to copy the Custom Actions to.

# flags.output-dir.summary

Folder for the files. Default: custom-actions-<source alias>-<YYYYMMDD-HHmm> in the current folder.

# error.sameOrg

Source and target are the same org.

# error.sameOrg.actions

- Give a different org in --target-org.
